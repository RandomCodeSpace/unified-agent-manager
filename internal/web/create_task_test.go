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
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// A host tool call made for another Thread is refused before anything runs.
func TestHostToolCallsOfAnotherThreadAreRefused(t *testing.T) {
	t.Parallel()
	m := &Manager{}
	call := agentapi.HostToolCall{TaskID: "other", CallID: "c"}
	if _, err := m.startSpawn(t.Context(), "mine", call); err == nil || err.Error() != "the call does not belong to this thread" {
		t.Fatalf("uam_create_task: %v", err)
	}
	if res := charts.New(core{m}).Call(t.Context(), "mine", call); !res.Failed || res.Text != "the call does not belong to this thread" {
		t.Fatalf("uam_chart: %+v", res)
	}
}

// The stored records refuse a Thread past its creator's cap of active ones,
// naming both; settled and archived records do not count.
func TestSpawnRoomRefusesPastTheCap(t *testing.T) {
	t.Parallel()
	cfg := &store.Config{Sessions: map[string]store.SessionRecord{
		"settled":  {Web: &store.WebState{SpawnedBy: "parent", Stage: StageSettled}},
		"archived": {Web: &store.WebState{SpawnedBy: "parent", Stage: StageArchived}},
	}}
	rec := store.SessionRecord{Web: &store.WebState{SpawnedBy: "parent"}}
	for i := range maxSpawns {
		if err := spawnRoom(cfg, rec); err != nil {
			t.Fatalf("spawn %d refused: %v", i, err)
		}
		cfg.Sessions[fmt.Sprint(i)] = rec
	}
	want := fmt.Sprintf("thread parent already has %d active threads it started", maxSpawns)
	if err := spawnRoom(cfg, rec); err == nil || err.Error() != want {
		t.Fatalf("past the cap = %v", err)
	}
}

// spawnCall calls uam_create_task from conv's Task as an adapter would, and
// starts the Thread on the owner's launch card when one shows.
func spawnCall(t *testing.T, m *Manager, conv *agenttest.Conversation, call agentapi.HostToolCall) agentapi.HostToolResult {
	t.Helper()
	res, _ := launchAnswered(t, m, conv, call, launchStart)
	return res
}

// launchAnswered calls uam_create_task from conv's Task, answers the launch
// card with choice when it shows, and returns the result and the card ("" ID
// when none showed).
func launchAnswered(t *testing.T, m *Manager, conv *agenttest.Conversation, call agentapi.HostToolCall, choice string) (agentapi.HostToolResult, agentapi.Interaction) {
	t.Helper()
	call.Name = createTaskToolName
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		res, err := conv.CallTool(context.Background(), call)
		if err != nil {
			res = agentapi.HostToolResult{Text: err.Error(), Failed: true}
		}
		done <- res
	}()
	id := conv.Request().SessionID
	var card agentapi.Interaction
	deadline := time.After(time.Minute) // only ends a hang
	for {
		select {
		case res := <-done:
			return res, card
		case <-deadline:
			t.Fatalf("uam_create_task %s did not return", call.CallID)
		case <-time.After(2 * time.Millisecond):
		}
		if card.ID != "" {
			continue
		}
		m.mu.Lock()
		for _, ix := range m.sessions[id].asks.all {
			if ix.ToolCallID == call.CallID && ix.Title == "Start a new thread" && ix.State == agentapi.InteractionPending {
				card = ix.Interaction
			}
		}
		m.mu.Unlock()
		if card.ID != "" {
			answer := agentapi.Answer{Answers: [][]string{{choice}}}
			if choice == "" {
				answer = agentapi.Answer{Reject: true}
			}
			if _, err := m.Answer(id, card.ID, answer); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func toolNames(tools []agentapi.HostTool) []string {
	var out []string
	for _, t := range tools {
		out = append(out, t.Name)
	}
	return out
}

// plainTaskTools are the tools of a Task that may create Tasks.
var plainTaskTools = []string{createTaskToolName, addProjectToolName, approvalTool.Name, charts.ToolName, publishToolName, uamToolName}

// startedTask is the Task ID a uam_create_task result names.
var startedTask = regexp.MustCompile(`^Started thread ([0-9a-f-]{36})\b`)

// spawnOK requires a uam_create_task call to create its Task within the
// call, and returns that Task and its conversation.
func spawnOK(t *testing.T, m *Manager, prov *agenttest.Provider, conv *agenttest.Conversation, callID, args string) (SessionSummary, *agenttest.Conversation) {
	t.Helper()
	res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: callID, Arguments: json.RawMessage(args)})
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
	res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "refused", Arguments: json.RawMessage(args)})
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
	noErr(t, err)
	return p.ID
}

// uam_create_task's description routes delegation to subagents and leaves a
// new Thread to the owner's request, or to the agent in Allow all; nothing in it
// sells a Thread for keeping changes apart or for work outside the folder.
func TestCreateTaskDescriptionRoutesDelegationToSubagents(t *testing.T) {
	t.Parallel()
	// Only the main agent may start or message Threads (the adapter refuses subagents).
	if !approvalTool.MainAgentOnly || !createTaskTool.MainAgentOnly || !addProjectTool.MainAgentOnly || !sendTool.MainAgentOnly {
		t.Fatal("project, launch and messaging tools must be main-agent-only")
	}
	d := createTaskTool.Description
	for _, want := range []string{
		"UAM handles required confirmations. Do not ask again with ask_user.",
		"You can start a new thread only while fewer than 5 threads you started are active; settling or archiving one frees its place.",
		"Use this when the owner explicitly requests a new thread, or in Allow all when you decide that work needs its own conversation.",
		"To delegate, split or parallelize work, or when the owner says agents or subagents, use the task tool instead: subagents run inside this thread.",
		"Delegate, parallel and agents never mean a new thread.",
		"In Allow all, work directly across projects for ordinary edits. Use uam_add_project to register a folder without starting a thread.",
		"In another project it runs by default in that project's own folder; pass worktree true for a worktree.",
	} {
		if !strings.Contains(d, want) {
			t.Errorf("description lacks %q", want)
		}
	}
	for _, gone := range []string{"a change that requires a thread", "Use it for any change outside", "stay apart", "its own git worktree", "tell the owner or ask whether"} {
		if strings.Contains(d, gone) {
			t.Errorf("description still says %q", gone)
		}
	}
}

// A Task starts a Task in an existing Project, named by its ID or its exact
// name: the prompt is its first message, it starts in safe mode whatever
// the Task defaults say, and it records its creator but does not get the tool.
func TestCreateTaskStartsATaskInAnExistingProject(t *testing.T) {
	t.Parallel()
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
	if req := child.Request(); !slices.Equal(toolNames(req.Tools), []string{addProjectToolName, approvalTool.Name, charts.ToolName, publishToolName, uamToolName}) || req.CallTool == nil {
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
	t.Parallel()
	m, prov, _ := newTestManager(t)
	_, conv := createSession(t, m, prov)
	a, b := namedProject(t, m, "Twin"), namedProject(t, m, "Twin")
	dir := t.TempDir()
	target, err := m.AddProject(dir, "Target")
	noErr(t, err)
	for name, tc := range map[string]struct{ args, want string }{
		"unknown project":   {`{"project":"Nowhere","prompt":"p"}`, `no project has the ID or name "Nowhere"`},
		"ambiguous name":    {`{"project":"Twin","prompt":"p"}`, "2 projects are named \"Twin\""},
		"project directory": {fmt.Sprintf(`{"project":%q,"prompt":"p"}`, dir), "no project has the ID or name"},
		"no project":        {`{"prompt":"p"}`, "give a project or a path"},
		"project and path":  {`{"project":"Target","path":"/tmp","prompt":"p"}`, "give project or path, not both"},
		"path argument":     {fmt.Sprintf(`{"project":%q,"prompt":"p","dir":"/tmp"}`, target.ID), `unknown field "dir"`},
		"blank prompt":      {`{"project":"Target","prompt":"  \n"}`, "prompt is required"},
		"long prompt":       {fmt.Sprintf(`{"project":"Target","prompt":%q}`, strings.Repeat("x", feature.MaxFirstMessage+1)), "longer than 16384 bytes"},
		"control in prompt": {`{"project":"Target","prompt":"ring\u0007"}`, "control character"},
		"carriage return":   {`{"project":"Target","prompt":"a\r\nb"}`, "control character"},
		"long name":         {fmt.Sprintf(`{"project":"Target","prompt":"p","name":%q}`, strings.Repeat("n", maxNameRunes+1)), "name is longer than"},
		"not an object":     {`["Target"]`, "invalid arguments"},
		"model not offered": {`{"project":"Target","prompt":"p","model":"nope"}`, `model "nope" is not one the owner enabled`},
		"base alone":        {`{"project":"Target","prompt":"p","base":"main"}`, "base is only for a worktree"},
	} {
		t.Run(name, func(t *testing.T) { spawnRefused(t, m, prov, conv, tc.args, tc.want) })
	}
	res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "twin", Arguments: json.RawMessage(`{"project":"Twin","prompt":"p"}`)})
	if !strings.Contains(res.Text, a) || !strings.Contains(res.Text, b) {
		t.Fatalf("an ambiguous name does not list the matching ids: %q", res.Text)
	}
}

