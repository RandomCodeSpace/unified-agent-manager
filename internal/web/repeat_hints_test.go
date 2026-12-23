package web

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// repeatThread is an Allow all Thread in the middle of a turn. call asks its
// hook about a call and returns the hint; ran is that call's item, ended.
type repeatThread struct {
	t    *testing.T
	m    *Manager
	s    *webSession
	conv *agenttest.Conversation
	dir  string
	n    int
}

func newRepeatThread(t *testing.T) *repeatThread {
	t.Helper()
	m, prov, _ := newTestManager(t)
	dir := t.TempDir()
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir), Name: "t", Mode: string(store.ModeYolo)})
	noErr(t, err)
	r := &repeatThread{t: t, m: m, s: mustLookup(t, m, sum.ID), conv: prov.Last(), dir: dir}
	r.prompt()
	return r
}

func (r *repeatThread) emit(it agentapi.Item) {
	r.t.Helper()
	r.n++
	if it.ID == "" {
		it.ID = "item-" + string(rune('a'+r.n))
	}
	it.Time = time.Now()
	r.conv.EmitItem(it)
}

func (r *repeatThread) prompt() {
	r.t.Helper()
	mustSubmit(r.t, r.m, r.s.id, "go on", mustUUID(r.t), ModeSend, SubmissionAccepted)
	r.conv.EmitTurn(agentapi.TurnWorking, "")
	r.emit(agentapi.Item{Kind: agentapi.ItemUser, Text: "go on"})
}

func (r *repeatThread) call(agent, tool string, args map[string]any) string {
	r.t.Helper()
	v := r.m.preToolUse(r.t.Context(), r.s, agentapi.ToolUse{Tool: tool, Args: args, Workdir: r.dir, AgentID: agent, ToolCallID: "now"})
	if v.Deny != "" || v.Ask {
		r.t.Fatalf("%s %v = %+v: a hint never holds a call", tool, args, v)
	}
	return v.Context
}

func (r *repeatThread) ran(agent, tool string, args map[string]any, status agentapi.ToolStatus, exit *int, output string) {
	r.t.Helper()
	input, err := json.Marshal(args)
	noErr(r.t, err)
	r.emit(agentapi.Item{Kind: agentapi.ItemTool, AgentID: agent, Tool: &agentapi.ToolCall{Name: tool, Status: status, Input: string(input), ExitCode: exit, Output: output}})
}

// The second same read of a file that did not change says so, and the call goes
// on. Anything that can give another answer, or a read the agent no longer has,
// says nothing.
func TestARepeatedReadOfAnUnchangedFileIsNamed(t *testing.T) {
	t.Parallel()
	view := func(path string, lines ...any) map[string]any {
		args := map[string]any{"path": path}
		if len(lines) > 0 {
			args["view_range"] = lines
		}
		return args
	}
	for name, tc := range map[string]struct {
		status agentapi.ToolStatus // of the first read; completed when empty
		then   func(r *repeatThread, file string)
		agent  string
		args   func(file string) map[string]any
		want   string
	}{
		"unchanged": {want: repeatedReadHint},
		"changed": {then: func(r *repeatThread, file string) {
			noErr(r.t, os.WriteFile(file, []byte("other\n"), 0o600))
		}},
		"an older file moved there": {then: func(r *repeatThread, file string) {
			old := filepath.Join(r.dir, "old.txt")
			noErr(r.t, os.WriteFile(old, []byte("text\n"), 0o600))
			info, err := os.Stat(file)
			noErr(r.t, err)
			noErr(r.t, os.Chtimes(old, info.ModTime(), info.ModTime()))
			noErr(r.t, os.Rename(old, file))
		}},
		"other lines":      {args: func(file string) map[string]any { return view(file, 5.0, 9.0) }},
		"another agent":    {agent: "sub-1"},
		"the first failed": {status: agentapi.ToolFailed},
		"after a compaction": {then: func(r *repeatThread, _ string) {
			r.conv.Emit(agentapi.Event{Kind: agentapi.EventCompaction, Compacted: true})
		}},
		"the next turn": {then: func(r *repeatThread, _ string) {
			r.conv.EmitTurn(agentapi.TurnCompleted, "")
			r.prompt()
		}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := newRepeatThread(t)
			file := filepath.Join(r.dir, "a.txt")
			noErr(t, os.WriteFile(file, []byte("text\n"), 0o600))
			first := view(file, 1.0, 4.0)
			if got := r.call("", "view", first); got != "" {
				t.Fatalf("first read = %q", got)
			}
			status := tc.status
			if status == "" {
				status = agentapi.ToolCompleted
			}
			r.ran("", "view", first, status, nil, "1. text")
			if tc.then != nil {
				tc.then(r, file)
			}
			second := first
			if tc.args != nil {
				second = tc.args(file)
			}
			if got := r.call(tc.agent, "view", second); got != tc.want {
				t.Fatalf("second read = %q, want %q", got, tc.want)
			}
		})
	}
}

