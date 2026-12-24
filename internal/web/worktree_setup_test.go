package web

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// setupRepo is worktreeRepo whose main ignores the files a test puts in
// ignored folders and names, and lists include as its .worktreeinclude.
func setupRepo(t *testing.T, include string) string {
	t.Helper()
	repo := worktreeRepo(t)
	writeRepoFile(t, repo, ".gitignore", ".env*\n*.local\nsecrets/\nout/\nnode_modules/\n.worktrees/\n")
	if include != "" {
		writeRepoFile(t, repo, ".worktreeinclude", include)
	}
	gitIn(t, repo, "add", ".")
	gitIn(t, repo, "commit", "-q", "-m", "ignore")
	return repo
}

func setSetup(t *testing.T, m *Manager, project, command string) {
	t.Helper()
	_, err := m.patchProject(project, projectPatch{SetupCommand: &command})
	noErr(t, err)
}

// setupThread is an Allow all Thread in a new worktree of repo, whose
// Project has command as its setup command ("" for none).
func setupThread(t *testing.T, repo, command string) (*testServer, SessionSummary, *agenttest.Conversation) {
	t.Helper()
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	setSetup(t, ts.m, project, command)
	return ts, newWorktreeThread(t, ts, project), ts.prov.Last()
}

func newWorktreeThread(t *testing.T, ts *testServer, project string) SessionSummary {
	t.Helper()
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Mode: "yolo", Place: &PlaceRequest{Mode: placeWorktree}})
	noErr(t, err)
	return sum
}

func submitText(t *testing.T, m *Manager, id, text, want string) {
	t.Helper()
	if sub, err := m.Submit(id, PromptRequest{Text: text, RequestID: mustUUID(t)}); err != nil || sub.Status != want {
		t.Fatalf("prompt %q = %+v, %v; want %s", text, sub, err, want)
	}
}

func readFile(t *testing.T, elem ...string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(elem...))
	if errors.Is(err, os.ErrNotExist) {
		return "(none)"
	}
	noErr(t, err)
	return string(data)
}

func placeOf(m *Manager, id string) store.WebPlace {
	m.mu.Lock()
	defer m.mu.Unlock()
	return *m.sessions[id].folder.place
}

func noticeTexts(t *testing.T, m *Manager, id string) []string {
	t.Helper()
	var out []string
	for _, it := range detail(t, m, id).Items {
		if it.Kind == agentapi.ItemNotice {
			out = append(out, it.Text)
		}
	}
	return out
}

// Only files git ignores that .worktreeinclude names are copied: not a
// tracked one, not an untracked one git lists, nothing of another worktree
// and nothing a link brings in from outside the Project.
func TestWorktreeIncludeCopiesIgnoredFilesOnly(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, "# files for new worktrees\n.env*\nsecrets/*\n!secrets/skip.txt\nREADME.md\nnotes.txt\n*.local\n")
	outside := filepath.Join(t.TempDir(), "outside.txt")
	noErr(t, os.WriteFile(outside, []byte("outside\n"), 0o600))
	writeRepoFile(t, repo, ".env", "KEY=1\n")
	noErr(t, os.Chmod(filepath.Join(repo, ".env"), 0o600))
	writeRepoFile(t, repo, "docs/.env.test", "KEY=2\n")
	writeRepoFile(t, repo, ":(top)x.local", "odd\n")
	writeRepoFile(t, repo, "secrets/key.pem", "pem\n")
	writeRepoFile(t, repo, "secrets/skip.txt", "skip\n")
	writeRepoFile(t, repo, "README.md", "changed here\n")
	writeRepoFile(t, repo, "notes.txt", "git lists it\n")
	writeRepoFile(t, repo, "node_modules/pkg/index.js", "x\n")
	noErr(t, os.Symlink("../secrets/key.pem", filepath.Join(repo, "docs", "in.local")))
	noErr(t, os.Symlink(outside, filepath.Join(repo, "out.local")))
	gitIn(t, repo, "worktree", "add", "-q", "-b", "other", filepath.Join(repo, ".worktrees", "other"))
	writeRepoFile(t, repo, ".worktrees/other/.env", "OTHER=1\n")

	ts, sum, conv := setupThread(t, repo, "")
	wt := sum.Worktree.Path
	for name, want := range map[string]string{
		".env": "KEY=1\n", "docs/.env.test": "KEY=2\n", "secrets/key.pem": "pem\n", "docs/in.local": "pem\n", ":(top)x.local": "odd\n",
		"secrets/skip.txt": "(none)", "README.md": "# demo\n", "notes.txt": "(none)", "node_modules/pkg/index.js": "(none)",
		"out.local": "(none)", ".worktrees/other/.env": "(none)",
	} {
		if got := readFile(t, wt, name); got != want {
			t.Errorf("%s in the worktree = %q, want %q", name, got, want)
		}
	}
	info, err := os.Lstat(filepath.Join(wt, ".env"))
	noErr(t, err)
	if info.Mode().Perm() != 0o600 {
		t.Errorf(".env mode = %v", info.Mode())
	}
	if info, err := os.Lstat(filepath.Join(wt, "docs/in.local")); err != nil || !info.Mode().IsRegular() {
		t.Errorf("a link inside the Project = %v, %v; want the file it points to", info, err)
	}
	if out := gitOutput(t, wt, "status", "--porcelain"); out != "" {
		t.Errorf("the copies show in git status: %q", out)
	}
	// Without a setup command the message goes at once. The owner is told once
	// what was left out.
	submitText(t, ts.m, sum.ID, "go", SubmissionAccepted)
	if got := noticeTexts(t, ts.m, sum.ID); len(got) != 1 || !strings.Contains(got[0], "out.local") || strings.Contains(got[0], "in.local") {
		t.Errorf("notices = %q", got)
	}
	finishTurn(conv, "go", "Done.")
	submitText(t, ts.m, sum.ID, "again", SubmissionAccepted)
	if got := noticeTexts(t, ts.m, sum.ID); len(got) != 1 {
		t.Errorf("notices after the second message = %q", got)
	}
}

