package web

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Both sides of a move and link targets belong to their resolved Project.
func TestEditScopeProtectsOtherProjects(t *testing.T) {
	t.Setenv("COPILOT_HOME", filepath.Join(t.TempDir(), ".copilot"))
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	s := budgetSession(t, m, sum.ID)
	outside := t.TempDir()
	addProject(t, m, outside)
	if err := os.Symlink(outside, filepath.Join(s.workdir, "escape")); err != nil {
		t.Fatal(err)
	}
	noErr(t, os.Symlink(filepath.Join(outside, "new.go"), filepath.Join(s.workdir, "pending")))
	noErr(t, os.Symlink("pending", filepath.Join(s.workdir, "indirect")))
	noErr(t, os.Symlink("new.go", filepath.Join(s.workdir, "local")))
	noErr(t, os.Symlink("loop", filepath.Join(s.workdir, "loop")))
	m.mu.Lock()
	state := m.sessionStateDirLocked(s)
	m.mu.Unlock()
	for name, tc := range map[string]struct {
		use  agentapi.ToolUse
		deny bool
	}{
		"read other project": {agentapi.ToolUse{Tool: "view", Args: map[string]any{"path": filepath.Join(outside, "b.go")}}, false},
		"external edit":      {agentapi.ToolUse{Tool: "edit", Args: map[string]any{"path": filepath.Join(t.TempDir(), "other.go")}}, false},
		"relative edit":      {agentapi.ToolUse{Tool: "edit", Args: map[string]any{"path": "src/a.go"}}, false},
		"absolute inside":    {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": filepath.Join(s.workdir, "new.go")}}, false},
		"temporary file":     {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": filepath.Join(os.TempDir(), "scratch-uam-test.txt")}}, false},
		"session folder":     {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": filepath.Join(state, "files", "notes.md")}}, false},
		"shell is not known": {agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "echo x > /etc/x"}}, false},
		"absolute outside":   {agentapi.ToolUse{Tool: "edit", Args: map[string]any{"path": filepath.Join(outside, "b.go")}}, true},
		"climbs out":         {agentapi.ToolUse{Tool: "edit", Args: map[string]any{"path": "../elsewhere/c.go"}}, false},
		"patch outside":      {agentapi.ToolUse{Tool: "apply_patch", Args: map[string]any{"patch": "*** Begin Patch\n*** Update File: a.go\n*** Add File: " + filepath.Join(outside, "d.go") + "\n*** End Patch"}}, true},
		"link out":           {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": "escape/e.go"}}, true},
		"dangling outside":   {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": "pending"}}, true},
		"link to dangling":   {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": "indirect"}}, true},
		"unresolved link":    {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": "loop"}}, true},
		"dangling inside":    {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": "local"}}, false},
		"climbs from a link": {agentapi.ToolUse{Tool: "create", Args: map[string]any{"path": "escape/../h.go"}}, false},
		"patch deletes out":  {agentapi.ToolUse{Tool: "apply_patch", Args: map[string]any{"patch": "*** Begin Patch\n*** Delete File: " + filepath.Join(outside, "f.go") + "\n*** End Patch"}}, true},
		"move into sibling":  {agentapi.ToolUse{Tool: "apply_patch", Args: map[string]any{"patch": "*** Update File: a.go\n*** Move to: escape/g.go"}}, true},
		"patch moves out":    {agentapi.ToolUse{Tool: "apply_patch", Args: map[string]any{"patch": "*** Begin Patch\n*** Update File: a.go\n*** Move to: ../g.go\n*** End Patch"}}, false},
	} {
		t.Run(name, func(t *testing.T) {
			tc.use.Workdir = s.workdir
			v := m.preToolUse(t.Context(), s, tc.use)
			if got := v.Deny != ""; got != tc.deny {
				t.Fatalf("deny = %q", v.Deny)
			}
			other := strings.Contains(v.Deny, "belongs to project")
			if tc.deny && (!strings.Contains(v.Deny, "uam scope:") || other && (!strings.Contains(v.Deny, "if the owner explicitly requested") || strings.Contains(v.Deny, "without asking the owner first"))) {
				t.Fatalf("deny = %q", v.Deny)
			}
		})
	}
	// A subagent has no uam_create_task: it reports to its main agent.
	if v := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "edit", AgentID: "sub", Workdir: s.workdir, Args: map[string]any{"path": filepath.Join(outside, "b.go")}}); !strings.Contains(v.Deny, "Report it to the main agent") || strings.Contains(v.Deny, createTaskToolName) {
		t.Fatalf("subagent's deny = %q", v.Deny)
	}
	// A Thread another started has no uam_create_task either.
	m.mu.Lock()
	s.spawnedBy = "parent"
	m.mu.Unlock()
	if v := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "edit", Workdir: s.workdir, Args: map[string]any{"path": filepath.Join(outside, "b.go")}}); !strings.Contains(v.Deny, "Ask your parent thread parent") {
		t.Fatalf("spawned thread's deny = %q", v.Deny)
	}
}

// A Safe Thread in its Project's folder may run git anywhere but in another
// Project: -C, --git-dir, --work-tree and GIT_DIR into one are refused, in
// Safe. A refusal must not direct an unsolicited launch.
func TestGitScopeKeepsAProjectFolderThreadOutOfOtherProjects(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	m, prov, _ := newTestManager(t)
	sum, _ := createTask(t, m, prov, "safe")
	s := budgetSession(t, m, sum.ID)
	other := filepath.Join(home, "lib")
	noErr(t, os.MkdirAll(filepath.Join(s.workdir, "sub"), 0o755))
	noErr(t, os.MkdirAll(other, 0o755))
	addProject(t, m, other)
	plain := t.TempDir()
	rel, err := filepath.Rel(s.workdir, other)
	noErr(t, err)
	run := func(command string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Workdir: s.workdir, Args: map[string]any{"command": command}}).Deny
	}
	for command, deny := range map[string]bool{
		"git status":                                  false,
		"git -C sub status":                           false,
		"git -C " + s.workdir + " log":                false,
		"git -C " + plain + " status":                 false,
		"cd " + other + " && git status":              false, // it reads
		"cd " + other + " && git commit -m x a.go":    true,
		"git -C " + other + " cherry-pick abc":        true,
		"git -C " + rel + " status":                   true,
		"git -C sub -C ../" + rel + " status":         true,
		"git --git-dir=" + other + "/.git log":        true,
		"git --work-tree " + other + " checkout -- .": true,
		"GIT_DIR=" + other + "/.git git log":          true,
		"git -c core.worktree=" + other + " status":   true,
		"git -C ~/lib status":                         true,
		"timeout 5 git -C " + other + " commit -m x":  true,
		"bash -c 'git -C " + other + " reset --hard'": true,
		"git -C ~ status":                             false,
	} {
		got := run(command)
		if (got != "") != deny || deny && (!strings.Contains(got, `is in project "lib"`) || !strings.Contains(got, "if the owner explicitly requested")) {
			t.Errorf("%q: deny = %q", command, got)
		}
	}
	// A worktree Thread keeps its own, stricter refusal.
	m.mu.Lock()
	s.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: s.workdir}
	m.mu.Unlock()
	if got := run("git -C " + other + " status"); !strings.Contains(got, "outside this thread's worktree") {
		t.Fatalf("worktree thread: deny = %q", got)
	}
}

