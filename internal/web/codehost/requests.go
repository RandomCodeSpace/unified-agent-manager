package codehost

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The states of a Request. Any is only for Requests, and means each of them.
const (
	Open   = "open"
	Merged = "merged"
	Closed = "closed"
	Any    = "all"
)

// Request is a merge request on GitLab or a pull request on GitHub, as one read found it.
type Request struct {
	// Ref is how a text names it, and URL its page, "" when that is not on the host.
	Number, Ref, URL, Head string
	// Landed is the commit that the merge made in Base, "" when the host names none: a
	// fast-forward has only Head.
	Landed string
	// Base is the branch that it merges into.
	Base string
	// State is Open, Merged or Closed.
	State string
	Draft bool

	// The rest is only read by Review and ReviewAt.

	// Unresolved counts the unresolved review threads. Comments are theirs, oldest
	// first, without the reader's own and those of people who cannot change the code.
	Unresolved int
	Comments   []Comment
	// Changes is set when the latest review of somebody who can change the code asks for
	// changes. Only GitHub has it, which decides nothing about reviews without branch
	// protection. GitLab is asked with AsksChanges.
	Changes bool

	green bool // on GitLab (Green)
	repo  Repo
	// run is the program of the host, with the sign-in that was right as the request was
	// read. It is nil for a request into another project, which uam does not change.
	run func(ctx context.Context, args ...string) (string, error)
}

// ErrNoAccess is a GitLab that has no such project for uam's account, or no account for
// uam. It says the same until the owner changes that.
var ErrNoAccess = errors.New("GitLab gives UAM no access to the project (Settings → Accounts → GitLab)")

// Requests are the newest requests of r that are in state, or with Any in any, newest
// first: those from branch, or with into, those that merge into it. With Any only the open
// ones when there are some: among many, the list of all can leave one out. A fork's
// request can carry the same branch name, and is never one of those from branch.
func (r Repo) Requests(ctx context.Context, state, branch string, into bool) ([]*Request, error) {
	if r.GitHub() {
		if state == Any {
			if open, err := r.gitHubRequests(ctx, Open, branch, into); err != nil || len(open) > 0 {
				return open, err
			}
		}
		return r.gitHubRequests(ctx, state, branch, into)
	}
	r, err := r.FindSignedIn(ctx)
	var reqs []*Request
	if err == nil {
		reqs, err = r.gitLabRequests(ctx, state, branch, into)
	}
	if err == nil && state == Any && !into {
		var above []*Request
		above, err = r.gitLabForkRequests(ctx, branch)
		reqs = append(above, reqs...)
	}
	var refused *Error
	if errors.Is(err, ErrNoCredentials) || errors.As(err, &refused) && refused.StatusCode >= http.StatusUnauthorized && refused.StatusCode <= http.StatusNotFound {
		err = ErrNoAccess
	}
	return reqs, err
}

// Request is branch's newest request that is open, or with merged, merged; nil without
// one. One into base goes before a newer one, unless base is "". Its reviews are not read.
func (r Repo) Request(ctx context.Context, branch, base string, merged bool) (*Request, error) {
	state := Open
	if merged {
		state = Merged
	}
	reqs, err := r.Requests(ctx, state, branch, false)
	req := pick(reqs, base)
	if err != nil || req == nil {
		return nil, err
	}
	if r.GitHub() {
		return req, nil
	}
	// GitLab keeps the rows of its list for hours, also one it made while it
	// took in a push: the head there can be the one before. The request itself
	// has the right one.
	if found, noSignIn := r.FindSignedIn(ctx); noSignIn == nil {
		var view struct {
			SHA string `json:"sha"`
		}
		err = found.Get(ctx, found.Endpoint()+"/merge_requests/"+req.Number, &view, Ask{})
		req.Head = view.SHA
	}
	return req, err
}

// pick is the first of reqs into base, else the newest; nil for none.
func pick(reqs []*Request, base string) *Request {
	if len(reqs) == 0 {
		return nil
	}
	return reqs[max(0, slices.IndexFunc(reqs, func(q *Request) bool { return q.Base == base }))]
}