// Without a .worktreeinclude, or with a link in its place, nothing is copied.
func TestWorktreeWithoutIncludeCopiesNothing(t *testing.T) {
	t.Parallel()
	for name, include := range map[string]func(*testing.T, string){
		"no file": func(*testing.T, string) {},
		"a link": func(t *testing.T, repo string) {
			writeRepoFile(t, repo, "out/patterns", ".env\n")
			noErr(t, os.Symlink("out/patterns", filepath.Join(repo, ".worktreeinclude")))
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			repo := setupRepo(t, "")
			writeRepoFile(t, repo, ".env", "KEY=1\n")
			include(t, repo)
			ts, sum, _ := setupThread(t, repo, "")
			if got := readFile(t, sum.Worktree.Path, ".env"); got != "(none)" {
				t.Fatalf(".env = %q", got)
			}
			if p := placeOf(ts.m, sum.ID); p.Prepared != nil || p.CopyNote != "" || p.SetupDue {
				t.Fatalf("place = %+v", p)
			}
		})
	}
}

// A Project in a subfolder of its repository reads its own .worktreeinclude,
// whose patterns start at that folder.
func TestWorktreeIncludeOfASubfolderProject(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, "")
	writeRepoFile(t, repo, "docs/.worktreeinclude", "/.env\n/secrets/key.pem\n")
	gitIn(t, repo, "add", ".")
	gitIn(t, repo, "commit", "-q", "-m", "include")
	writeRepoFile(t, repo, ".env", "ROOT=1\n")
	writeRepoFile(t, repo, "docs/.env", "DOCS=1\n")
	writeRepoFile(t, repo, "docs/secrets/key.pem", "pem\n")
	ts, sum, _ := setupThread(t, filepath.Join(repo, "docs"), "")
	wt := sum.Worktree.Path
	if sum.Workdir != filepath.Join(wt, "docs") || readFile(t, wt, "docs/.env") != "DOCS=1\n" || readFile(t, wt, "docs/secrets/key.pem") != "pem\n" || readFile(t, wt, ".env") != "(none)" {
		t.Fatalf("workdir %q, docs/.env %q, .env %q", sum.Workdir, readFile(t, wt, "docs/.env"), readFile(t, wt, ".env"))
	}
	// The record names the files from the worktree's top, as git status does.
	if got := *placeOf(ts.m, sum.ID).Prepared; len(got) != 2 || got[0].Path != "docs/.env" {
		t.Fatalf("prepared = %+v", got)
	}
}

// Past the count or size limit nothing is copied, and a file the branch does
// not ignore stays out: a commit there could take it along.
func TestWorktreeIncludeLimits(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		add  func(t *testing.T, repo string)
		want string
	}{
		"count": {func(t *testing.T, repo string) {
			for i := range maxPreparedFiles + 1 {
				writeRepoFile(t, repo, fmt.Sprintf("secrets/%d", i), "x")
			}
		}, "names 502 files, more than the 500"},
		"size": {func(t *testing.T, repo string) {
			writeRepoFile(t, repo, "secrets/big", "")
			noErr(t, os.Truncate(filepath.Join(repo, "secrets/big"), maxPreparedBytes+1))
		}, "more than the 100 MB"},
		"branch": {func(t *testing.T, repo string) {
			gitIn(t, repo, "rm", "-q", "--cached", ".gitignore")
			gitIn(t, repo, "commit", "-q", "-m", "no rules")
		}, "does not ignore them on this branch: `.env`"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			repo := setupRepo(t, ".env\nsecrets/\n")
			writeRepoFile(t, repo, ".env", "KEY=1\n")
			tc.add(t, repo)
			ts, sum, _ := setupThread(t, repo, "")
			if got := readFile(t, sum.Worktree.Path, ".env"); got != "(none)" {
				t.Fatalf(".env = %q", got)
			}
			submitText(t, ts.m, sum.ID, "go", SubmissionAccepted)
			if got := noticeTexts(t, ts.m, sum.ID); len(got) != 1 || !strings.Contains(got[0], tc.want) {
				t.Fatalf("notices = %q, want %q", got, tc.want)
			}
		})
	}
}

