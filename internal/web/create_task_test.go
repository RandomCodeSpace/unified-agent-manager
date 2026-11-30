package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A host tool call made for another Thread is refused before anything runs.
func TestHostToolCallsOfAnotherThreadAreRefused(t *testing.T) {
	m := &Manager{}
	call := agentapi.HostToolCall{TaskID: "other", CallID: "c"}
	if _, err := m.startSpawn(t.Context(), "mine", call); err == nil || err.Error() != "the call does not belong to this thread" {
		t.Fatalf("uam_create_task: %v", err)
	}
	if _, err := m.drawChart(t.Context(), "mine", call); err == nil || err.Error() != "the call does not belong to this thread" {
		t.Fatalf("uam_chart: %v", err)
	}
}

// The stored records refuse a Thread past its creator's cap, naming both.
func TestSpawnRoomRefusesPastTheCap(t *testing.T) {
	cfg := &store.Config{Sessions: map[string]store.SessionRecord{}}
	rec := store.SessionRecord{Web: &store.WebState{SpawnedBy: "parent"}}
	for i := range maxSpawns {
		if err := spawnRoom(cfg, rec); err != nil {
			t.Fatalf("spawn %d refused: %v", i, err)
		}
		cfg.Sessions[fmt.Sprint(i)] = rec
	}
	want := fmt.Sprintf("thread parent has already started %d threads", maxSpawns)
	if err := spawnRoom(cfg, rec); err == nil || err.Error() != want {
		t.Fatalf("past the cap = %v", err)
	}
}

// spawnCall calls uam_create_task from conv's Task as an adapter would.
func spawnCall(t *testing.T, conv *agenttest.Conversation, call agentapi.HostToolCall) agentapi.HostToolResult {
	t.Helper()
	call.Name = createTaskToolName
	res, err := conv.CallTool(context.Background(), call)
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func toolNames(tools []agentapi.HostTool) []string {
	var out []string
	for _, t := range tools {
		out = append(out, t.Name)
	}
	return out
}

// plainTaskTools are the tools of a Task that may create Tasks.
var plainTaskTools = []string{createTaskToolName, chartToolName, publishToolName, formToolName, surfaceToolName, uamToolName}

// startedTask is the Task ID a uam_create_task result names.
var startedTask = regexp.MustCompile(`^Started thread ([0-9a-f-]{36})\b`)

// spawnOK requires a uam_create_task call to create its Task within the
// call, and returns that Task and its conversation.
func spawnOK(t *testing.T, m *Manager, prov *agenttest.Provider, conv *agenttest.Conversation, callID, args string) (SessionSummary, *agenttest.Conversation) {
	t.Helper()
	res := spawnCall(t, conv, agentapi.HostToolCall{CallID: callID, Arguments: json.RawMessage(args)})
	match := startedTask.FindStringSubmatch(res.Text)
	if res.Failed || match == nil || strings.Contains(res.Text, "still opening") || !strings.Contains(res.Text, "you get a 'uam thread:' note") {
		t.Fatalf("uam_create_task %s = %+v", args, res)
	}
	sum, err := m.Summary(match[1])
	if err != nil {
		t.Fatalf("task %s: %v", match[1], err)
	}
	return sum, taskConv(t, prov, sum.ID)
}

// taskConv returns the latest conversation opened for the Task id.
func taskConv(t *testing.T, prov *agenttest.Provider, id string) *agenttest.Conversation {
	t.Helper()
	convs := prov.Conversations()
	for i := len(convs) - 1; i >= 0; i-- {
		if convs[i].Request().SessionID == id {
			return convs[i]
		}
	}
	t.Fatalf("no conversation for task %s", id)
	return nil
}

// spawnRefused requires a uam_create_task call to be refused with a text
// holding want, and to start nothing.
func spawnRefused(t *testing.T, m *Manager, prov *agenttest.Provider, conv *agenttest.Conversation, args, want string) {
	t.Helper()
	opens := len(prov.Opens())
	res := spawnCall(t, conv, agentapi.HostToolCall{CallID: "refused", Arguments: json.RawMessage(args)})
	if !res.Failed || !strings.Contains(res.Text, want) {
		t.Fatalf("uam_create_task %s = %+v; want a refusal with %q", args, res, want)
	}
	waitSpawns(t, m)
	if len(prov.Opens()) != opens {
		t.Fatalf("a refused uam_create_task %s opened a conversation", args)
	}
}

// waitSpawns waits until no uam_create_task create runs.
func waitSpawns(t *testing.T, m *Manager) {
	t.Helper()
	waitUntil(t, "uam_create_task creates", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.spawns) == 0
	})
}

func namedProject(t *testing.T, m *Manager, name string) string {
	t.Helper()
	p, err := m.AddProject(t.TempDir(), name)
	if err != nil {
		t.Fatal(err)
	}
	return p.ID
}

