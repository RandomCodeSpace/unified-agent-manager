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

const eventsProject = "projects/group%2Fsub%2Frepo"

// eventsOf asks a GitLab with answers for the events of q.
func eventsOf(t *testing.T, answers map[string]codehosttest.Answer, q EventQuery) ([]Event, error) {
	t.Helper()
	q.Every = 5 * time.Minute
	c := gitLabClientFake(t, answers).c
	return c.Events(t.Context(), glabTestRepo(t, "https://gitlab.example.com/group/sub/repo.git"), q)
}

func gitHubEventsOf(t *testing.T, q EventQuery, gh func(args []string) (string, error)) ([]Event, error) {
	t.Helper()
	c := New(Options{Git: runGit, GH: func(_ context.Context, _ string, args ...string) (string, error) { return gh(args) }})
	return c.Events(t.Context(), glabTestRepo(t, "https://github.com/o/r.git"), q)
}

// GitLab merge requests and failed default-branch pipelines are read oldest first; a
// merge request from a fork is not an event.
func TestGitLabEvents(t *testing.T) {
	t.Parallel()
	answers := map[string]codehosttest.Answer{
		eventsProject + "/merge_requests?state=opened&order_by=created_at&sort=desc&per_page=50": {Body: `[{"iid":9,"title":"Fork","web_url":"https://gitlab.example.com/group/sub/repo/-/merge_requests/9","source_project_id":77,"target_project_id":42},{"iid":8,"title":"Second","web_url":"https://gitlab.example.com/group/sub/repo/-/merge_requests/8","source_project_id":42,"target_project_id":42},{"iid":7,"title":"First","web_url":"https://evil.example/x","source_project_id":42,"target_project_id":42}]`},
		eventsProject: {Body: `{"id":42,"path_with_namespace":"group/sub/repo","default_branch":"main"}`},
		eventsProject + "/pipelines?status=failed&order_by=id&sort=desc&ref=main&per_page=50": {Body: `[{"id":4182,"web_url":"https://gitlab.example.com/group/sub/repo/-/pipelines/4182"}]`},
	}
	mrs, err := eventsOf(t, answers, EventQuery{Kind: RequestOpened})
	noErr(t, err)
	if len(mrs) != 2 || mrs[0].Key != "mr:7" || mrs[0].Ref != "merge request !7" || mrs[0].Title != "First" || mrs[0].URL != "" || mrs[1].URL == "" || mrs[0].Allowed != nil {
		t.Fatalf("merge requests = %+v", mrs)
	}
	pipes, err := eventsOf(t, answers, EventQuery{Kind: PipelineFailed})
	noErr(t, err)
	if len(pipes) != 1 || pipes[0].Key != "pipeline:4182" || pipes[0].Ref != "pipeline #4182" || pipes[0].Title != "failed on main" {
		t.Fatalf("pipelines = %+v", pipes)
	}
}

// What the host refuses is an error, and not a project without events.
func TestEventsNotRead(t *testing.T) {
	t.Parallel()
	answers := map[string]codehosttest.Answer{eventsProject: {Body: `{"id":42,"path_with_namespace":"group/sub/repo","default_branch":"main"}`}}
	for _, q := range []EventQuery{{Kind: RequestOpened}, {Kind: PipelineFailed}, {Kind: IssueLabeled, Label: "bug"}} {
		if events, err := eventsOf(t, answers, q); err == nil {
			t.Errorf("%d: events = %+v without an error", q.Kind, events)
		}
		if events, err := gitHubEventsOf(t, q, func([]string) (string, error) { return "", errors.New("gh: HTTP 502") }); err == nil || !strings.Contains(err.Error(), "not read: gh: HTTP 502") {
			t.Errorf("%d on GitHub: events = %+v, %v", q.Kind, events, err)
		}
	}
	if _, err := eventsOf(t, nil, EventQuery{Kind: PipelineFailed}); err == nil || !strings.HasPrefix(err.Error(), "default branch not read: ") && !strings.Contains(err.Error(), "unavailable") {
		t.Errorf("without the project = %v", err)
	}
	c := New(Options{Git: runGit})
	if _, err := c.Events(t.Context(), glabTestRepo(t, "/srv/git/app.git"), EventQuery{}); err == nil || err.Error() != "origin is not a repository host" {
		t.Errorf("an origin on no host = %v", err)
	}
	if _, err := c.Events(t.Context(), t.TempDir(), EventQuery{}); err == nil || err.Error() == "origin is not a repository host" {
		t.Errorf("without git = %v", err)
	}
}

// A pull request from a fork, which anyone can open, is not an event.
func TestGitHubRequestsSkipForks(t *testing.T) {
	t.Parallel()
	var ran string
	got, err := gitHubEventsOf(t, EventQuery{Kind: RequestOpened}, func(args []string) (string, error) {
		ran = strings.Join(args, " ")
		return `[{"number":9,"title":"From a fork","url":"https://github.com/o/r/pull/9","isCrossRepository":true},{"number":8,"title":"Here","url":"https://github.com/o/r/pull/8","isCrossRepository":false}]`, nil
	})
	noErr(t, err)
	if len(got) != 1 || got[0].Key != "pr:8" || got[0].Ref != "pull request #8" || ran != "pr list --state open --limit 50 --json number,title,url,isCrossRepository --repo o/r" {
		t.Fatalf("events = %+v, gh ran %q", got, ran)
	}
}