// What cannot be copied is said, and never fails the Thread.
func TestCopyIncludedSaysWhatItLeftOut(t *testing.T) {
	t.Parallel()
	outside := t.TempDir()
	writeRepoFile(t, outside, ".worktreeinclude", ".env\n")
	if files, note := copyIncluded(t.Context(), outside, outside, outside); files != nil || !strings.Contains(note, "copied no `.worktreeinclude` files") {
		t.Fatalf("outside git: %v, %q", files, note)
	}
	repo := setupRepo(t, "secrets/\n.env*\n")
	for i := range maxNamedFiles + 2 {
		noErr(t, os.MkdirAll(filepath.Join(repo, "secrets"), 0o755))
		noErr(t, os.Symlink(outside, filepath.Join(repo, "secrets", strconv.Itoa(i))))
	}
	writeRepoFile(t, repo, ".env", "KEY=1\n")
	writeRepoFile(t, repo, ".env.d/a", "KEY=2\n")
	wt := filepath.Join(t.TempDir(), "wt")
	gitIn(t, repo, "worktree", "add", "-q", "-b", "other", wt)
	// The worktree has a file where a copy needs a folder, and one of its own.
	writeRepoFile(t, wt, ".env.d", "a file\n")
	writeRepoFile(t, wt, ".env", "its own\n")
	files, note := copyIncluded(t.Context(), repo, wt, wt)
	if len(files) != 0 || !strings.Contains(note, "`.env.d/a`, `secrets/0`") || !strings.HasSuffix(note, " and 3 more.") || readFile(t, wt, ".env") != "its own\n" {
		t.Fatalf("copied %v, note %q, .env %q", files, note, readFile(t, wt, ".env"))
	}
	if got := unpreparedFiles(t.Context(), outside, nil); got != nil {
		t.Fatalf("files of a folder outside git = %v", got)
	}
	if got := setupOutput(nil, map[string]string{"a": "hash"}); got != nil {
		t.Fatalf("output with an unknown start = %v", got)
	}
}

// The setup command runs once, after the copy, while the first message waits
// in the queue and the Thread says so; then the message goes.
func TestSetupCommandRunsOnceBeforeTheFirstMessage(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, ".env\n")
	writeRepoFile(t, repo, ".env", "KEY=1\n")
	ts, sum, conv := setupThread(t, repo, `cat .env >> out.local; echo "$UAM_PORT_BASE" >> out.local; while [ ! -e go.local ]; do sleep 0.01; done`)
	wt := sum.Worktree.Path
	if sum.State != StateIdle || !sum.SetupStartedAt.IsZero() {
		t.Fatalf("before a message = %+v", sum)
	}
	submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
	d := detail(t, ts.m, sum.ID)
	if d.State != StateStarting || d.SetupStartedAt.IsZero() || len(d.Queue) != 1 || d.Queue[0].Text != "first" || len(conv.Sends()) != 0 {
		t.Fatalf("while it runs: state %q, since %v, queue %+v, sends %q", d.State, d.SetupStartedAt, d.Queue, conv.Sends())
	}
	// A second message waits behind the first, also when it would steer.
	if sub, err := ts.m.Submit(sum.ID, PromptRequest{Text: "second", RequestID: mustUUID(t), Mode: ModeSteer}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("second = %+v, %v", sub, err)
	}
	// It counts as work: the Thread cannot be put away under it.
	if _, err := ts.m.Settle(sum.ID); err == nil {
		t.Fatal("settled while the setup runs")
	}
	writeRepoFile(t, wt, "go.local", "")
	if sends := waitSends(t, conv, 1); sends[0] != "first" {
		t.Fatalf("sends = %q", sends)
	}
	if got := noticeTexts(t, ts.m, sum.ID); len(got) != 0 {
		t.Fatalf("a setup that worked says %q", got)
	}
	if note := conv.Request().Hooks.Prompt(t.Context()); note != "" {
		t.Fatalf("the agent is told %q", note)
	}
	finishTurn(conv, "first", "Done.")
	waitSends(t, conv, 2)
	finishTurn(conv, "second", "Done.")
	want := fmt.Sprintf("KEY=1\n%d\n", placeOf(ts.m, sum.ID).PortBase)
	if got := readFile(t, wt, "out.local"); got != want {
		t.Fatalf("the command left %q, want %q", got, want)
	}
	if d := mustSummary(t, ts.m, sum.ID); !d.SetupStartedAt.IsZero() || countOf(ts.m, "worktree_setups") != 1 {
		t.Fatalf("after = %+v, setups %d", d.SetupStartedAt, countOf(ts.m, "worktree_setups"))
	}
}