// uam_create_task's description routes delegation to subagents and starts a
// new Thread only when the owner explicitly asks for one; nothing in it
// sells a Thread for keeping changes apart or for work outside the folder.
func TestCreateTaskDescriptionRoutesDelegationToSubagents(t *testing.T) {
	d := createTaskTool.Description
	for _, want := range []string{
		"Use it only when the owner explicitly asks for a new thread.",
		"To delegate, split or parallelize work, or when the owner says agents or subagents, use the task tool instead: subagents run inside this thread.",
		"Delegate, parallel and agents never mean a new thread.",
		"For a change outside your own thread's folder, tell the owner, or ask whether to start a thread there.",
	} {
		if !strings.Contains(d, want) {
			t.Errorf("description lacks %q", want)
		}
	}
	for _, gone := range []string{"Use it for any change outside", "stay apart", "its own git worktree"} {
		if strings.Contains(d, gone) {
			t.Errorf("description still says %q", gone)
		}
	}
}

// A Task starts a Task in an existing Project, named by its ID or its exact
// name: the prompt is its first message, it starts in safe mode whatever
// the Task defaults say, and it records its creator but does not get the tool.
func TestCreateTaskStartsATaskInAnExistingProject(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	if got := toolNames(conv.Request().Tools); !slices.Equal(got, plainTaskTools) {
		t.Fatalf("tools = %q", got)
	}
	if _, err := m.UpdateSettings(SettingsPatch{TaskDefaults: &TaskDefaults{Provider: prov.Name(), Mode: "yolo"}}); err != nil {
		t.Fatal(err)
	}
	target := namedProject(t, m, "Target")

	byID, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"fix the build\n\tthen test","name":"Build fix"}`, target))
	if byID.ProjectID != target || byID.Name != "Build fix" || byID.Mode != "safe" || byID.SpawnedBy != caller.ID || byID.Model != "" {
		t.Fatalf("created task = %+v", byID)
	}
	if sends := child.Sends(); !slices.Equal(sends, []string{"fix the build\n\tthen test"}) {
		t.Fatalf("first messages = %q", sends)
	}
	if req := child.Request(); !slices.Equal(toolNames(req.Tools), []string{chartToolName, publishToolName, formToolName, surfaceToolName, uamToolName}) || req.CallTool == nil {
		t.Fatalf("a created task has tools: %q", toolNames(req.Tools))
	}
	child.EmitTurn(agentapi.TurnCompleted, "")
	var note string
	waitUntil(t, "the creator's end note", func() bool {
		note = conv.Request().Hooks.Prompt(t.Context())
		return note != ""
	})
	if want := fmt.Sprintf(`uam thread: Thread "Build fix" (%s), which you started, ended its turn: completed.`, byID.ID); note != want {
		t.Fatalf("end note = %q", note)
	}

	byName, child := spawnOK(t, m, prov, conv, "call-2", `{"project":"Target","prompt":"second"}`)
	if byName.ProjectID != target || byName.Name != "" || byName.SpawnedBy != caller.ID || !slices.Equal(child.Sends(), []string{"second"}) {
		t.Fatalf("created by name = %+v, sends %q", byName, child.Sends())
	}
	if list := m.List(); len(list) != 3 {
		t.Fatalf("tasks = %d", len(list))
	}
}

// The Project must exist and be named unambiguously; no path is taken, and
// the prompt and name are checked before anything starts.
func TestCreateTaskRefusals(t *testing.T) {
	m, prov, _ := newTestManager(t)
	_, conv := createSession(t, m, prov)
	a, b := namedProject(t, m, "Twin"), namedProject(t, m, "Twin")
	dir := t.TempDir()
	target, err := m.AddProject(dir, "Target")
	if err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct{ args, want string }{
		"unknown project":   {`{"project":"Nowhere","prompt":"p"}`, `no project has the ID or name "Nowhere"`},
		"ambiguous name":    {`{"project":"Twin","prompt":"p"}`, "2 projects are named \"Twin\""},
		"project directory": {fmt.Sprintf(`{"project":%q,"prompt":"p"}`, dir), "no project has the ID or name"},
		"no project":        {`{"prompt":"p"}`, "give project or path, not both"},
		"project and path":  {`{"project":"Target","path":"/tmp","prompt":"p"}`, "give project or path, not both"},
		"path argument":     {fmt.Sprintf(`{"project":%q,"prompt":"p","dir":"/tmp"}`, target.ID), `unknown field "dir"`},
		"blank prompt":      {`{"project":"Target","prompt":"  \n"}`, "prompt is required"},
		"long prompt":       {fmt.Sprintf(`{"project":"Target","prompt":%q}`, strings.Repeat("x", maxSpawnPrompt+1)), "longer than 16384 bytes"},
		"control in prompt": {`{"project":"Target","prompt":"ring\u0007"}`, "control character"},
		"carriage return":   {`{"project":"Target","prompt":"a\r\nb"}`, "control character"},
		"long name":         {fmt.Sprintf(`{"project":"Target","prompt":"p","name":%q}`, strings.Repeat("n", maxNameRunes+1)), "name is longer than"},
		"not an object":     {`["Target"]`, "invalid arguments"},
		"model not offered": {`{"project":"Target","prompt":"p","model":"nope"}`, `model "nope" is not one the owner enabled`},
		"base alone":        {`{"project":"Target","prompt":"p","base":"main"}`, "base is only for a worktree"},
	} {
		t.Run(name, func(t *testing.T) { spawnRefused(t, m, prov, conv, tc.args, tc.want) })
	}
	res := spawnCall(t, conv, agentapi.HostToolCall{CallID: "twin", Arguments: json.RawMessage(`{"project":"Twin","prompt":"p"}`)})
	if !strings.Contains(res.Text, a) || !strings.Contains(res.Text, b) {
		t.Fatalf("an ambiguous name does not list the matching ids: %q", res.Text)
	}
}

// A model is checked as Create checks it; without one, the Task starts with
// the model the browser's New task picks: the Task defaults' model unless
// it is hidden, else auto.
func TestCreateTaskModel(t *testing.T) {
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels([]agentapi.Model{{ID: "auto", Name: "Auto"}, {ID: "good", Name: "Good", Efforts: []string{"low", "high"}}, {ID: "other", Name: "Other"}}, nil)
	m := startManager(t, openTestStore(t), prov)
	_, conv := createSession(t, m, prov)
	namedProject(t, m, "Target")

	if sum, _ := spawnOK(t, m, prov, conv, "call-1", `{"project":"Target","prompt":"p"}`); sum.Model != "auto" {
		t.Fatalf("model without task defaults = %q", sum.Model)
	}
	if _, err := m.UpdateSettings(SettingsPatch{TaskDefaults: &TaskDefaults{Provider: "fake", Model: "good", Mode: "safe"}}); err != nil {
		t.Fatal(err)
	}
	if sum, _ := spawnOK(t, m, prov, conv, "call-2", `{"project":"Target","prompt":"p"}`); sum.Model != "good" {
		t.Fatalf("model from task defaults = %q", sum.Model)
	}
	if _, err := m.UpdateSettings(SettingsPatch{HiddenModels: map[string][]string{"fake": {"good"}}}); err != nil {
		t.Fatal(err)
	}
	if sum, _ := spawnOK(t, m, prov, conv, "call-3", `{"project":"Target","prompt":"p"}`); sum.Model != "auto" {
		t.Fatalf("model with the default hidden = %q", sum.Model)
	}
	// Unlike the browser's Create, an agent picks only from the models the owner enabled.
	spawnRefused(t, m, prov, conv, `{"project":"Target","prompt":"p","model":"good"}`, `model "good" is not one the owner enabled; enabled: auto, other`)
	spawnRefused(t, m, prov, conv, `{"project":"Target","prompt":"p","model":"gone"}`, `model "gone" is not one the owner enabled`)
	if _, err := m.UpdateSettings(SettingsPatch{HiddenModels: map[string][]string{"fake": {}}}); err != nil {
		t.Fatal(err)
	}
	// An effort the model offers is taken; another is refused, pointing at uam op models.
	if sum, _ := spawnOK(t, m, prov, conv, "call-4", `{"project":"Target","prompt":"p","model":"good","effort":"high"}`); sum.Model != "good" || sum.Effort != "high" || sum.ContextSize != "default" {
		t.Fatalf("named model and effort = %+v", sum)
	}
	spawnRefused(t, m, prov, conv, `{"project":"Target","prompt":"p","model":"good","effort":"max"}`, "uam op models lists each model's efforts")
}

// A Thread starts on a new branch in its own worktree of a git Project
// unless the call passes worktree false; base picks the branch it starts
// from; a subfolder path is named within the worktree; a Project outside git
// runs in its folder.
func TestCreateTaskInNewWorktree(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	_, conv := createSession(t, ts.m, ts.prov)

	sum, child := spawnOK(t, ts.m, ts.prov, conv, "default", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, project))
	if !strings.HasPrefix(sum.Worktree.Branch, "uam/") || sum.Workdir != sum.Worktree.Path || sum.ProjectID != project || !slices.Equal(child.Sends(), []string{"p"}) {
		t.Fatalf("default = %+v, sends %q", sum, child.Sends())
	}
	if sum, _ := spawnOK(t, ts.m, ts.prov, conv, "base", fmt.Sprintf(`{"project":%q,"prompt":"p","base":"feature"}`, project)); sum.Worktree.Path == "" {
		t.Fatalf("with base = %+v", sum)
	} else if _, err := os.Stat(filepath.Join(sum.Workdir, "feature-only.go")); err != nil {
		t.Fatalf("the worktree is not from base: %v", err)
	}
	if sum, _ := spawnOK(t, ts.m, ts.prov, conv, "folder", fmt.Sprintf(`{"project":%q,"prompt":"p","worktree":false}`, project)); sum.Worktree.Path != "" || sum.Workdir != repo {
		t.Fatalf("worktree false = %+v", sum)
	}
	spawnRefused(t, ts.m, ts.prov, conv, fmt.Sprintf(`{"project":%q,"prompt":"p","worktree":false,"base":"main"}`, project), "base is only for a worktree")

	sub, child := spawnOK(t, ts.m, ts.prov, conv, "sub", fmt.Sprintf(`{"path":%q,"prompt":"p"}`, filepath.Join(repo, "docs")))
	if sub.Worktree.Path == "" || !slices.Equal(child.Sends(), []string{"Work in the subfolder docs of your folder.\n\np"}) {
		t.Fatalf("subfolder = %+v, sends %q", sub, child.Sends())
	}

	plain := namedProject(t, ts.m, "Plain")
	res := spawnCall(t, conv, agentapi.HostToolCall{CallID: "plain", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, plain))})
	if res.Failed || !strings.Contains(res.Text, "not a git repository, so no worktree") {
		t.Fatalf("a project outside git = %+v", res)
	}
}

// A Task starts at most maxSpawns Tasks, counted over the stored records:
// archiving one keeps its place, deleting it frees it, and the count
// survives a restart.
func TestCreateTaskCap(t *testing.T) {
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	caller, conv := createSession(t, m, prov)
	namedProject(t, m, "Target")
	first, firstConv := spawnOK(t, m, prov, conv, "call-0", `{"project":"Target","prompt":"p"}`)
	for i := 1; i < maxSpawns; i++ {
		res := spawnCall(t, conv, agentapi.HostToolCall{CallID: fmt.Sprintf("call-%d", i), Arguments: json.RawMessage(`{"project":"Target","prompt":"p"}`)})
		if res.Failed || !strings.Contains(res.Text, fmt.Sprintf("You can start %d more.", maxSpawns-1-i)) {
			t.Fatalf("call %d = %+v", i, res)
		}
	}
	if first.SpawnedBy != caller.ID {
		t.Fatalf("first created task = %+v", first)
	}
	spawnRefused(t, m, prov, conv, `{"project":"Target","prompt":"p"}`, "already started 5 threads")

	firstConv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Archive(first.ID); err != nil {
		t.Fatal(err)
	}
	spawnRefused(t, m, prov, conv, `{"project":"Target","prompt":"p"}`, "already started 5 threads")

	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	m = startManager(t, st, prov)
	if sum, err := m.Summary(first.ID); err != nil || sum.SpawnedBy != caller.ID {
		t.Fatalf("after a restart: %+v, %v", sum, err)
	}
	if _, err := m.Commands(context.Background(), caller.ID); err != nil {
		t.Fatal(err)
	}
	conv = prov.Last()
	if conv.Request().SessionID != caller.ID || !slices.Equal(toolNames(conv.Request().Tools), plainTaskTools) {
		t.Fatalf("reopened caller = %+v", conv.Request())
	}
	spawnRefused(t, m, prov, conv, `{"project":"Target","prompt":"p"}`, "already started 5 threads")
	if err := m.Delete(first.ID); err != nil {
		t.Fatal(err)
	}
	spawnOK(t, m, prov, conv, "after-delete", `{"project":"Target","prompt":"p"}`)
}

// A Task created by the tool keeps its creator and stays without the tool
// across a restart.
func TestCreateTaskSpawnedBySurvivesARestart(t *testing.T) {
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	caller, conv := createSession(t, m, prov)
	child, childConv := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))
	childConv.EmitTurn(agentapi.TurnCompleted, "")
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	m = startManager(t, st, prov)
	if sum, err := m.Summary(child.ID); err != nil || sum.SpawnedBy != caller.ID {
		t.Fatalf("after a restart: %+v, %v", sum, err)
	}
	mustSubmit(t, m, child.ID, "again", mustUUID(t), ModeSend, SubmissionAccepted)
	if req := prov.Last().Request(); req.SessionID != child.ID || !slices.Equal(toolNames(req.Tools), []string{chartToolName, publishToolName, formToolName, surfaceToolName, uamToolName}) {
		t.Fatalf("reopened created task = %+v", req)
	}
}

// blockSpawnOpens makes the scripted provider's opens wait for release,
// which returns each open's error.
func blockSpawnOpens(prov *scriptedProvider) chan error {
	release := make(chan error)
	prov.script(func(p *scriptedProvider) { p.onOpen = func(agentapi.OpenRequest) error { return <-release } })
	return release
}

// A create that fails within the call is refused with its error, and holds
// no place in the cap.
func TestCreateTaskReturnsAFailedCreate(t *testing.T) {
	prov := newScripted("fake")
	m := startManager(t, openTestStore(t), prov)
	caller, conv := createSession(t, m, prov.Provider)
	prov.script(func(p *scriptedProvider) {
		p.onOpen = func(agentapi.OpenRequest) error { return errors.New("the key variable is unset") }
	})
	res := spawnCall(t, conv, agentapi.HostToolCall{CallID: "call-1", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))})
	if !res.Failed || !strings.Contains(res.Text, "the thread was not created") || !strings.Contains(res.Text, "the key variable is unset") {
		t.Fatalf("failed create = %+v", res)
	}
	m.mu.Lock()
	n := m.spawnsLocked(caller.ID)
	m.mu.Unlock()
	if len(m.List()) != 1 || n != 0 {
		t.Fatalf("tasks %d, spawns %d", len(m.List()), n)
	}
}

// A create still opening when the wait ends is reported by its ID, and the
// Task appears with its prompt once it opens.
func TestCreateTaskStillOpening(t *testing.T) {
	prov := newScripted("fake")
	m := startManager(t, openTestStore(t), prov)
	caller, conv := createSession(t, m, prov.Provider)
	m.mu.Lock()
	m.spawnWait = 10 * time.Millisecond
	m.mu.Unlock()
	release := blockSpawnOpens(prov)
	res := spawnCall(t, conv, agentapi.HostToolCall{CallID: "call-1", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"later"}`, caller.ProjectID))})
	match := startedTask.FindStringSubmatch(res.Text)
	if res.Failed || match == nil || !strings.Contains(res.Text, "It is still opening") || !strings.Contains(res.Text, "You can start 4 more.") {
		t.Fatalf("slow create = %+v", res)
	}
	release <- nil
	waitSpawns(t, m)
	if sum, err := m.Summary(match[1]); err != nil || sum.SpawnedBy != caller.ID || !slices.Equal(taskConv(t, prov.Provider, sum.ID).Sends(), []string{"later"}) {
		t.Fatalf("created task = %+v, %v", sum, err)
	}
}

