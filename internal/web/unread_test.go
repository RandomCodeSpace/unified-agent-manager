package web

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// openPage is a browser tab whose stream has Thread id open.
func openPage(t *testing.T, m *Manager, page, id string) *Subscriber {
	t.Helper()
	sub, _, err := m.Subscribe(id)
	noErr(t, err)
	t.Cleanup(func() { m.Unsubscribe(sub) })
	m.notePage(sub, page)
	return sub
}

// oneTurn runs one turn of conv to end.
func oneTurn(conv *agenttest.Conversation, end agentapi.TurnState) {
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(end, "")
}

// The read state is the service's: a turn that ends with no visible page on
// its Thread is unread in every browser until one shows it, and a page in
// the background shows nothing.
func TestAThreadIsUnreadUntilAVisiblePageShowsIt(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	phone := openPage(t, m, "phone", "")
	desktop := openPage(t, m, "desktop", sum.ID) // open, in a background tab
	conv.EmitTurn(agentapi.TurnWorking, "")
	if got := nextSession(t, phone); got.State != StateWorking || got.Unread {
		t.Fatalf("a running turn = %s, unread %v", got.State, got.Unread)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if got := nextSession(t, phone); got.State != StateCompleted || !got.Unread {
		t.Fatalf("the frame that ends the turn = %s, unread %v", got.State, got.Unread)
	}
	// The page in the background opens its stream again: still unread.
	m.Unsubscribe(desktop)
	openPage(t, m, "desktop", sum.ID)
	noErr(t, m.View(context.Background(), sum.ID))
	ended := mustSummary(t, m, sum.ID)
	if !ended.Unread {
		t.Fatal("a background page marked the Thread as read")
	}
	noErr(t, m.flush())
	if rec, _ := loadRecord(t, st, "fake", sum.ID); !rec.Web.UnseenEnd {
		t.Fatalf("stored unread Thread = %+v", rec.Web)
	}

	m.SetViewing("desktop", sum.ID)
	if got := nextSession(t, phone); got.Unread || !got.UpdatedAt.Equal(ended.UpdatedAt) {
		t.Fatalf("the phone's frame once the desktop shows it: unread %v, updated %v, want %v", got.Unread, got.UpdatedAt, ended.UpdatedAt)
	}
	noErr(t, m.flush())
	if rec, _ := loadRecord(t, st, "fake", sum.ID); rec.Web.UnseenEnd {
		t.Fatal("the read Thread is stored as unread")
	}
	oneTurn(conv, agentapi.TurnCompleted) // on screen
	if mustSummary(t, m, sum.ID).Unread {
		t.Fatal("a turn that ended on screen is unread")
	}
	m.SetViewing("desktop", "")
	oneTurn(conv, agentapi.TurnCompleted)
	if !mustSummary(t, m, sum.ID).Unread {
		t.Fatal("a turn that ended after the page was hidden is read")
	}
}

// Every end the owner did not cause is unread, once the turn's subagents
// ended too. Their Stop, their Deny and a conversation opened again are not.
func TestWhichEndsAreUnread(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		end  func(*testing.T, *Manager, string, *agenttest.Conversation)
		want bool
	}{
		"finished": {func(_ *testing.T, _ *Manager, _ string, conv *agenttest.Conversation) {
			oneTurn(conv, agentapi.TurnCompleted)
		}, true},
		"failed": {func(_ *testing.T, _ *Manager, _ string, conv *agenttest.Conversation) {
			oneTurn(conv, agentapi.TurnFailed)
		}, true},
		"stopped at a time limit": {func(t *testing.T, m *Manager, id string, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnWorking, "")
			_, err := m.cancelBecause(id, stopTimeLimit, "the time limit passed")
			noErr(t, err)
			conv.EmitTurn(agentapi.TurnCancelled, "")
		}, true},
		"stopped by the owner": {func(t *testing.T, m *Manager, id string, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnWorking, "")
			_, err := m.Cancel(id)
			noErr(t, err)
			conv.EmitTurn(agentapi.TurnCancelled, "")
		}, false},
		"denied by the owner": {func(t *testing.T, m *Manager, id string, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitInteraction(permissionRequest("p1"))
			_, err := m.Answer(id, "p1", agentapi.Answer{Decision: "deny"})
			noErr(t, err)
			conv.EmitTurn(agentapi.TurnCompleted, "")
		}, false},
		"subagents still run": {func(_ *testing.T, _ *Manager, _ string, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitSubagent(agentapi.Subagent{ID: "a1", Name: "survey", Status: agentapi.SubagentRunning})
			conv.EmitTurn(agentapi.TurnCompleted, "")
		}, false},
		"its subagents ended": {func(_ *testing.T, _ *Manager, _ string, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitSubagent(agentapi.Subagent{ID: "a1", Name: "survey", Status: agentapi.SubagentRunning})
			conv.EmitTurn(agentapi.TurnCompleted, "")
			conv.EmitSubagent(agentapi.Subagent{ID: "a1", Name: "survey", Status: agentapi.SubagentCompleted})
		}, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			tc.end(t, m, sum.ID, conv)
			if got := mustSummary(t, m, sum.ID); got.Unread != tc.want {
				t.Fatalf("unread = %v, want %v (%s %s)", got.Unread, tc.want, got.State, got.StopReason)
			}
		})
	}
}