// A failed setup sends the message all the same: the agent gets the command,
// its exit code and the end of its output once, and the owner sees them.
func TestFailedSetupTellsTheAgentAndTheOwnerOnce(t *testing.T) {
	t.Parallel()
	ts, sum, conv := setupThread(t, setupRepo(t, ""), "echo missing lockfile; exit 3")
	submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
	waitSends(t, conv, 1)
	got := noticeTexts(t, ts.m, sum.ID)
	if want := "UAM ran `echo missing lockfile; exit 3` · exit 3 · the worktree setup failed, and the agent was told\n\n```text\nmissing lockfile\n```"; len(got) != 1 || got[0] != want {
		t.Fatalf("notices = %q, want %q", got, want)
	}
	note := conv.Request().Hooks.Prompt(t.Context())
	if want := "uam place: this worktree's setup command `echo missing lockfile; exit 3` failed (exit 3).\n```text\nmissing lockfile\n```"; note != want {
		t.Fatalf("note = %q, want %q", note, want)
	}
	finishTurn(conv, "first", "Done.")
	submitText(t, ts.m, sum.ID, "again", SubmissionAccepted)
	if note := conv.Request().Hooks.Prompt(t.Context()); note != "" || len(noticeTexts(t, ts.m, sum.ID)) != 1 {
		t.Fatalf("told again: %q, notices %q", note, noticeTexts(t, ts.m, sum.ID))
	}
}

func TestSetupFailureSaysATimeout(t *testing.T) {
	t.Parallel()
	owner, agent := setupFailure("npm ci", checkResult{exit: 137, timedOut: true})
	if owner != "UAM ran `npm ci` · timed out after 10m · the worktree setup failed, and the agent was told" || agent != "uam place: this worktree's setup command `npm ci` failed (timed out after 10m)." {
		t.Fatalf("owner %q, agent %q", owner, agent)
	}
}

// Stop ends the setup. The message keeps its place in the paused queue, and
// Resume sends it without a second run; the agent learns it was cut short.
func TestStopEndsTheSetup(t *testing.T) {
	t.Parallel()
	ts, sum, conv := setupThread(t, setupRepo(t, ""), "echo x >> out.local; sleep 60; echo late >> out.local")
	submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
	waitUntil(t, "the command", func() bool { return readFile(t, sum.Worktree.Path, "out.local") == "x\n" })
	got, err := ts.m.Cancel(sum.ID)
	noErr(t, err)
	if got.State != StateCancelled || got.StopReason != stopOwner || !got.QueuePaused || got.Queued != 1 || !got.SetupStartedAt.IsZero() {
		t.Fatalf("after Stop = state %q, reason %q, paused %v, queued %d", got.State, got.StopReason, got.QueuePaused, got.Queued)
	}
	if _, err := ts.m.Cancel(sum.ID); err == nil {
		t.Fatal("a second Stop found work")
	}
	noErr(t, ts.m.ResumeQueue(sum.ID))
	waitSends(t, conv, 1)
	if note := conv.Request().Hooks.Prompt(t.Context()); !strings.Contains(note, "was stopped before it finished") {
		t.Fatalf("note = %q", note)
	}
	if out := readFile(t, sum.Worktree.Path, "out.local"); out != "x\n" || countOf(ts.m, "worktree_setups") != 1 {
		t.Fatalf("the command left %q after %d runs", out, countOf(ts.m, "worktree_setups"))
	}
}

// A service that stops while the setup runs leaves it due: the message is
// still there, paused, and Resume runs the setup again before it goes.
func TestSetupCutByARestartRunsAgain(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, "")
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	useWorktreeRoot(t, m)
	project := addProject(t, m, repo)
	setSetup(t, m, project, "echo x >> out.local; [ -e go.local ] || sleep 60")
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree}})
	noErr(t, err)
	submitText(t, m, sum.ID, "first", SubmissionQueued)
	waitUntil(t, "the command", func() bool { return readFile(t, sum.Worktree.Path, "out.local") == "x\n" })
	port := placeOf(m, sum.ID).PortBase
	noErr(t, m.Shutdown(context.Background()))

	prov := agenttest.NewProvider("fake", allCaps)
	prov.AddConversation(sum.ConversationID, nil)
	again := startManager(t, st, prov)
	if d := detail(t, again, sum.ID); !d.QueuePaused || len(d.Queue) != 1 || !placeOf(again, sum.ID).SetupDue || placeOf(again, sum.ID).PortBase != port {
		t.Fatalf("after the restart: queue %+v paused %v, place %+v", d.Queue, d.QueuePaused, placeOf(again, sum.ID))
	}
	writeRepoFile(t, sum.Worktree.Path, "go.local", "")
	noErr(t, again.ResumeQueue(sum.ID))
	waitUntil(t, "the message", func() bool { return prov.Last() != nil && len(prov.Last().Sends()) == 1 })
	if got := readFile(t, sum.Worktree.Path, "out.local"); got != "x\nx\n" {
		t.Fatalf("the command left %q", got)
	}
	if note := prov.Last().Request().Hooks.Prompt(t.Context()); note != "" || placeOf(again, sum.ID).SetupDue {
		t.Fatalf("note %q, place %+v", note, placeOf(again, sum.ID))
	}
}