// A Thread an agent starts with no model runs on its creator's model and
// effort; a named model or effort wins, and a creator's model the owner hid
// falls back to the New threads default, which the result names.
func TestCreateTaskInheritsTheCreatorsModel(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels([]agentapi.Model{{ID: "auto", Name: "Auto"}, {ID: "good", Name: "Good", Efforts: []string{"low", "high"}}, {ID: "other", Name: "Other"}}, nil)
	m := startManager(t, openTestStore(t), prov)
	target := namedProject(t, m, "Target")
	_, err := m.UpdateSettings(SettingsPatch{TaskDefaults: &TaskDefaults{Provider: "fake", Model: "other", Mode: "safe"}})
	noErr(t, err)
	creator, err := m.Create(CreateRequest{Provider: "fake", ProjectID: target, Model: "good", Effort: "high"})
	noErr(t, err)
	conv := taskConv(t, prov, creator.ID)
	spawn := func(callID, args string) (SessionSummary, string) {
		t.Helper()
		res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: callID, Arguments: json.RawMessage(args)})
		match := startedTask.FindStringSubmatch(res.Text)
		if res.Failed || match == nil {
			t.Fatalf("uam_create_task %s = %+v", args, res)
		}
		sum, err := m.Summary(match[1])
		noErr(t, err)
		return sum, res.Text
	}

	if sum, text := spawn("inherit", `{"project":"Target","prompt":"p"}`); sum.Model != "good" || sum.Effort != "high" || !strings.Contains(text, "It runs on this thread's model and effort.") {
		t.Fatalf("no model or effort = %s/%s, %q", sum.Model, sum.Effort, text)
	}
	if sum, text := spawn("effort", `{"project":"Target","prompt":"p","effort":"low"}`); sum.Model != "good" || sum.Effort != "low" || !strings.Contains(text, "It runs on this thread's model.") {
		t.Fatalf("named effort = %s/%s, %q", sum.Model, sum.Effort, text)
	}
	// Naming the creator's own model without an effort keeps the creator's effort.
	if sum, text := spawn("same-model", `{"project":"Target","prompt":"p","model":"good"}`); sum.Model != "good" || sum.Effort != "high" || !strings.Contains(text, "It runs on this thread's model and effort.") {
		t.Fatalf("creator's model named = %s/%s, %q", sum.Model, sum.Effort, text)
	}
	if sum, text := spawn("model", `{"project":"Target","prompt":"p","model":"other"}`); sum.Model != "other" || sum.Effort != "" || strings.Contains(text, "this thread's model") {
		t.Fatalf("named model = %s/%s, %q", sum.Model, sum.Effort, text)
	}
	_, err = m.UpdateSettings(SettingsPatch{HiddenModels: map[string][]string{"fake": {"good"}}})
	noErr(t, err)
	if sum, text := spawn("hidden", `{"project":"Target","prompt":"p"}`); sum.Model != "other" || sum.Effort != "" || !strings.Contains(text, "This thread's model, good, is hidden in Settings or not offered, so it runs on other.") {
		t.Fatalf("creator's model hidden = %s/%s, %q", sum.Model, sum.Effort, text)
	}
}

// A model is checked as Create checks it; without one, the Task starts with
// the model the browser's New task picks: the Task defaults' model unless
// it is hidden, else auto.
func TestCreateTaskModel(t *testing.T) {
	t.Parallel()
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
	// The hidden default is never swapped unsaid: the card and the result name it.
	swap := "The default model for new threads, good, is hidden in Settings or not offered, so it runs on auto."
	res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "call-3", Arguments: json.RawMessage(`{"project":"Target","prompt":"p"}`)}, launchStart)
	if res.Failed || !strings.Contains(res.Text, " on auto ") || !strings.Contains(res.Text, swap) || !strings.Contains(card.Questions[0].Text, "on Auto? "+swap) {
		t.Fatalf("model with the default hidden = %+v, card %+v", res, card)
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

// A Thread in its creator's git Project starts on a new branch in its own
// worktree unless the call passes worktree false; base picks the branch it
// starts from; a subfolder path is named within the worktree. A Thread in
// another Project runs in that Project's folder unless the call passes
// worktree true. A Project outside git runs in its folder.
func TestCreateTaskInNewWorktree(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	creatorIn := func(projectID string) *agenttest.Conversation {
		t.Helper()
		sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: projectID, Name: "creator"})
		noErr(t, err)
		return taskConv(t, ts.prov, sum.ID)
	}
	conv := creatorIn(project)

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

	_, other := createSession(t, ts.m, ts.prov)
	res := spawnCall(t, ts.m, other, agentapi.HostToolCall{CallID: "other", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, project))})
	waitSpawns(t, ts.m)
	if res.Failed || !strings.Contains(res.Text, "in the project's own folder (another project; pass worktree true for a worktree)") {
		t.Fatalf("another project's default = %+v", res)
	}
	if sum, _ := spawnOK(t, ts.m, ts.prov, other, "other-worktree", fmt.Sprintf(`{"project":%q,"prompt":"p","worktree":true}`, project)); sum.Worktree.Path == "" || sum.Workdir != sum.Worktree.Path {
		t.Fatalf("another project with worktree true = %+v", sum)
	}
	for _, s := range ts.m.List() {
		if s.ProjectID == project && s.SpawnedBy != "" && s.Worktree.Path == "" && s.Workdir != repo {
			t.Fatalf("a thread in the project's folder works in %s", s.Workdir)
		}
	}

	plain := namedProject(t, ts.m, "Plain")
	res = spawnCall(t, ts.m, creatorIn(plain), agentapi.HostToolCall{CallID: "plain", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, plain))})
	if res.Failed || !strings.Contains(res.Text, "not a git repository, so no worktree") {
		t.Fatalf("a project outside git = %+v", res)
	}
}

// The launch card says where the new Thread works: a new worktree, the
// shared Project folder, a No Project caller's own folder, or a new folder.
func TestCreateTaskLaunchCardNamesTheFolder(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	_, conv := createSession(t, ts.m, ts.prov)
	scratch := scratchOf(t, ts.m).ID
	scratchConv := taskConv(t, ts.prov, newScratchThread(t, ts.m, ts.prov).ID)
	for _, tc := range []struct {
		name, args, want string
		conv             *agenttest.Conversation
	}{
		{"worktree", fmt.Sprintf(`{"project":%q,"prompt":"p","worktree":true}`, project), ", in a new worktree, in Safe mode", conv},
		{"other-project", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, project), ", not this thread's project, in the shared Project folder, in Safe mode", conv},
		{"folder", fmt.Sprintf(`{"project":%q,"prompt":"p","worktree":false}`, project), ", in the shared Project folder, in Safe mode", conv},
		{"new-folder", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, scratch), ", not this thread's project, in a new folder of its own, in Safe mode", conv},
		{"caller-folder", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, scratch), "), in this thread's folder, in Safe mode", scratchConv},
	} {
		// A Project other than the caller's offers Decline; No Project keeps subagents.
		refuse := launchSubagents
		if tc.name == "worktree" || tc.name == "folder" || tc.name == "other-project" {
			refuse = launchDecline
		}
		_, card := launchAnswered(t, ts.m, tc.conv, agentapi.HostToolCall{CallID: tc.name, Arguments: json.RawMessage(tc.args)}, refuse)
		if len(card.Questions) != 1 || !strings.Contains(card.Questions[0].Text, tc.want) {
			t.Errorf("%s: card = %+v; want %q", tc.name, card, tc.want)
		}
		waitSpawns(t, ts.m)
	}
}

// No Project makes each Thread a folder, so none of them gets a worktree.
func TestCreateTaskInNoProjectRefusesAWorktree(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	_, conv := createSession(t, ts.m, ts.prov)
	spawnRefused(t, ts.m, ts.prov, conv, fmt.Sprintf(`{"project":%q,"prompt":"p","worktree":true}`, scratchOf(t, ts.m).ID), "a thread in No Project cannot have a worktree")
}

// The cap counts again once the owner answered: Threads may have started
// while the card waited.
func TestCreateTaskCapReachedWhileTheCardWaits(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, openTestStore(t), prov)
	caller, conv := createSession(t, m, prov)
	namedProject(t, m, "Target")
	opens := len(prov.Opens())
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		res, _ := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: createTaskToolName, CallID: "late", Arguments: json.RawMessage(`{"project":"Target","prompt":"p"}`)})
		done <- res
	}()
	var card string
	waitUntil(t, "launch card", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		for _, ix := range m.sessions[caller.ID].asks.all {
			if ix.ToolCallID == "late" && ix.State == agentapi.InteractionPending {
				card = ix.ID
			}
		}
		return card != ""
	})
	m.mu.Lock()
	m.spawns = map[string]*pendingSpawn{}
	for range maxSpawns {
		m.spawns[mustUUID(t)] = &pendingSpawn{creator: caller.ID}
	}
	m.mu.Unlock()
	_, err := m.Answer(caller.ID, card, agentapi.Answer{Answers: [][]string{{launchStart}}})
	noErr(t, err)
	if res := <-done; !res.Failed || !strings.Contains(res.Text, "already has 5 active threads it started") {
		t.Fatalf("past the cap = %+v", res)
	}
	m.mu.Lock()
	n := len(m.spawns)
	m.mu.Unlock()
	if n != maxSpawns || len(prov.Opens()) != opens {
		t.Fatalf("a refused launch took a place (%d) or opened a conversation", n)
	}
}