// A create that finishes while the service shuts down writes no record.
func TestCreateTaskDuringShutdownWritesNoRecord(t *testing.T) {
	prov := newScripted("fake")
	st := openTestStore(t)
	m := startManager(t, st, prov)
	caller, conv := createSession(t, m, prov.Provider)
	m.mu.Lock()
	m.spawnWait = 10 * time.Millisecond
	m.mu.Unlock()
	release := blockSpawnOpens(prov)
	if res := spawnCall(t, conv, agentapi.HostToolCall{CallID: "call-1", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))}); !strings.Contains(res.Text, "still opening") {
		t.Fatalf("slow create = %+v", res)
	}
	stopped := make(chan error, 1)
	go func() { stopped <- m.Shutdown(context.Background()) }()
	waitUntil(t, "shutdown to begin", m.isClosed)
	release <- nil
	if err := <-stopped; err != nil {
		t.Fatal(err)
	}
	cfg, err := st.Load()
	if err != nil {
		t.Fatal(err)
	}
	for _, rec := range cfg.Sessions {
		if rec.Web != nil && rec.Web.SpawnedBy != "" {
			t.Fatalf("a create during shutdown left a record: %+v", rec)
		}
	}
}

// Only an active Task may start one.
func TestCreateTaskRefusedWhenTheCallerIsNotActive(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	if _, err := m.Settle(caller.ID); err != nil {
		t.Fatal(err)
	}
	opens := len(prov.Opens())
	// A call the adapter still delivers after the Task was settled.
	res := conv.Request().CallTool(context.Background(), agentapi.HostToolCall{Name: createTaskToolName, CallID: "late", TaskID: caller.ID,
		Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))})
	if !res.Failed || !strings.Contains(res.Text, "the thread is settled") {
		t.Fatalf("call from a settled task = %+v", res)
	}
	waitSpawns(t, m)
	if len(prov.Opens()) != opens {
		t.Fatal("a settled task started a task")
	}
}