// The state outlives a restart, and a Thread that finished before uam kept
// it counts as read: an update shows no old Thread as unread. A page that
// opens a finished Thread's conversation again ends no turn.
func TestUnreadAcrossARestart(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	kept, keptConv := createSession(t, m, prov)
	oneTurn(keptConv, agentapi.TurnCompleted)
	old, oldConv := createSession(t, m, prov)
	oneTurn(oldConv, agentapi.TurnCompleted)
	noErr(t, m.Shutdown(context.Background()))
	// An older uam wrote no mark for a finished turn.
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.Sessions[store.Key("fake", old.ID)].Web.UnseenEnd = false
		return nil
	}))
	m2 := startManager(t, st, prov)
	noErr(t, m2.View(context.Background(), old.ID))
	waitUntil(t, "the conversation to open", func() bool { return mustSummary(t, m2, old.ID).Open })
	if !mustSummary(t, m2, kept.ID).Unread || mustSummary(t, m2, old.ID).Unread {
		t.Fatalf("after a restart: kept unread %v, old unread %v", mustSummary(t, m2, kept.ID).Unread, mustSummary(t, m2, old.ID).Unread)
	}
}

// Mark all as read names its Threads, so one that finished meanwhile stays
// unread; an unknown one is skipped.
func TestReadRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	one, conv := createSession(t, ts.m, ts.prov)
	oneTurn(conv, agentapi.TurnCompleted)
	two, conv := createSession(t, ts.m, ts.prov)
	oneTurn(conv, agentapi.TurnCompleted)
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/read", `{"tasks":"x"}`, auth)
	body, _ := json.Marshal(map[string][]string{"tasks": {one.ID, "gone"}})
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/read", string(body), auth)
	if mustSummary(t, ts.m, one.ID).Unread || !mustSummary(t, ts.m, two.ID).Unread {
		t.Fatalf("after marking one: one unread %v, two unread %v", mustSummary(t, ts.m, one.ID).Unread, mustSummary(t, ts.m, two.ID).Unread)
	}
}

// Only an unseen failure keeps a quiet Thread from settling by itself; one
// that finished unread settles as before, and a settled Thread is not unread.
func TestAnUnreadFinishedThreadStillSettlesItself(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	oneTurn(conv, agentapi.TurnCompleted)
	setNow(m, time.Now().Add(2*autoSettleAfter))
	m.autoSettle()
	if got := mustSummary(t, m, sum.ID); got.Stage != StageSettled || got.Unread {
		t.Fatalf("after a quiet week: stage %q, unread %v", got.Stage, got.Unread)
	}
}

// The Thread list carries the state of the branch's merge request as the
// last GitLab read found it: an open one first, then the newest.
func TestSummaryCarriesTheMergeRequest(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	page := openPage(t, m, "page", "")
	m.noteGitLabState(sum.ID, GitLabPipelineState{MergeRequests: []codehost.MergeRequest{
		{IID: 9, State: "closed"}, {IID: 4, State: "opened", Draft: true}, {IID: 7, State: "opened"}, {IID: 5, State: "opened"},
	}})
	if got := nextSession(t, page); got.MergeRequest != (MergeRequestState{IID: 7, State: "opened"}) || !got.UpdatedAt.Equal(sum.UpdatedAt) {
		t.Fatalf("merge request = %+v, updated %v, want %v", got.MergeRequest, got.UpdatedAt, sum.UpdatedAt)
	}
	// A failed read says nothing new.
	m.noteGitLabState(sum.ID, GitLabPipelineState{Error: "offline"})
	if got := mustSummary(t, m, sum.ID); got.MergeRequest.IID != 7 {
		t.Fatalf("after a failed read = %+v", got.MergeRequest)
	}
	m.noteGitLabState(sum.ID, GitLabPipelineState{})
	if got := mustSummary(t, m, sum.ID); got.MergeRequest != (MergeRequestState{}) {
		t.Fatalf("without a merge request = %+v", got.MergeRequest)
	}
}
