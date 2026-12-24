package codehost

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

func TestStateOnGitHub(t *testing.T) {
	t.Parallel()
	says := func(body string) Repo {
		return Repo{Host: gitHub, Path: "o/r", c: New(Options{GH: func(_ context.Context, _ string, args ...string) (string, error) {
			if !strings.HasPrefix(strings.Join(args, " "), "pr view 12 --repo o/r --json ") {
				return "", fmt.Errorf("unexpected gh %v", args)
			}
			return body, nil
		}})}
	}
	for body, want := range map[string]State{
		`{"state":"OPEN","mergeStateStatus":"BLOCKED","reviewDecision":"CHANGES_REQUESTED","statusCheckRollup":[{"context":"ci/x","state":"SUCCESS",AT},{"name":"lint","status":"COMPLETED","conclusion":"SKIPPED",AT}]}`: {State: "open", Hold: HoldDiscussions, Checks: ChecksPassed},
		`{"state":"OPEN","mergeStateStatus":"UNSTABLE","statusCheckRollup":[{"context":"ci/x","state":"ERROR",AT},{"name":"lint","status":"COMPLETED","conclusion":"TIMED_OUT",AT}]}`:                                     {State: "open", Hold: HoldChecking, Checks: ChecksFailed, Failed: []string{"ci/x", "lint"}},
		`{"state":"OPEN","mergeStateStatus":"HAS_HOOKS","statusCheckRollup":[{"context":"ci/x","state":"PENDING",AT},{"name":"lint","status":"COMPLETED","conclusion":"FAILURE",AT}]}`:                                    {State: "open", Checks: ChecksRunning, Failed: []string{"lint"}},
		`{"state":"OPEN","mergeStateStatus":"DIRTY","isDraft":true}`:                       {State: Open, Hold: HoldConflict},
		`{"state":"OPEN","mergeStateStatus":"BEHIND","reviewDecision":"REVIEW_REQUIRED"}`:  {State: Open, Hold: HoldBehind},
		`{"state":"OPEN","mergeStateStatus":"BLOCKED","isDraft":true}`:                     {State: Open, Hold: HoldDraft},
		`{"state":"OPEN","mergeStateStatus":"BLOCKED","reviewDecision":"REVIEW_REQUIRED"}`: {State: Open, Hold: HoldApproval},
		`{"state":"OPEN","mergeStateStatus":"BLOCKED"}`:                                    {State: Open, Hold: HoldPolicy},
		`{"state":"MERGED","mergeStateStatus":"UNKNOWN"}`:                                  {State: "merged", Hold: HoldChecking},
		// A run that is queued again has no start time yet: the pass before it
		// does not count. Neither does a commit status without one.
		`{"state":"OPEN","mergeStateStatus":"CLEAN","statusCheckRollup":[{"name":"unit","status":"COMPLETED","conclusion":"SUCCESS",AT},{"name":"unit","status":"QUEUED","startedAt":"0001-01-01T00:00:00Z"}]}`: {State: "open", Checks: ChecksRunning},
		`{"state":"OPEN","mergeStateStatus":"CLEAN","statusCheckRollup":[{"name":"unit","status":"IN_PROGRESS",AT}]}`:                                                                                           {State: "open", Checks: ChecksRunning},
		`{"state":"OPEN","mergeStateStatus":"CLEAN","statusCheckRollup":[{"context":"ci/x","state":"SUCCESS"}]}`:                                                                                                {State: "open", Checks: ChecksRunning},
	} {
		body = strings.ReplaceAll(body, "AT}", `"startedAt":"2026-01-01T00:00:00Z"}`)
		got, err := says(body).State(t.Context(), "12")
		noErr(t, err)
		if got.State != want.State || got.Hold != want.Hold || got.Checks != want.Checks || !slices.Equal(got.Failed, want.Failed) {
			t.Errorf("%s = %+v, want %+v", body, got, want)
		}
	}
	if _, err := says("no").State(t.Context(), "12"); err == nil {
		t.Error("an answer that is not JSON was read")
	}
	if _, err := says("").State(t.Context(), "13"); err == nil {
		t.Error("gh failed, and nobody was told")
	}
}