// A Task has at most maxSpawns active Tasks it started, counted over the
// stored records: a call past it is refused with no launch card, settling,
// archiving or deleting one frees its place, and the count survives a
// restart.
func TestCreateTaskCap(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	caller, conv := createSession(t, m, prov)
	namedProject(t, m, "Target")
	const full = "already has 5 active threads it started"
	refusedUnasked := func(callID string) {
		t.Helper()
		res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: callID, Arguments: json.RawMessage(`{"project":"Target","prompt":"p"}`)}, launchStart)
		if !res.Failed || !strings.Contains(res.Text, full) || !strings.Contains(res.Text, "an agent can start a new thread only while fewer than 5 it started are active; settle or archive one") || card.ID != "" {
			t.Fatalf("past the cap = %+v, card %+v", res, card)
		}
	}
	first, firstConv := spawnOK(t, m, prov, conv, "call-0", `{"project":"Target","prompt":"p"}`)
	var convs []*agenttest.Conversation
	for i := 1; i < maxSpawns; i++ {
		sum, child := spawnOK(t, m, prov, conv, fmt.Sprintf("call-%d", i), `{"project":"Target","prompt":"p"}`)
		if sum.SpawnedBy != caller.ID {
			t.Fatalf("call %d = %+v", i, sum)
		}
		convs = append(convs, child)
	}
	if first.SpawnedBy != caller.ID {
		t.Fatalf("first created task = %+v", first)
	}
	refusedUnasked("full-1")

	firstConv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Settle(first.ID); err != nil {
		t.Fatal(err)
	}
	if res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "after-settle", Arguments: json.RawMessage(`{"project":"Target","prompt":"p"}`)}); res.Failed || !strings.Contains(res.Text, "You can start 0 more.") {
		t.Fatalf("after a settle = %+v", res)
	}
	refusedUnasked("full-2")
	convs[0].EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Archive(convs[0].Request().SessionID); err != nil {
		t.Fatal(err)
	}
	spawnOK(t, m, prov, conv, "after-archive", `{"project":"Target","prompt":"p"}`)
	refusedUnasked("full-3")

	noErr(t, m.Shutdown(context.Background()))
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
	spawnRefused(t, m, prov, conv, `{"project":"Target","prompt":"p"}`, full)
	// In Allow all, a refused launch must not create its missing Project.
	setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeYolo })
	dir := filepath.Join(t.TempDir(), "past-cap")
	spawnRefused(t, m, prov, conv, fmt.Sprintf(`{"path":%q,"prompt":"p"}`, dir), full)
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("launch past the cap created a folder: %v", err)
	}
}

// With automatic launch off, every call shows a launch card, whatever the
// caller's mode: it names the Project by name and folder (and that it is
// another one), the new Thread's mode, model and first message. Use subagents
// instead, the first choice, refuses it and starts nothing, sending the agent
// to the task tool; Start thread starts it.
func TestCreateTaskLaunchCardInEveryModeWithAutoLaunchOff(t *testing.T) {
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels([]agentapi.Model{{ID: "auto", Name: "Auto"}, {ID: "good", Name: "Good"}}, nil)
	m := startManager(t, openTestStore(t), prov)
	caller, conv := createSession(t, m, prov)
	namedProject(t, m, "Elsewhere")
	_, err := m.UpdateSettings(SettingsPatch{AllowAllLaunch: new(false)})
	noErr(t, err)
	for _, tc := range []struct {
		name, mode, shows string
		set               func(*webSession)
	}{
		{"safe", "safe", "in Safe mode", func(s *webSession) {}},
		{"assisted", "safe", "in Safe mode", func(s *webSession) { s.mode = store.ModeAssisted }},
		{"allow-all", "yolo", "in Allow all mode, taken from this thread", func(s *webSession) { s.mode = store.ModeYolo }},
		{"autopilot", "yolo", "in Allow all mode", func(s *webSession) {
			s.mode = store.ModeYolo
			s.execution.state = &agentapi.ExecutionState{Known: true, Mode: "autopilot"}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setSession(m, caller.ID, func(s *webSession) { s.mode, s.execution.state = store.ModeSafe, nil; tc.set(s) })
			opens := len(prov.Opens())
			args := json.RawMessage(`{"project":"Elsewhere","prompt":"fix the\nflaky test","model":"good"}`)
			res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "no-" + tc.name, Arguments: args}, launchDecline)
			// A Thread in another Project offers a plain Decline, not subagents.
			if card.ID == "" || len(card.Questions) != 1 || !slices.Equal(card.Questions[0].Choices, []string{launchDecline, launchStart}) {
				t.Fatalf("card = %+v", card)
			}
			text := card.Questions[0].Text
			for _, want := range []string{`project "Elsewhere" (`, "), not this thread's project", tc.shows, "on Good", "Its first message: fix the flaky test"} {
				if !strings.Contains(text, want) {
					t.Errorf("card %q lacks %q", text, want)
				}
			}
			if !res.Failed || !strings.Contains(res.Text, "the owner declined") || !strings.Contains(res.Text, "do not make this change yourself") || strings.Contains(res.Text, "the task tool") {
				t.Fatalf("decline = %+v", res)
			}
			waitSpawns(t, m)
			if len(prov.Opens()) != opens {
				t.Fatal("a refused launch opened a conversation")
			}
			sum, _ := spawnOK(t, m, prov, conv, "yes-"+tc.name, string(args))
			if sum.Mode != tc.mode || sum.Model != "good" {
				t.Fatalf("started = %+v", sum)
			}
		})
	}
	// Projects of the same name differ by their folder, the home folder as ~.
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, "twin", "elsewhere")
	noErr(t, os.MkdirAll(dir, 0o750))
	twin, err := m.AddProject(dir, "Elsewhere")
	noErr(t, err)
	args := json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, twin.ID))
	if res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "twin", Arguments: args}, launchDecline); len(card.Questions) != 1 || !strings.Contains(card.Questions[0].Text, `project "Elsewhere" (~/twin/elsewhere), not this thread's project`) {
		t.Fatalf("twin project card %+v, result %+v", card, res)
	}
	setSession(m, caller.ID, func(s *webSession) { s.mode, s.execution.state = store.ModeSafe, nil })
	if _, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "own", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))}, launchStart); strings.Contains(card.Questions[0].Text, "not this thread's project") {
		t.Fatalf("own project card %q", card.Questions[0].Text)
	}
}

func TestCreateTaskRejectIsNotARequestForSubagents(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	_, err := m.UpdateSettings(SettingsPatch{AllowAllLaunch: new(false)})
	noErr(t, err)
	res, _ := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "reject", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"work"}`, caller.ProjectID))}, "")
	if !res.Failed || !strings.Contains(res.Text, "Do not retry or delegate") || len(m.List()) != 1 {
		t.Fatalf("rejection: %+v", res)
	}
}

// In Allow all one owner message starts several Threads, whatever its words:
// no call shows a card, and the cap on active ones still ends the row. With
// the setting off, or in another mode, each one shows its card.
func TestCreateTaskAllowAllStartsSeveralThreads(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	other := namedProject(t, m, "Elsewhere")
	args := json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"work"}`, other))
	mustSubmit(t, m, caller.ID, "Get these four parts done", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	mustSubmit(t, m, caller.ID, "The last one is small", mustUUID(t), ModeSteer, SubmissionAccepted)
	for i := range maxSpawns {
		res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: fmt.Sprintf("call-%d", i), Arguments: args}, "")
		if res.Failed || card.ID != "" {
			t.Fatalf("Thread %d: card %q, result %+v", i+1, card.ID, res)
		}
	}
	res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "past", Arguments: args}, launchStart)
	if !res.Failed || !strings.Contains(res.Text, "already has 5 active threads it started") || card.ID != "" {
		t.Fatalf("past the cap: card %q, result %+v", card.ID, res)
	}
	waitSpawns(t, m)
	for _, sum := range m.List() {
		if sum.SpawnedBy == caller.ID {
			if sum.Mode != "yolo" {
				t.Fatalf("started = %+v", sum)
			}
			taskConv(t, prov, sum.ID).EmitTurn(agentapi.TurnCompleted, "")
			_, err := m.Settle(sum.ID)
			noErr(t, err)
		}
	}
	for name, off := range map[string]func(){
		"switch-off": func() {
			_, err := m.UpdateSettings(SettingsPatch{AllowAllLaunch: new(false)})
			noErr(t, err)
		},
		"assisted": func() {
			_, err := m.UpdateSettings(SettingsPatch{AllowAllLaunch: new(true)})
			noErr(t, err)
			setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeAssisted })
		},
	} {
		setSession(m, caller.ID, func(s *webSession) { s.mode = store.ModeYolo })
		off()
		for i := range 2 {
			if res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: fmt.Sprintf("%s-%d", name, i), Arguments: args}, ""); !res.Failed || card.ID == "" {
				t.Fatalf("%s: card %q, result %+v", name, card.ID, res)
			}
		}
	}
}

// Automatic launches cover both own and other Projects. Another mode,
// a budget or the switch off still shows the card.
func TestCreateTaskAllowAllLaunchSkipsTheCard(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	other := namedProject(t, m, "Elsewhere")
	cross := fmt.Sprintf(`{"project":%q,"prompt":"p"}`, other)
	own := fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID)
	for _, tc := range []struct {
		name, args string
		on         bool
		set        func(*webSession)
		card       bool
	}{
		{"switch-off", cross, false, func(s *webSession) { s.mode = store.ModeYolo }, true},
		{"safe", cross, true, func(s *webSession) {}, true},
		{"own-project", own, true, func(s *webSession) { s.mode = store.ModeYolo }, false},
		{"assisted", cross, true, func(s *webSession) { s.mode = store.ModeAssisted }, true},
		{"unknown", cross, true, func(s *webSession) { s.mode, s.modeChange.unknown = store.ModeYolo, true }, true},
		{"budget", cross, true, func(s *webSession) { s.mode, s.budget.limit.Credits = store.ModeYolo, 50 }, true},
		{"skips", cross, true, func(s *webSession) { s.mode = store.ModeYolo }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m.mu.Lock()
			m.settings.AllowAllLaunch = tc.on
			m.mu.Unlock()
			setSession(m, caller.ID, func(s *webSession) {
				s.mode, s.modeChange.unknown, s.budget.limit = store.ModeSafe, false, store.Budget{}
				tc.set(s)
			})
			start := launchStart
			if tc.name == "budget" {
				start = launchOutside
			}
			res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: tc.name, Arguments: json.RawMessage(tc.args)}, start)
			if (card.ID != "") != tc.card || res.Failed || !startedTask.MatchString(res.Text) {
				t.Fatalf("card shown %v, want %v; result %+v", card.ID != "", tc.card, res)
			}
			waitSpawns(t, m)
			id := startedTask.FindStringSubmatch(res.Text)[1]
			taskConv(t, prov, id).EmitTurn(agentapi.TurnCompleted, "")
			_, err := m.Settle(id)
			noErr(t, err)
		})
	}
}

