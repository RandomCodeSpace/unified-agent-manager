package web

import (
	"context"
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

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A copy never goes through a link in the worktree: the folder it leads to may
// be one git does not ignore, or outside the worktree. The files beside it are
// still copied, and the owner is told. No Thread starts in a Project's folder
// that is outside.
func TestIncludedFileBehindALinkInTheWorktreeStaysOut(t *testing.T) {
	t.Parallel()
	// Another repository of the owner's, which ignores the file too.
	outside := branchRepo(t)
	writeRepoFile(t, outside, ".gitignore", ".env\n")
	cases := map[string]struct{ link, target, dir, ignore, include, note string }{
		// Only the link's own path is ignored, not the folder it leads to.
		"a folder":                      {"secrets", "src", "", "/secrets/\n/.env\n", "secrets/.env\n.env\n", "`secrets/.env`"},
		"the Project's folder":          {"app", "src", "app", ".env\n", ".env\n", "`.env`"},
		"the Project's folder, outside": {"app", outside, "app", ".env\n", ".env\n", "`.env`"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			repo := setupRepo(t, "")
			gitIn(t, repo, "switch", "-q", "-c", "linked")
			writeRepoFile(t, repo, "src/main.go", "package src\n")
			noErr(t, os.Symlink(tc.target, filepath.Join(repo, tc.link)))
			writeRepoFile(t, repo, ".gitignore", tc.ignore)
			gitIn(t, repo, "add", ".")
			gitIn(t, repo, "commit", "-q", "-m", "link")
			gitIn(t, repo, "switch", "-q", "main")
			writeRepoFile(t, repo, filepath.Join(tc.dir, ".worktreeinclude"), tc.include)
			writeRepoFile(t, repo, filepath.Join(tc.link, ".env"), "KEY=behind\n")
			writeRepoFile(t, repo, ".env", "KEY=1\n")

			ts := newTestServer(t, ServerConfig{})
			useWorktreeRoot(t, ts.m)
			project := addProject(t, ts.m, filepath.Join(repo, tc.dir))
			sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree, Base: "linked"}})
			if tc.target == outside {
				if statusOf(err) != http.StatusConflict || readFile(t, outside, ".env") != "(none)" {
					t.Fatalf("create = %v, outside has %q", err, readFile(t, outside, ".env"))
				}
				return
			}
			noErr(t, err)
			for _, path := range []string{filepath.Join(sum.Worktree.Path, "src/.env"), filepath.Join(outside, ".env")} {
				if got := readFile(t, path); got != "(none)" {
					t.Errorf("%s was written through the link: %q", path, got)
				}
			}
			if tc.dir == "" && readFile(t, sum.Worktree.Path, ".env") != "KEY=1\n" {
				t.Error("the file beside the link was not copied")
			}
			if got := placeOf(ts.m, sum.ID).CopyNote; !strings.Contains(got, tc.note) || strings.Contains(got, "fatal") {
				t.Errorf("note = %q, want it to name %s", got, tc.note)
			}
		})
	}
}

// The files of a Project in a subfolder are compared with git's own record of
// them, not with a file of the same name at the top of the repository.
func TestIncludedFileOfASubfolderBesideATrackedNamesake(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	writeRepoFile(t, repo, ".env", "ROOT=tracked\n")
	writeRepoFile(t, repo, "app/.gitignore", ".env\n*.local\n")
	writeRepoFile(t, repo, "app/.worktreeinclude", ".env\ntracked.local\n")
	writeRepoFile(t, repo, "app/tracked.local", "tracked\n")
	gitIn(t, repo, "add", "-f", ".")
	gitIn(t, repo, "commit", "-q", "-m", "app")
	writeRepoFile(t, repo, "app/.env", "APP=1\n")
	writeRepoFile(t, repo, "app/tracked.local", "changed here\n")
	ts, sum, _ := setupThread(t, filepath.Join(repo, "app"), "")
	wt := sum.Worktree.Path
	if got := readFile(t, wt, "app/.env"); got != "APP=1\n" {
		t.Errorf("app/.env = %q", got)
	}
	if a, b := readFile(t, wt, ".env"), readFile(t, wt, "app/tracked.local"); a != "ROOT=tracked\n" || b != "tracked\n" {
		t.Errorf("tracked files = %q, %q", a, b)
	}
	if p := placeOf(ts.m, sum.ID); p.CopyNote != "" || p.Prepared == nil || len(*p.Prepared) != 1 {
		t.Errorf("place = %+v", p)
	}
}

