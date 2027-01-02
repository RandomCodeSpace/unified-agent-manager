package web

import (
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func subagentLabelOf(m *Manager, id, agentID string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	return s.compactSubagent(*s.subagents.index[agentID]).Label
}

// What the agent says its subagent does names it. Copilot asks for three to
// five words there; anything longer, such as what a kind of agent is for,
// names nothing and the subagent's own name stays.
func TestSubagentLabelFromItsDescription(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"Review inventory bug":             "Review inventory bug",
		"find flaky queue tests":           "Find flaky queue tests",
		"  Audit   auth flow. ":            "Audit auth flow",
		"Review internal/web":              "Review internal/web",
		"Map web/e2e fixtures":             "Map web/e2e fixtures",
		"Check API error handling paths":   "Check API error handling paths",
		"uam_send callers":                 "uam_send callers",
		".env reads":                       ".env reads",
		"Überprüfung der Suche":            "Überprüfung der Suche",
		"überprüfe die Suche":              "Überprüfe die Suche",
		"проверь поиск":                    "Проверь поиск",
		"Security review: login and token": "Security review: login and token",
		"Fast agent specialized for exploring codebases and answering questions about them": "",
		"Extraordinarily longwinded characterizations everywhere imaginable":                "",
		"First line\nsecond line": "First line",
		"":                        "",
		" \n ":                    "",
		"...":                     "",
	} {
		if got := subagentLabel(in); got != want {
			t.Errorf("subagentLabel(%q) = %q, want %q", in, got, want)
		}
	}
}

// A new subagent is named at once, with no model call; a name saved by an
// earlier uam stays.
func TestSubagentIsNamedWithoutAModelCall(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	st := openTestStore(t)
	m, project := assistManager(t, st, prov)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "t"})
	noErr(t, err)
	m.mu.Lock()
	m.sessions[sum.ID].subagents.labels = loadSubagentLabels(map[string]string{"old": "Inventory bug review", "bad": "not\nvalid", "": "x"})
	m.persistLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	conv := prov.Last()
	for _, sub := range []agentapi.Subagent{
		{ID: "a1", Name: "inventory-bug-review", Description: "Review inventory bugs", Status: agentapi.SubagentRunning},
		{ID: "a2", Name: "quiet"},
		{ID: "old", Name: "inventory", Description: "Check stock"},
	} {
		conv.Emit(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sub})
	}
	for id, want := range map[string]string{"a1": "Review inventory bugs", "a2": "", "old": "Inventory bug review"} {
		if got := subagentLabelOf(m, sum.ID, id); got != want {
			t.Errorf("label of %s = %q, want %q", id, got, want)
		}
	}
	noErr(t, m.Shutdown(t.Context()))
	if calls := m.UtilityLog(0, 10).Calls; len(calls) != 0 {
		t.Fatalf("utility calls = %+v", calls)
	}
	rec, _ := loadRecord(t, st, "fake", sum.ID)
	if rec.Web == nil || len(rec.Web.SubagentLabels) != 1 || rec.Web.SubagentLabels["old"] != "Inventory bug review" {
		t.Fatalf("saved names = %+v", rec.Web)
	}
}

// A subagent uses the permission of its Thread, so what it used is recorded
// while it works: the Thread's can change afterwards.
func TestSubagentKeepsThePermissionItWorkedWith(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	st := openTestStore(t)
	m, project := assistManager(t, st, prov)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "t", Mode: string(store.ModeYolo)})
	noErr(t, err)
	conv := prov.Last()
	emit := func(sub agentapi.Subagent) {
		conv.Emit(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sub})
	}
	modeOf := func(agentID string) store.Mode {
		m.mu.Lock()
		defer m.mu.Unlock()
		s := m.sessions[sum.ID]
		return s.compactSubagent(*s.subagents.index[agentID]).Mode
	}
	emit(agentapi.Subagent{ID: "a1", Status: agentapi.SubagentRunning})
	m.mu.Lock()
	m.sessions[sum.ID].mode = store.ModeSafe
	m.mu.Unlock()
	emit(agentapi.Subagent{ID: "a1", Status: agentapi.SubagentCompleted})
	emit(agentapi.Subagent{ID: "a2", Status: agentapi.SubagentRunning})
	// Its start was never seen: nothing says what it used.
	emit(agentapi.Subagent{ID: "a3", Status: agentapi.SubagentCompleted})
	for id, want := range map[string]store.Mode{"a1": store.ModeYolo, "a2": store.ModeSafe, "a3": ""} {
		if got := modeOf(id); got != want {
			t.Errorf("permission of %s = %q, want %q", id, got, want)
		}
	}
	noErr(t, m.Shutdown(t.Context()))
	rec, _ := loadRecord(t, st, "fake", sum.ID)
	if rec.Web == nil || len(rec.Web.SubagentModes) != 2 || rec.Web.SubagentModes["a1"] != store.ModeYolo {
		t.Fatalf("saved permissions = %+v", rec.Web)
	}
	loaded := loadSubagentModes(map[string]store.Mode{"a1": store.ModeYolo, "bad": "root", "": store.ModeSafe})
	if len(loaded) != 1 || loaded["a1"] != store.ModeYolo {
		t.Fatalf("loaded permissions = %+v", loaded)
	}
}