// Merge squash-merges q, pinned to its Head. It never forces or bypasses a rule: gh and
// glab merge as the owner would.
func (q *Request) Merge(ctx context.Context) error {
	if q.repo.GitHub() {
		return q.does(ctx, "pr", "merge", q.Number, "--repo", q.repo.Path, "--squash", "--match-head-commit", q.Head)
	}
	return q.does(ctx, "mr", "merge", q.Number, "--repo", q.repo.Arg(), "--squash", "--sha", q.Head, "--auto-merge", "--yes")
}

// Update has the host bring q's branch, whose newest commit is head, up to date with its
// base: a rebase on GitLab; on GitHub a merge of the base, because a rebase there drops
// the commits' signatures and GitHub signs its merge.
func (q *Request) Update(ctx context.Context, head string) error {
	if q.repo.GitHub() {
		return q.does(ctx, "api", "--method", "PUT", "repos/"+q.repo.Path+"/pulls/"+q.Number+"/update-branch", "-f", "expected_head_sha="+head)
	}
	return q.does(ctx, "mr", "rebase", q.Number, "--repo", q.repo.Arg())
}

func (q *Request) does(ctx context.Context, args ...string) error {
	if q.run == nil {
		return ErrNoHost
	}
	_, err := q.run(ctx, args...)
	return err
}

func (r Repo) gitHubRequests(ctx context.Context, state, branch string, into bool) ([]*Request, error) {
	side := "--head"
	if into {
		side = "--base"
	}
	// --repo everywhere: gh would otherwise pick another remote, such as upstream.
	out, err := r.CLI(ctx, "pr", "list", "--repo", r.Path, side, branch, "--state", state, "--limit", "20", "--json", "number,url,state,headRefOid,isDraft,isCrossRepository,baseRefName,mergeCommit")
	var prs []struct {
		Number int    `json:"number"`
		URL    string `json:"url"`
		State  string `json:"state"`
		Head   string `json:"headRefOid"`
		Draft  bool   `json:"isDraft"`
		Fork   bool   `json:"isCrossRepository"`
		Base   string `json:"baseRefName"`
		Merge  struct {
			OID string `json:"oid"`
		} `json:"mergeCommit"`
	}
	if err != nil || json.Unmarshal([]byte(out), &prs) != nil {
		return nil, fmt.Errorf("pull requests not read: %v", err)
	}
	var reqs []*Request
	for _, pr := range prs {
		if pr.Fork && !into {
			continue
		}
		req := &Request{Number: strconv.Itoa(pr.Number), Ref: fmt.Sprintf("pull request #%d", pr.Number), Head: pr.Head, Landed: pr.Merge.OID, Draft: pr.Draft, Base: pr.Base, State: strings.ToLower(pr.State), repo: r, run: r.Commands()}
		if u, err := url.Parse(pr.URL); err == nil && u.Scheme == "https" && u.Host == gitHub && u.User == nil {
			req.URL = u.String()
		}
		reqs = append(reqs, req)
	}
	return reqs, nil
}

// gitLabRequest is a merge request as GitLab names it, in a list or by its
// number. A list has no pipeline, and its row can be hours old, but for
// UpdatedAt when it was sorted by that.
type gitLabRequest struct {
	IID          int64     `json:"iid"`
	WebURL       string    `json:"web_url"`
	State        string    `json:"state"`
	SHA          string    `json:"sha"`
	Draft        bool      `json:"draft"`
	Source       int64     `json:"source_project_id"`
	Target       int64     `json:"target_project_id"`
	SourceBranch string    `json:"source_branch"`
	TargetBranch string    `json:"target_branch"`
	Merge        string    `json:"merge_commit_sha"`
	Squash       string    `json:"squash_commit_sha"`
	Status       string    `json:"detailed_merge_status"`
	Check        string    `json:"merge_status"`
	Conflicts    bool      `json:"has_conflicts"`
	Pipeline     *Pipeline `json:"head_pipeline"`
	ofHead       bool      // Pipeline is (pipelineOf)
	UpdatedAt    time.Time `json:"updated_at"`
	Notes        int       `json:"user_notes_count"`
}