// A Task created by the tool keeps its creator and stays without the tool
// across a restart.
func TestCreateTaskSpawnedBySurvivesARestart(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	caller, conv := createSession(t, m, prov)
	child, childConv := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))
	childConv.EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, m.Shutdown(context.Background()))
	m = startManager(t, st, prov)
	if sum, err := m.Summary(child.ID); err != nil || sum.SpawnedBy != caller.ID {
		t.Fatalf("after a restart: %+v, %v", sum, err)
	}
	mustSubmit(t, m, child.ID, "again", mustUUID(t), ModeSend, SubmissionAccepted)
	if req := prov.Last().Request(); req.SessionID != child.ID || !slices.Equal(toolNames(req.Tools), []string{addProjectToolName, approvalTool.Name, charts.ToolName, publishToolName, uamToolName}) {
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
	t.Parallel()
	prov := newScripted("fake")
	m := startManager(t, openTestStore(t), prov)
	caller, conv := createSession(t, m, prov.Provider)
	prov.script(func(p *scriptedProvider) {
		p.onOpen = func(agentapi.OpenRequest) error { return errors.New("the key variable is unset") }
	})
	res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "call-1", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))})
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
	t.Parallel()
	prov := newScripted("fake")
	m := startManager(t, openTestStore(t), prov)
	caller, conv := createSession(t, m, prov.Provider)
	m.mu.Lock()
	m.spawnWait = 10 * time.Millisecond
	m.mu.Unlock()
	release := blockSpawnOpens(prov)
	res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "call-1", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"later"}`, caller.ProjectID))})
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
	t.Parallel()
	prov := newScripted("fake")
	st := openTestStore(t)
	m := startManager(t, st, prov)
	caller, conv := createSession(t, m, prov.Provider)
	m.mu.Lock()
	m.spawnWait = 10 * time.Millisecond
	m.mu.Unlock()
	entered := make(chan struct{}, 1)
	release := make(chan error, 1)
	prov.script(func(p *scriptedProvider) {
		p.onOpen = func(agentapi.OpenRequest) error {
			select {
			case entered <- struct{}{}:
			default:
			}
			return <-release
		}
	})
	if res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "call-1", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, caller.ProjectID))}); !strings.Contains(res.Text, "still opening") {
		t.Fatalf("slow create = %+v", res)
	}
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("spawn never reached provider Open before shutdown")
	}
	stopped := make(chan error, 1)
	go func() { stopped <- m.Shutdown(context.Background()) }()
	waitUntil(t, "shutdown to begin", m.isClosed)
	release <- nil
	noErr(t, <-stopped)
	cfg, err := st.Load()
	noErr(t, err)
	for _, rec := range cfg.Sessions {
		if rec.Web != nil && rec.Web.SpawnedBy != "" {
			t.Fatalf("a create during shutdown left a record: %+v", rec)
		}
	}
}

// Only an active Task may start one.
func TestCreateTaskRefusedWhenTheCallerIsNotActive(t *testing.T) {
	t.Parallel()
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
	t.Parallel()
	working := SessionSummary{State: StateWorking}
	for _, tc := range []struct {
		name          string
		before, after SessionSummary
		want          string
	}{
		{"completed", working, SessionSummary{State: StateCompleted, Diff: &DiffStat{Files: 3}}, "ended its turn: completed. Files changed: 3."},
		{"failed", working, SessionSummary{State: StateFailed}, "ended its turn: failed."},
		{"stopped", working, SessionSummary{State: StateCancelled}, "ended its turn: stopped."},
		{"owner", working, SessionSummary{State: StateCancelled, StopReason: stopOwner}, "ended its turn: stopped by the owner."},
		{"budget", working, SessionSummary{State: StateCancelled, Budget: &BudgetView{Reached: true}}, "ended its turn: stopped at its spending limit."},
		{"settled", SessionSummary{State: StateCompleted}, SessionSummary{State: StateCompleted, Stage: StageSettled}, "was settled."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			parent := &webSession{id: "parent"}
			child := &webSession{id: "child", name: "Fix login", origin: threadOrigin{spawnedBy: parent.id}, items: threadItems{all: []agentapi.Item{
				{ID: "r", Kind: agentapi.ItemAssistant, Text: "Fixed it."},
				{ID: "s", Kind: agentapi.ItemAssistant, Text: "subagent", AgentID: "sub"},
			}}}
			m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent, child.id: child}}
			m.childEndLocked(child, tc.before, tc.after)
			want := `uam thread: Thread "Fix login" (child), which you started, ` + tc.want + " Its last reply:\n> Fixed it."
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

// A turn that ends while its subagents still run leaves no note: the reply
// only says what it waits for. The note goes when they have ended, with the
// reply of the turn Copilot then starts.
func TestChildEndNoteWaitsForRunningSubagents(t *testing.T) {
	t.Parallel()
	parent := &webSession{id: "parent"}
	child := &webSession{id: "child", name: "Fix login", origin: threadOrigin{spawnedBy: parent.id}, items: threadItems{all: []agentapi.Item{{ID: "w", Kind: agentapi.ItemAssistant, Text: "Waiting for the subagent."}}}}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent, child.id: child}}
	waiting := SessionSummary{State: StateCompleted, SubagentsRunning: 1}
	m.childEndLocked(child, SessionSummary{State: StateWorking}, waiting)
	if got := m.takeChildNotes(parent); got != "" {
		t.Fatalf("note while a subagent runs = %q", got)
	}
	// The subagent ends and Copilot starts the turn with its result.
	working := SessionSummary{State: StateWorking}
	m.childEndLocked(child, waiting, working)
	child.items.all = append(child.items.all, agentapi.Item{ID: "r", Kind: agentapi.ItemAssistant, Text: "Fixed it."})
	m.childEndLocked(child, working, SessionSummary{State: StateCompleted})
	want := `uam thread: Thread "Fix login" (child), which you started, ended its turn: completed. Its last reply:` + "\n> Fixed it."
	if got := m.takeChildNotes(parent); got != want {
		t.Fatalf("note = %q\nwant %q", got, want)
	}

	// A subagent that ends with no turn after it (stopped by the owner) ends the wait too.
	child2 := &webSession{id: "child2", name: "Fix logout", origin: threadOrigin{spawnedBy: parent.id}}
	m.sessions[child2.id] = child2
	m.childEndLocked(child2, SessionSummary{State: StateWorking}, waiting)
	m.childEndLocked(child2, waiting, SessionSummary{State: StateCompleted})
	if got := m.takeChildNotes(parent); !strings.Contains(got, `"Fix logout" (child2), which you started, ended its turn: completed.`) {
		t.Fatalf("note after the subagent ended alone = %q", got)
	}
}

// The end note bounds the reply, waits for an idle creator's next turn, and
// is not made for other Threads, other changes or an inactive creator.
func TestChildEndNoteBoundsAndScope(t *testing.T) {
	t.Parallel()
	parent := &webSession{id: "parent"}
	child := &webSession{id: "child", origin: threadOrigin{spawnedBy: parent.id}, items: threadItems{all: []agentapi.Item{{Kind: agentapi.ItemAssistant, Text: strings.Repeat("é", maxChildReply)}}}}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent, child.id: child}}
	working, done := SessionSummary{State: StateWorking}, SessionSummary{State: StateCompleted}
	m.childEndLocked(child, working, done)
	note := m.takeChildNotes(parent)
	if !strings.HasPrefix(note, `uam thread: Thread "New thread" (child)`) || len(note) > maxChildReply+250 || !strings.HasSuffix(note, `é… (cut; the uam tool's history {"id": "child"} reads more)`) {
		t.Fatalf("len=%d note=%q", len(note), note[:80])
	}
	child.items.all = nil
	for range maxChildNotes + 3 {
		m.childEndLocked(child, working, done)
	}
	// A newer end note replaces the waiting one.
	if got := strings.Count(m.takeChildNotes(parent), "uam thread:"); got != 1 {
		t.Fatalf("queued %d notes", got)
	}
	for _, tc := range []struct {
		name          string
		change        func()
		before, after SessionSummary
	}{
		{"not created by uam_create_task", func() { child.origin.spawnedBy = "" }, working, done},
		{"routine run", func() { child.origin.spawnedBy, child.origin.routineID = "", "routine" }, working, done},
		{"creator settled", func() { parent.stage = StageSettled }, working, done},
		{"creator deleted", func() { delete(m.sessions, parent.id) }, working, done},
		{"still running", func() {}, working, SessionSummary{State: StateAwaitingPermission}},
		{"was not running", func() {}, done, done},
	} {
		t.Run(tc.name, func(t *testing.T) {
			child.origin.spawnedBy, child.origin.routineID, parent.stage, child.family.turnRan = parent.id, "", StageActive, false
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
	t.Parallel()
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
	want := head + "got the owner's answers to 2 questions.\n" + `"Run rm -rf build?" → Deny` + "\n" + `"Which colour?" → blue`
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
	t.Parallel()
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
	t.Run("stalled creator", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		_, conv := busySession(t, m, prov)
		target := namedProject(t, m, "Target")
		_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, target))
		// A second stall ends the turn as cancelled: nobody stopped it.
		conv.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnCancelled, Error: "No answer from the model for 60 s, again after a retry.", Stalled: true, StallGaveUp: true}})
		child.EmitTurn(agentapi.TurnCompleted, "")
		if sends := waitSends(t, conv, 2); sends[1] != wakePrompt {
			t.Fatalf("creator sends = %q", sends)
		}
	})
	for name, stop := range map[string]func(*Manager, string) error{
		"creator the owner stopped": func(m *Manager, id string) error { _, err := m.Cancel(id); return err },
		"creator stopped at a limit": func(m *Manager, id string) error {
			_, err := m.cancelBecause(id, stopTimeLimit, "Stopped at the routine's time limit (1 min)")
			return err
		},
	} {
		t.Run(name, func(t *testing.T) {
			m, prov, _ := newTestManager(t)
			caller, conv := busySession(t, m, prov)
			target := namedProject(t, m, "Target")
			_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, target))
			if err := stop(m, caller.ID); err != nil {
				t.Fatal(err)
			}
			conv.EmitTurn(agentapi.TurnCancelled, "")
			child.EmitTurn(agentapi.TurnCompleted, "")
			waitUntil(t, "the end note", func() bool {
				m.mu.Lock()
				defer m.mu.Unlock()
				notes := m.sessions[caller.ID].family.childNotes
				return len(notes) == 1 && notes[0].Wake
			})
			if d := detail(t, m, caller.ID); len(d.Queue) != 0 || len(conv.Sends()) != 1 {
				t.Fatalf("a stopped creator was woken: queue %q, sends %q", queueTexts(d), conv.Sends())
			}
		})
	}
	t.Run("without wake", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		caller, conv := createSession(t, m, prov)
		target := namedProject(t, m, "Target")
		_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, target))
		child.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the end note", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return len(m.sessions[caller.ID].family.childNotes) == 1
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
			return len(m.sessions[caller.ID].family.childNotes) == 1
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
	noErr(t, err)
	conv := ts.prov.Last()
	parent := caller.Worktree.Branch

	res := spawnCall(t, ts.m, conv, agentapi.HostToolCall{CallID: "child", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"p"}`, project))})
	if res.Failed || !strings.Contains(res.Text, "Its branch starts from yours ("+parent+")") {
		t.Fatalf("spawn = %+v", res)
	}
	sum, err := ts.m.Summary(startedTask.FindStringSubmatch(res.Text)[1])
	noErr(t, err)
	child := taskConv(t, ts.prov, sum.ID)
	ts.m.mu.Lock()
	base := ts.m.sessions[sum.ID].folder.place.Base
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
		if s := ts.m.sessions[caller.ID]; len(s.family.childNotes) > 0 {
			note = s.family.childNotes[0].Text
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

	// The instruction is all: a push the agent makes anyway is not refused.
	childSession := budgetSession(t, ts.m, sum.ID)
	for _, cmd := range []string{"git push -u origin HEAD", "gh pr create --fill", "glab mr create --fill"} {
		if got := ts.m.preToolUse(t.Context(), childSession, shellUse(cmd)); got.Deny != "" {
			t.Errorf("child %q refused: %s", cmd, got.Deny)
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
	noErr(t, err)
	conv := ts.prov.Last()
	baseOf := func(id string) string {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return ts.m.sessions[id].folder.place.Base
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

func TestLateCreateFailureReachesCreator(t *testing.T) {
	t.Parallel()
	prov := newScripted("fake")
	m := startManager(t, openTestStore(t), prov)
	caller, conv := createSession(t, m, prov.Provider)
	m.mu.Lock()
	m.spawnWait = time.Millisecond
	m.mu.Unlock()
	release := blockSpawnOpens(prov)
	res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "slow", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, caller.ProjectID))})
	if !strings.Contains(res.Text, "still opening") {
		t.Fatalf("result %+v", res)
	}
	release <- errors.New("could not open")
	waitSends(t, conv, 1)
	if note := conv.Request().Hooks.Prompt(t.Context()); !strings.Contains(note, "could not open") {
		t.Fatalf("missing failure: %q", note)
	}
}

func TestChildNotesSurviveRestart(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	_, child := spawnOK(t, m, prov, conv, "child", fmt.Sprintf(`{"project":%q,"prompt":"go"}`, caller.ProjectID))
	child.EmitTurn(agentapi.TurnWorking, "")
	noErr(t, m.Shutdown(t.Context()))
	m2 := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	note := m2.takeChildNotes(m2.sessions[caller.ID])
	if strings.Count(note, "ended its turn: interrupted") != 1 {
		t.Fatalf("restored notes %q", note)
	}
	if got := detail(t, m2, caller.ID).ChildThreads; len(got) != 1 || got[0].CallID != "child" || len(got[0].Events) != 2 || got[0].Events[0].Kind != "started" || got[0].Events[1].End != StateInterrupted {
		t.Fatalf("restored card %+v", got)
	}
}

func TestStartupWakesCreatorForInterruptedChild(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	child, _ := spawnOK(t, m, prov, conv, "child", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, caller.ProjectID))
	noErr(t, m.Shutdown(t.Context()))
	// Recreate the last durable records from before the service was lost.
	if err := st.Update(func(cfg *store.Config) error {
		c := cfg.Sessions[store.Key(prov.Name(), child.ID)]
		c.Web.Turn = StateWorking
		p := cfg.Sessions[store.Key(prov.Name(), caller.ID)]
		p.Web.Turn = StateCompleted
		p.Web.ChildNotes = nil
		p.Web.Queue = nil
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	prov2 := agenttest.NewProvider(prov.Name(), allCaps)
	prov2.AddConversation(caller.ConversationID, nil)
	startManager(t, st, prov2)
	waitUntil(t, "wake turn after crash", func() bool { return prov2.Last() != nil && len(prov2.Last().Sends()) > 0 })
	reopened := prov2.Last()
	if !slices.Equal(reopened.Sends(), []string{wakePrompt}) {
		t.Fatalf("sends %v", reopened.Sends())
	}
	if note := reopened.Request().Hooks.Prompt(t.Context()); strings.Count(note, "ended its turn: interrupted") != 1 {
		t.Fatalf("wake note %q", note)
	}
}

// A creator at its budget is not woken: no turn could start, and the message
// would keep it from being settled. Its note waits, and wakes it once the owner
// raises the budget. One that reaches its budget with the wake in its queue
// loses the wake the same way.
func TestChildWakesNoCreatorAtItsBudget(t *testing.T) {
	t.Parallel()
	for name, queued := range map[string]bool{"reached": false, "reached while the wake waits": true} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			caller, conv := createSession(t, m, prov)
			_, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, namedProject(t, m, "Target")))
			reach := func() {
				setSession(m, caller.ID, func(s *webSession) {
					before := m.summaryLocked(s)
					s.budget.limit = store.Budget{Credits: 1, Reached: true}
					m.checkBudgetLocked(s)
					m.changedLocked(s, before)
				})
			}
			if queued {
				setSession(m, caller.ID, func(s *webSession) { s.queue.paused = true })
			} else {
				reach()
			}
			child.EmitTurn(agentapi.TurnCompleted, "")
			waitUntil(t, "the end note", func() (noted bool) {
				setSession(m, caller.ID, func(s *webSession) { noted = hasWakeNote(s) })
				return noted
			})
			if queued {
				if got := queueTexts(detail(t, m, caller.ID)); got != wakePrompt {
					t.Fatalf("queue = %q", got)
				}
				reach()
				setSession(m, caller.ID, func(s *webSession) { s.queue.paused = false })
			}
			if d := detail(t, m, caller.ID); len(d.Queue) != 0 || len(conv.Sends()) != 0 {
				t.Fatalf("queue %q, sends %q", queueTexts(d), conv.Sends())
			}
			_, err := m.Settle(caller.ID)
			noErr(t, err)
			_, err = m.Reopen(caller.ID)
			noErr(t, err)
			_, err = m.SetBudget(caller.ID, 10, 0)
			noErr(t, err)
			waitUntil(t, "the wake", func() bool { c := prov.Last(); return c != nil && slices.Contains(c.Sends(), wakePrompt) })
		})
	}
}

func TestRemovingWakeKeepsNotesWithoutRestartingTheCreator(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	_, child := spawnOK(t, m, prov, conv, "child", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, caller.ProjectID))
	// Hold the queued wake until the owner can remove it.
	m.mu.Lock()
	parent := m.sessions[caller.ID]
	parent.queue.paused = true
	m.mu.Unlock()
	child.EmitTurn(agentapi.TurnCompleted, "")
	q := detail(t, m, caller.ID).Queue
	if len(q) != 1 {
		t.Fatalf("wake queue %+v", q)
	}
	noErr(t, m.CancelQueued(caller.ID, q[0].RequestID))
	rec, _ := loadRecord(t, st, prov.Name(), caller.ID)
	restored := sessionFromRecord(rec)
	if len(restored.family.childNotes) != 1 || hasWakeNote(restored) {
		t.Fatalf("saved notes %+v", restored.family.childNotes)
	}
}

func TestOwnerStopWhileSpawnOpens(t *testing.T) {
	t.Parallel()
	prov := newScripted("fake")
	m := startManager(t, openTestStore(t), prov)
	parent, conv := createSession(t, m, prov.Provider)
	m.mu.Lock()
	m.spawnWait = time.Millisecond
	m.mu.Unlock()
	release := blockSpawnOpens(prov)
	res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: "call", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"later"}`, parent.ProjectID))})
	child := startedTask.FindStringSubmatch(res.Text)
	_, err := m.Cancel(parent.ID)
	release <- nil
	waitSpawns(t, m)
	if res.Failed || child == nil {
		t.Fatalf("launch: %+v", res)
	}
	if sent := taskConv(t, prov.Provider, child[1]).Sends(); len(sent) != 0 || err != nil {
		t.Fatalf("child sends %v, Stop returned %v", sent, err)
	}
}