// Only failed runs a push, a schedule or a manual start began are events: a
// fork's pull request from its own default branch matches --branch too.
func TestGitHubPipelinesSkipPullRequestRuns(t *testing.T) {
	t.Parallel()
	got, err := gitHubEventsOf(t, EventQuery{Kind: PipelineFailed}, func(args []string) (string, error) {
		if args[0] == "repo" {
			return `{"defaultBranchRef":{"name":"main"}}`, nil
		}
		return `[{"databaseId":3,"attempt":1,"displayTitle":"fork","workflowName":"CI","url":"https://github.com/o/r/actions/runs/3","event":"pull_request"},` +
			`{"databaseId":2,"attempt":1,"displayTitle":"comment","workflowName":"Bot","url":"https://github.com/o/r/actions/runs/2","event":"issue_comment"},` +
			`{"databaseId":1,"attempt":2,"displayTitle":"merge","workflowName":"CI","url":"https://github.com/o/r/actions/runs/1","event":"push"}]`, nil
	})
	noErr(t, err)
	if len(got) != 1 || got[0].Key != "run:1.2" || got[0].Ref != "pipeline #1" {
		t.Fatalf("events = %+v", got)
	}
}

// On GitLab a label counts when a Reporter or more added it last; a Guest's
// or a non-member's does not.
func TestGitLabLabelNeedsReporter(t *testing.T) {
	t.Parallel()
	const p = eventsProject
	r := codehosttest.Answers("main")
	r[p+"/issues?state=opened&order_by=created_at&sort=desc&labels=bug&per_page=50"] = codehosttest.Answer{Body: `[{"iid":3,"title":"c"},{"iid":2,"title":"b"},{"iid":1,"title":"a"}]`}
	for iid, user := range map[int]int{1: 11, 2: 12, 3: 13} {
		r[fmt.Sprintf("%s/issues/%d/resource_label_events?per_page=100&page=1", p, iid)] = codehosttest.Answer{Body: fmt.Sprintf(`[{"action":"add","label":{"name":"bug"},"user":{"id":%d}},{"action":"add","label":{"name":"other"},"user":{"id":99}}]`, user)}
	}
	r[p+"/members/all/11"] = codehosttest.Answer{Body: `{"access_level":20}`}
	r[p+"/members/all/12"] = codehosttest.Answer{Body: `{"access_level":10}`}
	events, err := eventsOf(t, r, EventQuery{Kind: IssueLabeled, Label: "bug"})
	noErr(t, err)
	var allowed []string
	for _, e := range events {
		ok, err := e.Allowed(t.Context())
		noErr(t, err)
		if ok {
			allowed = append(allowed, e.Key)
		}
	}
	if len(events) != 3 || !slices.Equal(allowed, []string{"issue:1"}) {
		t.Fatalf("events %d, allowed %v", len(events), allowed)
	}
}

// On GitHub a label counts when who applied it last has triage access or more.
func TestGitHubLabelNeedsTriage(t *testing.T) {
	t.Parallel()
	const labeled = `{"label":"other","login":"out"}` + "\n" + `{"label":"Bug","login":"NAME"}`
	for login, tc := range map[string]struct {
		events, role string
		roleErr      error
		allowed      bool
		failed       string
	}{
		"admin1":    {events: labeled, role: `{"role_name":"admin"}`, allowed: true},
		"tri":       {events: labeled, role: `{"role_name":"triage"}`, allowed: true},
		"reader":    {events: labeled, role: `{"role_name":"read"}`},
		"outsider":  {events: labeled, roleErr: errors.New("gh api: exit status 1: gh: Not Found (HTTP 404)")},
		"busy":      {events: labeled, roleErr: errors.New("gh api: HTTP 502"), failed: "gh api: HTTP 502"},
		"unread":    {events: labeled, role: "x", failed: "permission not read: "},
		"a[bot]":    {events: labeled},
		"nobody":    {events: ""},
		"no-events": {events: "{", failed: "issue events not read: "},
	} {
		events, err := gitHubEventsOf(t, EventQuery{Kind: IssueLabeled, Label: "bug"}, func(args []string) (string, error) {
			switch {
			case args[0] == "issue":
				return `[{"number":4,"title":"Broken","url":"https://github.com/o/r/issues/4"}]`, nil
			case args[1] == "--paginate":
				return strings.ReplaceAll(tc.events, "NAME", login), nil
			case args[1] == "repos/o/r/collaborators/"+login+"/permission":
				return tc.role, tc.roleErr
			}
			return "", fmt.Errorf("unexpected gh %q", args)
		})
		noErr(t, err)
		allowed, err := events[0].Allowed(t.Context())
		if allowed != tc.allowed || (err != nil) != (tc.failed != "") || err != nil && !strings.HasPrefix(err.Error(), tc.failed) {
			t.Errorf("%s = %v, %v", login, allowed, err)
		}
	}
	if role, err := (Repo{Host: gitHub, Path: "o/r"}).gitHubRole(t.Context(), "a/b"); role != "" || err != nil {
		t.Errorf("a login that is none = %q, %v", role, err)
	}
}
