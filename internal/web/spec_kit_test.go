package web

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

// specKitServer has Spec Kit on, and a stand-in for its program that writes
// what uam looks for and then runs more.
func specKitServer(t *testing.T, more string) *testServer {
	t.Helper()
	specKitProgram(t, more)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	setSpecKit(t, ts.m, SettingsPatch{Switches: map[string]bool{"spec_kit": true}})
	return ts
}

func specKitProgram(t *testing.T, more string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", filepath.Join(home, ".local/bin")+":"+os.Getenv("PATH")) // before one of this computer's own
	mkdirs(t, home, ".local/bin")
	writeProgram(t, filepath.Join(home, ".local/bin/specify"), "#!/bin/sh\necho \"$PWD $*\" >> \"$HOME/log\"\n"+more+`
[ "$1" = init ] || exit 0
mkdir -p .specify/memory .specify/templates
for skill in specify plan tasks implement; do
  mkdir -p ".github/skills/speckit-$skill"
  echo x > ".github/skills/speckit-$skill/SKILL.md"
done
echo '[PRINCIPLE_1_NAME]' > .specify/memory/constitution.md
echo '# Tasks' > .specify/templates/tasks-template.md
echo feature.json > .specify/.gitignore
`)
}

var specKitSkills = []string{"speckit-implement", "speckit-plan", "speckit-specify", "speckit-tasks"}

// specKitThread is an open Thread in the Project's own folder.
func specKitThread(t *testing.T, ts *testServer, project string) SessionSummary {
	t.Helper()
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project})
	noErr(t, err)
	return sum
}

// opensWithTheSkills waits until sum's first prompt went to another
// conversation than old: Copilot reads the skills when it opens one.
func opensWithTheSkills(t *testing.T, ts *testServer, sum SessionSummary, old *agenttest.Conversation) {
	t.Helper()
	waitSent(t, ts.prov, sum, 1)
	if convOf(t, ts.prov, sum) == old || len(old.Sends()) != 0 || old.Closes() != 1 {
		t.Fatalf("the message went to the conversation from before the skills: %q", old.Sends())
	}
}

func setSpecKit(t *testing.T, m *Manager, p SettingsPatch) {
	t.Helper()
	_, err := m.UpdateSettings(p)
	noErr(t, err)
}

func specKitSend(t *testing.T, m *Manager, id, text, choice string) {
	t.Helper()
	if sub, err := m.Submit(id, PromptRequest{Text: text, RequestID: mustUUID(t), SpecKit: choice}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
}

func waitSent(t *testing.T, prov *agenttest.Provider, sum SessionSummary, n int) []string {
	t.Helper()
	waitUntil(t, "a prompt at the provider", func() bool { return len(sentIn(prov, sum)) >= n })
	return sentIn(prov, sum)
}

// The first message of a Thread in a new worktree: the setup command, Spec
// Kit, the constitution's turn, then the owner's text with the steps.
func TestSpecKitGoesInOrder(t *testing.T) {
	ts := specKitServer(t, "")
	repo := branchRepo(t)
	project := addProject(t, ts.m, repo)
	setSetup(t, ts.m, project, `echo "setup $PWD" >> "$HOME/log"`)
	sum := newWorktreeThread(t, ts, project)
	setSession(ts.m, sum.ID, func(s *webSession) { s.skills.choice = &[]string{"review"} })
	first := ts.prov.Last()
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "all")
	if d := mustSummary(t, ts.m, sum.ID); d.Title != "Export as CSV." {
		t.Fatalf("title while it is prepared = %q", d.Title)
	}
	if got := waitSent(t, ts.prov, sum, 1); got[0] != speckit.Constitution {
		t.Fatalf("first = %q", got)
	}
	wt := sum.Worktree.Path
	if log := readFile(t, os.Getenv("HOME"), "log"); log != "setup "+wt+"\n"+wt+" init --here --force --non-interactive --integration copilot --script sh\n" {
		t.Fatalf("ran %q", log)
	}
	conv := convOf(t, ts.prov, sum)
	if skills := conv.Request().Skills; conv == first || skills == nil || !slices.Equal(*skills, append([]string{"review"}, specKitSkills...)) {
		t.Fatalf("the conversation did not open again with the skills: %v", skills)
	}
	conv.EmitTitle(speckit.Constitution[:60]) // as Copilot does at once
	d := detail(t, ts.m, sum.ID)
	want := speckit.Message("Export as CSV.", speckit.All)
	if len(d.Queue) != 1 || d.Queue[0].Text != want || d.Queue[0].SpecKit != "" || d.Title != "Export as CSV." || d.QueuePaused {
		t.Fatalf("behind it: %+v, title %q", d.Queue, d.Title)
	}
	finishTurn(conv, speckit.Constitution, "Five principles.")
	if got := waitSent(t, ts.prov, sum, 2); got[1] != want {
		t.Fatalf("second = %q", got[1])
	}
	if d := detail(t, ts.m, sum.ID); d.Title != "Export as CSV." || len(d.TurnTimings) != 1 || d.TurnTimings[0].UAMPrompt != "constitution" {
		t.Fatalf("title %q, turns %+v", d.Title, d.TurnTimings)
	}
}

