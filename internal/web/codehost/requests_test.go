package codehost

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

func numbers(reqs []*Request) string {
	var out []string
	for _, q := range reqs {
		out = append(out, q.Number+" "+q.State)
	}
	return strings.Join(out, ", ")
}

func TestRequestsOnGitHub(t *testing.T) {
	t.Parallel()
	const fields = " --limit 20 --json number,url,state,headRefOid,isDraft,isCrossRepository,baseRefName,mergeCommit"
	said := map[string]string{
		"pr list --repo o/r --head work --state open":   `[{"number":3,"state":"OPEN","isCrossRepository":true}]`,
		"pr list --repo o/r --head work --state all":    `[{"number":2,"state":"MERGED","url":"https://github.com/o/r/pull/2","headRefOid":"abc","baseRefName":"next","mergeCommit":{"oid":"def"}},{"number":1,"state":"CLOSED","url":"https://other.example/1","baseRefName":"main","isDraft":true}]`,
		"pr list --repo o/r --head busy --state open":   `[{"number":4,"state":"OPEN"}]`,
		"pr list --repo o/r --base work --state open":   `[{"number":5,"state":"OPEN","isCrossRepository":true}]`,
		"pr list --repo o/r --head odd --state open":    `no`,
		"pr list --repo o/r --head work --state merged": `[{"number":2,"state":"MERGED","baseRefName":"next"},{"number":1,"state":"MERGED","baseRefName":"main"}]`,
	}
	var calls []string
	gate := Repo{Host: gitHub, Path: "o/r", Dir: "/work", c: New(Options{GH: func(_ context.Context, dir string, args ...string) (string, error) {
		line := strings.Join(args, " ")
		calls = append(calls, dir+" "+line)
		out, ok := said[strings.TrimSuffix(line, fields)]
		if !ok {
			return "", fmt.Errorf("unexpected gh %s", line)
		}
		return out, nil
	}})}
	for _, tc := range []struct {
		state, branch string
		into          bool
		want          string
	}{
		{Open, "work", false, ""}, // a fork's
		{Any, "work", false, "2 merged, 1 closed"},
		{Any, "busy", false, "4 open"},
		{Open, "work", true, "5 open"},
	} {
		reqs, err := gate.Requests(t.Context(), tc.state, tc.branch, tc.into)
		if noErr(t, err); numbers(reqs) != tc.want {
			t.Errorf("%s of %s: %s, want %s", tc.state, tc.branch, numbers(reqs), tc.want)
		}
	}
	if reqs, err := gate.Requests(t.Context(), Any, "odd", false); err == nil || reqs != nil {
		t.Errorf("an answer that is not JSON gave %v", reqs)
	}
	reqs, err := gate.Requests(t.Context(), Any, "work", false)
	noErr(t, err)
	if q := reqs[0]; q.Ref != "pull request #2" || q.URL != "https://github.com/o/r/pull/2" || q.Head != "abc" || q.Landed != "def" || q.Base != "next" || !reqs[1].Draft || reqs[1].URL != "" {
		t.Errorf("requests = %+v, %+v", *reqs[0], *reqs[1])
	}
	for base, want := range map[string]string{"main": "1", "next": "2", "other": "2", "": "2"} {
		if req, err := gate.Request(t.Context(), "work", base, true); err != nil || req == nil || req.Number != want {
			t.Errorf("merged into %q: %+v, %v", base, req, err)
		}
	}
	if req, err := gate.Request(t.Context(), "work", "main", false); err != nil || req != nil {
		t.Errorf("open: %+v, %v", req, err)
	}
	if _, err := gate.Request(t.Context(), "odd", "main", false); err == nil {
		t.Error("an answer that is not JSON has no error")
	}
	if slices.ContainsFunc(calls, func(c string) bool { return !strings.HasPrefix(c, "/work ") }) {
		t.Errorf("gh ran in another folder: %q", calls)
	}
}