// A Thread uam_create_task created leaves its creator a note when its turn
// ends or it is settled; the creator's main agent gets it once, with its
// next tool call or turn.
func TestChildEndNoteGoesToCreator(t *testing.T) {
	working := SessionSummary{State: StateWorking}
	for _, tc := range []struct {
		name          string
		before, after SessionSummary
		want          string
	}{
		{"completed", working, SessionSummary{State: StateCompleted, Diff: &DiffStat{Files: 3}}, "ended its turn: completed. Files changed: 3."},
		{"failed", working, SessionSummary{State: StateFailed}, "ended its turn: failed."},
		{"stopped", working, SessionSummary{State: StateCancelled}, "ended its turn: stopped."},
		{"budget", working, SessionSummary{State: StateCancelled, Budget: &BudgetView{Reached: true}}, "ended its turn: stopped at its spending limit."},
		{"settled", SessionSummary{State: StateCompleted}, SessionSummary{State: StateCompleted, Stage: StageSettled}, "was settled."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			parent := &webSession{id: "parent"}
			child := &webSession{id: "child", name: "Fix login", spawnedBy: parent.id, items: []agentapi.Item{
				{ID: "r", Kind: agentapi.ItemAssistant, Text: "Fixed it."},
				{ID: "s", Kind: agentapi.ItemAssistant, Text: "subagent", AgentID: "sub"},
			}}
			m := &Manager{now: time.Now, sessions: map[string]*webSession{parent.id: parent, child.id: child}}
			m.childEndLocked(child, tc.before, tc.after)
			want := `uam thread: Thread "Fix login" (child), which you started, ` + tc.want + " Its last reply:\nFixed it."
			if got := m.preToolUse(t.Context(), parent, agentapi.ToolUse{Tool: "view", AgentID: "sub"}).Context; got != "" {
				t.Fatalf("subagent got %q", got)
			}
			if got := m.preToolUse(t.Context(), parent, agentapi.ToolUse{Tool: "view"}).Context; got != want {
				t.Fatalf("note=%q\nwant %q", got, want)
			}
			if got := m.takeChildNotes(parent); got != "" {
				t.Fatalf("second delivery %q", got)
			}
		})
	}
}