// request is mr, of the project r, for a caller.
func (mr gitLabRequest) request(r Repo) *Request {
	// "locked" is one that GitLab merges at this moment.
	is := mr.State
	if is != Merged && is != Closed {
		is = Open
	}
	return &Request{Number: strconv.FormatInt(mr.IID, 10), Ref: fmt.Sprintf("merge request !%d", mr.IID), URL: r.SafeURL(mr.WebURL), Head: mr.SHA, Landed: cmp.Or(mr.Merge, mr.Squash), Draft: mr.Draft, Base: mr.TargetBranch, State: is, repo: r, run: r.Commands()}
}

// readGitLabRequest reads the request number of r, a project that GitLab named.
func (r Repo) readGitLabRequest(ctx context.Context, number string) (gitLabRequest, error) {
	var mr gitLabRequest
	err := r.Get(ctx, r.Endpoint()+"/merge_requests/"+number, &mr, Ask{})
	if err == nil {
		r.shown()
	}
	if err == nil && mr.Pipeline != nil {
		mr.ofHead, err = r.pipelineOf(ctx, mr.Pipeline, mr.SHA)
	}
	return mr, err
}

// pipelineOf reports whether p is of head: its own pipeline, or one of the
// merged result, whose commit GitLab makes from the target and the head.
func (r Repo) pipelineOf(ctx context.Context, p *Pipeline, head string) (bool, error) {
	if p.SHA == head || !strings.HasSuffix(p.Ref, "/merge") {
		return p.SHA == head, nil
	}
	var commit struct {
		Parents []string `json:"parent_ids"`
	}
	err := r.Get(ctx, r.Endpoint()+"/repository/commits/"+url.PathEscape(p.SHA), &commit, Ask{Keep: 24 * time.Hour})
	var refused *Error
	if errors.As(err, &refused) && refused.StatusCode == http.StatusNotFound {
		return false, nil // GitLab has it no more: a newer one took its place
	}
	return slices.Contains(commit.Parents, head), err
}

// gitLabForkRequests are the open merge requests from branch of r, when that is a fork,
// into the project it was forked from. GitLab closes them when the branch goes. A merged
// one proves nothing here: the fork may not have the work.
func (r Repo) gitLabForkRequests(ctx context.Context, branch string) ([]*Request, error) {
	if r.ID == 0 {
		return nil, errors.New("the GitLab project was not read")
	}
	if r.ForkOf == 0 {
		return nil, nil
	}
	var mrs []struct {
		IID    int64 `json:"iid"`
		Source int64 `json:"source_project_id"`
	}
	err := r.Get(ctx, fmt.Sprintf("projects/%d/merge_requests?state=opened&per_page=100&source_branch=%s", r.ForkOf, url.QueryEscape(branch)), &mrs, Ask{})
	var refused *Error
	if errors.As(err, &refused) && (refused.StatusCode == http.StatusForbidden || refused.StatusCode == http.StatusNotFound) {
		return nil, nil // who cannot see the requests there has opened none
	}
	if err != nil {
		return nil, err
	}
	var reqs []*Request
	for _, mr := range mrs {
		if mr.Source == r.ID {
			reqs = append(reqs, &Request{Number: strconv.FormatInt(mr.IID, 10), Ref: fmt.Sprintf("merge request !%d of the project this is a fork of", mr.IID), State: Open})
		}
	}
	return reqs, nil
}