func TestStateOnGitLab(t *testing.T) {
	t.Parallel()
	for body, want := range map[string]State{
		// Another commit's pipeline says nothing. That of a merged result counts
		// when it is made of the head: b is, c is of an older one, d is gone.
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"b"}}`:                                     {State: "open", Late: true},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"b","ref":"refs/merge-requests/5/merge"}}`: {State: "open", Checks: ChecksPassed},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"c","ref":"refs/merge-requests/5/merge"}}`: {State: "open", Late: true},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"failed","sha":"c","ref":"refs/merge-requests/5/merge"}}`:  {State: "open", Late: true},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"d","ref":"refs/merge-requests/5/merge"}}`: {State: "open", Late: true},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"failed","sha":"b","ref":"refs/merge-requests/5/merge"}}`:  {State: "open", Checks: ChecksFailed, Failed: []string{"pipeline #9 failed"}},
		`{"state":"opened","detailed_merge_status":"need_rebase"}`:                                                                    {State: Open, Hold: HoldBehind},
		`{"state":"opened","detailed_merge_status":"draft_status"}`:                                                                   {State: Open, Hold: HoldDraft},
		`{"state":"locked","detailed_merge_status":"mergeable"}`:                                                                      {State: "open"},
		`{"state":"opened","detailed_merge_status":"requested_changes","head_pipeline":{"id":9,"status":"manual"}}`:                   {State: "open", Hold: HoldDiscussions, Checks: ChecksFailed, Failed: []string{"pipeline #9 waits for a manual job"}},
		`{"state":"opened","detailed_merge_status":"conflict","merge_status":"cannot_be_merged","has_conflicts":true}`:                {State: "open", Hold: HoldConflict},
		`{"state":"opened","detailed_merge_status":"conflict","merge_status":"cannot_be_merged_recheck","has_conflicts":false}`:       {State: "open", Hold: HoldChecking},
		`{"state":"opened","detailed_merge_status":"conflict","merge_status":"cannot_be_merged_recheck","has_conflicts":true}`:        {State: "open", Hold: HoldChecking},
		`{"state":"opened","detailed_merge_status":"checking","merge_status":"checking","has_conflicts":true}`:                        {State: "open", Hold: HoldChecking},
		`{"state":"opened","detailed_merge_status":"ci_still_running","head_pipeline":{"id":9,"status":"pending"}}`:                   {State: "open", Hold: HoldChecking, Checks: ChecksRunning},
		`{"state":"opened","detailed_merge_status":"not_approved","has_conflicts":true,"head_pipeline":{"id":9,"status":"canceled"}}`: {State: "open", Hold: HoldConflict, Checks: ChecksFailed, Failed: []string{"pipeline #9 canceled"}},
		`{"state":"opened","detailed_merge_status":"security_policy_violations","head_pipeline":{"id":9,"status":"success"}}`:         {State: "open", Hold: HoldPolicy, Checks: ChecksPassed},
	} {
		gate := gitLabClientFake(t, map[string]codehosttest.Answer{
			gitLabProject: {Body: `{"id":42}`},
			"projects/group%2Fsub%2Frepo/merge_requests/5":     {Body: body},
			"projects/group%2Fsub%2Frepo/repository/commits/b": {Body: `{"parent_ids":["main","a"]}`},
			"projects/group%2Fsub%2Frepo/repository/commits/c": {Body: `{"parent_ids":["main","older"]}`},
		})
		got, err := gate.State(t.Context(), "5")
		noErr(t, err)
		if got.State != want.State || got.Hold != want.Hold || got.Late != want.Late || got.Checks != want.Checks || !slices.Equal(got.Failed, want.Failed) || got.Pipeline.ID != 0 && !got.OfResult && got.Pipeline.SHA != got.Head {
			t.Errorf("%s = %+v, want %+v", body, got, want)
		}
	}
	if _, err := gitLabClientFake(t, map[string]codehosttest.Answer{gitLabProject: {Body: `{"id":42}`}}).State(t.Context(), "5"); err == nil {
		t.Error("a missing request was read")
	}
	// Not known is not "of another head", which would end the Ship.
	if _, err := gitLabClientFake(t, map[string]codehosttest.Answer{
		gitLabProject: {Body: `{"id":42}`},
		"projects/group%2Fsub%2Frepo/merge_requests/5":     {Body: `{"state":"opened","sha":"a","head_pipeline":{"id":9,"status":"running","sha":"b","ref":"refs/merge-requests/5/merge"}}`},
		"projects/group%2Fsub%2Frepo/repository/commits/b": {Status: http.StatusForbidden, Body: `{}`},
	}).State(t.Context(), "5"); err == nil {
		t.Error("the merged result was not read, and nobody was told")
	}
}