// The company's constitution makes the first turn unnecessary, also in the
// Project's folder, and "plan" stops after the tasks.
func TestSpecKitWithACompanyConstitution(t *testing.T) {
	ts := specKitServer(t, "")
	company := filepath.Join(t.TempDir(), "c.md")
	noErr(t, os.WriteFile(company, []byte("# Company\n"), 0o600))
	setSpecKit(t, ts.m, SettingsPatch{SpecKitConstitution: &company, SpecKitExtensions: &[]string{"git"}})
	dir := branchRepo(t)
	project := addProject(t, ts.m, dir)
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project})
	noErr(t, err)
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "plan")
	if got := waitSent(t, ts.prov, sum, 1); got[0] != speckit.Message("Export as CSV.", speckit.Plan) {
		t.Fatalf("sent %q", got)
	}
	if got := readFile(t, dir, ".specify/memory/constitution.md"); got != "# Company\n" {
		t.Fatalf("constitution = %q", got)
	}
	if log := readFile(t, os.Getenv("HOME"), "log"); !strings.HasSuffix(log, " extension add git\n") {
		t.Fatalf("ran %q", log)
	}
}

// A failed preparation says what failed and holds the message; a Resume tries
// again.
func TestSpecKitFailureKeepsTheMessage(t *testing.T) {
	ts := specKitServer(t, `[ -e "$HOME/online" ] || { echo "no network" >&2; exit 3; }`)
	sum := newWorktreeThread(t, ts, addProject(t, ts.m, branchRepo(t)))
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "all")
	waitUntil(t, "the failure", func() bool { return mustSummary(t, ts.m, sum.ID).QueuePaused })
	d := detail(t, ts.m, sum.ID)
	if len(d.Queue) != 1 || d.Queue[0].Text != "Export as CSV." || d.Queue[0].SpecKit != "all" || !d.SetupStartedAt.IsZero() || len(sentIn(ts.prov, sum)) != 0 {
		t.Fatalf("after the failure: %+v", d.Queue)
	}
	if notes := noticeTexts(t, ts.m, sum.ID); len(notes) != 1 || !strings.Contains(notes[0], "`specify init --here") || !strings.Contains(notes[0], "no network") {
		t.Fatalf("notes = %q", notes)
	}
	writeRepoFile(t, os.Getenv("HOME"), "online", "")
	noErr(t, ts.m.ResumeQueue(sum.ID))
	if got := waitSent(t, ts.prov, sum, 1); got[0] != speckit.Constitution {
		t.Fatalf("after the resume: %q", got)
	}
}

// A Resume after an extension failed goes on without it. Spec Kit is there
// by then, but the conversation is from before it.
func TestSpecKitResumeAfterAFailedExtension(t *testing.T) {
	ts := specKitServer(t, `[ "$1" != extension ] || { echo "not found in catalog" >&2; exit 1; }`)
	setSpecKit(t, ts.m, SettingsPatch{SpecKitExtensions: &[]string{"none"}})
	sum := newWorktreeThread(t, ts, addProject(t, ts.m, branchRepo(t)))
	old := convOf(t, ts.prov, sum)
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "all")
	waitUntil(t, "the failure", func() bool { return mustSummary(t, ts.m, sum.ID).QueuePaused })
	if notes := noticeTexts(t, ts.m, sum.ID); len(notes) != 1 || !strings.Contains(notes[0], "to go on without it.\n\n`specify extension add none`") {
		t.Fatalf("notes = %q", notes)
	}
	noErr(t, ts.m.ResumeQueue(sum.ID))
	opensWithTheSkills(t, ts, sum, old)
}