func (r Repo) gitLabRequests(ctx context.Context, state, branch string, into bool) ([]*Request, error) {
	if state == Open {
		state = "opened"
	}
	side := "source_branch"
	if into {
		side = "target_branch"
	}
	list := func(state string) (mrs []gitLabRequest, all bool, err error) {
		err = r.Get(ctx, r.Endpoint()+"/merge_requests?state="+state+"&per_page="+strconv.Itoa(pageSize)+"&"+side+"="+url.QueryEscape(branch), &mrs, Ask{})
		all = len(mrs) < pageSize
		mrs = slices.DeleteFunc(mrs, func(mr gitLabRequest) bool { return mr.Source != mr.Target && !into })
		return mrs, all, err
	}
	isOpen := func(mr gitLabRequest) bool { return mr.State != Merged && mr.State != Closed }
	mrs, all, err := list(state)
	if err == nil && state == Any {
		open := slices.DeleteFunc(slices.Clone(mrs), func(mr gitLabRequest) bool { return !isOpen(mr) })
		if len(open) == 0 && !all {
			open, _, err = list("opened")
		}
		if len(open) > 0 {
			mrs = open
		}
	}
	if err != nil {
		return nil, err
	}
	var reqs []*Request
	for _, mr := range mrs {
		reqs = append(reqs, mr.request(r))
	}
	return reqs, nil
}

// OpenRequests are the open merge requests of a project, as one page of them that has the
// last changed first.
type OpenRequests struct {
	// All is false when there can be more of them than the page has. Those changed last at
	// Oldest or before it.
	All    bool
	Oldest time.Time

	repo Repo
	rows []gitLabRequest
}

// OpenRequests asks for the open merge requests of r, a project that GitLab named
// (Find). An answer that is younger than keep counts: one is for all who ask.
func (r Repo) OpenRequests(ctx context.Context, keep time.Duration) (OpenRequests, error) {
	o := OpenRequests{repo: r}
	err := r.Get(ctx, r.Endpoint()+"/merge_requests?state=opened&order_by=updated_at&sort=desc&per_page="+strconv.Itoa(pageSize), &o.rows, Ask{Keep: keep, Refused: true})
	if o.All = len(o.rows) < pageSize; !o.All {
		o.Oldest = o.rows[len(o.rows)-1].UpdatedAt
	}
	return o, err
}

// Of is the number of the last changed request from branch, but a fork's, and the time of
// that change; 0 for none.
func (o OpenRequests) Of(branch string) (number int64, changed time.Time) {
	for _, mr := range o.rows {
		if mr.SourceBranch == branch && mr.Source == mr.Target {
			return mr.IID, mr.UpdatedAt
		}
	}
	return 0, time.Time{}
}

// Alone asks for the open request from branch, which o does not have; 0 for none.
func (o OpenRequests) Alone(ctx context.Context, branch string) (number int64, err error) {
	reqs, err := o.repo.gitLabRequests(ctx, Open, branch, false)
	if err != nil || len(reqs) == 0 {
		return 0, err
	}
	return strconv.ParseInt(reqs[0].Number, 10, 64)
}

// changedPages is how long the list of ChangedRequests may be.
const changedPages = 3

// ChangedRequests are the branches of r, a project that GitLab named (Find), whose merge
// requests changed after since, each with its last change. When there are more than
// changedPages of them, those that changed before from are left out; else from is zero.
func (r Repo) ChangedRequests(ctx context.Context, since time.Time) (changed map[string]time.Time, from time.Time, err error) {
	changed = make(map[string]time.Time)
	query := r.Endpoint() + "/merge_requests?state=all&order_by=updated_at&sort=desc&per_page=" + strconv.Itoa(pageSize) + "&updated_after=" + url.QueryEscape(r.Since(since).UTC().Format(time.RFC3339)) + "&page="
	for page := 1; page <= changedPages; page++ {
		var mrs []gitLabRequest
		if err := r.Get(ctx, query+strconv.Itoa(page), &mrs, Ask{}); err != nil {
			return nil, from, err
		}
		for _, mr := range mrs {
			if mr.Source == mr.Target && mr.UpdatedAt.After(changed[mr.SourceBranch]) {
				changed[mr.SourceBranch] = mr.UpdatedAt
			}
		}
		if len(mrs) < pageSize {
			return changed, time.Time{}, nil
		}
		from = mrs[len(mrs)-1].UpdatedAt
	}
	return changed, from, nil
}