// A setup command cleared before the first message leaves nothing to run.
func TestClearedSetupCommandDoesNotRun(t *testing.T) {
	t.Parallel()
	ts, sum, _ := setupThread(t, setupRepo(t, ""), "echo x > out.local")
	setSetup(t, ts.m, sum.ProjectID, "")
	submitText(t, ts.m, sum.ID, "first", SubmissionAccepted)
	if readFile(t, sum.Worktree.Path, "out.local") != "(none)" || placeOf(ts.m, sum.ID).SetupDue {
		t.Fatal("the cleared command ran or is still due")
	}
}

// A Thread in the Project's folder is never set up.
func TestSetupIsForWorktreesOnly(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, "")
	ts := newTestServer(t, ServerConfig{})
	project := addProject(t, ts.m, repo)
	setSetup(t, ts.m, project, "echo x > out.local")
	for _, place := range []*PlaceRequest{nil, {Mode: placeBranch}} {
		sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Prompt: "go", Place: place})
		noErr(t, err)
		waitSends(t, ts.prov.Last(), 1)
		finishTurn(ts.prov.Last(), "go", "Done.")
		if readFile(t, repo, "out.local") != "(none)" || strings.Contains(ts.prov.Last().Request().Instructions, "ports") {
			t.Fatalf("set up in the Project's folder (%+v): %+v", place, sum)
		}
	}
}

// The commands that start a turn wait for the setup too; the others run.
func TestCommandsWaitForTheSetup(t *testing.T) {
	t.Parallel()
	ts, sum, _ := setupThread(t, setupRepo(t, ""), "sleep 60")
	ts.m.mu.Lock()
	s := ts.m.sessions[sum.ID]
	ts.m.mu.Unlock()
	if err := ts.m.setupBeforeCommand(s, &agentapi.Command{Name: "compact"}); err != nil {
		t.Fatalf("/compact = %v", err)
	}
	if err := ts.m.setupBeforeCommand(s, &agentapi.Command{Name: "tidy", Kind: agentapi.CommandSkill}); !errors.Is(err, errSettingUp) {
		t.Fatalf("a skill command = %v", err)
	}
	if got := mustSummary(t, ts.m, sum.ID); got.SetupStartedAt.IsZero() {
		t.Fatal("the skill command did not start the setup")
	}
	_, err := ts.m.Cancel(sum.ID)
	noErr(t, err)
	if err := ts.m.setupBeforeCommand(s, &agentapi.Command{Name: "tidy", Kind: agentapi.CommandSkill}); err != nil {
		t.Fatalf("a skill command after the setup = %v", err)
	}
}

// A Thread an agent starts, and a routine's run, wait for their setup as the
// owner's do, and Stop on the creator ends the child's.
func TestChildThreadsAndRoutinesAreSetUp(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, ".env\n")
	writeRepoFile(t, repo, ".env", "KEY=1\n")
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	setSetup(t, ts.m, project, "echo x >> out.local; while [ ! -e go.local ]; do sleep 0.01; done")
	parent, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project})
	noErr(t, err)
	start := func(req CreateRequest) (SessionSummary, *agenttest.Conversation) {
		t.Helper()
		req.Provider, req.ProjectID, req.Mode, req.Place = ts.prov.Name(), project, "yolo", &PlaceRequest{Mode: placeWorktree}
		sum, err := ts.m.Create(req)
		noErr(t, err)
		if sum.State != StateStarting || sum.Queued != 1 || readFile(t, sum.Worktree.Path, ".env") != "KEY=1\n" {
			t.Fatalf("%q: state %q, queued %d", req.Prompt, sum.State, sum.Queued)
		}
		return sum, ts.prov.Last()
	}
	run, conv := start(CreateRequest{Prompt: "nightly", routineID: "r1", autopilot: false})
	ts.m.mu.Lock()
	busy := ts.m.sessions[run.ID].routineBusyLocked(false)
	ts.m.mu.Unlock()
	if !busy {
		t.Fatal("the routine's run reads as ended while its worktree is set up")
	}
	writeRepoFile(t, run.Worktree.Path, "go.local", "")
	waitSends(t, conv, 1)

	child, conv := start(CreateRequest{Prompt: "child work", spawnedBy: parent.ID})
	if _, err := ts.m.Cancel(parent.ID); err != nil {
		t.Fatal(err)
	}
	if got := mustSummary(t, ts.m, child.ID); got.State != StateCancelled || !got.QueuePaused || !got.SetupStartedAt.IsZero() || len(conv.Sends()) != 0 {
		t.Fatalf("the child after the creator's Stop = state %q, paused %v", got.State, got.QueuePaused)
	}
}

// A routine's run whose Autopilot was turned on keeps it for the message that
// waited for the setup.
func TestQueuedRoutineMessageKeepsItsAutopilot(t *testing.T) {
	t.Parallel()
	ts, sum, conv := setupThread(t, setupRepo(t, ""), "true")
	ts.m.mu.Lock()
	s := ts.m.sessions[sum.ID]
	s.execution.autopilotGen = s.gen // its launch turned Autopilot on
	ts.m.mu.Unlock()
	if _, err := ts.m.submit(s, turnInput{text: "nightly", routine: true, launch: true}, mustUUID(t), ModeSend); err != nil {
		t.Fatal(err)
	}
	waitSends(t, conv, 1)
	if p := conv.Prompts(); p[0].NoAutopilot {
		t.Fatal("the queued message turned the run's autopilot off")
	}
}

