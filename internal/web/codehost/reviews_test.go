package codehost

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// fakeGH is a gh for the repository o/r with the pull request 12 of branch main, whose
// merge state is CLEAN. graphql answers the reviews.
type fakeGH struct {
	graphql func(args []string) (string, error)
	calls   []string
}

func (g *fakeGH) repo() Repo {
	return Repo{Host: gitHub, Path: "o/r", c: New(Options{GH: func(_ context.Context, _ string, args ...string) (string, error) {
		g.calls = append(g.calls, strings.Join(args[:2], " "))
		switch {
		case args[1] == "graphql":
			return g.graphql(args)
		case args[0] == "pr" && args[1] == "list":
			return `[{"number":12,"url":"https://github.com/o/r/pull/12","headRefOid":"abc","baseRefName":"main","state":"OPEN"}]`, nil
		case args[0] == "pr" && args[1] == "view":
			return `{"mergeStateStatus":"CLEAN","headRefOid":"abc"}`, nil
		case strings.HasPrefix(args[1], "repos/o/r/collaborators/reader"):
			return `{"role_name":"read"}`, nil
		case strings.HasPrefix(args[1], "repos/o/r/collaborators/gone"):
			return "", errors.New("gh api: HTTP 404: Not Found")
		case strings.HasPrefix(args[1], "repos/o/r/collaborators/flaky"):
			return "", errors.New("gh api: HTTP 502: Bad Gateway")
		case strings.HasPrefix(args[1], "repos/o/r/collaborators/odd"):
			return "no", nil
		case strings.HasPrefix(args[1], "repos/o/r/collaborators/"):
			return `{"role_name":"write"}`, nil
		}
		return "", fmt.Errorf("unexpected gh %v", args)
	}})}
}

// reviewPage is an answer of GitHub with one page of threads and one of reviews.
func reviewPage(threads, reviews string) string {
	return fmt.Sprintf(`{"data":{"viewer":{"login":"me"},"repository":{"pullRequest":{"reviewThreads":%s,"latestReviews":%s}}}}`, threads, reviews)
}

const (
	lastPage  = `{"nodes":[],"pageInfo":{"hasNextPage":false}}`
	firstPage = `{"nodes":[],"pageInfo":{"hasNextPage":true,"endCursor":"next"}}`
)