func TestEditScopeFollowsProjectAcrossWorktrees(t *testing.T) {
	m, prov, _ := newTestManager(t)
	sum, _ := createTask(t, m, prov, "yolo")
	s := budgetSession(t, m, sum.ID)
	main := s.workdir
	worktree := filepath.Join(main, worktreesFolder, "branch")
	nested := filepath.Join(main, "other")
	linked := t.TempDir()
	for _, dir := range []string{worktree, nested} {
		noErr(t, os.MkdirAll(dir, 0700))
	}
	otherID := addProject(t, m, nested)
	other, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: otherID})
	noErr(t, err)
	setSession(m, other.ID, func(o *webSession) {
		o.workdir = linked
		o.checkout.Root = linked
		o.place = &store.WebPlace{Mode: placeWorktree, Worktree: linked}
		o.stage = StageSettled
	})
	sibling, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: sum.ProjectID})
	noErr(t, err)
	setSession(m, s.id, func(s *webSession) {
		s.workdir = worktree
		s.place = &store.WebPlace{Mode: placeWorktree, Worktree: worktree}
	})
	_, err = m.changeDirectory(s.id, false, "grant", main)
	noErr(t, err)
	for _, tc := range []struct {
		thread SessionSummary
		dir    string
		deny   bool
	}{
		{sum, main, false},
		{sum, worktree, false},
		{sibling, worktree, false},
		{sum, nested, false}, // owner-started Allow all, including another Project’s tracked worktree
		{sum, linked, false},
		{sibling, nested, true},
		{sibling, linked, true},
		{other, main, true},
		{other, nested, false},
		{other, linked, false},
	} {
		caller := budgetSession(t, m, tc.thread.ID)
		path := filepath.Join(tc.dir, "file")
		v := m.preToolUse(t.Context(), caller, agentapi.ToolUse{Tool: "create", Workdir: caller.workdir, Args: map[string]any{"path": path}})
		if (v.Deny != "") != tc.deny || tc.deny && !strings.Contains(v.Deny, "thread in that project") {
			t.Errorf("project %s editing %q: refusal %q", tc.thread.ProjectID, path, v.Deny)
		}
	}
}

