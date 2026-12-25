package codehost

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// Each kind of item has its state and title from its own place, in r's project, another
// one or a group.
func TestItem(t *testing.T) {
	t.Parallel()
	r := issuesOf(t, map[string]codehosttest.Answer{
		"projects/group%2Fsub%2Frepo/merge_requests/12": {Body: `{"state":"opened","draft":true,"title":" Fix\u0007 the login "}`},
		warehouse57:                                {Body: codehosttest.Issue("shop/warehouse", 5, 57, "Packing", map[string]any{"state": "closed"})},
		"groups/group%2Fsub/epics/3":               {Body: `{"state":"opened","title":"Checkout"}`},
		"projects/group%2Fsub%2Frepo/pipelines/91": {Body: `{"status":"running","ref":"feat/login"}`},
		"projects/shop%2Fwarehouse/jobs/7":         {Body: `{"status":"failed","name":"unit","ref":"main"}`},
		"projects/group%2Fsub%2Frepo/jobs/8":       {Body: `{}`},
		"projects/group%2Fsub%2Frepo/jobs/9":       {Status: http.StatusBadGateway},
	})
	clock := newClock()
	r.c.now = clock.Now
	for _, tc := range []struct {
		kind, path string
		number     int64
		want       Item
	}{
		{"mr", "", 12, Item{State: "opened", Draft: true, Title: "Fix the login"}},
		{"mr", "Group/Sub/Repo", 12, Item{State: "opened", Draft: true, Title: "Fix the login"}},
		{"issue", "shop/warehouse", 57, Item{State: "closed", Title: "Packing"}},
		{"epic", "group/sub", 3, Item{State: "opened", Title: "Checkout"}},
		{"pipeline", "", 91, Item{State: "running", Title: "feat/login"}},
		{"job", "shop/warehouse", 7, Item{State: "failed", Title: "unit"}},
	} {
		if got, err := r.Item(t.Context(), tc.kind, tc.path, tc.number); err != nil || got != tc.want {
			t.Errorf("%s %s %d = %+v, %v; want %+v", tc.kind, tc.path, tc.number, got, err, tc.want)
		}
	}
	for _, tc := range []struct {
		what, kind, path string
		number           int64
		code             int
		want             string
	}{
		{"no kind", "branch", "", 1, http.StatusBadRequest, "This is not an item on GitLab."},
		{"no number", "mr", "", 0, http.StatusBadRequest, "This is not an item on GitLab."},
		{"a path that leads out", "mr", "../x", 1, http.StatusBadRequest, "This is not an item on GitLab."},
		{"an epic without a group", "epic", "", 3, http.StatusBadRequest, "This is not an item on GitLab."},
		{"not found", "issue", "shop/warehouse", 58, http.StatusConflict, "The GitLab resource is unavailable or the account cannot access it."},
		{"an answer without a state", "job", "", 8, http.StatusBadGateway, "GitLab gave an answer UAM cannot read."},
		{"a host in trouble", "job", "", 9, http.StatusBadGateway, "GitLab could not complete the request (status 502). Try again later."},
	} {
		_, err := r.Item(t.Context(), tc.kind, tc.path, tc.number)
		refusedWith(t, tc.what, err, tc.code, tc.want)
	}
	// Who points at it again soon gets the same answer.
	asked := func() int { return strings.Count(gitLabCalls(r), "pipelines/91\n") }
	before := asked()
	clock.Later(keepItem - time.Second)
	_, err := r.Item(t.Context(), "pipeline", "", 91)
	noErr(t, err)
	if asked() != before {
		t.Error("asked again too soon")
	}
	clock.Later(2 * time.Second)
	_, err = r.Item(t.Context(), "pipeline", "", 91)
	noErr(t, err)
	if asked() != before+1 {
		t.Error("an old answer counted")
	}
}