// The end note bounds the reply, waits for an idle creator's next turn, and
// is not made for other Threads, other changes or an inactive creator.
func TestChildEndNoteBoundsAndScope(t *testing.T) {
	parent := &webSession{id: "parent"}
	child := &webSession{id: "child", spawnedBy: parent.id, items: []agentapi.Item{{Kind: agentapi.ItemAssistant, Text: strings.Repeat("é", maxChildReply)}}}
	m := &Manager{now: time.Now, sessions: map[string]*webSession{parent.id: parent, child.id: child}}
	working, done := SessionSummary{State: StateWorking}, SessionSummary{State: StateCompleted}
	m.childEndLocked(child, working, done)
	note := m.takeChildNotes(parent)
	if !strings.HasPrefix(note, `uam thread: Thread "New thread" (child)`) || len(note) > maxChildReply+250 || !strings.HasSuffix(note, `é… (cut; the uam tool's history {"id": "child"} reads more)`) {
		t.Fatalf("len=%d note=%q", len(note), note[:80])
	}
	child.items = nil
	for range maxChildNotes + 3 {
		m.childEndLocked(child, working, done)
	}
	if got := strings.Count(m.takeChildNotes(parent), "uam thread:"); got != maxChildNotes {
		t.Fatalf("queued %d notes", got)
	}
	for _, tc := range []struct {
		name          string
		change        func()
		before, after SessionSummary
	}{
		{"not created by uam_create_task", func() { child.spawnedBy = "" }, working, done},
		{"routine run", func() { child.spawnedBy, child.routineID = "", "routine" }, working, done},
		{"creator settled", func() { parent.stage = StageSettled }, working, done},
		{"creator deleted", func() { delete(m.sessions, parent.id) }, working, done},
		{"still running", func() {}, working, SessionSummary{State: StateAwaitingPermission}},
		{"was not running", func() {}, done, done},
	} {
		t.Run(tc.name, func(t *testing.T) {
			child.spawnedBy, child.routineID, parent.stage = parent.id, "", StageActive
			m.sessions[parent.id] = parent
			tc.change()
			m.childEndLocked(child, tc.before, tc.after)
			if got := m.takeChildNotes(parent); got != "" {
				t.Fatalf("unexpected note %q", got)
			}
		})
	}
}