// git taking too long costs the copies, not the worktree: the owner is told,
// and the ports and the setup are given as ever.
func TestIncludeTimeoutLeavesTheWorktreeReady(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, ".env\n")
	writeRepoFile(t, repo, ".env", "KEY=1\n")
	ts, sum, _ := setupThread(t, repo, "true")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	place := store.WebPlace{Mode: placeWorktree, Branch: sum.Branch, Worktree: sum.Worktree.Path}
	ts.m.prepareWorktree(ctx, Project{ID: sum.ProjectID, Dir: repo}, sum.Workdir, &place)
	if want := "UAM copied no `.worktreeinclude` files into this worktree: git did not finish in time"; place.CopyNote != want || !place.SetupDue || place.PortBase == 0 || place.Prepared != nil {
		t.Fatalf("place = %+v, want the note %q", place, want)
	}
}

// sharedWorktree is two Threads of one worktree that was removed, both open
// again, with command as the setup command it will get.
func sharedWorktree(t *testing.T, command string) (ts *testServer, a, b SessionSummary) {
	t.Helper()
	ts, a, _ = setupThread(t, setupRepo(t, ""), "")
	submitText(t, ts.m, a.ID, "work", SubmissionAccepted)
	finishTurn(ts.prov.Last(), "work", "Done.")
	b, err := ts.m.Rerun(t.Context(), a.ID, RerunRequest{RequestID: mustUUID(t)})
	noErr(t, err)
	finishTurn(ts.prov.Last(), "work", "Done.")
	setSetup(t, ts.m, a.ProjectID, command)
	for _, id := range []string{a.ID, b.ID} {
		_, err := ts.m.Settle(id)
		noErr(t, err)
	}
	waitUntil(t, "the worktree's removal", func() bool { return worktreeGone(a.Worktree.Path) })
	for _, id := range []string{a.ID, b.ID} {
		_, err := ts.m.Reopen(id)
		noErr(t, err)
	}
	return ts, a, b
}

// blockedSetup counts its runs, leaves a file to record and waits for go.local.
const blockedSetup = "echo run >> runs.local; mkdir -p out; echo made > out/a; while [ ! -e go.local ]; do sleep 0.01; done"

// One setup runs in a worktree at a time: another Thread there waits for it,
// whichever of them the worktree was made again for, and then needs none.
func TestThreadsInOneWorktreeWaitForOneSetup(t *testing.T) {
	t.Parallel()
	ts, a, b := sharedWorktree(t, blockedSetup)
	submitText(t, ts.m, a.ID, "from a", SubmissionQueued)
	convA := ts.prov.Last()
	waitUntil(t, "the command", func() bool { return readFile(t, a.Worktree.Path, "out/a") == "made\n" })
	submitText(t, ts.m, b.ID, "from b", SubmissionQueued)
	convB := ts.prov.Last()
	if got := mustSummary(t, ts.m, b.ID); got.State != StateStarting || got.SetupStartedAt.IsZero() || convA == convB || len(convB.Sends()) != 0 {
		t.Fatalf("the second Thread = state %q since %v, sends %q", got.State, got.SetupStartedAt, convB.Sends())
	}
	writeRepoFile(t, a.Worktree.Path, "go.local", "")
	waitSends(t, convA, 1)
	waitSends(t, convB, 1)
	if got := readFile(t, a.Worktree.Path, "runs.local"); got != "run\n" || countOf(ts.m, "worktree_setups") != 1 {
		t.Fatalf("runs = %q, counted %d", got, countOf(ts.m, "worktree_setups"))
	}
	pa, pb := placeOf(ts.m, a.ID), placeOf(ts.m, b.ID)
	if pa.SetupDue || pb.SetupDue || pa.PortBase == 0 || pa.PortBase != pb.PortBase || pa.Prepared == nil || pb.Prepared == nil {
		t.Fatalf("places = %+v and %+v", pa, pb)
	}
}

// The setup that is due is the worktree's: the Thread it was not made again
// for runs it too when it sends first.
func TestSetupIsDueForEveryThreadOfTheWorktree(t *testing.T) {
	t.Parallel()
	ts, a, b := sharedWorktree(t, "echo run >> runs.local; exit 4")
	// Looking at the first Thread brings the worktree back and sends nothing.
	ts.m.mu.Lock()
	s := ts.m.sessions[a.ID]
	ts.m.mu.Unlock()
	s.op.Lock()
	err := ts.m.restoreWorktree(t.Context(), s)
	s.op.Unlock()
	noErr(t, err)
	submitText(t, ts.m, b.ID, "from b", SubmissionQueued)
	waitSends(t, ts.prov.Last(), 1)
	submitText(t, ts.m, a.ID, "from a", SubmissionAccepted)
	if got := readFile(t, a.Worktree.Path, "runs.local"); got != "run\n" {
		t.Fatalf("runs = %q", got)
	}
}