// Stop ends the preparation and holds the message.
func TestStopEndsTheSpecKitPreparation(t *testing.T) {
	ts := specKitServer(t, `echo $$ > "$HOME/pid"; exec sleep 30`)
	dir := branchRepo(t)
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: addProject(t, ts.m, dir)})
	noErr(t, err)
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "all")
	waitUntil(t, "the preparation", func() bool { return readFile(t, os.Getenv("HOME"), "pid") != "(none)" })
	if d := mustSummary(t, ts.m, sum.ID); !d.SetupSpecKit || d.SetupStartedAt.IsZero() {
		t.Fatalf("while it runs: %+v", d)
	}
	_, err = ts.m.Cancel(sum.ID)
	noErr(t, err)
	d := detail(t, ts.m, sum.ID)
	if !d.QueuePaused || len(d.Queue) != 1 || d.Queue[0].SpecKit != "all" || !d.SetupStartedAt.IsZero() || len(noticeTexts(t, ts.m, sum.ID)) != 0 {
		t.Fatalf("after Stop: paused %v, %+v", d.QueuePaused, d.Queue)
	}
}

// The feature message is in the saved queue while the constitution is written,
// so a restart between the two loses nothing.
func TestSpecKitMessageSurvivesARestart(t *testing.T) {
	ts := specKitServer(t, "")
	sum := newWorktreeThread(t, ts, addProject(t, ts.m, branchRepo(t)))
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "all")
	waitSent(t, ts.prov, sum, 1)
	conv := convOf(t, ts.prov, sum)
	conv.EmitTurn(agentapi.TurnWorking, "")
	noErr(t, ts.m.Shutdown(context.Background()))
	prov := agenttest.NewProvider(ts.prov.Name(), allCaps)
	prov.AddConversation(conv.ID(), []agentapi.Item{{ID: "u", Kind: agentapi.ItemUser, Text: speckit.Constitution}})
	m := startManager(t, ts.m.store, prov)
	d := detail(t, m, sum.ID)
	texts := []string{}
	for _, q := range d.Queue {
		texts = append(texts, q.Text)
	}
	if !slices.Contains(texts, speckit.Message("Export as CSV.", speckit.All)) || d.Title != "Export as CSV." {
		t.Fatalf("after the restart: %q, title %q", texts, d.Title)
	}
}

// Two Threads in one folder: Spec Kit is put there once, and each shows the
// feature that it wrote itself.
func TestSpecKitTwoThreadsInOneFolder(t *testing.T) {
	ts := specKitServer(t, "sleep 0.2")
	dir := branchRepo(t)
	project := addProject(t, ts.m, dir)
	var sums []SessionSummary
	var first []*agenttest.Conversation
	for _, name := range []string{"001-a", "002-b"} {
		sum := specKitThread(t, ts, project)
		sums, first = append(sums, sum), append(first, convOf(t, ts.prov, sum))
		specKitSend(t, ts.m, sum.ID, "Build "+name, "all")
	}
	for i := range sums { // both, before a turn of one of them ends
		opensWithTheSkills(t, ts, sums[i], first[i])
	}
	constitutions := 0
	for i, name := range []string{"001-a", "002-b"} {
		if sentIn(ts.prov, sums[i])[0] == speckit.Constitution {
			constitutions++
		}
		writeRepoFile(t, dir, "specs/"+name+"/tasks.md", "- [x] T001 a\n- [ ] T002 b\n")
		tool := agentapi.Item{ID: "c-" + name, Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "create", Status: agentapi.ToolCompleted, Input: `{"path":"specs/` + name + `/tasks.md"}`}}
		finishTurn(convOf(t, ts.prov, sums[i]), "go", "Done.", tool)
	}
	if log := readFile(t, os.Getenv("HOME"), "log"); strings.Count(log, " init ") != 1 || constitutions != 1 {
		t.Fatalf("ran %q, and %d wrote the constitution", log, constitutions)
	}
	for i, name := range []string{"001-a", "002-b"} {
		read, err := ts.m.SpecFeature(sums[i].ID)
		if err != nil || read.Feature == nil || read.Feature.Folder != "specs/"+name || *read.Feature.Tasks != (speckit.Tasks{Done: 1, Total: 2}) || !read.Feature.Build {
			t.Fatalf("%s = %+v, %v", name, read.Feature, err)
		}
	}
	setSpecKit(t, ts.m, SettingsPatch{Switches: map[string]bool{"spec_kit": false}})
	if read, err := ts.m.SpecFeature(sums[0].ID); err != nil || read.Feature != nil {
		t.Fatalf("while off = %+v, %v", read.Feature, err)
	}
}

