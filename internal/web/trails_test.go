package web

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestTrailSiblingAndTurnScope(t *testing.T) {
	t.Parallel()
	now := time.Now()
	caller := &webSession{id: "caller", projectID: "project", workdir: "/repo", turn: threadTurn{start: now}}
	sibling := &webSession{id: "sibling", name: "Fix login", projectID: "project", workdir: "/repo", stage: StageActive, base: StateWorking, files: threadChangedFiles{edits: map[string]time.Time{"auth.go": now.Add(-time.Minute)}}}
	m := &Manager{now: func() time.Time { return now }, sessions: map[string]*webSession{caller.id: caller, sibling.id: sibling}}
	use := agentapi.ToolUse{Tool: "edit", Workdir: "/repo/sub", Args: map[string]any{"path": "../auth.go"}}
	want := `uam trail: Thread "Fix login" (sibling) edited auth.go 1 min ago and is still running. Re-read it first.`
	if got := m.preToolUse(t.Context(), caller, use).Context; got != want {
		t.Fatalf("trail=%q", got)
	}
	if got := m.preToolUse(t.Context(), caller, use).Context; got != "" {
		t.Fatalf("repeat=%q", got)
	}
	// A subagent has not seen the note the main agent got.
	sub := use
	sub.AgentID = "agent-1"
	if got := m.preToolUse(t.Context(), caller, sub).Context; got != want {
		t.Fatalf("subagent=%q", got)
	}
	if got := m.preToolUse(t.Context(), caller, sub).Context; got != "" {
		t.Fatalf("subagent repeat=%q", got)
	}
	caller.turn.start = now.Add(time.Second)
	if got := m.preToolUse(t.Context(), caller, use).Context; got != want {
		t.Fatalf("next turn=%q", got)
	}
	sibling.name, sibling.title = "", "Generated title"
	caller.hints.trailPaths = nil
	if got := m.preToolUse(t.Context(), caller, use).Context; !strings.Contains(got, `Thread "Generated title"`) {
		t.Fatalf("automatic title=%q", got)
	}
	sibling.name = "Fix login"
	caller.mode, caller.hints.trailPaths, sibling.projectID = store.ModeYolo, nil, "other"
	if got := m.preToolUse(t.Context(), caller, use).Context; got != want {
		t.Fatalf("cross-project overlap: %q", got)
	}
	if got := m.preToolUse(t.Context(), caller, sub).Context; got != want {
		t.Fatalf("subagent cross-project overlap: %q", got)
	}
	caller.mode = store.ModeSafe
	for _, tc := range []struct {
		name   string
		change func()
	}{
		{"other project", func() { sibling.projectID = "other" }},
		{"own task", func() { delete(m.sessions, sibling.id); caller.files.edits = sibling.files.edits }},
		{"idle", func() { sibling.base = StateIdle }},
		{"old edit", func() { sibling.files.edits["auth.go"] = now.Add(-31 * time.Minute) }},
		{"settled", func() { sibling.stage = StageSettled }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sibling.projectID = "project"
			sibling.base = StateWorking
			sibling.stage = StageActive
			sibling.files.edits["auth.go"] = now.Add(-time.Minute)
			m.sessions[sibling.id] = sibling
			caller.hints.trailPaths = nil
			tc.change()
			if got := m.preToolUse(t.Context(), caller, use).Context; got != "" {
				t.Fatalf("unexpected trail=%q", got)
			}
		})
	}
}

