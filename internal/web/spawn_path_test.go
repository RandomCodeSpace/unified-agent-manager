package web

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A chain of links resolves to the file its last link names, also before that
// file exists; the target of a loop is unknown.
func TestResolveEditPathFollowsLinksToNoFileYet(t *testing.T) {
	t.Parallel()
	dir, outside := resolvedPath(t.TempDir()), resolvedPath(t.TempDir())
	target := filepath.Join(outside, "sub", "new.go")
	for link, to := range map[string]string{"direct": target, "indirect": "direct", "chain": filepath.Join(dir, "indirect"), "loop": "back", "back": "loop"} {
		if err := os.Symlink(to, filepath.Join(dir, link)); err != nil {
			t.Fatal(err)
		}
	}
	for _, link := range []string{"direct", "indirect", "chain"} {
		if got, known := resolveEditPath(filepath.Join(dir, link)); got != target || !known {
			t.Errorf("%s = %q %t, want %q", link, got, known, target)
		}
	}
	if got, known := resolveEditPath(filepath.Join(dir, "loop", "new.go")); known {
		t.Errorf("a loop has the target %q", got)
	}
}

// A path in a Project, or below its folder, starts the Thread there with no
// question; the new Thread is in yolo only when its creator is.
func TestCreateTaskPathInAProject(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	dir := resolvedPath(t.TempDir())
	target, err := m.AddProject(dir, "Target")
	if err != nil {
		t.Fatal(err)
	}
	sub := filepath.Join(dir, "pkg")
	if err := os.Mkdir(sub, 0o750); err != nil {
		t.Fatal(err)
	}
	got, child := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"path":%q,"prompt":"fix it"}`, sub))
	if got.ProjectID != target.ID || got.Mode != "safe" || len(child.Sends()) != 1 || child.Sends()[0] != "Work in the folder "+sub+".\n\nfix it" {
		t.Fatalf("created = %+v, sends %q", got, child.Sends())
	}
	if _, err := m.SetMode(caller.ID, "yolo"); err != nil {
		t.Fatal(err)
	}
	got, child = spawnOK(t, m, prov, conv, "call-2", fmt.Sprintf(`{"path":%q,"prompt":"again"}`, dir))
	if got.ProjectID != target.ID || got.Mode != "yolo" || child.Sends()[0] != "again" {
		t.Fatalf("created by a yolo thread = %+v, sends %q", got, child.Sends())
	}
	for _, ix := range detail(t, m, caller.ID).Interactions {
		if ix.Title != "Start a new thread" {
			t.Fatalf("a path in a project asked more than the launch card: %+v", ix)
		}
	}
}

// A folder in no Project needs the owner's answer before it becomes one:
// Add project makes the folder and starts the Thread there, Cancel and Stop
// add nothing, and a folder outside the home folder is refused unasked.
func TestCreateTaskPathAsksBeforeAddingAProject(t *testing.T) {
	home := resolvedPath(t.TempDir())
	t.Setenv("HOME", home)
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	ask := func(callID, path string) (<-chan agentapi.HostToolResult, agentapi.Interaction) {
		t.Helper()
		done := make(chan agentapi.HostToolResult, 1)
		go func() {
			args := json.RawMessage(fmt.Sprintf(`{"path":%q,"prompt":"set it up"}`, path))
			res, err := conv.CallTool(context.Background(), agentapi.HostToolCall{Name: createTaskToolName, CallID: callID, Arguments: args})
			if err != nil {
				res = agentapi.HostToolResult{Text: err.Error(), Failed: true}
			}
			done <- res
		}()
		var ix agentapi.Interaction
		waitUntil(t, "the owner's question", func() bool {
			d := detail(t, m, caller.ID)
			for _, i := range d.Interactions {
				if i.ToolCallID == callID && i.State == agentapi.InteractionPending {
					ix = i
					return d.State == StateAwaitingAnswer
				}
			}
			return false
		})
		return done, ix
	}
	answer := func(ix agentapi.Interaction, choice string) {
		t.Helper()
		if _, err := m.Answer(caller.ID, ix.ID, agentapi.Answer{Answers: [][]string{{choice}}}); err != nil {
			t.Fatal(err)
		}
	}

	declined := filepath.Join(home, "declined")
	done, ix := ask("call-no", "~/declined")
	if !strings.Contains(ix.Questions[0].Text, declined) || !strings.Contains(ix.Questions[0].Text, "does not exist yet") {
		t.Fatalf("question = %+v", ix.Questions)
	}
	answer(ix, confirmCancel)
	if res := <-done; !res.Failed || !strings.Contains(res.Text, "declined") {
		t.Fatalf("declined = %+v", res)
	}
	if _, err := os.Stat(declined); !os.IsNotExist(err) {
		t.Fatalf("a declined folder was made: %v", err)
	}

	done, _ = ask("call-stop", "~/stopped")
	if _, err := m.Cancel(caller.ID); err != nil {
		t.Fatal(err)
	}
	if res := <-done; !res.Failed || !strings.Contains(res.Text, "withdrawn") {
		t.Fatalf("stopped = %+v", res)
	}

	// Only a new owner action lifts Stop.
	mustSubmit(t, m, caller.ID, "Set up the app", mustUUID(t), ModeSend, SubmissionAccepted)
	added := filepath.Join(home, "code", "app")
	done, ix = ask("call-yes", "~/code/app")
	if want := added + " as a new project? This adds the project only; uam asks next whether to start the new thread there."; !strings.Contains(ix.Questions[0].Text, want) {
		t.Fatalf("question %q lacks %q", ix.Questions[0].Text, want)
	}
	answer(ix, "Add project")
	// The launch card follows, as for every new Thread.
	waitUntil(t, "the launch card", func() bool {
		for _, i := range detail(t, m, caller.ID).Interactions {
			if i.ToolCallID == "call-yes" && i.Title == "Start a new thread" && i.State == agentapi.InteractionPending {
				ix = i
				return true
			}
		}
		return false
	})
	if !strings.Contains(ix.Questions[0].Text, `(~/code/app)`) {
		t.Fatalf("launch card %q does not name ~/code/app", ix.Questions[0].Text)
	}
	answer(ix, launchStart)
	res := <-done
	if res.Failed || !strings.Contains(res.Text, "Started thread") {
		t.Fatalf("added = %+v", res)
	}
	if info, err := os.Stat(added); err != nil || !info.IsDir() {
		t.Fatalf("folder = %v, %v", info, err)
	}
	m.mu.Lock()
	id, dir := "", ""
	for _, p := range m.projects {
		if p.Dir == added {
			id, dir = p.ID, p.Dir
		}
	}
	m.mu.Unlock()
	if id == "" || dir != added {
		t.Fatalf("no project for %s", added)
	}
	waitSpawns(t, m)
	var child SessionSummary
	for _, s := range m.List() {
		if s.ProjectID == id {
			child = s
		}
	}
	if child.ID == "" || child.SpawnedBy != caller.ID || child.Mode != "safe" {
		t.Fatalf("thread in the new project = %+v", child)
	}

	spawnRefused(t, m, prov, conv, fmt.Sprintf(`{"path":%q,"prompt":"p"}`, t.TempDir()), "only inside the home folder")
}

// UAM refuses no edit and no git command for being in another Project, whoever
// makes it: Copilot asks for a folder outside the Thread's own, and the mode
// answers. The rules for lost work and for the Thread's own branch go with it.
func TestEditsAndGitInAnotherProjectAreNotRefused(t *testing.T) {
	m, prov, _ := newTestManager(t)
	sum, _ := createTask(t, m, prov, "yolo")
	s := budgetSession(t, m, sum.ID)
	other := t.TempDir()
	addProject(t, m, other)
	noErr(t, os.Symlink(other, filepath.Join(s.workdir, "linked")))
	git := "git -C " + other + " "
	for _, tc := range []struct {
		name, agent, parent, routine string
		mode                         store.Mode
		unknown                      bool
	}{
		{"owner", "", "", "", store.ModeYolo, false},
		{"subagent", "sub", "", "", store.ModeYolo, false},
		{"child", "", "parent", "", store.ModeYolo, false},
		{"routine", "", "", "scheduled", store.ModeYolo, false},
		{"unknown", "", "", "", store.ModeYolo, true},
		{"assisted", "", "", "", store.ModeAssisted, false},
		{"safe", "", "", "", store.ModeSafe, false},
	} {
		for _, worktree := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s worktree=%v", tc.name, worktree), func(t *testing.T) {
				setSession(m, sum.ID, func(s *webSession) {
					s.mode, s.modeChange.unknown, s.origin.spawnedBy, s.origin.routineID, s.folder.place = tc.mode, tc.unknown, tc.parent, tc.routine, nil
					if worktree {
						s.folder.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: s.workdir}
					}
				})
				deny := func(use agentapi.ToolUse) string {
					use.AgentID, use.Workdir, use.ToolCallID = tc.agent, s.workdir, mustUUID(t)
					return m.preToolUse(t.Context(), s, use).Deny
				}
				for _, use := range []agentapi.ToolUse{
					{Tool: "edit", Args: map[string]any{"path": filepath.Join(other, "file")}},
					{Tool: "create", Args: map[string]any{"path": "linked/new"}},
					{Tool: "apply_patch", Args: map[string]any{"patch": "*** Begin Patch\n*** Update File: a\n*** Move to: linked/b\n*** End Patch"}},
					shellUse(git + "status"), shellUse(git + "add -A"), shellUse(git + "commit -m x"), shellUse(git + "diff --output=result"),
					shellUse("GIT_DIR=" + other + "/.git git log"), shellUse("cd " + other + " && git commit -am x"),
				} {
					if got := deny(use); got != "" {
						t.Errorf("%+v: denial %q", use, got)
					}
				}
				for cmd, want := range map[string]bool{git + "reset --hard": true, git + "clean -f": true, git + "push -f": true, "git switch other": worktree} {
					if got := deny(shellUse(cmd)); (got != "") != want {
						t.Errorf("%s: denial %q, want refused %v", cmd, got, want)
					}
				}
			})
		}
	}
}

func TestAllowAllProjectAndThreadTools(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	m, prov, _ := newTestManager(t)
	sum, conv := createTask(t, m, prov, "yolo")
	dir := filepath.Join(t.TempDir(), "outside")
	call := agentapi.HostToolCall{Name: addProjectToolName, CallID: "add", Arguments: json.RawMessage(fmt.Sprintf(`{"path":%q,"name":"External"}`, dir))}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	sub := call
	sub.AgentID = "sub"
	for _, name := range []string{addProjectToolName, createTaskToolName} {
		sub.Name = name
		if name == createTaskToolName {
			sub.Arguments = json.RawMessage(fmt.Sprintf(`{"path":%q,"prompt":"work"}`, dir))
		}
		res, err := conv.CallTool(ctx, sub)
		noErr(t, err)
		if !res.Failed || !strings.Contains(res.Text, "only the main agent") {
			t.Fatalf("subagent %s: %+v", name, res)
		}
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("subagent created a folder: %v", err)
	}
	res, err := conv.CallTool(ctx, call)
	noErr(t, err)
	id, root := m.projectOf(dir)
	if res.Failed || id == "" || root != dir || !strings.Contains(res.Text, id) || len(m.List()) != 1 {
		t.Fatalf("add project: %+v, id %q, dir %q", res, id, root)
	}
	call.CallID = "again"
	again, err := conv.CallTool(ctx, call)
	noErr(t, err)
	if again.Failed || again.Text != res.Text {
		t.Fatalf("duplicate: %+v, want %+v", again, res)
	}
	m.mu.Lock()
	name := m.projects[id].Name
	m.mu.Unlock()
	if name != "External" {
		t.Fatalf("name %q", name)
	}
	another := filepath.Join(t.TempDir(), "new")
	mustSubmit(t, m, sum.ID, "Start a thread in "+another, mustUUID(t), ModeSend, SubmissionAccepted)
	child, childConv := spawnOK(t, m, prov, conv, "outside", fmt.Sprintf(`{"path":%q,"prompt":"go"}`, another))
	if child.Mode != "yolo" || child.Workdir != another || child.SpawnedBy != sum.ID {
		t.Fatalf("child: %+v", child)
	}
	req := childConv.Request()
	if !strings.Contains(req.Instructions, sum.ID) || !strings.Contains(req.Instructions, "parent") {
		t.Fatalf("missing parent instructions: %q", req.Instructions)
	}
	for _, tool := range req.Tools {
		if tool.Name == createTaskToolName {
			t.Fatalf("child got %s", tool.Name)
		}
	}
	if ix := detail(t, m, sum.ID).Interactions; len(ix) > 0 {
		t.Fatalf("unexpected cards: %+v", ix)
	}
}

func TestAllowAllRejectsInvalidProjectsWithoutPrompting(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createTask(t, m, prov, "yolo")
	scratch, err := m.scratchRoot()
	noErr(t, err)
	dir := t.TempDir()
	file, loop := filepath.Join(dir, "file"), filepath.Join(dir, "loop")
	noErr(t, os.WriteFile(file, []byte("keep"), 0o600))
	noErr(t, os.Symlink(loop, loop))
	before := len(m.Projects())
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	for _, tc := range []struct{ path, name, want string }{
		{"", "", "path is empty"},
		{filepath.Join(dir, "a\u0085b"), "", "control characters"},
		{filepath.Join(dir, "new"), strings.Repeat("x", maxNameRunes+1), "name is longer"},
		{filepath.Join(scratch, "private"), "", "belongs to No Project"},
		{file, "", "is a file"},
		{loop, "", "cannot resolve folder"},
	} {
		raw, err := json.Marshal(map[string]string{"path": tc.path, "name": tc.name})
		noErr(t, err)
		res, err := conv.CallTool(ctx, agentapi.HostToolCall{Name: addProjectToolName, CallID: mustUUID(t), Arguments: raw})
		noErr(t, err)
		if !res.Failed || !strings.Contains(res.Text, tc.want) {
			t.Fatalf("path %q: got %+v, want refusal containing %q", tc.path, res, tc.want)
		}
	}
	if len(m.Projects()) != before || len(detail(t, m, sum.ID).Interactions) != 0 {
		t.Fatal("invalid request registered a project or asked the owner")
	}
	if _, err := os.Stat(filepath.Join(dir, "new")); !os.IsNotExist(err) {
		t.Fatalf("invalid name created a directory: %v", err)
	}
}

func TestAddProjectSafeAndAssisted(t *testing.T) {
	home := resolvedPath(t.TempDir())
	t.Setenv("HOME", home)
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	for _, mode := range []store.Mode{store.ModeSafe, store.ModeAssisted} {
		setSession(m, sum.ID, func(s *webSession) { s.mode = mode })
		path := filepath.Join(home, string(mode))
		call := agentapi.HostToolCall{Name: addProjectToolName, CallID: string(mode), Arguments: json.RawMessage(fmt.Sprintf(`{"path":%q}`, path))}
		done := make(chan agentapi.HostToolResult, 1)
		go func() {
			res, _ := conv.CallTool(t.Context(), call)
			done <- res
		}()
		var card agentapi.Interaction
		waitUntil(t, "Add project confirmation", func() bool {
			for _, ix := range detail(t, m, sum.ID).Interactions {
				if ix.ToolCallID == call.CallID && ix.Title == "Add a project" {
					card = ix
					return true
				}
			}
			return false
		})
		if _, err := os.Stat(path); !os.IsNotExist(err) || strings.Contains(card.Questions[0].Text, "thread") {
			t.Fatalf("unexpected folder or launch: %v, %+v", err, card)
		}
		_, err := m.Answer(sum.ID, card.ID, agentapi.Answer{Answers: [][]string{{"Add project"}}})
		noErr(t, err)
		if r := <-done; r.Failed || len(m.List()) != 1 {
			t.Fatalf("result: %+v", r)
		}
		outside := t.TempDir()
		noErr(t, os.Symlink(outside, filepath.Join(path, "link")))
		call.Arguments = json.RawMessage(fmt.Sprintf(`{"path":%q}`, path+"/link/../outside"))
		res, err := conv.CallTool(t.Context(), call)
		noErr(t, err)
		if !res.Failed || !strings.Contains(res.Text, "only inside the home folder") {
			t.Fatalf("outside: %+v", res)
		}
	}
}

func TestAllowAllNewProjectUsesOnlyLaunchCard(t *testing.T) {
	m, prov, _ := newTestManager(t)
	caller, conv := createTask(t, m, prov, "yolo")
	path := filepath.Join(t.TempDir(), "new")
	call := agentapi.HostToolCall{CallID: "declined", Arguments: json.RawMessage(fmt.Sprintf(`{"path":%q,"prompt":"set up"}`, path))}
	_, err := m.SetBudget(caller.ID, 10, 0)
	noErr(t, err)
	res, card := launchAnswered(t, m, conv, call, launchDecline)
	if !res.Failed || len(card.Questions) != 1 || !strings.Contains(card.Questions[0].Text, "adding the project") || !strings.Contains(card.Questions[0].Text, "outside it") {
		t.Fatalf("missing combined confirmation: %+v, %+v", card, res)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("declined launch created folder: %v", err)
	}
	_, err = m.SetBudget(caller.ID, 0, 0)
	noErr(t, err)
	_, err = m.UpdateSettings(SettingsPatch{AllowAllLaunch: new(false)})
	noErr(t, err)
	call.CallID = "accepted"
	res, card = launchAnswered(t, m, conv, call, launchStart)
	if res.Failed || len(card.Questions) != 1 || !strings.Contains(card.Questions[0].Text, path) || len(detail(t, m, caller.ID).Interactions) != 2 {
		t.Fatalf("unexpected launch: %+v, %+v", card, res)
	}
	if id, _ := m.projectOf(path); id == "" {
		t.Fatal("no project after approval")
	}
}

func TestAllowAllStoppedCallerCannotCreate(t *testing.T) {
	m, prov, _ := newTestManager(t)
	sum, conv := createTask(t, m, prov, "yolo")
	setSession(m, sum.ID, func(s *webSession) { s.stop.ownerSeq = 1 })
	path := filepath.Join(t.TempDir(), "stopped")
	for _, name := range []string{addProjectToolName, createTaskToolName} {
		args := map[string]string{"path": path}
		if name == createTaskToolName {
			args["prompt"] = "set up"
		}
		raw, err := json.Marshal(args)
		noErr(t, err)
		res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: name, CallID: name, Arguments: raw})
		noErr(t, err)
		if !res.Failed || !strings.Contains(res.Text, "stopped") {
			t.Fatalf("%s: %+v", name, res)
		}
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("stopped caller created folder: %v", err)
	}
}

// A Thread that another one started has the rights of any other Thread, but it
// cannot start Threads: each keeps its place under the one the owner works in.
func TestAChildDoesAllButStartThreads(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	m, prov, _ := newTestManager(t)
	secretOn(t, m)
	parent, _ := createTask(t, m, prov, "yolo")
	child := launchNamed(t, m, parent.ProjectID, "child", func(r *CreateRequest) { r.spawnedBy, r.Mode = parent.ID, "yolo" })
	conv := taskConv(t, prov, child.ID)
	req := conv.Request()
	names := toolNames(req.Tools)
	for _, name := range []string{addProjectToolName, approvalTool.Name, secretTool.Name} {
		if !slices.Contains(names, name) {
			t.Errorf("a child has no %s: %v", name, names)
		}
	}
	if slices.Contains(names, createTaskToolName) || !req.SecretPrompts {
		t.Errorf("tools %v, secret prompts %v", names, req.SecretPrompts)
	}
	if !strings.Contains(req.Instructions, "only the parent can start another Thread") || !strings.Contains(req.Instructions, "start subagents only when the owner or your task asks") {
		t.Errorf("instructions = %q", req.Instructions)
	}
	call := func(name, args string) agentapi.HostToolResult {
		t.Helper()
		res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: name, CallID: mustUUID(t), Arguments: json.RawMessage(args)})
		noErr(t, err)
		return res
	}
	if res := call(addProjectToolName, fmt.Sprintf(`{"path":%q}`, filepath.Join(t.TempDir(), "new"))); res.Failed {
		t.Errorf("a child cannot add a project: %+v", res)
	}
	before := len(m.List())
	if res := call(uamToolName, `{"op":"routine","args":{"do":"create",`+nightlyRoutine+`}}`); !res.Failed || !strings.Contains(res.Text, "ask the thread that started you") {
		t.Errorf("a child made a routine: %+v", res)
	}
	_, err := m.startSpawn(t.Context(), child.ID, agentapi.HostToolCall{TaskID: child.ID, Name: createTaskToolName, CallID: "launch", Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"work"}`, child.ProjectID))})
	if err == nil || !strings.Contains(err.Error(), "ask the thread that started you") || len(m.List()) != before {
		t.Errorf("launch = %v, %d threads after %d", err, len(m.List()), before)
	}
}