// A new Thread starts in a worktree from the remote: Spec Kit goes there and
// not to the Project's folder. What it made is work until a commit has it, so
// the worktree stays that long. A message to the settled Thread brings the
// worktree back with the skills and the feature.
func TestSpecKitInAWorktreeFromTheRemote(t *testing.T) {
	ts := specKitServer(t, "")
	repo, project, _ := staleClone(t, ts)
	code, sum, no := createWithPlace(t, ts, project, `{"mode":"worktree","remote":true}`)
	if code != http.StatusCreated {
		t.Fatalf("create = %d %+v", code, no)
	}
	wt := sum.Worktree.Path
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "plan")
	if got := waitSent(t, ts.prov, sum, 1); got[0] != speckit.Constitution {
		t.Fatalf("first = %q", got)
	}
	if !has(sum, "pushed.txt") || !speckit.Ready(wt) || speckit.Ready(repo) {
		t.Fatalf("origin's commit %v, Spec Kit in the worktree %v, in the project's folder %v", has(sum, "pushed.txt"), speckit.Ready(wt), speckit.Ready(repo))
	}
	conv := convOf(t, ts.prov, sum)
	finishTurn(conv, speckit.Constitution, "Five principles.")
	waitSent(t, ts.prov, sum, 2)
	writeRepoFile(t, wt, "specs/001-a/tasks.md", "- [ ] T001 a\n")
	writeRepoFile(t, wt, ".specify/feature.json", `{"feature_directory":"specs/001-a"}`) // ignored, and no work
	setSession(ts.m, sum.ID, func(s *webSession) {
		s.files.nativePaths, s.files.nativePathsAt = []string{"specs/001-a/tasks.md"}, ts.m.now()
	})
	finishTurn(conv, speckit.Message("Export as CSV.", speckit.Plan), "The tasks are written.")
	waitIdle(t, ts.m, sum.ID)
	if err := removeWorktree(t.Context(), wt, sum.Worktree.Branch, false, nil); err == nil || worktreeGone(wt) {
		t.Fatalf("a worktree with Spec Kit's new files was removed: %v", err)
	}

	gitIn(t, wt, "add", ".")
	gitIn(t, wt, "commit", "-q", "-m", "plan")
	_, err := ts.m.Settle(sum.ID)
	noErr(t, err)
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(wt) })
	if read, err := ts.m.SpecFeature(sum.ID); err != nil || read.Feature != nil {
		t.Fatalf("without the worktree = %+v, %v", read.Feature, err)
	}
	sub, err := ts.m.Submit(sum.ID, PromptRequest{Text: "go", RequestID: mustUUID(t), Reopen: true})
	if err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("go = %+v, %v", sub, err)
	}
	if skills := ts.prov.Last().Request().Skills; !speckit.Ready(wt) || skills != nil {
		t.Fatalf("Spec Kit is back %v, the choice of skills %v", speckit.Ready(wt), skills)
	}
	if read, err := ts.m.SpecFeature(sum.ID); err != nil || read.Feature == nil || !read.Feature.Build {
		t.Fatalf("after the message = %+v, %v", read.Feature, err)
	}
}

// Spec Kit in a message that opens a settled Thread again: the queue has the
// message, so the Thread stays open while its folder is prepared, and after a
// failure.
func TestSpecKitReopensASettledThread(t *testing.T) {
	ts := specKitServer(t, `[ -e "$HOME/ok" ] || { echo no; exit 1; }`)
	sum := specKitThread(t, ts, addProject(t, ts.m, branchRepo(t)))
	_, err := ts.m.Settle(sum.ID)
	noErr(t, err)
	sub, err := ts.m.Submit(sum.ID, PromptRequest{Text: "Export as CSV.", RequestID: mustUUID(t), SpecKit: "all", Reopen: true})
	if err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	if n := ts.m.counted("spec_kit_messages"); n != 1 {
		t.Fatalf("spec_kit_messages = %d, want 1", n)
	}
	waitUntil(t, "the queue on hold", func() bool { return detail(t, ts.m, sum.ID).QueuePaused })
	if d := detail(t, ts.m, sum.ID); d.Stage != StageActive || len(d.Queue) != 1 {
		t.Fatalf("after the failure: stage %q, queue %+v", d.Stage, d.Queue)
	}
	writeRepoFile(t, os.Getenv("HOME"), "ok", "")
	noErr(t, ts.m.ResumeQueue(sum.ID))
	if got := waitSent(t, ts.prov, sum, 1); got[0] != speckit.Constitution {
		t.Fatalf("first = %q", got)
	}
}