// Branch from here makes a worktree of its own, set up as any other: with the
// Project's ignored files, on its first message.
func TestForkedWorktreeIsSetUp(t *testing.T) {
	t.Parallel()
	m, p, _, source, repo := worktreeForkManager(t)
	writeRepoFile(t, repo, ".worktreeinclude", ".env\n")
	writeRepoFile(t, repo, ".git/info/exclude", ".env\n*.local\n")
	writeRepoFile(t, repo, ".env", "KEY=1\n")
	setSetup(t, m, source.ProjectID, "echo x >> out.local")
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)})
	noErr(t, err)
	if readFile(t, branch.Workdir, ".env") != "KEY=1\n" || readFile(t, branch.Workdir, "out.local") != "(none)" {
		t.Fatal("the branch has no .env, or was set up before its first message")
	}
	if a, b := placeOf(m, source.ID).PortBase, placeOf(m, branch.ID).PortBase; a == 0 || b == 0 || a == b {
		t.Fatalf("ports %d and %d", a, b)
	}
	p.AddConversation(branch.ConversationID, nil)
	submitText(t, m, branch.ID, "go on", SubmissionQueued)
	waitUntil(t, "the branch's message", func() bool { return len(p.Last().Sends()) == 1 })
	if got := readFile(t, branch.Workdir, "out.local"); got != "x\n" {
		t.Fatalf("the command left %q", got)
	}
}

// An unchanged copy, and an unchanged file the setup command made, do not
// keep the worktree of a settled Thread. Using the thread again brings the
// worktree back set up.
func TestSettleRemovesAPreparedWorktreeAndReopenPreparesIt(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, ".env\nsecrets/\n")
	writeRepoFile(t, repo, ".env", "KEY=1\n")
	writeRepoFile(t, repo, "secrets/key.pem", "pem\n")
	ts, sum, conv := setupThread(t, repo, "echo PORT=$UAM_PORT_BASE >> .env; mkdir -p out/lib node_modules/pkg; echo made > out/lib/a; echo x > node_modules/pkg/i.js")
	wt := sum.Worktree.Path
	submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
	waitSends(t, conv, 1)
	finishTurn(conv, "first", "Done.")
	list, err := ts.m.ListWorktrees(t.Context())
	noErr(t, err)
	if len(list.Worktrees) != 1 || list.Worktrees[0].Uncommitted != 0 {
		t.Fatalf("listed = %+v", list.Worktrees)
	}
	_, err = ts.m.Settle(sum.ID)
	noErr(t, err)
	waitUntil(t, "the worktree's removal", func() bool { return placeOf(ts.m, sum.ID).PortBase == 0 && worktreeGone(wt) })

	writeRepoFile(t, repo, ".env", "KEY=2\n")
	_, err = ts.m.Reopen(sum.ID)
	noErr(t, err)
	submitText(t, ts.m, sum.ID, "more", SubmissionQueued)
	waitUntil(t, "the message", func() bool { c := ts.prov.Last(); return c != conv && len(c.Sends()) == 1 })
	// The new worktree has ports again, and the agent is told the same ones.
	port := placeOf(ts.m, sum.ID).PortBase
	if got, want := readFile(t, wt, ".env"), fmt.Sprintf("KEY=2\nPORT=%d\n", port); port == 0 || got != want {
		t.Fatalf(".env after the restore = %q, want %q", got, want)
	}
	if got, want := ts.prov.Last().Request().Instructions, fmt.Sprintf("Use ports %d-", port); !strings.Contains(got, want) {
		t.Fatalf("instructions = %q, want %q", got, want)
	}
	if countOf(ts.m, "worktree_setups") != 2 {
		t.Fatalf("setups = %d", countOf(ts.m, "worktree_setups"))
	}
}