// The note reaches an agent on its first read of the file, so it arrives
// before an edit that follows, and no mode refuses or holds the call for it.
func TestTrailNoteOnFirstRead(t *testing.T) {
	t.Parallel()
	now := time.Now()
	caller := &webSession{id: "caller", projectID: "project", workdir: "/repo", turn: threadTurn{start: now}, mode: store.ModeYolo}
	sibling := &webSession{id: "sibling", name: "Fix login", projectID: "project", workdir: "/repo", stage: StageActive, base: StateWorking, files: threadChangedFiles{edits: map[string]time.Time{"auth.go": now.Add(-time.Minute)}}}
	m := &Manager{now: func() time.Time { return now }, sessions: map[string]*webSession{caller.id: caller, sibling.id: sibling}}
	wantRead := `uam trail: Thread "Fix login" (sibling) edited auth.go 1 min ago and is still running.`
	want := wantRead + " Re-read it first."
	read := agentapi.ToolUse{Tool: "view", Workdir: "/repo", Args: map[string]any{"path": "/repo/auth.go"}}
	edit := agentapi.ToolUse{Tool: "edit", Workdir: "/repo", Args: map[string]any{"path": "auth.go"}}
	for _, mode := range []store.Mode{store.ModeYolo, store.ModeSafe} {
		caller.mode, caller.hints.trailPaths = mode, nil
		if got := m.preToolUse(t.Context(), caller, read); got.Context != wantRead || got.Deny != "" || got.Ask {
			t.Fatalf("%s read=%+v", mode, got)
		}
		if got := m.preToolUse(t.Context(), caller, edit); got.Context != "" || got.Deny != "" || got.Ask {
			t.Fatalf("%s edit after the read=%+v", mode, got)
		}
		// A subagent gets its own note on its own first read.
		sub := read
		sub.AgentID = "agent-1"
		if got := m.preToolUse(t.Context(), caller, sub).Context; got != wantRead {
			t.Fatalf("%s subagent read=%q", mode, got)
		}
		if got := m.preToolUse(t.Context(), caller, sub).Context; got != "" {
			t.Fatalf("%s subagent second read=%q", mode, got)
		}
	}
	// An edit with no read before it still carries the note.
	caller.hints.trailPaths = nil
	if got := m.preToolUse(t.Context(), caller, edit); got.Context != want || got.Deny != "" || got.Ask {
		t.Fatalf("edit without a read=%+v", got)
	}
	other := read
	other.Args = map[string]any{"path": "/repo/main.go"}
	if got := m.preToolUse(t.Context(), caller, other).Context; got != "" {
		t.Fatalf("read of a file no other Thread edited=%q", got)
	}
}

func TestTrailPatchAndSiblingCap(t *testing.T) {
	t.Parallel()
	now := time.Now()
	caller := &webSession{id: "caller", projectID: "project", workdir: "/repo"}
	m := &Manager{now: func() time.Time { return now }, sessions: map[string]*webSession{"caller": caller}}
	for _, id := range []string{"a", "b", "c", "d"} {
		m.sessions[id] = &webSession{id: id, name: id, projectID: "project", workdir: "/repo", stage: StageActive, base: StateWorking, files: threadChangedFiles{edits: map[string]time.Time{"auth.go": now}}}
	}
	use := agentapi.ToolUse{Tool: "apply_patch", Workdir: "/repo", Args: map[string]any{"patch": "*** Begin Patch\n*** Update File: auth.go\n@@\n-a\n+b\n*** Add File: new.go\n+x\n*** Delete File: old.go\n*** End Patch"}}
	paths := trailPaths(use)
	if len(paths) != 3 || paths[0] != filepath.Join("/repo", "auth.go") || paths[1] != "/repo/new.go" || paths[2] != "/repo/old.go" {
		t.Fatalf("paths=%v", paths)
	}
	if got := m.preToolUse(t.Context(), caller, use).Context; strings.Count(got, "uam trail:") != 3 || strings.Contains(got, `Task "d"`) {
		t.Fatalf("cap=%q", got)
	}
	use.Tool = "bash"
	if got := trailPaths(use); len(got) != 0 {
		t.Fatalf("unrelated tool paths=%v", got)
	}
}

func TestTrailFromRecordedNativePatch(t *testing.T) {
	t.Parallel()
	now := time.Now()
	source := &webSession{id: "source", name: "Source", projectID: "p", workdir: "/repo", stage: StageActive, base: StateWorking}
	source.noteEdits(agentapi.Item{ID: "patch", Kind: agentapi.ItemTool, Time: now.Add(-time.Second), Tool: &agentapi.ToolCall{Name: "apply_patch", Status: agentapi.ToolCompleted, Input: `"*** Begin Patch\n*** Add File: fixture/trail.txt\n+first-task-edit\n*** End Patch\n"`}})
	caller := &webSession{id: "caller", projectID: "p", workdir: "/repo"}
	m := &Manager{now: func() time.Time { return now }, sessions: map[string]*webSession{source.id: source, caller.id: caller}}
	req := m.withHostToolsLocked(agentapi.OpenRequest{SessionID: caller.id}, caller, ownerDevices{})
	got := req.Hooks.Pre(t.Context(), agentapi.ToolUse{Tool: "apply_patch", Workdir: "/repo", Args: map[string]any{"patch": "*** Begin Patch\n*** Update File: fixture/trail.txt\n@@\n first-task-edit\n+second-task-edit\n*** End Patch\n"}})
	if !strings.Contains(got.Context, `Thread "Source" (source) edited fixture/trail.txt`) {
		t.Fatalf("context=%q, recorded edits=%v", got.Context, source.files.edits)
	}
}