// Documents that a shell command wrote are in the provider's list only.
func TestSpecFeatureWrittenByAShellCommand(t *testing.T) {
	ts := specKitServer(t, "")
	dir := branchRepo(t)
	sum := specKitThread(t, ts, addProject(t, ts.m, dir))
	writeRepoFile(t, dir, "specs/001-a/tasks.md", "- [ ] T001 a\n")
	setSession(ts.m, sum.ID, func(s *webSession) {
		s.files.nativePaths, s.files.nativePathsAt = []string{"specs/001-a/tasks.md"}, ts.m.now()
	})
	if read, err := ts.m.SpecFeature(sum.ID); err != nil || read.Feature == nil || read.Feature.Folder != "specs/001-a" || !read.Feature.Build {
		t.Fatalf("= %+v, %v", read.Feature, err)
	}
}

// A Thread without Spec Kit does not wait for another one's preparation in
// their worktree.
func TestAnotherThreadDoesNotWaitForSpecKit(t *testing.T) {
	ts := specKitServer(t, `while [ ! -e "$HOME/go" ]; do sleep 0.05; done`)
	other := newWorktreeThread(t, ts, addProject(t, ts.m, branchRepo(t)))
	submitText(t, ts.m, other.ID, "work", SubmissionAccepted)
	finishTurn(ts.prov.Last(), "work", "Done.")
	sum, err := ts.m.Rerun(t.Context(), other.ID, RerunRequest{RequestID: mustUUID(t)})
	noErr(t, err)
	finishTurn(ts.prov.Last(), "work", "Done.")
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "all")
	waitUntil(t, "the preparation", func() bool { return mustSummary(t, ts.m, sum.ID).SetupSpecKit })
	submitText(t, ts.m, other.ID, "Fix it.", SubmissionAccepted)
	writeRepoFile(t, os.Getenv("HOME"), "go", "")
	waitSent(t, ts.prov, sum, 2)
}

// A panic ends the preparation as a failure does, and the folder is free.
func TestSpecKitPanicIsAFailure(t *testing.T) {
	ts := specKitServer(t, "")
	prepareSpecKit = func(context.Context, string, speckit.Company) (bool, error) { panic("no") }
	defer func() { prepareSpecKit = speckit.Prepare }()
	sum := specKitThread(t, ts, addProject(t, ts.m, branchRepo(t)))
	specKitSend(t, ts.m, sum.ID, "Export as CSV.", "all")
	waitUntil(t, "the failure", func() bool { return mustSummary(t, ts.m, sum.ID).QueuePaused })
	if d := detail(t, ts.m, sum.ID); !d.SetupStartedAt.IsZero() || len(d.Queue) != 1 || len(noticeTexts(t, ts.m, sum.ID)) != 1 {
		t.Fatalf("after it: %+v", d.Queue)
	}
	prepareSpecKit = speckit.Prepare
	noErr(t, ts.m.ResumeQueue(sum.ID))
	waitSent(t, ts.prov, sum, 1)
	// The wait for another Thread's preparation ends with its own time.
	turn, _ := ts.m.specKitDirs.Load(sum.Workdir)
	turn.(chan struct{}) <- struct{}{}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := ts.m.prepareSpecKitIn(ctx, sum.Workdir, speckit.Company{}); err == nil || !strings.Contains(err.Error(), "another thread") {
		t.Fatalf("a full folder = %v", err)
	}
}

// Edit changes the owner's words of a waiting message, also once Spec Kit's
// part is in it. uam's own message stays as it is, and none joins a turn.
func TestEditOfAWaitingSpecKitMessage(t *testing.T) {
	ts := specKitServer(t, "")
	sum := specKitThread(t, ts, addProject(t, ts.m, branchRepo(t)))
	ids := []string{mustUUID(t), mustUUID(t), mustUUID(t)}
	setSession(ts.m, sum.ID, func(s *webSession) {
		s.queue.paused = true
		s.queue.prompts = []QueuedPrompt{{RequestID: ids[0], Text: speckit.Constitution}, {RequestID: ids[1], Text: speckit.Message("Export.", speckit.Plan)}, {RequestID: ids[2], Text: "Export.", SpecKit: speckit.All}}
	})
	if err := ts.m.EditQueued(sum.ID, ids[0], "x"); statusOf(err) != http.StatusConflict {
		t.Errorf("the constitution = %v", err)
	}
	noErr(t, ts.m.EditQueued(sum.ID, ids[1], "Import."))
	noErr(t, ts.m.EditQueued(sum.ID, ids[2], "Import."))
	long := strings.Repeat("x", maxPromptBytes)
	for _, id := range ids[1:] {
		if err := ts.m.EditQueued(sum.ID, id, long); statusOf(err) != http.StatusRequestEntityTooLarge {
			t.Errorf("a full message with Spec Kit's part = %v", err)
		}
	}
	if q := detail(t, ts.m, sum.ID).Queue; q[0].Text != speckit.Constitution || q[1].Text != speckit.Message("Import.", speckit.Plan) || q[2].Text != "Import." || q[2].SpecKit != speckit.All {
		t.Fatalf("queue = %+v", q)
	}
	convOf(t, ts.prov, sum).EmitTurn(agentapi.TurnWorking, "")
	for _, id := range ids {
		if err := ts.m.SteerQueued(sum.ID, id); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "a turn of its own") {
			t.Errorf("Send now = %v", err)
		}
	}
}