// While GitLab itself changes something, each state of that has another mark. A pipeline
// of the head is not that: the Thread follows it.
func TestStateThatSettles(t *testing.T) {
	t.Parallel()
	marks := map[string]bool{}
	for body, settles := range map[string]bool{
		`{"detailed_merge_status":"checking"}`:                                                                   true,
		`{"detailed_merge_status":"approvals_syncing"}`:                                                          true,
		`{"detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"running","sha":"b"}}`:  true,
		`{"detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":10,"status":"running","sha":"b"}}`: true,
		`{"detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"b"}}`:  false,
		`{"detailed_merge_status":"checking","sha":"a","head_pipeline":{"id":9,"status":"running","sha":"a"}}`:   false,
		`{"detailed_merge_status":"mergeable"}`:                                                                  false,
	} {
		gate := gitLabClientFake(t, map[string]codehosttest.Answer{gitLabProject: {Body: `{"id":42}`}, gitLabProject + "/merge_requests/5": {Body: body}})
		got, err := gate.State(t.Context(), "5")
		noErr(t, err)
		if got.Settles != settles || marks[got.Mark] {
			t.Errorf("%s settles = %v, mark %q", body, got.Settles, got.Mark)
		}
		marks[got.Mark] = true
	}
}

// Only GitLab is asked who wants changes, and one that is too old for the question has no
// such review.
func TestAsksChanges(t *testing.T) {
	t.Parallel()
	const reviewers = gitLabProject + "/merge_requests/5/reviewers?per_page=100"
	for name, tc := range map[string]struct {
		answer codehosttest.Answer
		asks   bool
		fails  bool
	}{
		"one asks":  {codehosttest.Answer{Body: `[{"state":"reviewed"},{"state":"requested_changes"}]`}, true, false},
		"none asks": {codehosttest.Answer{Body: `[{"state":"reviewed"}]`}, false, false},
		"too old":   {codehosttest.Answer{Status: http.StatusNotFound, Body: `{}`}, false, false},
		"refused":   {codehosttest.Answer{Status: http.StatusForbidden, Body: `{}`}, false, true},
	} {
		gate := gitLabClientFake(t, map[string]codehosttest.Answer{gitLabProject: {Body: `{"id":42}`}, reviewers: tc.answer})
		if asks, err := gate.AsksChanges(t.Context(), "5"); asks != tc.asks || (err != nil) != tc.fails {
			t.Errorf("%s: %v, %v", name, asks, err)
		}
	}
	if _, err := gitLabClientFake(t, nil).AsksChanges(t.Context(), "5"); err == nil {
		t.Error("a project that is not there has reviewers")
	}
	gh := &fakeGH{}
	if asks, err := gh.repo().AsksChanges(t.Context(), "12"); asks || err != nil || len(gh.calls) != 0 {
		t.Errorf("on GitHub: %v, %v, %q", asks, err, gh.calls)
	}
}