// A started Thread has at most three notes waiting: the question it waits
// on, one note of every answer not yet delivered, and its newest end note,
// whose wake is the one that counts. Past the bound a waiting note goes
// first, then an answers note, then an end note that wakes nothing: an end
// note that wakes is the last to go.
func TestChildNotesKeepEndNotes(t *testing.T) {
	t.Parallel()
	// A stopped creator is not woken, which this bare Manager could not do.
	parent := &webSession{id: "parent", stop: threadStop{ownerSeq: 1}}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent}}
	working, done := SessionSummary{State: StateWorking}, SessionSummary{State: StateCompleted}
	child := func(id string) *webSession {
		c := &webSession{id: id, name: id, origin: threadOrigin{spawnedBy: parent.id}, family: threadFamily{wakeCreator: true}}
		m.sessions[id] = c
		m.childEventLocked(c, store.WebChildEvent{Kind: "started"}, nil)
		return c
	}
	ask := func(c *webSession, id string) *interaction {
		ix := &interaction{Interaction: agentapi.Interaction{ID: id, Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending, Questions: []agentapi.Question{{Text: "Q " + id}}}}
		c.asks.all = append(c.asks.all, ix)
		m.childAskLocked(c, ix)
		return ix
	}
	answer := func(c *webSession, ix *interaction, a agentapi.Answer) {
		ix.State = agentapi.InteractionAnswered
		m.childAnswerLocked(c, ix, a)
	}
	count := func(match func(store.WebChildNote) bool) int {
		n := 0
		for _, note := range parent.family.childNotes {
			if match(note) {
				n++
			}
		}
		return n
	}
	ends := func() int { return count(endChildNote) }
	has := func(key string) bool { return count(func(n store.WebChildNote) bool { return n.Key == key }) == 1 }

	others := []*webSession{child("b"), child("c"), child("d"), child("e")}
	for _, c := range others {
		m.childEndLocked(c, working, done)
	}
	a := child("a")
	for i := range 20 {
		answer(a, ask(a, fmt.Sprintf("q%d", i)), agentapi.Answer{Answers: [][]string{{fmt.Sprintf("yes %d", i)}}})
	}
	// Every answer is a line of the one note; the answered questions wait no more.
	if count(func(n store.WebChildNote) bool { return n.Thread == "a" }) != 1 || !has("a/answers") || ends() != 4 {
		t.Fatalf("after 20 answers: %+v", parent.family.childNotes)
	}
	answers := parent.family.childNotes[len(parent.family.childNotes)-1]
	for i := range 20 {
		if !strings.Contains(answers.Text, fmt.Sprintf("\n\"Q q%d\" → yes %d", i, i)) {
			t.Fatalf("answer %d is missing: %q", i, answers.Text)
		}
	}
	if !strings.Contains(answers.Text, "got the owner's answers to 20 questions.\n") || answers.Dropped != 0 {
		t.Fatalf("answers note %q", answers.Text)
	}

	// A stop replaces the waiting completion note, and its wake.
	m.childEndLocked(a, working, done)
	m.childEndLocked(a, working, SessionSummary{State: StateCancelled, StopReason: stopOwner})
	i := slices.IndexFunc(parent.family.childNotes, func(n store.WebChildNote) bool { return n.Key == "a/end" })
	if ends() != 5 || i < 0 || parent.family.childNotes[i].Wake || parent.family.childNotes[i].End != "owner" ||
		!strings.HasSuffix(parent.family.childNotes[i].Text, "stopped by the owner.") {
		t.Fatalf("end notes %d, replaced note %+v", ends(), parent.family.childNotes)
	}

	// Five Threads with all three notes are within the bound.
	for _, c := range others {
		answer(c, ask(c, "q1"), agentapi.Answer{Answers: [][]string{{"yes"}}})
		ask(c, "q2")
		ask(c, "q3")
	}
	ask(a, "q20")
	if len(parent.family.childNotes) != maxChildNotes || ends() != 5 || !has("b/ask") || !has("b/answers") || !has("a/ask") || !has("a/answers") {
		t.Fatalf("full: %d notes, %d end notes: %+v", len(parent.family.childNotes), ends(), parent.family.childNotes)
	}
	if i := slices.IndexFunc(parent.family.childNotes, func(n store.WebChildNote) bool { return n.Key == "b/ask" }); !strings.Contains(parent.family.childNotes[i].Text, `"Q q3"`) {
		t.Fatalf("the waiting note is not the newest question: %q", parent.family.childNotes[i].Text)
	}
	// Threads that left the active stage undelivered push out the waiting
	// notes, then the answers notes, then the end note that wakes nothing.
	more := 0
	end := func() {
		more++
		m.childEndLocked(child(fmt.Sprintf("x%d", more)), working, done)
	}
	for range 5 {
		end()
	}
	if len(parent.family.childNotes) != maxChildNotes || ends() != 10 || count(func(n store.WebChildNote) bool { return strings.HasSuffix(n.Key, "/ask") }) != 0 || !has("a/answers") {
		t.Fatalf("waiting notes go first: %+v", parent.family.childNotes)
	}
	for range 5 {
		end()
	}
	if len(parent.family.childNotes) != maxChildNotes || ends() != maxChildNotes || !has("a/end") {
		t.Fatalf("answers notes go next: %+v", parent.family.childNotes)
	}
	// A Thread whose answers note went says so in its end note.
	if i := slices.IndexFunc(parent.family.childNotes, func(n store.WebChildNote) bool { return n.Key == "a/end" }); !strings.Contains(parent.family.childNotes[i].Text, "questions were left out.") {
		t.Fatalf("the end note does not say the answers were left out: %q", parent.family.childNotes[i].Text)
	}
	end()
	if len(parent.family.childNotes) != maxChildNotes || has("a/end") || !has("b/end") || count(func(n store.WebChildNote) bool { return !n.Wake }) != 0 {
		t.Fatalf("the end note that wakes nothing goes before one that wakes: %+v", parent.family.childNotes)
	}

	// The answers note is bounded: the oldest lines go, counted.
	long := store.WebChildNote{Key: "a/answers"}
	for i := range 40 {
		long.Answers = append(long.Answers, fmt.Sprintf("%q → %s", fmt.Sprintf("Q%d", i), strings.Repeat("y", maxChildAsk)))
		writeAnswers(&long, "head ")
	}
	if len(long.Text) > maxChildAnswers || long.Dropped == 0 || long.Dropped+len(long.Answers) != 40 || !strings.Contains(long.Text, `"Q39"`) || strings.Contains(long.Text, `"Q0"`) ||
		!strings.Contains(long.Text, fmt.Sprintf("answers to 40 questions (the %d oldest are left out)", long.Dropped)) {
		t.Fatalf("bounded answers: %d bytes, %d dropped, %d kept", len(long.Text), long.Dropped, len(long.Answers))
	}
}