// A changed copy, a file added beside the copies and a file that was there
// before the setup command ran all keep the worktree.
func TestChangedOrAddedIgnoredFilesKeepTheWorktree(t *testing.T) {
	t.Parallel()
	cases := map[string]struct {
		before, after func(t *testing.T, ts *testServer, sum SessionSummary)
		kept          int
	}{
		"unchanged": {},
		"changed copy": {after: func(t *testing.T, _ *testServer, sum SessionSummary) {
			writeRepoFile(t, sum.Worktree.Path, ".env", "KEY=mine\n")
		}, kept: 1},
		"added beside the copies": {after: func(t *testing.T, _ *testServer, sum SessionSummary) {
			writeRepoFile(t, sum.Worktree.Path, "secrets/mine.pem", "mine\n")
		}, kept: 1},
		"a link in place of a copy": {after: func(t *testing.T, _ *testServer, sum SessionSummary) {
			noErr(t, os.Remove(filepath.Join(sum.Worktree.Path, ".env")))
			noErr(t, os.Symlink("secrets/key.pem", filepath.Join(sum.Worktree.Path, ".env")))
		}, kept: 1},
		"changed setup output": {after: func(t *testing.T, _ *testServer, sum SessionSummary) {
			writeRepoFile(t, sum.Worktree.Path, "out/a", "mine\n")
		}, kept: 1},
		"there before the setup": {before: func(t *testing.T, _ *testServer, sum SessionSummary) {
			writeRepoFile(t, sum.Worktree.Path, "mine.local", "mine\n")
		}, kept: 1},
		"a Terminal ran meanwhile": {before: func(t *testing.T, ts *testServer, sum SessionSummary) {
			setTerminal(t, ts.m, true)
			go func() {
				waitUntil(t, "the setup", func() bool { return !mustSummary(t, ts.m, sum.ID).SetupStartedAt.IsZero() })
				ts.do(http.MethodPost, "/api/projects/"+sum.ProjectID+"/terminal/run", `{"command":"true","task_id":"`+sum.ID+`"}`, withCookie(ts))
				writeRepoFile(t, sum.Worktree.Path, "node_modules/go", "")
			}()
		}, kept: 1},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			repo := setupRepo(t, ".env\nsecrets/\n")
			writeRepoFile(t, repo, ".env", "KEY=1\n")
			writeRepoFile(t, repo, "secrets/key.pem", "pem\n")
			command := "mkdir -p out; echo made > out/a"
			if name == "a Terminal ran meanwhile" {
				command += "; while [ ! -e node_modules/go ]; do sleep 0.01; done"
			}
			ts, sum, conv := setupThread(t, repo, command)
			if tc.before != nil {
				tc.before(t, ts, sum)
			}
			submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
			waitSends(t, conv, 1)
			finishTurn(conv, "first", "Done.")
			if tc.after != nil {
				tc.after(t, ts, sum)
			}
			place := placeOf(ts.m, sum.ID)
			err := removeWorktree(t.Context(), sum.Worktree.Path, sum.Worktree.Branch, false, preparedSet(&place))
			if tc.kept == 0 {
				if err != nil || !worktreeGone(sum.Worktree.Path) {
					t.Fatalf("removal = %v", err)
				}
				return
			}
			if want := fmt.Sprintf("%d ignored file or folder would be lost", tc.kept); err == nil || !strings.Contains(err.Error(), want) || worktreeGone(sum.Worktree.Path) {
				t.Fatalf("removal = %v, want %q", err, want)
			}
		})
	}
}

// Setup output past the limits is not recorded, so it keeps the worktree as
// before.
func TestLargeSetupOutputIsNotRecorded(t *testing.T) {
	t.Parallel()
	ts, sum, conv := setupThread(t, setupRepo(t, ""), fmt.Sprintf("mkdir out; cd out; i=0; while [ $i -le %d ]; do : > $i; i=$((i+1)); done", maxPreparedFiles))
	submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
	waitSends(t, conv, 1)
	if p := placeOf(ts.m, sum.ID); p.Prepared != nil {
		t.Fatalf("recorded %d files", len(*p.Prepared))
	}
}

// Each worktree Thread has ten ports of its own, free when given, named in
// its instructions; Run again shares the worktree and so its ports.
func TestWorktreeThreadsHaveTheirOwnPorts(t *testing.T) {
	t.Parallel()
	ts, first, _ := setupThread(t, setupRepo(t, ""), "")
	seen := []int{placeOf(ts.m, first.ID).PortBase}
	for range 5 {
		sum := newWorktreeThread(t, ts, first.ProjectID)
		base := placeOf(ts.m, sum.ID).PortBase
		if slices.Contains(seen, base) || base < firstPort || base+portsPerWorktree > endPort || base%portsPerWorktree != 0 {
			t.Fatalf("base %d after %v", base, seen)
		}
		seen = append(seen, base)
		opens := ts.prov.Opens()
		if got, want := opens[len(opens)-1].Instructions, fmt.Sprintf(" Use ports %d-%d for servers you start.", base, base+portsPerWorktree-1); !strings.HasSuffix(got, want) {
			t.Fatalf("instructions = %q, want them to end %q", got, want)
		}
	}
}

func TestFreePortsSkipsHeldAndListeningRanges(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	m.pick = func(int) int { return 7 }
	first := m.freePorts()
	// Others may listen in the range the test picks: only later ones count.
	if first == 0 {
		t.Fatal("no ports")
	}
	next := first + portsPerWorktree
	l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(next+3)))
	noErr(t, err)
	defer func() { _ = l.Close() }()
	if got := m.freePorts(); got <= next {
		t.Fatalf("after %d, with %d listening, got %d", first, next+3, got)
	}
	if m.worktrees.ports[next] {
		t.Fatalf("the range of %d, which was only tried, is still held", next)
	}
	// With every range given out there are none, and no Thread fails for it.
	for base := firstPort; base < endPort; base += portsPerWorktree {
		m.worktrees.ports[base] = true
	}
	if got := m.freePorts(); got != 0 {
		t.Fatalf("got %d from no free range", got)
	}
}