// A started Thread's questions and permission requests reach its creator as
// one-line notes, the owner's answer replacing a waiting note not yet
// delivered; the creator may read the started Thread's history outside its
// Project.
func TestChildOwnerInteractionNotes(t *testing.T) {
	m, prov, _ := newTestManager(t)
	_, conv := createSession(t, m, prov)
	target := namedProject(t, m, "Target")
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"Build fix"}`, target))
	head := fmt.Sprintf(`uam thread: Thread "Build fix" (%s), which you started, `, sum.ID)
	pending := func(n int) func() bool {
		return func() bool { return detail(t, m, sum.ID).Pending == n }
	}
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitInteraction(agentapi.Interaction{ID: "q1", Kind: agentapi.InteractionQuestion, Title: "Question from Copilot", Questions: []agentapi.Question{{Text: "Which\ncolour?", Choices: []string{"red", "blue"}}}})
	waitUntil(t, "the question", pending(1))
	if got, want := conv.Request().Hooks.Prompt(t.Context()), head+`waits for the owner: "Which colour?".`; got != want {
		t.Fatalf("ask note = %q\nwant %q", got, want)
	}
	child.EmitInteraction(permissionRequest("p1"))
	waitUntil(t, "the permission request", pending(2))
	if _, err := m.Answer(sum.ID, "p1", agentapi.Answer{Decision: "deny"}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Answer(sum.ID, "q1", agentapi.Answer{Answers: [][]string{{"blue"}}}); err != nil {
		t.Fatal(err)
	}
	want := head + `got the owner's answer to "Run rm -rf build?": Deny.` + "\n\n" + head + `got the owner's answer to "Which colour?": blue.`
	if got := conv.Request().Hooks.Prompt(t.Context()); got != want {
		t.Fatalf("answer notes = %q\nwant %q", got, want)
	}
	child.EmitItem(agentapi.Item{ID: "a1", Kind: agentapi.ItemAssistant, Text: "Done."})
	waitUntil(t, "the reply", func() bool {
		return slices.ContainsFunc(detail(t, m, sum.ID).Items, func(it agentapi.Item) bool { return it.ID == "a1" })
	})
	var page uamPageResult
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"history","args":{"id":%q}}`, sum.ID), &page)
	if len(page.Rows) == 0 || !strings.Contains(fmt.Sprint(page.Rows[len(page.Rows)-1]), "Done.") {
		t.Fatalf("history of the started thread = %+v", page)
	}
}