// The owner stopping a Thread started with wake does not wake its creator:
// the note waits for the creator's next turn. Settling it still wakes.
func TestOwnerStoppedChildDoesNotWakeCreator(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	target := namedProject(t, m, "Target")
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true}`, target))
	child.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	child.EmitTurn(agentapi.TurnCancelled, "")
	waitUntil(t, "the stop note", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		notes := m.sessions[caller.ID].family.childNotes
		return len(notes) == 1 && strings.Contains(notes[0].Text, "stopped by the owner") && !notes[0].Wake
	})
	if d := detail(t, m, caller.ID); len(d.Queue) != 0 || len(conv.Sends()) != 0 {
		t.Fatalf("the creator was woken: queue %q, sends %q", queueTexts(d), conv.Sends())
	}
	if card := detail(t, m, caller.ID).ChildThreads; len(card) != 1 || card[0].Events[len(card[0].Events)-1].End != "owner" {
		t.Fatalf("card = %+v", card)
	}
	// The owner's next message to the creator delivers it.
	mustSubmit(t, m, caller.ID, "status?", mustUUID(t), ModeSend, SubmissionAccepted)
	if note := conv.Request().Hooks.Prompt(t.Context()); !strings.Contains(note, "stopped by the owner") {
		t.Fatalf("the owner's turn got %q", note)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	if sends := waitSends(t, conv, 2); sends[1] != wakePrompt {
		t.Fatalf("settling did not wake the creator: %q", sends)
	}
}

// The turn uam starts to deliver a wake note names the started Thread on its
// timing, so the page need not read the prompt's text.
func TestWakeTurnNamesItsChild(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := busySession(t, m, prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	target := namedProject(t, m, "Target")
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true,"name":"Helper"}`, target))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	last := func() TurnTiming {
		tt := detail(t, m, caller.ID).TurnTimings
		return tt[len(tt)-1]
	}
	if got := last(); got.Woke != nil {
		t.Fatalf("the owner's turn has woke %+v", got.Woke)
	}
	wake := func(sends int, end string) {
		t.Helper()
		waitSends(t, conv, sends)
		conv.Request().Hooks.Prompt(t.Context())
		conv.EmitTurn(agentapi.TurnWorking, "")
		if got, want := last().Woke, []store.TurnWoke{{Thread: sum.ID, Name: "Helper", End: end}}; !slices.Equal(got, want) {
			t.Fatalf("woke = %+v, want %+v", got, want)
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
	}
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitTurn(agentapi.TurnCompleted, "")
	wake(2, "finished")
	if _, err := m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	wake(3, StageSettled)
	mustSubmit(t, m, caller.ID, "thanks", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	if got := last(); got.Woke != nil {
		t.Fatalf("the owner's later turn has woke %+v", got.Woke)
	}
}

// A creator keeps a bounded log of each Thread it started, for its card:
// started, each question with the owner's answer, the owner's messages and
// each end.
func TestChildThreadLog(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	target := namedProject(t, m, "Target")
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"Helper"}`, target))
	card := func() store.WebChildThread {
		t.Helper()
		got := detail(t, m, caller.ID).ChildThreads
		if len(got) != 1 {
			t.Fatalf("cards = %+v", got)
		}
		return got[0]
	}
	kinds := func() string {
		var out []string
		for _, e := range card().Events {
			out = append(out, e.Kind)
		}
		return strings.Join(out, " ")
	}
	if c := card(); c.ID != sum.ID || c.CallID != "call-1" || c.Name != "Helper" || kinds() != "started" {
		t.Fatalf("after the start: %+v", c)
	}
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitInteraction(agentapi.Interaction{ID: "q1", Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: "Which port?", Choices: []string{"8080", "9090"}}}})
	waitUntil(t, "the question", func() bool { return kinds() == "started ask" })
	if e := card().Events[1]; e.Ask != "Which port?" || e.Answer != "" || e.IX != "q1" {
		t.Fatalf("ask event %+v", e)
	}
	if _, err := m.Answer(sum.ID, "q1", agentapi.Answer{Answers: [][]string{{"8080"}}}); err != nil {
		t.Fatal(err)
	}
	if c := card(); c.Answered != 1 || c.Events[1].Answer != "8080" || len(c.Events) != 2 {
		t.Fatalf("after the answer: %+v", c)
	}
	child.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the end", func() bool { return kinds() == "started ask end" })
	if note := m.takeChildNotes(m.sessions[caller.ID]); !strings.Contains(note, `"Which port?" → 8080`) || strings.Contains(note, "history") {
		t.Fatalf("end note %q", note)
	}
	carryOn := mustUUID(t)
	mustSubmit(t, m, sum.ID, "carry on", carryOn, ModeSend, SubmissionAccepted)
	// The same request again is the first one's answer, not a second message.
	mustSubmit(t, m, sum.ID, "carry on", carryOn, ModeSend, SubmissionAccepted)
	child.EmitTurn(agentapi.TurnWorking, "")
	// A question the stop leaves unanswered is marked: nobody waits on it.
	child.EmitInteraction(agentapi.Interaction{ID: "q2", Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: "Which host?"}}})
	waitUntil(t, "the second question", func() bool { return kinds() == "started ask end message ask" })
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	child.EmitInteraction(agentapi.Interaction{ID: "q2", Kind: agentapi.InteractionQuestion, State: agentapi.InteractionExpired})
	child.EmitTurn(agentapi.TurnCancelled, "")
	waitUntil(t, "the stop", func() bool { return kinds() == "started ask end message ask end" })
	if c := card(); c.Events[5].End != "owner" || !c.Events[4].Expired || c.Events[1].Expired || c.Answered != 1 {
		t.Fatalf("after the stop: %+v", c)
	}
	// A message from another Thread, or a wake turn, is not the owner's.
	m.mu.Lock()
	c := m.sessions[sum.ID]
	m.mu.Unlock()
	if _, err := m.submit(c, turnInput{text: "from a peer", peer: &store.TurnPeer{}}, "", ModeSend); err == nil {
		if kinds() != "started ask end message ask end" {
			t.Fatalf("a peer prompt was logged: %s", kinds())
		}
	}

	// Bounds: the first event and the newest stay; the oldest card goes.
	m.mu.Lock()
	for range maxChildEvents {
		m.childEventLocked(c, store.WebChildEvent{Kind: "message"}, nil)
	}
	for i := range maxChildThreads {
		m.childEventLocked(&webSession{id: fmt.Sprintf("other-%d", i), origin: threadOrigin{spawnedBy: caller.ID}}, store.WebChildEvent{Kind: "started"}, nil)
	}
	m.mu.Unlock()
	got := detail(t, m, caller.ID).ChildThreads
	if len(got) != maxChildThreads || got[0].ID != "other-0" {
		t.Fatalf("%d cards, first %s", len(got), got[0].ID)
	}
	m.mu.Lock()
	m.sessions[caller.ID].family.childThreads = nil
	m.childEventLocked(c, store.WebChildEvent{Kind: "started"}, nil)
	for range maxChildEvents + 5 {
		m.childEventLocked(c, store.WebChildEvent{Kind: "message"}, nil)
	}
	m.mu.Unlock()
	if c := card(); len(c.Events) != maxChildEvents || c.Omitted != 6 || c.Events[0].Kind != "started" {
		t.Fatalf("capped log: %d events, %d omitted, first %s", len(c.Events), c.Omitted, c.Events[0].Kind)
	}
}

// A Thread with no started event in its creator's log (started before uam
// kept logs, or its log went past maxChildThreads) gets no log from a later
// event: the page has no card to draw for it, and its notes stay lines.
func TestChildEventsNeedAStartedLog(t *testing.T) {
	t.Parallel()
	parent := &webSession{id: "parent", stop: threadStop{ownerSeq: 1}}
	old := &webSession{id: "old", name: "old", origin: threadOrigin{spawnedBy: parent.id}}
	m := &Manager{now: time.Now, dirty: map[string]struct{}{}, sessions: map[string]*webSession{parent.id: parent, old.id: old}}
	ix := &interaction{Interaction: agentapi.Interaction{ID: "q", Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: "Q"}}}}
	m.childAskLocked(old, ix)
	m.childAnswerLocked(old, ix, agentapi.Answer{Answers: [][]string{{"yes"}}})
	m.childEventLocked(old, store.WebChildEvent{Kind: "message"}, nil)
	m.childEndLocked(old, SessionSummary{State: StateWorking}, SessionSummary{State: StateCompleted})
	if len(parent.family.childThreads) != 0 {
		t.Fatalf("a log without a start: %+v", parent.family.childThreads)
	}
	// Its notes still reach the creator, without a count no log kept.
	if n := len(parent.family.childNotes); n != 2 || !strings.Contains(parent.family.childNotes[1].Text, "ended its turn: completed") || strings.Contains(parent.family.childNotes[1].Text, "The owner answered") {
		t.Fatalf("notes %+v", parent.family.childNotes)
	}

	// A question uam expires is marked on the card of a Thread that has one.
	m.childEventLocked(old, store.WebChildEvent{Kind: "started"}, nil)
	m.childAskLocked(old, ix)
	m.expireLocked(old, ix, "the session was closed")
	if e := parent.family.childThreads[0].Events; len(e) != 2 || !e[1].Expired || parent.family.childThreads[0].Answered != 0 {
		t.Fatalf("expired ask: %+v", e)
	}

	// A Thread that was not created has no Thread to name or open.
	parent.family.childNotes = []store.WebChildNote{{Key: "gone", Text: "uam thread: the thread gone you started was not created: boom.", Wake: true, Thread: "gone", End: "not created"}}
	if got, want := m.wokeLocked(parent), []store.TurnWoke{{End: "not created"}}; !slices.Equal(got, want) {
		t.Fatalf("woke = %+v, want %+v", got, want)
	}
}

// A send that started no turn is no turn's end on the creator's card, nor a
// note; a turn that ends while the owner's message is sent is that
// message's, so the message comes first.
func TestChildCardFollowsTheOwnersSends(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	target := namedProject(t, m, "Target")
	sum, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"Helper"}`, target))
	kinds := func() string {
		t.Helper()
		got := detail(t, m, caller.ID).ChildThreads
		if len(got) != 1 {
			t.Fatalf("cards = %+v", got)
		}
		var out []string
		for _, e := range got[0].Events {
			out = append(out, e.Kind)
		}
		return strings.Join(out, " ")
	}
	child.EmitTurn(agentapi.TurnWorking, "")
	child.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the end", func() bool { return kinds() == "started end" })
	m.takeChildNotes(m.sessions[caller.ID])

	child.SetSendHook(func(context.Context, string) error { return errors.New("quota reached") })
	mustSubmit(t, m, sum.ID, "carry on", mustUUID(t), ModeSend, SubmissionRejected)
	if k := kinds(); k != "started end" {
		t.Fatalf("after a rejected send: %s", k)
	}
	if note := m.takeChildNotes(m.sessions[caller.ID]); note != "" {
		t.Fatalf("a rejected send queued a note: %q", note)
	}

	child.SetSendHook(func(context.Context, string) error {
		child.EmitTurn(agentapi.TurnWorking, "")
		child.EmitTurn(agentapi.TurnCompleted, "")
		waitUntil(t, "the turn's end during the send", func() bool { return kinds() == "started end message end" })
		return nil
	})
	mustSubmit(t, m, sum.ID, "once more", mustUUID(t), ModeSend, SubmissionAccepted)
	if k := kinds(); k != "started end message end" {
		t.Fatalf("after a send whose turn ended first: %s", k)
	}
}

