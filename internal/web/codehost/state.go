package codehost

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
)

// State is what decides if a request can be merged, as its host has it.
type State struct {
	State      string // Open, Merged or Closed
	Head, Base string
	// Checks is "" (none), ChecksRunning, ChecksPassed or ChecksFailed; Failed names those.
	Checks string
	Failed []string
	// Hold is what else keeps it from merging, "" for nothing.
	Hold Hold

	// The rest is only on GitLab.

	// Pipeline is the one Checks speaks of: the head's own, or with OfResult one of the
	// head merged with the base. Late is set while the newest one is an older commit's, so
	// that the head has none yet.
	Pipeline       Pipeline
	OfResult, Late bool
	// Dated is the last change of the request, and Notes counts its comments.
	Dated time.Time
	Notes int
	// Settles is set while GitLab itself still changes what a merge needs, without a new
	// date: it checks the request, or runs a pipeline of another commit than the head. Mark
	// then tells one state of that from another.
	Settles bool
	Mark    string
}

// The Checks of a State.
const (
	ChecksRunning = "running"
	ChecksPassed  = "passed"
	ChecksFailed  = "failed"
)

// Hold is what keeps a request from merging.
type Hold string

const (
	HoldConflict    Hold = "conflict"
	HoldBehind      Hold = "behind"
	HoldChecking    Hold = "checking" // the host does not know yet
	HoldDraft       Hold = "draft"
	HoldApproval    Hold = "approval"
	HoldDiscussions Hold = "discussions" // or a reviewer asks for changes
	HoldPolicy      Hold = "policy"      // another rule of the host
)

// State reads the state of the request number.
func (r Repo) State(ctx context.Context, number string) (State, error) {
	if r.GitHub() {
		return r.gitHubState(ctx, number)
	}
	r, err := r.FindSignedIn(ctx)
	if err != nil {
		return State{}, err
	}
	mr, err := r.readGitLabRequest(ctx, number)
	return mr.state(), err
}

func (r Repo) gitHubState(ctx context.Context, number string) (State, error) {
	out, err := r.cli(ctx, "pr", "view", number, "--repo", r.Path, "--json", "state,headRefOid,baseRefName,isDraft,mergeStateStatus,reviewDecision,statusCheckRollup")
	if err != nil {
		return State{}, err
	}
	// A check run has a status and a conclusion, a commit status a state.
	type check struct {
		Name       string    `json:"name"`
		Workflow   string    `json:"workflowName"`
		StartedAt  time.Time `json:"startedAt"`
		Status     string    `json:"status"`
		Conclusion string    `json:"conclusion"`
		Context    string    `json:"context"`
		State      string    `json:"state"`
	}
	var view struct {
		State  string  `json:"state"`
		Head   string  `json:"headRefOid"`
		Base   string  `json:"baseRefName"`
		Draft  bool    `json:"isDraft"`
		Merge  string  `json:"mergeStateStatus"`
		Review string  `json:"reviewDecision"`
		Checks []check `json:"statusCheckRollup"`
	}
	if err := json.Unmarshal([]byte(out), &view); err != nil {
		return State{}, fmt.Errorf("gh pr view: %w", err)
	}
	v := State{State: strings.ToLower(view.State), Head: view.Head, Base: view.Base}
	// A check that ran again counts by its latest run, and runs while any run
	// of it has not started or not finished.
	latest := map[string]check{}
	for _, c := range view.Checks {
		if c.StartedAt.IsZero() || c.State == "" && (c.Status != "COMPLETED" || c.Conclusion == "") || c.State == "PENDING" || c.State == "EXPECTED" {
			v.Checks = ChecksRunning
			continue
		}
		name := c.Workflow + "\n" + cmp.Or(c.Name, c.Context)
		if old, ok := latest[name]; !ok || c.StartedAt.After(old.StartedAt) {
			latest[name] = c
		}
	}
	for _, c := range latest {
		if result := cmp.Or(c.Conclusion, c.State); result != "SUCCESS" && result != "NEUTRAL" && result != "SKIPPED" {
			v.Failed = append(v.Failed, cleanName(cmp.Or(c.Name, c.Context)))
		}
	}
	slices.Sort(v.Failed)
	switch {
	case v.Checks != "" || len(latest) == 0:
	case len(v.Failed) > 0:
		v.Checks = ChecksFailed
	default:
		v.Checks = ChecksPassed
	}
	switch {
	case view.Merge == "DIRTY":
		v.Hold = HoldConflict
	case view.Merge == "BEHIND":
		v.Hold = HoldBehind
	case view.Draft:
		v.Hold = HoldDraft
	case view.Review == "CHANGES_REQUESTED":
		v.Hold = HoldDiscussions
	case view.Review == "REVIEW_REQUIRED":
		v.Hold = HoldApproval
	case view.Merge == "BLOCKED":
		v.Hold = HoldPolicy
	case view.Merge != "CLEAN" && view.Merge != "HAS_HOOKS":
		v.Hold = HoldChecking
	}
	return v, nil
}