// A Thread started with wake starts a turn in its idle creator to deliver its
// end note; without wake the note waits. A busy creator is woken when its turn
// ends, and a wake turn whose notes an earlier turn took is dropped.
func TestChildWakesIdleCreator(t *testing.T) {
	t.Run("idle creator", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		_, conv := createSession(t, m, prov)
		target := namedProject(t, m, "Target")
		_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, target))
		child.EmitTurn(agentapi.TurnCompleted, "")
		if sends := waitSends(t, conv, 1); !slices.Equal(sends, []string{wakePrompt}) {
			t.Fatalf("creator sends = %q", sends)
		}
		if note := conv.Request().Hooks.Prompt(t.Context()); !strings.Contains(note, "ended its turn: completed.") {
			t.Fatalf("wake turn note = %q", note)
		}
	})
	t.Run("stopped creator", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		caller, conv := busySession(t, m, prov)
		target := namedProject(t, m, "Target")
		_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, target))
		conv.EmitTurn(agentapi.TurnCancelled, "")
		child.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the end note", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return len(m.sessions[caller.ID].childNotes) == 1
		})
		if d := detail(t, m, caller.ID); len(d.Queue) != 0 || len(conv.Sends()) != 1 {
			t.Fatalf("a stopped creator was woken: queue %q, sends %q", queueTexts(d), conv.Sends())
		}
	})
	t.Run("without wake", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		caller, conv := createSession(t, m, prov)
		target := namedProject(t, m, "Target")
		_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, target))
		child.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the end note", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return len(m.sessions[caller.ID].childNotes) == 1
		})
		if d := detail(t, m, caller.ID); len(d.Queue) != 0 || len(conv.Sends()) != 0 {
			t.Fatalf("queue %q, sends %q", queueTexts(d), conv.Sends())
		}
	})
	t.Run("busy creator", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		caller, conv := busySession(t, m, prov)
		target := namedProject(t, m, "Target")
		_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, target))
		mustSubmit(t, m, caller.ID, "second", mustUUID(t), ModeQueue, SubmissionQueued)
		child.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the end note", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return len(m.sessions[caller.ID].childNotes) == 1
		})
		if got := queueTexts(detail(t, m, caller.ID)); got != "second" {
			t.Fatalf("busy creator queue = %q", got)
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
		if sends := waitSends(t, conv, 2); !slices.Equal(sends, []string{"first", "second"}) {
			t.Fatalf("creator sends = %q", sends)
		}
		if got := queueTexts(detail(t, m, caller.ID)); got != wakePrompt {
			t.Fatalf("queue after the turn = %q", got)
		}
		// The owner's turn takes the note through the prompt hook.
		if note := conv.Request().Hooks.Prompt(t.Context()); note == "" {
			t.Fatal("no note for the owner's turn")
		}
		conv.EmitTurn(agentapi.TurnWorking, "")
		conv.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the wake turn dropped", func() bool { return len(detail(t, m, caller.ID).Queue) == 0 })
		if sends := conv.Sends(); len(sends) != 2 {
			t.Fatalf("a wake turn without notes was sent: %q", sends)
		}
	})
}

