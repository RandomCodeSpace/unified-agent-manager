package web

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

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// shipPlace is where a Ship's request is: the Thread's folder and the
// repository on origin.
type shipPlace struct {
	dir, repo string
	github    bool
	origin    codehost.Repo
	// read is the request when it was read just now (readShippedRequest).
	read *shipState
}

// shipState is a Ship's request as its host has it.
type shipState struct {
	state      string // open, merged or closed
	head, base string
	// checks is "" (none), running, passed or failed; failed names those.
	checks string
	failed []string
	// hold is what else keeps it from merging: conflict, behind, checking,
	// or a reason a waiting Ship shows; "" for nothing.
	hold string
	// pipeline is the GitLab pipeline checks speaks of: the head's own, or
	// with merged one of the head merged with the base. late is set while the
	// newest one is an older commit's, so that the head has none yet.
	pipeline     codehost.Pipeline
	merged, late bool
	// dated is the last change of a GitLab request, and notes its comments.
	dated time.Time
	notes int
}

const (
	checksRunning = "running"
	checksPassed  = "passed"
	checksFailed  = "failed"
	holdConflict  = "conflict"
	holdBehind    = "behind"
	holdChecking  = "checking"
)

// readShip reads the request number at at's host.
func (m *Manager) readShip(ctx context.Context, at shipPlace, number string) (shipState, error) {
	if at.github {
		return m.readGitHubShip(ctx, at, number)
	}
	gate, err := m.gitLabFound(ctx, at.dir)
	if err != nil {
		return shipState{}, err
	}
	return readGitLabShip(ctx, gate, number)
}

func (m *Manager) readGitHubShip(ctx context.Context, at shipPlace, number string) (shipState, error) {
	out, err := m.host.GH(ctx, at.dir, "pr", "view", number, "--repo", at.repo, "--json", "state,headRefOid,baseRefName,isDraft,mergeStateStatus,reviewDecision,statusCheckRollup")
	if err != nil {
		return shipState{}, err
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
		return shipState{}, fmt.Errorf("gh pr view: %w", err)
	}
	v := shipState{state: strings.ToLower(view.State), head: view.Head, base: view.Base}
	// A check that ran again counts by its latest run, and runs while any run
	// of it has not started or not finished.
	latest := map[string]check{}
	for _, c := range view.Checks {
		if c.StartedAt.IsZero() || c.State == "" && (c.Status != "COMPLETED" || c.Conclusion == "") || c.State == "PENDING" || c.State == "EXPECTED" {
			v.checks = checksRunning
			continue
		}
		name := c.Workflow + "\n" + cmp.Or(c.Name, c.Context)
		if old, ok := latest[name]; !ok || c.StartedAt.After(old.StartedAt) {
			latest[name] = c
		}
	}
	for _, c := range latest {
		if result := cmp.Or(c.Conclusion, c.State); result != "SUCCESS" && result != "NEUTRAL" && result != "SKIPPED" {
			v.failed = append(v.failed, ciName(cmp.Or(c.Name, c.Context)))
		}
	}
	slices.Sort(v.failed)
	switch {
	case v.checks != "" || len(latest) == 0:
	case len(v.failed) > 0:
		v.checks = checksFailed
	default:
		v.checks = checksPassed
	}
	switch {
	case view.Merge == "DIRTY":
		v.hold = holdConflict
	case view.Merge == "BEHIND":
		v.hold = holdBehind
	case view.Draft:
		v.hold = shipDraft
	case view.Review == "CHANGES_REQUESTED":
		v.hold = shipDiscussions
	case view.Review == "REVIEW_REQUIRED":
		v.hold = shipApproval
	case view.Merge == "BLOCKED":
		v.hold = shipPolicy
	case view.Merge != "CLEAN" && view.Merge != "HAS_HOOKS":
		v.hold = holdChecking
	}
	return v, nil
}

func readGitLabShip(ctx context.Context, gate codehost.Repo, number string) (shipState, error) {
	view, err := readGitLabRequest(ctx, gate, number)
	return view.ship(), err
}

// ship is the request as a Ship goes by it.
func (view gitLabRequest) ship() shipState {
	v := shipState{state: view.State, head: view.SHA, base: view.TargetBranch, dated: view.UpdatedAt, notes: view.Notes}
	if v.state != "merged" && v.state != "closed" {
		v.state = "open" // or locked, while it merges
	}
	v.late = view.Pipeline != nil && !view.ofHead
	if p := view.Pipeline; view.ofHead {
		v.pipeline, v.merged = *p, p.SHA != view.SHA
		switch p.Status {
		case "success":
			v.checks = checksPassed
		case "failed", "canceled", "skipped", "manual":
			v.checks = checksFailed
			v.failed = []string{fmt.Sprintf("pipeline #%d %s", p.ID, map[string]string{"manual": "waits for a manual job"}[p.Status])}
			if p.Status != "manual" {
				v.failed[0] += p.Status
			}
		default:
			v.checks = checksRunning
		}
	}
	// Until GitLab has tried the new head, a conflict is that of the one before.
	recheck := view.Check != "" && view.Check != "cannot_be_merged"
	switch view.Status {
	case "mergeable":
	case "conflict":
		v.hold = holdConflict
		if recheck {
			v.hold = holdChecking
		}
	case "need_rebase":
		v.hold = holdBehind
	case "draft_status":
		v.hold = shipDraft
	case "not_approved", "approvals_syncing":
		v.hold = shipApproval
	case "discussions_not_resolved", "requested_changes":
		v.hold = shipDiscussions
	case "", "checking", "unchecked", "preparing", "ci_still_running":
		v.hold = holdChecking
	default:
		v.hold = shipPolicy
	}
	if view.Conflicts && !recheck {
		v.hold = holdConflict
	}
	return v
}

// gitLabAsksChanges reports whether a reviewer of the merge request asked for
// changes: without a rule of a paid plan GitLab does not hold the merge for it.
// A GitLab too old for the list has no such reviews.
func (m *Manager) gitLabAsksChanges(ctx context.Context, dir, number string) (bool, error) {
	gate, err := m.gitLabFound(ctx, dir)
	if err != nil {
		return false, err
	}
	var reviewers []struct {
		State string `json:"state"`
	}
	err = gate.Get(ctx, gate.Endpoint()+"/merge_requests/"+number+"/reviewers?per_page=100", &reviewers, codehost.Ask{})
	var refused *codehost.Error
	if errors.As(err, &refused) && refused.StatusCode == http.StatusNotFound {
		return false, nil
	}
	for _, r := range reviewers {
		if r.State == "requested_changes" {
			return true, err
		}
	}
	return false, err
}