// Autopilot chosen for the new Thread is on again in the conversation that
// has the skills, before the first message.
func TestSpecKitKeepsAutopilot(t *testing.T) {
	specKitProgram(t, "")
	m, prov, _ := newCommandRoutineManager(t)
	setSpecKit(t, m, SettingsPatch{Switches: map[string]bool{"spec_kit": true, "autopilot": true}})
	project := addProject(t, m, branchRepo(t))
	for mode, want := range map[string]int{"": 2, "autopilot": 2, "interactive": 1} {
		sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project, Mode: "yolo", Autopilot: true})
		noErr(t, err)
		if mode != "" {
			convOf(t, prov.Provider, sum).Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: mode}})
		}
		before := len(prov.ran()) - 1
		specKitSend(t, m, sum.ID, "Export as CSV.", "all")
		waitSent(t, prov.Provider, sum, 1)
		if ran := prov.ran()[before:]; len(ran) != want || ran[len(ran)-1] != "autopilot on" {
			t.Errorf("%q before the message: ran %q", mode, ran)
		}
	}
}

// The conversation that UAM closed had no message, so the owner's first one
// still gives the Thread its title, before the constitution is written.
func TestSpecKitThreadIsTitled(t *testing.T) {
	specKitProgram(t, "")
	prov := agenttest.NewPager("fake", titleCaps)
	prov.SetModels(selectionModels(), nil)
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) { return "CSV export", nil })
	m := startManager(t, openTestStore(t), prov)
	setSpecKit(t, m, SettingsPatch{TitleModel: map[string]string{"fake": "a"}, Switches: map[string]bool{"spec_kit": true}})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, branchRepo(t))})
	noErr(t, err)
	specKitSend(t, m, sum.ID, "Export as CSV.", "all")
	waitUntil(t, "the title", func() bool { return summaryOf(t, m, sum.ID).Title == "CSV export" })
	if reqs := prov.TitleRequests(); len(reqs) != 1 || reqs[0].Text != "Export as CSV." {
		t.Fatalf("title requests = %+v", reqs)
	}
}

func TestSpecKitIsRefusedWhileOff(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	sum, _ := createTask(t, ts.m, ts.prov, "safe")
	for choice, want := range map[string]int{"all": http.StatusConflict, "some": http.StatusBadRequest} {
		if _, err := ts.m.Submit(sum.ID, PromptRequest{Text: "x", RequestID: mustUUID(t), SpecKit: choice}); statusOf(err) != want {
			t.Errorf("%s = %v", choice, err)
		}
	}
	ts.want(t, http.StatusOK, http.MethodGet, "/api/spec-kit?project="+sum.ProjectID, "", withCookie(ts))
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/none/spec", "", withCookie(ts))
}

// The browser finds the added part by its first words.
func TestSpecKitWordsInTheBrowser(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("../../web/packages/ui/src/lib/specKit.ts")
	noErr(t, err)
	added, _, _ := strings.Cut(speckit.Message("", speckit.All), "specify,")
	if !strings.Contains(string(data), "'"+added+"'") {
		t.Fatalf("specKit.ts does not look for %q", added)
	}
	if start := speckit.Constitution[:strings.Index(speckit.Constitution, ",")]; !strings.Contains(string(data), "'"+start+"'") {
		t.Fatalf("specKit.ts does not look for %q", start)
	}
	if !strings.Contains(speckit.Message("", speckit.Plan), "Then stop") || strings.Contains(speckit.Message("", speckit.All), "Then stop") {
		t.Fatal("specKit.ts tells the choices apart by \"Then stop\"")
	}
}