func TestRequestsOnGitLab(t *testing.T) {
	t.Parallel()
	list := func(state, side string) string {
		return gitLabProject + "/merge_requests?state=" + state + "&per_page=100&" + side
	}
	row := func(iid int64, state string) codehosttest.MergeRequest {
		mr := openRow(iid, "main")
		mr.State = state
		return mr
	}
	fork := row(9, "opened")
	fork.Source = 43
	closed := make([]codehosttest.MergeRequest, codehosttest.PageSize)
	for i := range closed {
		closed[i] = row(int64(100+i), "closed")
	}
	answers := map[string]codehosttest.Answer{
		gitLabProject:                                                            {Body: `{"id":42,"forked_from_project":{"id":7}}`},
		list("opened", "source_branch=work"):                                     {Body: codehosttest.JSON([]codehosttest.MergeRequest{fork, row(5, "locked")})},
		list("all", "source_branch=work"):                                        {Body: codehosttest.JSON([]codehosttest.MergeRequest{row(6, "merged"), row(5, "opened")})},
		list("all", "source_branch=over"):                                        {Body: codehosttest.JSON([]codehosttest.MergeRequest{fork, row(4, "merged"), row(3, "closed")})},
		list("all", "source_branch=many"):                                        {Body: codehosttest.JSON(closed)},
		list("opened", "source_branch=many"):                                     {Body: codehosttest.JSON([]codehosttest.MergeRequest{row(2, "opened")})},
		list("opened", "target_branch=work"):                                     {Body: codehosttest.JSON([]codehosttest.MergeRequest{fork})},
		list("opened", "source_branch=shut"):                                     {Status: 403, Body: `{}`},
		list("opened", "source_branch=busy"):                                     {Status: 500, Body: `{}`},
		"projects/7/merge_requests?state=opened&per_page=100&source_branch=work": {Body: `[{"iid":8,"source_project_id":42},{"iid":7,"source_project_id":44}]`},
		"projects/7/merge_requests?state=opened&per_page=100&source_branch=over": {Status: 403, Body: `{}`},
		"projects/7/merge_requests?state=opened&per_page=100&source_branch=many": {Body: `[]`},
		gitLabProject + "/merge_requests/5":                                      {Body: `{"iid":5,"sha":"newer"}`},
	}
	gate := gitLabClientFake(t, answers)
	for _, tc := range []struct {
		state, branch string
		into          bool
		want          string
	}{
		{Open, "work", false, "5 open"},
		{Any, "work", false, "8 open, 5 open"}, // the first is of the project above
		{Any, "over", false, "4 merged, 3 closed"},
		{Any, "many", false, "2 open"},
		{Open, "work", true, "9 open"},
	} {
		reqs, err := gate.Requests(t.Context(), tc.state, tc.branch, tc.into)
		if noErr(t, err); numbers(reqs) != tc.want {
			t.Errorf("%s of %s: %s, want %s", tc.state, tc.branch, numbers(reqs), tc.want)
		}
	}
	above, err := gate.Requests(t.Context(), Any, "work", false)
	noErr(t, err)
	if err := above[0].Merge(t.Context()); !errors.Is(err, ErrNoHost) {
		t.Errorf("a merge into the project above: %v", err)
	}
	if err := above[0].Update(t.Context(), "abc"); !errors.Is(err, ErrNoHost) {
		t.Errorf("an update of a request into the project above: %v", err)
	}
	// The list can have an older head than the request.
	req, err := gate.Request(t.Context(), "work", "main", false)
	if err != nil || req.Number != "5" || req.Head != "newer" || req.Ref != "merge request !5" {
		t.Errorf("request = %+v, %v", req, err)
	}
	if _, err := gate.Requests(t.Context(), Open, "shut", false); !errors.Is(err, ErrNoAccess) {
		t.Errorf("refused: %v", err)
	}
	var refused *Error
	if _, err := gate.Requests(t.Context(), Open, "busy", false); errors.Is(err, ErrNoAccess) || !errors.As(err, &refused) {
		t.Errorf("GitLab does not work: %v", err)
	}
	delete(answers, gitLabProject+"/merge_requests/5")
	if _, err := gate.Request(t.Context(), "work", "main", false); err == nil {
		t.Error("the head was not read, and nobody was told")
	}
	gate.c.Forget()
	answers[gitLabProject] = codehosttest.Answer{Body: `{"web_url":"https://gitlab.example.com/group/sub/repo"}`}
	if _, err := gate.Requests(t.Context(), Any, "work", false); err == nil {
		t.Error("a project without an ID can be a fork")
	}
	gate.c.Forget()
	gate.c.getenv = func(string) string { return "" }
	if _, err := gate.Requests(t.Context(), Open, "work", false); !errors.Is(err, ErrNoAccess) {
		t.Errorf("without a sign-in: %v", err)
	}
	if _, _, err := gate.Review(t.Context(), "work", "main", ""); !errors.Is(err, ErrNoCredentials) {
		t.Errorf("a review without a sign-in: %v", err)
	}
	if _, err := gate.State(t.Context(), "5"); !errors.Is(err, ErrNoCredentials) {
		t.Errorf("a state without a sign-in: %v", err)
	}
}

// gh and glab merge and update the request as it was read. One that uam did not read
// changes nothing; TestRequestsOnGitLab has one for another project.
func TestMergeAndUpdate(t *testing.T) {
	t.Parallel()
	var calls []string
	run := func(_ context.Context, args ...string) (string, error) {
		calls = append(calls, strings.Join(args, " "))
		return "", nil
	}
	for _, req := range []*Request{
		{Number: "12", Head: "abc", repo: Repo{Host: gitHub, Path: "o/r"}, run: run},
		{Number: "5", Head: "abc", repo: Repo{Host: "git.example", Path: "o/r", signIn: "git.example:8443"}, run: run},
	} {
		noErr(t, req.Merge(t.Context()))
		noErr(t, req.Update(t.Context(), "def"))
	}
	if want := []string{
		"pr merge 12 --repo o/r --squash --match-head-commit abc",
		"api --method PUT repos/o/r/pulls/12/update-branch -f expected_head_sha=def",
		"mr merge 5 --repo https://git.example:8443/o/r --squash --sha abc --auto-merge --yes",
		"mr rebase 5 --repo https://git.example:8443/o/r",
	}; !slices.Equal(calls, want) {
		t.Errorf("ran %q", calls)
	}
	var none Request
	if none.Merge(t.Context()) == nil || none.Update(t.Context(), "def") == nil || none.Green(t.Context()) {
		t.Error("a request that was not read was changed")
	}
}