// Another Thread in the worktree gets ports while this one searches: they stay,
// and the range that the search found is free again.
func TestPortsThatCameMeanwhileStay(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	setSession(m, sum.ID, func(s *webSession) { s.folder.place = &store.WebPlace{Worktree: t.TempDir()} })
	m.pick = func(int) int { // the search begins
		setSession(m, sum.ID, func(s *webSession) {
			s.folder.place.PortBase = firstPort
			m.holdPortsLocked(firstPort)
		})
		return 7
	}
	for range 2 { // the second time there is nothing to do
		m.givePorts(m.sessions[sum.ID])
	}
	if got := placeOf(m, sum.ID).PortBase; got != firstPort || !maps.Equal(m.worktrees.ports, map[int]bool{firstPort: true}) {
		t.Fatalf("the worktree has %d, and %v are held", got, m.worktrees.ports)
	}
}

// The setting is the owner's: trimmed, one line, no backticks, off when
// empty, and kept over a restart. A Project stored before it has none.
func TestSetupCommandSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	project := addProject(t, m, t.TempDir())
	for _, bad := range []string{"a\nb", "echo `id`", strings.Repeat("x", maxCheckCommandBytes+1)} {
		if _, err := m.patchProject(project, projectPatch{SetupCommand: &bad}); err == nil || !strings.Contains(err.Error(), "setup_command must be one line") {
			t.Fatalf("%.20q = %v", bad, err)
		}
	}
	setSetup(t, m, project, "  npm ci  ")
	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	find := func() Project {
		return again.Projects()[slices.IndexFunc(again.Projects(), func(p Project) bool { return p.ID == project })]
	}
	if got := find().SetupCommand; got != "npm ci" {
		t.Fatalf("after a restart = %q", got)
	}
	setSetup(t, again, project, "")
	if got := find().SetupCommand; got != "" {
		t.Fatalf("cleared = %q", got)
	}
	noErr(t, st.Update(func(cfg *store.Config) error {
		p := cfg.WebProjects[project]
		p.SetupCommand = "bad\ncommand"
		cfg.WebProjects[project] = p
		return nil
	}))
	noErr(t, again.Shutdown(context.Background()))
	third := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	for _, p := range third.Projects() {
		if p.SetupCommand != "" {
			t.Fatalf("an invalid stored command loads as %q", p.SetupCommand)
		}
	}
}

// Run again in a worktree that is being set up would run beside the command.
func TestRunAgainWaitsForTheSetup(t *testing.T) {
	t.Parallel()
	ts, sum, _ := setupThread(t, setupRepo(t, ""), "sleep 60")
	submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
	place := placeOf(ts.m, sum.ID)
	if _, err := ts.m.keepWorktree(t.Context(), Project{ID: sum.ProjectID, Dir: sum.Workdir}, sum.Workdir, &place); !errors.Is(err, errSettingUp) {
		t.Fatalf("keepWorktree = %v", err)
	}
	ts.m.mu.Lock()
	kept := ts.m.worktrees.keep[place.Worktree]
	ts.m.mu.Unlock()
	if kept != 0 {
		t.Fatalf("the refused run keeps the worktree %d times", kept)
	}
	_, err := ts.m.Cancel(sum.ID)
	noErr(t, err)
}

// The agent is told the ports its worktree has: a removal still under way
// frees the range the Thread had, for another Thread to get.
func TestReopenTellsTheAgentThePortsItHas(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	had := placeOf(ts.m, sum.ID).PortBase
	ts.m.worktrees.ops.Lock() // the removal waits
	_, err := ts.m.Settle(sum.ID)
	noErr(t, err)
	_, err = ts.m.Reopen(sum.ID)
	noErr(t, err)
	answer := make(chan error, 1)
	go func() {
		_, err := ts.m.Submit(sum.ID, PromptRequest{Text: "go on", RequestID: mustUUID(t)})
		answer <- err
	}()
	waitUntil(t, "the open to wait for the removal", func() bool { return summaryOf(t, ts.m, sum.ID).State == StateStarting })
	// The removal ends first, and another Thread gets the range it frees.
	noErr(t, removeWorktree(t.Context(), sum.Worktree.Path, sum.Worktree.Branch, false, nil))
	ts.m.mu.Lock()
	ts.m.forgetWorktreeLocked(sum.Worktree.Path, had)
	ts.m.holdPortsLocked(had)
	ts.m.mu.Unlock()
	ts.m.worktrees.ops.Unlock()
	noErr(t, <-answer)
	has := placeOf(ts.m, sum.ID).PortBase
	if has == had || has == 0 {
		t.Errorf("the worktree has ports from %d, which another Thread has now (%d)", has, had)
	}
	if got, want := ts.prov.Last().Request().Instructions, fmt.Sprintf(" Use ports %d-", has); !strings.Contains(got, want) {
		t.Errorf("the agent is not told %q:\n%s", want, got)
	}
}