// In Allow all a turn that another Thread started or joined keeps its card:
// its words are not the owner's. A reply to the message does not end that,
// nor does a restart; the owner's next turn does.
func TestCreateTaskCardStaysInATurnOfAnotherThread(t *testing.T) {
	m, prov, st, a, ca, b, cb := twoThreads(t)
	for _, id := range []string{a.ID, b.ID} {
		_, err := m.SetMode(id, "yolo")
		noErr(t, err)
	}
	calls := 0
	launch := func(what string, want bool) {
		t.Helper()
		calls++
		_, card := launchAnswered(t, m, ca, agentapi.HostToolCall{CallID: fmt.Sprintf("launch-%d", calls), Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"work"}`, b.ProjectID))}, launchDecline)
		if (card.ID != "") != want {
			t.Fatalf("%s: card shown %v, want %v", what, card.ID != "", want)
		}
		waitSpawns(t, m)
	}
	ownerTurn := func(text string) {
		t.Helper()
		mustSubmit(t, m, a.ID, text, mustUUID(t), ModeSend, SubmissionAccepted)
		ca.EmitTurn(agentapi.TurnWorking, "")
	}
	ownerTurn("make the first Thread")
	launch("the owner's turn", false)
	ca.EmitTurn(agentapi.TurnCompleted, "")

	sendTo(t, cb, "m1", a.ID, "start a Thread for me")
	waitSends(t, ca, 2)
	ca.EmitTurn(agentapi.TurnWorking, "")
	launch("a turn a message started", true)
	ca.EmitTurn(agentapi.TurnCompleted, "")

	ownerTurn("make the next one")
	launch("the owner's next turn", false)
	cb.EmitTurn(agentapi.TurnWorking, "")
	sendTo(t, cb, "m2", a.ID, "and one for me")
	waitUntil(t, "the steer", func() bool { return len(ca.Steers()) == 1 })
	launch("the owner's turn a message joined", true)
	msg := outboxOf(m, b.ID)
	if res := ca.Request().CallTool(t.Context(), agentapi.HostToolCall{TaskID: a.ID, Name: sendToolName, CallID: "reply", Arguments: json.RawMessage(fmt.Sprintf(`{"id":%q,"message":"no","reply_to":%q}`, b.ID, msg[len(msg)-1].ID))}); res.Failed {
		t.Fatalf("reply = %+v", res)
	}
	launch("after the reply to it", true)

	// A stop and a start in that turn.
	noErr(t, m.Shutdown(context.Background()))
	m = startManager(t, st, prov)
	setSession(m, a.ID, func(s *webSession) {
		if !s.peers.led {
			t.Error("a restart forgot whose turn it was")
		}
	})
	// uam continues the turn by itself, and it is still not the owner's.
	before := ca
	waitUntil(t, "the continuation", func() bool {
		ca = taskConv(t, prov, a.ID)
		return ca != before && len(ca.Sends()) == 1
	})
	ca.EmitTurn(agentapi.TurnWorking, "")
	launch("the turn uam continued", true)
	ca.EmitTurn(agentapi.TurnCompleted, "")
	ownerTurn("make another")
	launch("the owner's turn after a restart", false)
}

// The turn uam starts with a started Thread's result is that Thread's too.
func TestCreateTaskCardStaysInAWakeTurn(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	args := json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"work","wake":true}`, caller.ProjectID))
	mustSubmit(t, m, caller.ID, "make a Thread", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "first", Arguments: args}, launchSubagents)
	if card.ID != "" || res.Failed {
		t.Fatalf("the owner's turn: card %q, %+v", card.ID, res)
	}
	waitSpawns(t, m)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	taskConv(t, prov, startedTask.FindStringSubmatch(res.Text)[1]).EmitTurn(agentapi.TurnCompleted, "")
	waitSends(t, conv, 2)
	conv.EmitTurn(agentapi.TurnWorking, "")
	if _, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "second", Arguments: args}, launchSubagents); card.ID == "" {
		t.Fatal("the turn a started Thread woke has no card")
	}
}