// A command that failed twice the same way, with only reads between, says so at
// the third try, and runs. A command that waits, or anything between that can
// change the result, says nothing.
func TestARepeatedFailureIsNamed(t *testing.T) {
	t.Parallel()
	const command = "go test ./..."
	bash := func(command string) map[string]any { return map[string]any{"command": command} }
	fail := func(r *repeatThread, output string) {
		r.ran("", "bash", bash(command), agentapi.ToolCompleted, codeOf(1), output)
	}
	for name, tc := range map[string]struct {
		run     func(r *repeatThread)
		command string
		want    string
	}{
		"twice": {run: func(r *repeatThread) {
			fail(r, "--- FAIL: TestA (0.01s)\n<shellId: 1 completed with exit code 1>")
			r.ran("", "view", map[string]any{"path": "a.go"}, agentapi.ToolCompleted, nil, "text")
			r.emit(agentapi.Item{Kind: agentapi.ItemAssistant, Text: "Again."})
			fail(r, "--- FAIL: TestA (1m0.25s)\n<shellId: 2 completed with exit code 1>")
		}, want: repeatedFailHint},
		"once":           {run: func(r *repeatThread) { fail(r, "x") }},
		"another output": {run: func(r *repeatThread) { fail(r, "2 of 9 done"); fail(r, "3 of 9 done") }},
		"it passed": {run: func(r *repeatThread) {
			fail(r, "x")
			r.ran("", "bash", bash(command), agentapi.ToolCompleted, codeOf(0), "x")
		}},
		"an edit between": {run: func(r *repeatThread) {
			fail(r, "x")
			r.ran("sub-1", "edit", map[string]any{"path": "a.go"}, agentapi.ToolCompleted, nil, "")
			fail(r, "x")
		}},
		"a command between": {run: func(r *repeatThread) {
			fail(r, "x")
			fail(r, "x")
			r.ran("", "bash", bash("go mod tidy"), agentapi.ToolCompleted, codeOf(0), "")
		}},
		"the owner between": {run: func(r *repeatThread) {
			fail(r, "x")
			r.emit(agentapi.Item{Kind: agentapi.ItemUser, Text: "The database runs now.", Delivery: agentapi.DeliverySteer})
			fail(r, "x")
		}},
		"it waits": {run: func(r *repeatThread) {
			for range 2 {
				r.ran("", "bash", bash("sleep 5; curl -f localhost:1"), agentapi.ToolCompleted, codeOf(7), "")
			}
		}, command: "sleep 5; curl -f localhost:1"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			r := newRepeatThread(t)
			tc.run(r)
			try := command
			if tc.command != "" {
				try = tc.command
			}
			if got := r.call("", "bash", bash(try)); got != tc.want {
				t.Fatalf("next try = %q, want %q", got, tc.want)
			}
		})
	}
}