func TestReviewGitHubLaterPages(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ name, initial, last string }{
		{"threads", reviewPage(firstPage, lastPage), reviewPage(`{"nodes":[{"isResolved":false}],"pageInfo":{"hasNextPage":false}}`, "null")},
		{"reviews", reviewPage(lastPage, firstPage), reviewPage("null", `{"nodes":[{"state":"CHANGES_REQUESTED","authorAssociation":"MEMBER","author":{"login":"ann"}}],"pageInfo":{"hasNextPage":false}}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			gh := &fakeGH{graphql: func(args []string) (string, error) {
				if slices.Contains(args, tc.name+"=next") {
					return tc.last, nil
				}
				return tc.initial, nil
			}}
			req, state, err := gh.repo().Review(t.Context(), "main", "", "")
			noErr(t, err)
			if req == nil || state != nil || req.Green(t.Context()) || slices.Contains(gh.calls, "pr view") {
				t.Fatalf("later review page did not block the merge: %+v, %q", req, gh.calls)
			}
		})
	}
	for _, bad := range []string{
		reviewPage(firstPage, lastPage),
		reviewPage("null", lastPage),
		reviewPage(`{"nodes":[]}`, lastPage),
		reviewPage(`{"nodes":[],"pageInfo":{"hasNextPage":true}}`, lastPage),
		reviewPage(lastPage, "null"),
		reviewPage(lastPage, `{"nodes":[{}],"pageInfo":{"hasNextPage":false}}`),
		strings.Replace(reviewPage(lastPage, lastPage), `{"data":`, `{"errors":[{"message":"partial result"}],"data":`, 1),
	} {
		gh := &fakeGH{graphql: func([]string) (string, error) { return bad, nil }}
		if _, err := gh.repo().gitHubReviewPages(t.Context(), "12"); err == nil {
			t.Error("accepted incomplete pages")
		}
	}
	// Even a clean head must wait if the second page fails or changes account.
	for _, changedViewer := range []bool{false, true} {
		gh := &fakeGH{graphql: func(args []string) (string, error) {
			if !slices.Contains(args, "threads=next") {
				return reviewPage(firstPage, lastPage), nil
			}
			if changedViewer {
				return strings.Replace(reviewPage(lastPage, "null"), `"me"`, `"other"`, 1), nil
			}
			return "", errors.New("review page unavailable")
		}}
		if req, _, err := gh.repo().Review(t.Context(), "main", "", ""); err == nil || req != nil || slices.Contains(gh.calls, "pr view") {
			t.Errorf("continued with incomplete review data, changed viewer=%t", changedViewer)
		}
	}
	// A list of pages that has no end.
	n := 0
	gh := &fakeGH{graphql: func([]string) (string, error) {
		n++
		return reviewPage(fmt.Sprintf(`{"nodes":[],"pageInfo":{"hasNextPage":true,"endCursor":"%d"}}`, n), lastPage), nil
	}}
	if _, _, err := gh.repo().Review(t.Context(), "main", "", ""); err == nil || n != maxReviewPages {
		t.Errorf("%d pages, %v", n, err)
	}
}

// Of a pull request count the comments of people who can write to the repository. When
// that is not known of one of them, nothing of it does.
func TestReviewOnGitHub(t *testing.T) {
	t.Parallel()
	comment := func(id, login, association string) string {
		return fmt.Sprintf(`{"id":%q,"body":"text %s","authorAssociation":%q,"author":{"login":%q}}`, id, id, association, login)
	}
	threads := func(logins ...string) string {
		comments := []string{comment("own", "me", "OWNER"), comment("none", "stranger", "NONE")}
		for i, login := range logins {
			comments = append(comments, comment(fmt.Sprintf("c%d", i), login, "MEMBER"))
		}
		return `{"nodes":[{"isResolved":true,"comments":{"nodes":[` + comment("done", "ann", "OWNER") + `]}},` +
			`{"isResolved":false,"path":"a.go","line":3,"comments":{"nodes":[` + strings.Join(comments, ",") + `]}}],"pageInfo":{"hasNextPage":false}}`
	}
	review := func(r Repo) (*Request, error) {
		req, _, err := r.Review(t.Context(), "main", "main", "")
		return req, err
	}
	asks := `{"nodes":[{"id":"r1","state":"CHANGES_REQUESTED","body":"Not yet.","authorAssociation":"MEMBER","author":{"login":"ann"}},` +
		`{"id":"r2","state":"CHANGES_REQUESTED","body":"No.","authorAssociation":"MEMBER","author":{"login":"reader"}},` +
		`{"id":"r3","state":"APPROVED","body":"Good.","authorAssociation":"MEMBER","author":{"login":"ann"}}],"pageInfo":{"hasNextPage":false}}`
	gh := &fakeGH{graphql: func([]string) (string, error) {
		return reviewPage(threads("ann", "reader", "gone", "a_bot", "ann"), asks), nil
	}}
	req, err := review(gh.repo())
	noErr(t, err)
	want := []Comment{
		{ID: "gh:c0", Author: "@ann", Path: "a.go", Line: 3, Body: "text c0"},
		{ID: "gh:c4", Author: "@ann", Path: "a.go", Line: 3, Body: "text c4"},
		{ID: "gh:r1", Author: "@ann", Body: "Not yet."},
	}
	if !slices.Equal(req.Comments, want) || req.Unresolved != 1 || !req.Changes || req.Number != "12" || req.URL != "https://github.com/o/r/pull/12" {
		t.Fatalf("review = %+v", req)
	}
	for _, login := range []string{"flaky", "odd"} {
		gh := &fakeGH{graphql: func([]string) (string, error) { return reviewPage(threads("ann", login, "ann"), lastPage), nil }}
		if req, err := review(gh.repo()); err == nil || req != nil {
			t.Errorf("%s: %+v, %v", login, req, err)
		}
	}
	gh = &fakeGH{graphql: func([]string) (string, error) { return reviewPage(lastPage, lastPage), nil }}
	req, err = review(gh.repo())
	if noErr(t, err); !req.Green(t.Context()) || gh.calls[len(gh.calls)-1] != "pr view" {
		t.Errorf("a clean request is not green: %q", gh.calls)
	}
	if req.Head = "older"; req.Green(t.Context()) {
		t.Error("another head is green")
	}
}

func TestReviewGitLabLaterPages(t *testing.T) {
	t.Parallel()
	const path = "discussions?per_page=100"
	full := codehosttest.Answer{Body: "[" + strings.Repeat(`{"notes":[]},`, 99) + `{"notes":[]}]`}
	gate := gitLabClientFake(t, map[string]codehosttest.Answer{path: full, path + "&page=2": {Body: `[{"notes":[{"resolvable":true}]}]`}})
	all, err := gate.gitLabDiscussions(t.Context(), path)
	noErr(t, err)
	if len(all) != 101 || !all[100].Notes[0].Resolvable {
		t.Fatal("missing later discussion")
	}
	gate = gitLabClientFake(t, map[string]codehosttest.Answer{path: full})
	if _, err := gate.gitLabDiscussions(t.Context(), path); err == nil {
		t.Fatal("accepted incomplete discussions")
	}
	for _, body := range []string{"null", `[{"notes":null}]`} {
		gate := gitLabClientFake(t, map[string]codehosttest.Answer{path: {Body: body}})
		if _, err := gate.gitLabDiscussions(t.Context(), path); err == nil {
			t.Errorf("accepted incomplete discussions: %s", body)
		}
	}
}

// gitLabProject is where the fixture has its requests.
const gitLabProject = "projects/group%2Fsub%2Frepo"

// openRow is the open request iid from branch work into base, of the project itself.
func openRow(iid int64, base string) codehosttest.MergeRequest {
	return codehosttest.MergeRequest{IID: iid, State: "opened", SHA: "abc", Source: 42, Target: 42, SourceBranch: "work", TargetBranch: base}
}

// The request that uam knows is asked for first. Only when it is over, or goes into
// another branch, is there another question.
func TestReviewOnGitLab(t *testing.T) {
	t.Parallel()
	const list = gitLabProject + "/merge_requests?state=opened&per_page=100&source_branch=work"
	answers := func(known codehosttest.MergeRequest) map[string]codehosttest.Answer {
		green := openRow(6, "main")
		green.Status, green.Notes = "mergeable", 2
		green.Pipeline = &codehosttest.Pipeline{ID: 9, Status: "success", SHA: "abc"}
		return map[string]codehosttest.Answer{
			gitLabProject:                       {Body: `{"id":42}`},
			"user":                              {Body: `{"username":"me"}`},
			gitLabProject + "/merge_requests/5": {Body: codehosttest.JSON(known)},
			gitLabProject + "/merge_requests/6": {Body: codehosttest.JSON(green)},
			list:                                {Body: codehosttest.JSON([]codehosttest.MergeRequest{openRow(7, "next"), openRow(6, "main")})},
			gitLabProject + "/members/all/7":    {Body: `{"access_level":30}`},
			gitLabProject + "/members/all/8":    {Body: `{"access_level":20}`},
			gitLabProject + "/merge_requests/6/discussions?per_page=100": {Body: `[{"notes":[{"id":1,"body":"Done.","resolvable":true,"resolved":true,"author":{"id":7,"username":"bob"}}]},` +
				`{"notes":[{"id":2,"body":"Use it.","resolvable":true,"author":{"id":7,"username":"bob"},"position":{"new_path":"a.go","new_line":3}},{"id":3,"body":"Mine.","author":{"id":1,"username":"me"}},` +
				`{"id":4,"body":"Reporter.","author":{"id":8,"username":"rita"}},{"id":5,"body":"Gone.","author":{"id":9,"username":"eve"}},{"id":6,"system":true,"author":{"id":7,"username":"bob"}},{"id":7,"body":"Soon.","author":{"id":7,"username":"bob"}}]}]`},
		}
	}
	merged, aside := openRow(5, "main"), openRow(5, "next")
	merged.State = "merged"
	for name, tc := range map[string]struct {
		known  codehosttest.MergeRequest
		number string
		want   string
	}{
		"known":         {openRow(5, "main"), "5", "5"},
		"merged":        {merged, "5", "6"},
		"goes aside":    {aside, "5", "6"},
		"none is known": {merged, "", "6"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			gate := gitLabClientFake(t, answers(tc.known))
			req, state, err := gate.Review(t.Context(), "work", "main", tc.number)
			noErr(t, err)
			if req == nil || req.Number != tc.want || state == nil || state.State != Open || state.Head != "abc" {
				t.Fatalf("review = %+v, %+v", req, state)
			}
			asked := gitLabCalls(gate)
			if strings.Contains(asked, list) != (tc.want == "6") || strings.Contains(asked, "merge_requests/5\n") != (tc.number != "") {
				t.Fatalf("asked:\n%s", asked)
			}
			if tc.want == "5" {
				if req.Green(t.Context()) || strings.Contains(asked, "discussions") {
					t.Fatalf("a request without a pipeline and comments: %+v\n%s", req, asked)
				}
				return
			}
			want := []Comment{{ID: "gl:2", Author: "@bob", Path: "a.go", Line: 3, Body: "Use it."}, {ID: "gl:7", Author: "@bob", Body: "Soon."}}
			if !slices.Equal(req.Comments, want) || req.Unresolved != 1 || !req.Green(t.Context()) || state.Notes != 2 {
				t.Fatalf("review = %+v", req)
			}
		})
	}
	// What cannot be read is no review.
	for name, missing := range map[string]string{
		"the project": gitLabProject, "the account": "user", "the known one": gitLabProject + "/merge_requests/5", "the list": list,
		"the comments": gitLabProject + "/merge_requests/6/discussions?per_page=100",
	} {
		said := answers(merged)
		said[missing] = codehosttest.Answer{Status: 403, Body: `{}`}
		if req, state, err := gitLabClientFake(t, said).Review(t.Context(), "work", "main", "5"); err == nil || req != nil || state != nil {
			t.Errorf("without %s: %+v, %+v, %v", name, req, state, err)
		}
	}
	// A member who cannot be read is not nobody.
	said := answers(merged)
	said[gitLabProject+"/members/all/7"] = codehosttest.Answer{Status: 403, Body: `{}`}
	if req, _, err := gitLabClientFake(t, said).ReviewAt(t.Context(), "6"); err == nil || req != nil {
		t.Errorf("without the member: %+v, %v", req, err)
	}
	// Merged after GitLab made the list: there is none.
	said = answers(merged)
	said[list] = codehosttest.Answer{Body: codehosttest.JSON([]codehosttest.MergeRequest{openRow(5, "main")})}
	if req, state, err := gitLabClientFake(t, said).Review(t.Context(), "work", "main", ""); req != nil || state != nil || err != nil {
		t.Errorf("a merged request = %+v, %+v, %v", req, state, err)
	}
	said[list] = codehosttest.Answer{Body: `[]`}
	if req, state, err := gitLabClientFake(t, said).Review(t.Context(), "work", "main", ""); req != nil || state != nil || err != nil {
		t.Errorf("no request = %+v, %+v, %v", req, state, err)
	}
}