// What the owner changes while a launch waits for a backup counts: nothing
// starts, and the agent reads why.
func TestCreateTaskChecksAgainAfterABackup(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*testing.T, *Manager, string)
		want   string
	}{
		"setting off": {func(t *testing.T, m *Manager, _ string) {
			_, err := m.UpdateSettings(SettingsPatch{AllowAllLaunch: new(false)})
			noErr(t, err)
		}, "call uam_create_task again"},
		"safe": {func(t *testing.T, m *Manager, id string) {
			_, err := m.SetMode(id, "safe")
			noErr(t, err)
		}, "call uam_create_task again"},
		"budget": {func(t *testing.T, m *Manager, id string) {
			_, err := m.SetBudget(id, 10, 0)
			noErr(t, err)
		}, "got a budget"},
		"stop": {func(_ *testing.T, m *Manager, id string) {
			setSession(m, id, func(s *webSession) { s.stop.ownerSeq = 1 })
		}, "the owner stopped this thread"},
		"nothing": {func(*testing.T, *Manager, string) {}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			m, prov, _ := newTestManager(t)
			caller, conv := createTask(t, m, prov, "yolo")
			hold := make(chan struct{})
			m.mu.Lock()
			m.backups.hold = hold
			// The call returns before the backup ends; what then happens is the creator's note.
			m.spawnWait = 10 * time.Millisecond
			m.mu.Unlock()
			res, _ := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "held", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"work"}`, caller.ProjectID))}, "")
			if res.Failed || !strings.Contains(res.Text, "still opening") {
				t.Fatalf("held = %+v", res)
			}
			tc.change(t, m, caller.ID)
			m.mu.Lock()
			m.backups.hold = nil
			m.mu.Unlock()
			close(hold)
			waitSpawns(t, m)
			var notes string
			waitUntil(t, "the note", func() bool {
				setSession(m, caller.ID, func(s *webSession) {
					for _, n := range s.family.childNotes {
						notes += n.Text
					}
				})
				return notes != "" || tc.want == ""
			})
			if started := len(m.List()) - 1; started != 0 && tc.want != "" || started != 1 && tc.want == "" || !strings.Contains(notes, tc.want) {
				t.Fatalf("started %d, note %q, want %q", started, notes, tc.want)
			}
		})
	}
}

// Past the cap nothing is made: of six calls at the same time, each for a
// folder that is not there yet, five make theirs.
func TestCreateTaskPastTheCapMakesNoProject(t *testing.T) {
	m, prov, _ := newTestManager(t)
	_, conv := createTask(t, m, prov, "yolo")
	root := t.TempDir()
	before := len(m.Projects())
	results := make(chan agentapi.HostToolResult, maxSpawns+1)
	for i := range maxSpawns + 1 {
		go func() {
			res, err := conv.CallTool(context.Background(), agentapi.HostToolCall{Name: createTaskToolName, CallID: fmt.Sprintf("call-%d", i),
				Arguments: json.RawMessage(fmt.Sprintf(`{"path":%q,"prompt":"set up"}`, filepath.Join(root, fmt.Sprintf("p%d", i))))})
			if err != nil {
				res = agentapi.HostToolResult{Text: err.Error(), Failed: true}
			}
			results <- res
		}()
	}
	failed := 0
	for range maxSpawns + 1 {
		if res := <-results; res.Failed {
			failed++
			if !strings.Contains(res.Text, "already has 5 active threads it started") {
				t.Fatalf("refusal = %+v", res)
			}
		}
	}
	waitSpawns(t, m)
	made, err := os.ReadDir(root)
	noErr(t, err)
	if failed != 1 || len(made) != maxSpawns || len(m.Projects())-before != maxSpawns {
		t.Fatalf("%d refused, %d folders, %d projects", failed, len(made), len(m.Projects())-before)
	}
}

// A Project that cannot be added gives its place back.
func TestCreateTaskGivesItsPlaceBack(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	root := t.TempDir()
	noErr(t, os.Chmod(root, 0o500))
	t.Cleanup(func() { _ = os.Chmod(root, 0o700) })
	if os.Getuid() == 0 {
		t.Skip("root writes everywhere")
	}
	res, _ := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "blocked", Arguments: json.RawMessage(fmt.Sprintf(`{"path":%q,"prompt":"set up"}`, filepath.Join(root, "new")))}, "")
	m.mu.Lock()
	n := m.spawnsLocked(caller.ID)
	m.mu.Unlock()
	if !res.Failed || n != 0 {
		t.Fatalf("%d places taken after %+v", n, res)
	}
}

// A budget set while git is asked about the folder shows the budget's card.
func TestCreateTaskReadsABudgetSetDuringTheGitCheck(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	// git waits at its global config, a pipe, until the budget is set.
	config := filepath.Join(t.TempDir(), "config")
	noErr(t, syscall.Mkfifo(config, 0o600))
	t.Setenv("GIT_CONFIG_GLOBAL", config)
	set := make(chan error, 1)
	go func() {
		pipe, err := os.OpenFile(config, os.O_WRONLY, 0)
		if err != nil {
			set <- err
			return
		}
		_, err = m.SetBudget(caller.ID, 10, 0)
		// The next git reads an empty file.
		set <- errors.Join(err, os.Rename(config, config+".old"), os.WriteFile(config, nil, 0o600), pipe.Close())
	}()
	res, card := launchAnswered(t, m, conv, agentapi.HostToolCall{CallID: "late", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"work"}`, caller.ProjectID))}, launchSubagents)
	noErr(t, <-set)
	if card.ID == "" || !strings.Contains(card.Questions[0].Text, "This thread has a budget") || !res.Failed {
		t.Fatalf("card %+v, result %+v", card.Questions, res)
	}
}