// state is the state of view, a request that was read by its number.
func (view gitLabRequest) state() State {
	v := State{State: view.State, Head: view.SHA, Base: view.TargetBranch, Dated: view.UpdatedAt, Notes: view.Notes, Settles: view.settles(), Mark: view.Status}
	if v.State != Merged && v.State != Closed {
		v.State = Open // or locked, while it merges
	}
	if p := view.Pipeline; p != nil {
		v.Mark += fmt.Sprintf("%s %d %s", p.SHA, p.ID, p.Status)
	}
	v.Late = view.Pipeline != nil && !view.ofHead
	if p := view.Pipeline; view.ofHead {
		v.Pipeline, v.OfResult = *p, p.SHA != view.SHA
		switch p.Status {
		case "success":
			v.Checks = ChecksPassed
		case "failed", "canceled", "skipped", "manual":
			v.Checks = ChecksFailed
			v.Failed = []string{fmt.Sprintf("pipeline #%d %s", p.ID, map[string]string{"manual": "waits for a manual job"}[p.Status])}
			if p.Status != "manual" {
				v.Failed[0] += p.Status
			}
		default:
			v.Checks = ChecksRunning
		}
	}
	// Until GitLab has tried the new head, a conflict is that of the one before.
	recheck := view.Check != "" && view.Check != "cannot_be_merged"
	switch view.Status {
	case "mergeable":
	case "conflict":
		v.Hold = HoldConflict
		if recheck {
			v.Hold = HoldChecking
		}
	case "need_rebase":
		v.Hold = HoldBehind
	case "draft_status":
		v.Hold = HoldDraft
	case "not_approved", "approvals_syncing":
		v.Hold = HoldApproval
	case "discussions_not_resolved", "requested_changes":
		v.Hold = HoldDiscussions
	case "", "checking", "unchecked", "preparing", "ci_still_running":
		v.Hold = HoldChecking
	default:
		v.Hold = HoldPolicy
	}
	if view.Conflicts && !recheck {
		v.Hold = HoldConflict
	}
	return v
}

// settles is State.Settles. The pipeline of the head itself does not count.
func (view gitLabRequest) settles() bool {
	if p := view.Pipeline; p != nil && !p.Ended() {
		return p.SHA != view.SHA
	}
	return slices.Contains([]string{"checking", "unchecked", "preparing", "ci_still_running", "approvals_syncing"}, view.Status)
}

// AsksChanges reports whether a reviewer of the merge request number asked for
// changes: without a rule of a paid plan GitLab does not hold the merge for it.
// A GitLab too old for the list has no such reviews. Of GitHub it asks nothing: there
// Review says it (Request.Changes).
func (r Repo) AsksChanges(ctx context.Context, number string) (bool, error) {
	if r.GitHub() {
		return false, nil
	}
	r, err := r.FindSignedIn(ctx)
	if err != nil {
		return false, err
	}
	var reviewers []struct {
		State string `json:"state"`
	}
	err = r.Get(ctx, r.endpoint()+"/merge_requests/"+number+"/reviewers?per_page=100", &reviewers, Ask{})
	var refused *Error
	if errors.As(err, &refused) && refused.StatusCode == http.StatusNotFound {
		return false, nil
	}
	for _, reviewer := range reviewers {
		if reviewer.State == "requested_changes" {
			return true, err
		}
	}
	return false, err
}