// Stop in a Thread that waits for another's setup ends its wait alone. Stop in
// the one that started it ends the command, and the others go on without it.
func TestStopInASharedWorktree(t *testing.T) {
	t.Parallel()
	ts, a, b := sharedWorktree(t, blockedSetup)
	submitText(t, ts.m, a.ID, "from a", SubmissionQueued)
	convA := ts.prov.Last()
	submitText(t, ts.m, b.ID, "from b", SubmissionQueued)
	convB := ts.prov.Last()
	got, err := ts.m.Cancel(b.ID)
	noErr(t, err)
	if got.State != StateCancelled || !got.QueuePaused || mustSummary(t, ts.m, a.ID).SetupStartedAt.IsZero() {
		t.Fatalf("after Stop in the second: state %q, paused %v; the first's setup ended with it", got.State, got.QueuePaused)
	}
	noErr(t, ts.m.ResumeQueue(b.ID))
	waitUntil(t, "the second to wait again", func() bool { return !mustSummary(t, ts.m, b.ID).SetupStartedAt.IsZero() })
	_, err = ts.m.Cancel(a.ID)
	noErr(t, err)
	waitSends(t, convB, 1)
	if note := convB.Request().Hooks.Prompt(t.Context()); !strings.Contains(note, "was stopped before it finished") {
		t.Fatalf("the second is told %q", note)
	}
	if len(convA.Sends()) != 0 || placeOf(ts.m, a.ID).SetupDue || placeOf(ts.m, b.ID).SetupDue || countOf(ts.m, "worktree_setups") != 1 {
		t.Fatalf("first sent %q, places %+v and %+v", convA.Sends(), placeOf(ts.m, a.ID), placeOf(ts.m, b.ID))
	}
}

// A turn that runs in the worktree beside the setup may write files too, so
// what is new after it is nobody's for sure and stays.
func TestTurnBesideTheSetupLeavesItsOutputUnrecorded(t *testing.T) {
	t.Parallel()
	ts, a, b := sharedWorktree(t, blockedSetup)
	submitText(t, ts.m, a.ID, "from a", SubmissionQueued)
	convA := ts.prov.Last()
	submitText(t, ts.m, b.ID, "from b", SubmissionQueued)
	convB := ts.prov.Last()
	// The provider starts one by itself, as for a background task that ended.
	finishTurn(convB, "by itself", "Done.")
	writeRepoFile(t, a.Worktree.Path, "out/agent", "the agent's\n")
	writeRepoFile(t, a.Worktree.Path, "go.local", "")
	waitSends(t, convA, 1)
	if p := placeOf(ts.m, a.ID); p.Prepared != nil {
		t.Fatalf("recorded %+v", *p.Prepared)
	}
}

// What UAM sends by itself waits for the setup of the worktree as well, and
// stays in the queue meanwhile.
func TestUAMsOwnPromptWaitsForAnotherThreadsSetup(t *testing.T) {
	t.Parallel()
	ts, a, b := sharedWorktree(t, blockedSetup)
	submitText(t, ts.m, a.ID, "from a", SubmissionQueued)
	ts.m.mu.Lock()
	s := ts.m.sessions[b.ID]
	s.queue.prompts = []QueuedPrompt{{RequestID: ciRequestPrefix + "1", Text: "The pipeline failed."}}
	ts.m.mu.Unlock()
	ts.m.drain(s)
	if got := mustSummary(t, ts.m, b.ID); got.SetupStartedAt.IsZero() || got.Queued != 1 {
		t.Fatalf("the second Thread waits since %v with %d queued", got.SetupStartedAt, got.Queued)
	}
	_, err := ts.m.Cancel(a.ID)
	noErr(t, err)
}