// One page has the open requests of a project. Whether that is all of them says its
// number of rows, also when GitLab gives them no date.
func TestOpenRequests(t *testing.T) {
	t.Parallel()
	day := time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)
	const own = gitLabProject + "/merge_requests?state=opened&per_page=100&source_branch="
	for _, full := range []bool{false, true} {
		rows := make([]codehosttest.MergeRequest, codehosttest.PageSize-1)
		for i := range rows {
			rows[i] = openRow(int64(100+i), "main")
			rows[i].SourceBranch, rows[i].UpdatedAt = "other", day
		}
		rows[0].SourceBranch, rows[0].Source = "work", 43 // a fork's
		rows[1].SourceBranch, rows[1].UpdatedAt = "work", day.Add(time.Hour)
		if full {
			rows = append(rows, openRow(1, "main"))
			rows[len(rows)-1].SourceBranch = "last"
		}
		gate := gitLabClientFake(t, map[string]codehosttest.Answer{
			gitLabProject + "/merge_requests?changed": {Body: codehosttest.JSON(rows)},
			own + "absent": {Body: codehosttest.JSON([]codehosttest.MergeRequest{openRow(77, "main")})},
			own + "none":   {Body: `[]`},
		})
		open, err := gate.OpenRequests(ByItself(t.Context()), time.Minute)
		noErr(t, err)
		if open.All == full || !open.Oldest.IsZero() {
			t.Errorf("full %v: all %v, oldest %v", full, open.All, open.Oldest)
		}
		if iid, at := open.Of("work"); iid != 101 || !at.Equal(day.Add(time.Hour)) {
			t.Errorf("of work: %d, %v", iid, at)
		}
		if iid, _ := open.Of("absent"); iid != 0 {
			t.Errorf("of absent: %d", iid)
		}
		for branch, want := range map[string]int64{"absent": 77, "none": 0} {
			if iid, err := open.Alone(t.Context(), branch); err != nil || iid != want {
				t.Errorf("%s alone: %d, %v", branch, iid, err)
			}
		}
		if _, err := open.Alone(t.Context(), "refused"); err == nil {
			t.Error("a refusal has no error")
		}
		// One answer is for all who ask in this time.
		if _, err := gate.OpenRequests(ByItself(t.Context()), time.Minute); err != nil || strings.Count(gitLabCalls(gate), "order_by=updated_at") != 1 {
			t.Errorf("asked again: %v\n%s", err, gitLabCalls(gate))
		}
	}
}

func TestChangedRequests(t *testing.T) {
	t.Parallel()
	day := time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC)
	fork := openRow(2, "main")
	fork.Source, fork.SourceBranch, fork.UpdatedAt = 43, "fork", day
	newer, older := openRow(3, "main"), openRow(1, "main")
	newer.UpdatedAt, older.UpdatedAt = day, day.Add(-time.Hour)
	const changes = gitLabProject + "/merge_requests?changed"
	answers := map[string]codehosttest.Answer{changes: {Body: codehosttest.JSON([]codehosttest.MergeRequest{newer, fork, older})}}
	gate := gitLabClientFake(t, answers)
	changed, from, err := gate.ChangedRequests(t.Context(), day.Add(-2*time.Hour))
	if err != nil || !from.IsZero() || len(changed) != 1 || !changed["work"].Equal(day) {
		t.Errorf("changed %v from %v, %v", changed, from, err)
	}
	if want := "updated_after=2026-03-02T06%3A59%3A00Z&page=1"; !strings.Contains(gitLabCalls(gate), want) {
		t.Errorf("asked %s, want %s", gitLabCalls(gate), want)
	}
	rows := slices.Repeat([]codehosttest.MergeRequest{newer}, codehosttest.PageSize)
	rows[len(rows)-1] = older
	answers[changes] = codehosttest.Answer{Body: codehosttest.JSON(rows)}
	if _, from, err = gate.ChangedRequests(t.Context(), day); err != nil || !from.Equal(older.UpdatedAt) || strings.Count(gitLabCalls(gate), "&page=") != 1+changedPages {
		t.Errorf("too many: from %v, %v", from, err)
	}
	answers[changes] = codehosttest.Answer{Status: 403, Body: `{}`}
	if changed, _, err := gate.ChangedRequests(t.Context(), day); err == nil || changed != nil {
		t.Errorf("refused: %v, %v", changed, err)
	}
}