// A Thread folder reached through a link (a linked home or worktrees folder)
// keeps its edits allowed: the edit path is resolved, so the folder must be.
func TestEditScopeAllowsAThreadFolderBehindALink(t *testing.T) {
	t.Setenv("COPILOT_HOME", filepath.Join(t.TempDir(), ".copilot"))
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	s := budgetSession(t, m, sum.ID)
	link := filepath.Join(t.TempDir(), "worktree")
	if err := os.Symlink(s.workdir, link); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	s.workdir = link
	m.mu.Unlock()
	for _, path := range []string{"src/a.go", filepath.Join(link, "b.go")} {
		if v := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "edit", Workdir: link, Args: map[string]any{"path": path}}); v.Deny != "" {
			t.Fatalf("%s: deny = %q", path, v.Deny)
		}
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

// A Thread in its own worktree runs git only on that worktree: -C,
// --git-dir and --work-tree naming another folder are refused. A Thread in
// the Project's folder is not limited.
func TestGitScopeKeepsAWorktreeThreadInItsWorktree(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	s := budgetSession(t, m, sum.ID)
	if err := os.MkdirAll(filepath.Join(s.workdir, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}
	main := t.TempDir()
	run := func(command string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Workdir: s.workdir, Args: map[string]any{"command": command}}).Deny
	}
	if deny := run("git switch -q -c feat/d"); deny != "" {
		t.Fatalf("a Thread in the Project folder may make a branch: %q", deny)
	}
	if deny := run("git -C " + main + " status"); deny != "" {
		t.Fatalf("a Thread in the Project folder was limited: %q", deny)
	}
	m.mu.Lock()
	s.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: s.workdir}
	m.mu.Unlock()
	for command, deny := range map[string]bool{
		"git status":           false,
		"git -C sub status":    false,
		"git -C sub -C .. log": false,

		"git -C " + s.workdir + " commit -m 'a b'":   false,
		"cd " + main + " && git status":              false, // shell is not followed
		"git -C " + main + " status":                 true,
		"git -C sub -C ../.. status":                 true,
		"git --git-dir=" + main + "/.git log":        true,
		"git --work-tree " + main + " checkout -- .": true,
		"echo ok; git -C ../ switch other":           true,
		"git -C ~/elsewhere status":                  true,
		"GIT_DIR=" + main + "/.git git log":          true,
		"GIT_WORK_TREE=" + main + " git status":      true,
		"git -c core.worktree=" + main + " status":   true,
		"GIT_DIR=.git git log":                       false,
		"git -c user.name=x commit -m y":             false,
		"git switch -c other":                        true,
	} {
		if got := run(command); (got != "") != deny || deny && !strings.Contains(got, "uam scope: git ") && !strings.HasPrefix(got, gitGuardLead) {
			t.Errorf("%q: deny = %q", command, got)
		}
	}
	// Without the call's folder, relative values are read from the worktree.
	noDir := func(command string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}}).Deny
	}
	if noDir("git -C sub status") != "" || noDir("git -C .. status") == "" {
		t.Fatal("a call without its folder is not read from the worktree")
	}
}