// What was prepared in a checkout says nothing of a later one at its path,
// whoever removed the first and whichever Thread the next one is for.
func TestPreparedFilesGoWithTheirCheckout(t *testing.T) {
	t.Parallel()
	for name, remove := range map[string]func(*testing.T, *testServer, SessionSummary, string){
		"settled": func(t *testing.T, ts *testServer, sum SessionSummary, _ string) {
			_, err := ts.m.Settle(sum.ID)
			noErr(t, err)
			waitUntil(t, "the removal", func() bool { return placeOf(ts.m, sum.ID).Prepared == nil })
		},
		"removed by hand": func(t *testing.T, ts *testServer, sum SessionSummary, repo string) {
			gitIn(t, repo, "worktree", "remove", "--force", sum.Worktree.Path)
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			repo := setupRepo(t, ".env\n")
			writeRepoFile(t, repo, ".env", "KEY=1\n")
			ts := newTestServer(t, ServerConfig{})
			useWorktreeRoot(t, ts.m)
			project := addProject(t, ts.m, repo)
			create := func() SessionSummary {
				t.Helper()
				sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "Same name", Place: &PlaceRequest{Mode: placeWorktree}})
				noErr(t, err)
				return sum
			}
			first := create()
			old := placeOf(ts.m, first.ID)
			if old.Prepared == nil {
				t.Fatal("nothing was prepared")
			}
			remove(t, ts, first, repo)
			gitIn(t, repo, "branch", "-D", first.Branch)
			noErr(t, os.Remove(filepath.Join(repo, ".env")))

			second := create()
			if second.Worktree.Path != first.Worktree.Path {
				t.Fatalf("the second worktree is at %s, not at %s", second.Worktree.Path, first.Worktree.Path)
			}
			// The agent writes what the first checkout once held.
			writeRepoFile(t, second.Worktree.Path, ".env", "KEY=1\n")
			if got := placeOf(ts.m, first.ID).Prepared; got != nil {
				t.Errorf("the first Thread still lists %+v", *got)
			}
			list, err := ts.m.ListWorktrees(t.Context())
			noErr(t, err)
			if len(list.Worktrees) != 1 || list.Worktrees[0].Uncommitted != 1 {
				t.Errorf("listed = %+v, want the agent's .env counted", list.Worktrees)
			}
		})
	}
}

// A copy the setup command changed is recorded as it left it, and only so: the
// file as it was copied is then a change like any other.
func TestSetupReplacesTheRecordOfACopyItChanged(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, ".env\n")
	writeRepoFile(t, repo, ".env", "KEY=1\n")
	ts, sum, conv := setupThread(t, repo, "echo PORT=1 >> .env")
	submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
	waitSends(t, conv, 1)
	place := placeOf(ts.m, sum.ID)
	if place.Prepared == nil || len(*place.Prepared) != 1 {
		t.Fatalf("prepared = %+v", place.Prepared)
	}
	kept := func() int {
		t.Helper()
		git, err := lookGit()
		noErr(t, err)
		n, err := ignoredToKeep(t.Context(), git, sum.Worktree.Path, preparedSet(&place))
		noErr(t, err)
		return n
	}
	if n := kept(); n != 0 {
		t.Fatalf("as the setup left it, %d files are kept", n)
	}
	writeRepoFile(t, sum.Worktree.Path, ".env", "KEY=1\n")
	if n := kept(); n != 1 {
		t.Fatal("a file changed since the setup would go with the worktree")
	}
}

// A range belongs to its worktree: free once that is removed, and held while it
// is on disk, by an archived Thread too, also after a restart.
func TestPortsAreHeldAsLongAsTheWorktree(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, "")
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	useWorktreeRoot(t, m)
	project := addProject(t, m, repo)
	create := func() (string, string, int) {
		t.Helper()
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree}})
		noErr(t, err)
		return sum.ID, sum.Worktree.Path, placeOf(m, sum.ID).PortBase
	}
	gone, _, freed := create()
	_, err := m.Settle(gone)
	noErr(t, err)
	waitUntil(t, "the range to be free", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.sessions[gone].folder.place.PortBase == 0 && !m.worktrees.ports[freed]
	})

	kept, path, held := create()
	writeRepoFile(t, path, "mine.local", "mine\n") // keeps the worktree
	_, err = m.Archive(kept)
	noErr(t, err)
	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if got := placeOf(again, kept).PortBase; got != held {
		t.Fatalf("the archived Thread has %d after the restart, want %d", got, held)
	}
	again.pick = func(int) int { return (held - firstPort) / portsPerWorktree }
	if got := again.freePorts(); got == held {
		t.Fatalf("an archived Thread's ports %d were given out again", held)
	}
}

func TestPortsInUseOnIPv6AreSkipped(t *testing.T) {
	t.Parallel()
	l, err := net.Listen("tcp", "[::1]:0")
	if err != nil {
		t.Skip("no IPv6 loopback here")
	}
	defer func() { _ = l.Close() }()
	port := l.Addr().(*net.TCPAddr).Port
	if portsFree(port - port%portsPerWorktree) {
		t.Fatalf("the range of %d reads as free while [::1] listens there", port)
	}
}