// A Thread on its own branch starts its child from that branch; the child
// is told not to push, and its end note tells the creator to merge it.
func TestCreateTaskChildMergesIntoCreatorBranch(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	caller, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "Parent", Place: &PlaceRequest{Mode: placeWorktree}})
	if err != nil {
		t.Fatal(err)
	}
	conv := ts.prov.Last()
	parent := caller.Worktree.Branch

	res := spawnCall(t, conv, agentapi.HostToolCall{CallID: "child", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, project))})
	if res.Failed || !strings.Contains(res.Text, "Its branch starts from yours ("+parent+")") {
		t.Fatalf("spawn = %+v", res)
	}
	sum, err := ts.m.Summary(startedTask.FindStringSubmatch(res.Text)[1])
	if err != nil {
		t.Fatal(err)
	}
	child := taskConv(t, ts.prov, sum.ID)
	ts.m.mu.Lock()
	base := ts.m.sessions[sum.ID].place.Base
	ts.m.mu.Unlock()
	instr := child.Request().Instructions
	if base != parent || !strings.Contains(instr, "Do not push, open a pull or merge request") || !strings.Contains(instr, "merges "+sum.Worktree.Branch+" into "+parent) {
		t.Fatalf("child base %q, instructions %q", base, instr)
	}

	child.EmitTurn(agentapi.TurnCompleted, "")
	var note string
	waitUntil(t, "the end note", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		if s := ts.m.sessions[caller.ID]; len(s.childNotes) > 0 {
			note = s.childNotes[0].text
		}
		return note != ""
	})
	if !strings.Contains(note, "run `git merge "+sum.Worktree.Branch+"` in your folder") {
		t.Fatalf("end note = %q", note)
	}

	explicit, _ := spawnOK(t, ts.m, ts.prov, conv, "explicit", fmt.Sprintf(`{"project":%q,"prompt":"p","base":"feature"}`, project))
	if ins := taskConv(t, ts.prov, explicit.ID).Request().Instructions; strings.Contains(ins, "Do not push,") {
		t.Fatalf("an explicit base still merges into the creator: %q", ins)
	}

	wantDeny := fmt.Sprintf("uam: this thread's branch %s is merged by the thread that started it, so it is not pushed; commit and say what you committed.", sum.Worktree.Branch)
	ts.m.mu.Lock()
	childSession := ts.m.sessions[sum.ID]
	explicitSession := ts.m.sessions[explicit.ID]
	ts.m.mu.Unlock()

	for _, cmd := range []string{
		"git push",
		"git push -u origin HEAD",
		"git -C . push origin HEAD",
		"git push --force-with-lease origin HEAD",
		"git commit -m ok && git push",
		"echo $(git push)",
		"gh pr create --title x --body y",
		"/usr/bin/gh pr create",
		"gh -R org/repo pr create",
		"gh pr -R org/repo create",
		"glab mr create --fill",
		"glab -R grp/proj mr create",
		"glab mr --repo=grp/proj create",
	} {
		got := ts.m.preToolUse(t.Context(), childSession, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": cmd}})
		if got.Deny != wantDeny {
			t.Errorf("child %q: deny = %q, want %q", cmd, got.Deny, wantDeny)
		}
	}
	for _, cmd := range []string{
		"git status",
		"git commit -m 'never git push or gh pr create'",
		"gh pr view 12",
		"gh pr list",
		"glab mr view 12",
		"glab mr list",
		"echo git push",
	} {
		if got := ts.m.preToolUse(t.Context(), childSession, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": cmd}}); got.Deny != "" {
			t.Errorf("child %q unexpectedly refused: %s", cmd, got.Deny)
		}
	}
	for _, cmd := range []string{"git push -u origin HEAD", "gh pr create --fill"} {
		if got := ts.m.preToolUse(t.Context(), explicitSession, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": cmd}}); got.Deny != "" {
			t.Errorf("explicit-base child %q refused: %s", cmd, got.Deny)
		}
	}
}

// A creator on a branch uam made in the shared Project folder passes its
// branch to a child, and merges it back, only while the folder is read to be
// on that branch: a detached HEAD is not its branch.
func TestCreateTaskChildBaseNeedsCreatorOnItsBranch(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	repo, project := switchProject(t, ts)
	caller, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "Parent", Place: &PlaceRequest{Mode: placeBranch}})
	if err != nil {
		t.Fatal(err)
	}
	conv := ts.prov.Last()
	baseOf := func(id string) string {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return ts.m.sessions[id].place.Base
	}
	merges := func(id string) bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		branch, _ := ts.m.mergesIntoCreatorLocked(ts.m.sessions[id])
		return branch != ""
	}
	onBranch, _ := spawnOK(t, ts.m, ts.prov, conv, "on", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, project))
	if baseOf(onBranch.ID) != caller.Branch || !merges(onBranch.ID) {
		t.Fatalf("child of a creator on its branch: base %q, merges %v", baseOf(onBranch.ID), merges(onBranch.ID))
	}
	gitIn(t, repo, "checkout", "-q", "--detach")
	ts.m.refreshBranches(t.Context(), true, project)
	if merges(onBranch.ID) {
		t.Fatal("the creator merges a child back while the folder is detached")
	}
	detached, _ := spawnOK(t, ts.m, ts.prov, conv, "detached", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, project))
	if base := baseOf(detached.ID); base == caller.Branch || merges(detached.ID) {
		t.Fatalf("child of a detached creator: base %q, merges %v", base, merges(detached.ID))
	}
}