// A child can inherit Allow all, and a subagent shares the session. Neither
// gets the main agent's write access. Dropping Allow all is immediate.
func TestAllowAllProjectAccessRequiresOwnerAgent(t *testing.T) {
	m, prov, _ := newTestManager(t)
	sum, _ := createTask(t, m, prov, "yolo")
	s := budgetSession(t, m, sum.ID)
	other := t.TempDir()
	addProject(t, m, other)
	noErr(t, os.Symlink(other, filepath.Join(s.workdir, "linked")))
	for _, tc := range []struct {
		name, agent, parent, routine string
		mode                         store.Mode
		unknown, allow               bool
	}{
		{"owner", "", "", "", store.ModeYolo, false, true},
		{"subagent", "sub", "", "", store.ModeYolo, false, false},
		{"child", "", "parent", "", store.ModeYolo, false, false},
		{"routine", "", "", "scheduled", store.ModeYolo, false, false},
		{"unknown", "", "", "", store.ModeYolo, true, false},
		{"assisted", "", "", "", store.ModeAssisted, false, false},
		{"safe", "", "", "", store.ModeSafe, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			setSession(m, sum.ID, func(s *webSession) {
				s.mode, s.modeUnknown, s.spawnedBy, s.routineID, s.place = tc.mode, tc.unknown, tc.parent, tc.routine, nil
			})
			for _, use := range []agentapi.ToolUse{
				{Tool: "edit", Args: map[string]any{"path": filepath.Join(other, "file")}},
				{Tool: "create", Args: map[string]any{"path": "linked/new"}},
				{Tool: "apply_patch", Args: map[string]any{"patch": "*** Begin Patch\n*** Update File: a\n*** Move to: linked/b\n*** End Patch"}},
				shellUse("git -C " + other + " add file"),
			} {
				use.AgentID, use.Workdir = tc.agent, s.workdir
				if v := m.preToolUse(t.Context(), s, use); (v.Deny == "") != tc.allow {
					t.Errorf("%+v: denial %q", use, v.Deny)
				}
			}
			for _, worktree := range []bool{false, true} {
				if worktree {
					setSession(m, sum.ID, func(s *webSession) {
						s.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: s.workdir}
					})
				}
				git := "git -C " + other + " "
				for _, cmd := range []string{git + "status", git + "log --oneline -5", git + "diff --stat HEAD", git + "show HEAD:main.go", "GIT_DIR=" + other + "/.git git log"} {
					use := shellUse(cmd)
					use.AgentID = tc.agent
					if v := m.preToolUse(t.Context(), s, use); (v.Deny == "") != (tc.allow || tc.name == "subagent") {
						t.Errorf("%s worktree=%v: denial %q", cmd, worktree, v.Deny)
					}
				}
				for _, cmd := range []string{git + "diff --output=result", git + "log --out=result", git + "show --ext-diff", git + "-c core.pager=cmd log", git + "status && " + git + "add a", git + "log $options"} {
					use := shellUse(cmd)
					use.AgentID = tc.agent
					if v := m.preToolUse(t.Context(), s, use); (v.Deny == "") != tc.allow {
						t.Errorf("write or unknown %s worktree=%v: denial %q", cmd, worktree, v.Deny)
					}
				}
			}
			for _, cmd := range []string{"git switch other", "git -C " + other + " reset --hard"} {
				if v := m.preToolUse(t.Context(), s, shellUse(cmd)); v.Deny == "" {
					t.Errorf("allowed %s", cmd)
				}
			}
		})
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
		if tool.Name == addProjectToolName || tool.Name == createTaskToolName {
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
	setSession(m, sum.ID, func(s *webSession) { s.ownerStop = 1 })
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