// A message sent after a restart that cut the setup starts the paused queue
// again: the first message goes, then the new one.
func TestMessageAfterACutSetupStartsTheQueueAgain(t *testing.T) {
	t.Parallel()
	repo := setupRepo(t, "")
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	useWorktreeRoot(t, m)
	project := addProject(t, m, repo)
	setSetup(t, m, project, "echo x >> runs.local; [ -e go.local ] || sleep 60")
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree}})
	noErr(t, err)
	submitText(t, m, sum.ID, "first", SubmissionQueued)
	waitUntil(t, "the command", func() bool { return readFile(t, sum.Worktree.Path, "runs.local") == "x\n" })
	noErr(t, m.Shutdown(context.Background()))

	prov := agenttest.NewProvider("fake", allCaps)
	prov.AddConversation(sum.ConversationID, nil)
	again := startManager(t, st, prov)
	writeRepoFile(t, sum.Worktree.Path, "go.local", "")
	submitText(t, again, sum.ID, "second", SubmissionQueued)
	if got := mustSummary(t, again, sum.ID); got.QueuePaused {
		t.Fatal("the queue is still paused")
	}
	waitUntil(t, "the first message", func() bool { return len(prov.Last().Sends()) == 1 })
	finishTurn(prov.Last(), "first", "Done.")
	if got := waitSends(t, prov.Last(), 2); !slices.Equal(got, []string{"first", "second"}) {
		t.Fatalf("sends = %q", got)
	}
}

// A Terminal command counts as beside the setup by the folder it is in, also
// when one of the two paths leads through a link.
func TestTerminalBehindALinkCountsAsInTheWorktree(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	real := useWorktreeRoot(t, ts.m)
	root := filepath.Join(t.TempDir(), "link")
	noErr(t, os.Symlink(real, root))
	noErr(t, os.WriteFile(filepath.Join(ts.m.copilotHome, "settings.json"), fmt.Appendf(nil, `{"worktreePathTemplate": %q}`, root+"/{branchSlug}"), 0o600))
	project := addProject(t, ts.m, setupRepo(t, ""))
	setSetup(t, ts.m, project, blockedSetup)
	sum := newWorktreeThread(t, ts, project)
	conv := ts.prov.Last()
	resolved, err := filepath.EvalSymlinks(sum.Worktree.Path)
	noErr(t, err)
	if resolved == sum.Worktree.Path {
		t.Fatalf("the worktree %s is not behind a link", resolved)
	}
	submitText(t, ts.m, sum.ID, "first", SubmissionQueued)
	setTerminal(t, ts.m, true)
	if res := runCommand(t, ts, project, map[string]string{"command": "cd '" + resolved + "'"}); res.done.Cwd != resolved {
		t.Fatalf("cd = %+v", res)
	}
	live := startLiveCommand(t, ts, project, map[string]string{"command": jobCommand, "cwd": resolved})
	live.pids(t)
	ts.m.mu.Lock()
	reserved := ts.m.worktreeReservedLocked(sum.Worktree.Path, resolvedPath(sum.Worktree.Path))
	ts.m.mu.Unlock()
	live.drop()
	if !reserved {
		t.Error("the worktree could be removed under the command")
	}
	writeRepoFile(t, sum.Worktree.Path, "go.local", "")
	waitSends(t, conv, 1)
	if p := placeOf(ts.m, sum.ID); p.Prepared != nil {
		t.Fatalf("recorded %+v", *p.Prepared)
	}
}

// A branch request that waits to be added again after a restart holds the ports
// of the worktree made for it.
func TestPendingBranchRequestHoldsItsPorts(t *testing.T) {
	t.Parallel()
	m, _, st, source, _ := worktreeForkManager(t)
	taken := placeOf(m, source.ID).PortBase
	base := firstPort + (taken-firstPort+portsPerWorktree)%(endPort-firstPort)
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebForks = map[string]store.WebFork{"r": {Place: &store.WebPlace{Mode: placeWorktree, Branch: "uam/f", Worktree: "/nowhere", PortBase: base}}}
		return nil
	}))
	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	again.mu.Lock()
	defer again.mu.Unlock()
	if held := slices.Collect(maps.Keys(again.worktrees.ports)); !slices.Contains(held, base) {
		t.Fatalf("held after the restart = %v, want %s", held, strconv.Itoa(base))
	}
}
