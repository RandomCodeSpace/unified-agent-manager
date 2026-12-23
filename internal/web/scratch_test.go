package web

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// userProjects leaves No Project, which every Manager has, out of ps.
func userProjects(ps []Project) []Project {
	return slices.DeleteFunc(slices.Clone(ps), func(p Project) bool { return p.Scratch })
}

// scratchOf is m's No Project, which is listed first.
func scratchOf(t *testing.T, m *Manager) Project {
	t.Helper()
	ps := m.Projects()
	if len(ps) == 0 || !ps[0].Scratch {
		t.Fatalf("No Project is not listed first: %+v", ps)
	}
	return ps[0]
}

func newScratchThread(t *testing.T, m *Manager, prov *agenttest.Provider) SessionSummary {
	t.Helper()
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: scratchOf(t, m).ID})
	noErr(t, err)
	return sum
}

func threadListed(m *Manager, id string) bool {
	_, err := m.Detail(id)
	return err == nil
}

func TestNoProjectIsMadeOnceAndKeptAcrossRestarts(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st)
	p := scratchOf(t, m)
	root := filepath.Join(filepath.Dir(st.Path()), "scratch")
	if p.Name != scratchName || p.Dir != root || !slices.Equal(p.Unavailable, scratchUnavailable) {
		t.Fatalf("No Project = %+v, want its folder %s", p, root)
	}
	if _, err := os.Lstat(root); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("Start made the root: %v", err)
	}
	addProject(t, m, t.TempDir())
	noErr(t, m.Shutdown(context.Background()))
	before, err := os.ReadFile(st.Path())
	noErr(t, err)
	again := startManager(t, st)
	after, err := os.ReadFile(st.Path())
	noErr(t, err)
	if string(before) != string(after) || scratchOf(t, again).ID != p.ID {
		t.Fatal("a restart made No Project again or rewrote the store")
	}
	cfg, err := st.Load()
	noErr(t, err)
	n := 0
	for _, w := range cfg.WebProjects {
		if w.Scratch {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("stored No Projects = %d", n)
	}
}

func TestNoProjectThreadsGetFoldersOfTheirOwn(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	root := scratchOf(t, m).Dir
	a, b := newScratchThread(t, m, prov), newScratchThread(t, m, prov)
	for _, sum := range []SessionSummary{a, b} {
		info, err := os.Lstat(sum.Workdir)
		if err != nil || !info.IsDir() || info.Mode().Perm() != 0o700 || filepath.Dir(sum.Workdir) != root {
			t.Fatalf("thread folder %s = %v, %v", sum.Workdir, info, err)
		}
	}
	if a.Workdir == b.Workdir {
		t.Fatal("two threads share a folder")
	}
	if info, err := os.Lstat(root); err != nil || info.Mode().Perm() != 0o700 {
		t.Fatalf("root = %v, %v", info, err)
	}
	if _, ok := scratchMade(root); !ok {
		t.Fatal("the root has no marker")
	}
	entries, _ := os.ReadDir(root)
	for _, mode := range []string{placeWorktree, placeBranch, placeSwitch} {
		_, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: scratchOf(t, m).ID, Place: &PlaceRequest{Mode: mode, Branch: "x"}})
		if statusOf(err) != http.StatusBadRequest {
			t.Fatalf("place %s = %v, want 400", mode, err)
		}
	}
	if after, _ := os.ReadDir(root); len(after) != len(entries) {
		t.Fatal("a refused thread left a folder")
	}
}

func TestNoProjectCannotBeRemovedRenamedOrAddedAgain(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	m := startManager(t, openTestStore(t), prov)
	p := scratchOf(t, m)
	if err := m.RemoveProject(p.ID); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("remove = %v, want 400", err)
	}
	if _, err := m.UpdateProject(p.ID, "Mine"); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("rename = %v, want 400", err)
	}
	if _, err := m.UpdateProject(p.ID, scratchName); err != nil {
		t.Fatalf("saving the same name = %v", err)
	}
	inside := filepath.Join(p.Dir, "inside")
	noErr(t, os.MkdirAll(inside, 0o700))
	for _, dir := range []string{p.Dir, inside} {
		if _, err := m.AddProject(dir, ""); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("AddProject(%s) = %v, want 400", dir, err)
		}
	}
	in := hourly("In a worktree")
	in.Place = &PlaceRequest{Mode: placeWorktree}
	if _, err := m.CreateRoutine(p.ID, in); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("worktree routine = %v, want 400", err)
	}
	if got := scratchOf(t, m); got.Name != scratchName {
		t.Fatalf("No Project after refusals = %+v", got)
	}
}

func TestNoProjectSweepDeletesThreadsWhoseFolderIsGone(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	root := scratchOf(t, m).Dir
	gone, busy, kept := newScratchThread(t, m, prov), newScratchThread(t, m, prov), newScratchThread(t, m, prov)
	setSession(m, busy.ID, func(s *webSession) { s.base = StateWorking })
	noErr(t, os.Remove(gone.Workdir))
	noErr(t, os.Remove(busy.Workdir))
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	m.sweepScratch()
	var removed string
	decodeField(t, frameOf(t, sub, "session_removed"), "session_id", &removed)
	if _, ok := loadRecord(t, st, "fake", gone.ID); ok || threadListed(m, gone.ID) || removed != gone.ID {
		t.Fatal("a thread whose folder was deleted is still there")
	}
	if !threadListed(m, busy.ID) || !threadListed(m, kept.ID) {
		t.Fatal("a busy thread, or one with its folder, was deleted")
	}

	// A folder that cannot be read is no evidence it was deleted.
	if os.Geteuid() != 0 {
		noErr(t, os.Chmod(root, 0))
		m.sweepScratch()
		noErr(t, os.Chmod(root, 0o700))
		if !threadListed(m, kept.ID) {
			t.Fatal("a thread whose folder could not be read was deleted")
		}
	}

	// The sweep never waits on a Thread another operation holds.
	setSession(m, busy.ID, func(s *webSession) { s.base = StateIdle })
	held, err := m.lookup(busy.ID)
	noErr(t, err)
	held.op.Lock()
	m.sweepScratch()
	held.op.Unlock()
	if !threadListed(m, busy.ID) {
		t.Fatal("a held thread was deleted")
	}

	// Without the marker, or without the root, nothing is judged.
	noErr(t, os.Remove(filepath.Join(root, scratchMarker)))
	m.sweepScratch()
	noErr(t, os.RemoveAll(root))
	m.sweepScratch()
	if !threadListed(m, busy.ID) || !threadListed(m, kept.ID) {
		t.Fatal("a missing marker or root deleted threads")
	}

	// A root made again by a new Thread keeps the Threads made before it;
	// a Thread made in it goes once its folder does.
	for _, id := range []string{busy.ID, kept.ID} {
		setSession(m, id, func(s *webSession) { s.createdAt = s.createdAt.Add(-time.Hour) })
	}
	fresh := newScratchThread(t, m, prov)
	noErr(t, os.Remove(fresh.Workdir))
	m.sweepScratch()
	if !threadListed(m, busy.ID) || !threadListed(m, kept.ID) {
		t.Fatal("threads older than the root were deleted")
	}
	if threadListed(m, fresh.ID) {
		t.Fatal("a thread made in the new root was kept after its folder went")
	}
}

func TestNoProjectHalfWrittenMarkerIsReplaced(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	root := scratchOf(t, m).Dir
	old := newScratchThread(t, m, prov)
	noErr(t, os.WriteFile(filepath.Join(root, scratchMarker), []byte("2026-"), 0o600))
	noErr(t, os.Remove(old.Workdir))
	m.sweepScratch()
	if !threadListed(m, old.ID) {
		t.Fatal("a half-written marker judged a thread")
	}
	fresh := newScratchThread(t, m, prov)
	if _, ok := scratchMade(root); !ok {
		t.Fatal("a new thread kept the half-written marker")
	}
	noErr(t, os.Remove(fresh.Workdir))
	m.sweepScratch()
	if threadListed(m, fresh.ID) {
		t.Fatal("the sweep stayed blocked after the marker was replaced")
	}
	if entries, _ := os.ReadDir(root); len(entries) != 1 || entries[0].Name() != scratchMarker {
		t.Fatalf("root holds %v, want only the marker", entries)
	}
}

func TestNoProjectDeleteRemovesOnlyItsOwnFolder(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	root := scratchOf(t, m).Dir
	del := func(id string) {
		t.Helper()
		_, err := m.Archive(id)
		noErr(t, err)
		noErr(t, m.Delete(id))
	}
	exists := func(path string) bool {
		_, err := os.Lstat(path)
		return err == nil
	}

	own := newScratchThread(t, m, prov)
	del(own.ID)
	if exists(own.Workdir) {
		t.Fatal("a deleted thread's own folder was kept")
	}

	// Run again shares the folder: it stays until its last Thread goes.
	first := newScratchThread(t, m, prov)
	finishTurn(taskConv(t, prov, first.ID), "hello", "hi")
	again, err := m.Rerun(t.Context(), first.ID, RerunRequest{RequestID: mustUUID(t)})
	noErr(t, err)
	if again.Workdir != first.Workdir {
		t.Fatalf("run again works in %s, want %s", again.Workdir, first.Workdir)
	}
	del(first.ID)
	if !exists(first.Workdir) {
		t.Fatal("a folder another thread runs in was removed")
	}
	taskConv(t, prov, again.ID).EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the rerun's turn to end", func() bool { return detail(t, m, again.ID).State == StateCompleted })
	del(again.ID)
	if exists(first.Workdir) {
		t.Fatal("the shared folder outlived its last thread")
	}

	// A link, a folder deeper in the root and the root itself are never removed.
	outside := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(outside, "keep"), nil, 0o600))
	linked := newScratchThread(t, m, prov)
	noErr(t, os.Remove(linked.Workdir))
	noErr(t, os.Symlink(outside, linked.Workdir))
	del(linked.ID)
	deep := filepath.Join(root, "a", "b")
	noErr(t, os.MkdirAll(deep, 0o700))
	for _, dir := range []string{deep, root} {
		sum := newScratchThread(t, m, prov)
		setSession(m, sum.ID, func(s *webSession) { s.workdir = dir })
		del(sum.ID)
	}
	if !exists(linked.Workdir) || !exists(filepath.Join(outside, "keep")) || !exists(deep) || !exists(root) {
		t.Fatal("a folder that is not a thread's own was removed")
	}
}

func TestNoProjectRoutineRunsGetFreshFolders(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	m := startManager(t, openTestStore(t), prov)
	p := scratchOf(t, m)
	r := mustRoutine(t, m, p.ID, hourly("Scratch check"))
	first := runNow(t, m, p.ID, r.ID)
	// The uam tool tells agents where its runs work, as the card does.
	var page uamTestPage
	uamReadJSON(t, taskConv(t, prov, first.TaskID), `{"op":"routines"}`, &page)
	if len(page.Rows) != 1 || page.Rows[0]["runs_in"] != "New folder for each run" {
		t.Fatalf("a No Project routine's runs_in = %+v", page.Rows)
	}
	taskConv(t, prov, first.TaskID).EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the first run to finish", func() bool {
		return routine(t, m, p.ID, r.ID).Runs[0].Outcome == RunFinished
	})
	second := runNow(t, m, p.ID, r.ID)
	a, err := m.Summary(first.TaskID)
	noErr(t, err)
	b, err := m.Summary(second.TaskID)
	noErr(t, err)
	if a.Workdir == b.Workdir || filepath.Dir(a.Workdir) != p.Dir || filepath.Dir(b.Workdir) != p.Dir {
		t.Fatalf("run folders = %s, %s, want two new ones in %s", a.Workdir, b.Workdir, p.Dir)
	}
}

func TestNoProjectBranchRunsInItsSourceFolder(t *testing.T) {
	t.Parallel()
	caps := allCaps
	caps.Fork, caps.Import, caps.ContextSize = true, true, true
	p := &taskForkProvider{Pager: agenttest.NewPager("fake", caps)}
	p.SetModels(selectionModels(), nil)
	st := openTestStore(t)
	m := startManager(t, st, p)
	source, err := m.Create(CreateRequest{ProjectID: scratchOf(t, m).ID, Provider: "fake", Model: "a"})
	noErr(t, err)
	finishTurn(p.Last(), "original", "original reply")
	noErr(t, m.flush())
	branch, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)})
	if err != nil || branch.Workdir != source.Workdir {
		t.Fatalf("branch = %s, %v; want it in %s", branch.Workdir, err, source.Workdir)
	}
	noErr(t, m.Shutdown(context.Background()))
	if again, err := startManager(t, st, p).Summary(branch.ID); err != nil || again.Workdir != source.Workdir {
		t.Fatalf("after restart = %s, %v", again.Workdir, err)
	}
}

func TestNoProjectGitStopsAtTheConfigFolder(t *testing.T) {
	t.Parallel()
	repo := t.TempDir()
	glabTestGit(t, repo, "init", "-q")
	st, err := store.Open(filepath.Join(repo, "config", "sessions.json"))
	noErr(t, err)
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	sum := newScratchThread(t, m, prov)
	if loc := m.locateCheckout(t.Context(), sum.Workdir); loc != (checkoutLocation{}) {
		t.Fatalf("checkout = %+v, want none", loc)
	}
	if r, _, err := openRepo(t.Context(), sum.Workdir); r != nil || err != nil {
		t.Fatalf("repo = %+v, %v, want none", r, err)
	}
}

func TestNoProjectLostRecordKeepsItsThreads(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	sum := newScratchThread(t, m, prov)
	noErr(t, m.Shutdown(context.Background()))
	noErr(t, st.Update(func(cfg *store.Config) error {
		for id, p := range cfg.WebProjects {
			if p.Scratch {
				delete(cfg.WebProjects, id)
			}
		}
		return nil
	}))
	again := startManager(t, st, prov)
	got, err := again.Summary(sum.ID)
	noErr(t, err)
	if p := scratchOf(t, again); got.ProjectID != p.ID || len(userProjects(again.Projects())) != 0 {
		t.Fatalf("thread in %s, projects %+v; want it in No Project %s", got.ProjectID, again.Projects(), p.ID)
	}
}

func TestNoProjectDeleteKeepsAFolderStillInUse(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	del := func(id string) {
		t.Helper()
		_, err := m.Archive(id)
		noErr(t, err)
		noErr(t, m.Delete(id))
	}
	exists := func(path string) bool {
		_, err := os.Lstat(path)
		return err == nil
	}

	// A branch still being made in the folder keeps it.
	forked := newScratchThread(t, m, prov)
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebForks = map[string]store.WebFork{mustUUID(t): {Provider: "fake", Folder: forked.Workdir, Lineage: store.ForkLineage{SourceTaskID: "other"}}}
		return nil
	}))
	del(forked.ID)
	if !exists(forked.Workdir) {
		t.Fatal("a folder a pending branch runs in was removed")
	}

	// Another Thread naming the folder by a link keeps it too.
	a, b := newScratchThread(t, m, prov), newScratchThread(t, m, prov)
	link := filepath.Join(t.TempDir(), "link")
	noErr(t, os.Symlink(a.Workdir, link))
	noErr(t, st.Update(func(cfg *store.Config) error {
		rec := cfg.Sessions[store.Key("fake", b.ID)]
		rec.Workdir = link
		cfg.Sessions[store.Key("fake", b.ID)] = rec
		return nil
	}))
	del(a.ID)
	if !exists(a.Workdir) {
		t.Fatal("a folder another thread names by a link was removed")
	}

	// Run again in a folder that is gone is refused.
	gone := newScratchThread(t, m, prov)
	finishTurn(taskConv(t, prov, gone.ID), "hello", "hi")
	noErr(t, os.Remove(gone.Workdir))
	if _, err := m.Rerun(t.Context(), gone.ID, RerunRequest{RequestID: mustUUID(t)}); statusOf(err) != http.StatusConflict {
		t.Fatalf("rerun in a deleted folder = %v, want 409", err)
	}
}

func TestNoProjectRefusesImport(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	if _, err := m.Import(t.Context(), scratchOf(t, m).ID, mustUUID(t)); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("import = %v, want 400", err)
	}
}

// A No Project Thread's own folder is an ordinary working folder: Safe and
// Assisted judge what is in it by the usual rules. The root, its marker,
// other Threads' folders and the rest of the config folder still wait for
// the owner, however a path reaches them, and a Project Thread is unchanged.
func TestNoProjectThreadsOwnFolderIsNotPrivate(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	var conv *agenttest.Conversation
	s, _, config := neverAutoThread(t, m, "assisted", func(mode string) SessionSummary {
		sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: scratchOf(t, m).ID, Mode: mode})
		noErr(t, err)
		conv = prov.Last()
		return sum
	})
	safe := newScratchThread(t, m, prov)
	project, _ := createTask(t, m, prov, "safe")
	own, root := s.workdir, scratchOf(t, m).Dir
	sibling := filepath.Base(safe.Workdir)
	noErr(t, os.WriteFile(filepath.Join(own, "notes.md"), nil, 0o600))
	for link, target := range map[string]string{"cfg": config, "sib": safe.Workdir, "up": root} {
		noErr(t, os.Symlink(target, filepath.Join(own, link)))
	}
	asks := func(id string, ix agentapi.Interaction) bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.neverAutoLocked(m.sessions[id], &interaction{Interaction: ix})
	}
	for what, ix := range map[string]agentapi.Interaction{
		"read a file":           {Files: []string{"notes.md"}},
		"write a file":          {Files: []string{filepath.Join(own, "src", "main.go")}, FileWrite: true},
		"a write path":          {PathAccess: "write", Paths: []string{filepath.Join(own, "out.txt")}},
		"everyday commands":     {Command: "ls -la && cat notes.md > copy.md && mkdir -p src && cd src && touch a.go"},
		"its absolute folder":   {Command: "cd " + own + " && python3 main.py"},
		"a pattern in it":       {Command: "cat *.md"},
		"a loop over its files": {Command: `for f in *.md; do wc -l "$f"; done`},
		"a computed name in it": {Command: `for f in *.md; do mv "$f" "${f%.md}.txt"; done`},
	} {
		if asks(s.id, ix) {
			t.Errorf("%s in its own folder waits for the owner", what)
		}
	}
	for what, ix := range map[string]agentapi.Interaction{
		"the token by ..":             {Files: []string{"../../web-token"}},
		"the token by an abs ..":      {Files: []string{own + "/../../web-token"}},
		"a write by ..":               {PathAccess: "write", Paths: []string{own + "/../../sessions.json"}},
		"the token by a link":         {Files: []string{"cfg/web-token"}},
		"the marker":                  {Files: []string{"../" + scratchMarker}},
		"the marker by a link":        {Files: []string{"up/" + scratchMarker}},
		"the root":                    {PathAccess: "read", Paths: []string{".."}},
		"another Thread's folder":     {Files: []string{"../" + sibling + "/a.txt"}},
		"another Thread's by a link":  {Files: []string{"sib/a.txt"}},
		"another Thread's absolute":   {Files: []string{filepath.Join(safe.Workdir, "a.txt")}},
		"a command on the token":      {Command: "cat ../../web-token"},
		"a command through a link":    {Command: "cat cfg/web-token"},
		"a command in the root":       {Command: "cd .. && ls"},
		"a pattern over the root":     {Command: "cat ../*/notes.md"},
		"a removal of another's":      {Command: "rm -rf ../" + sibling},
		"a computed name in the root": {Command: `cat ../"$f".md`},
		"a computed name then ..":     {Command: `cat "$f"/../../web-token`},
	} {
		if !asks(s.id, ix) {
			t.Errorf("%s was answered automatically", what)
		}
	}

	// A Project Thread: its own folder as before, the scratch folder private.
	if asks(project.ID, agentapi.Interaction{Command: "ls -la && cat notes.md"}) || !asks(project.ID, agentapi.Interaction{Files: []string{filepath.Join(own, "notes.md")}}) {
		t.Error("a Project Thread's requests changed")
	}

	// Safe: the shell hook raises no request for its own folder.
	ss := budgetSession(t, m, safe.ID)
	for command, want := range map[string]bool{"cat notes.md > copy.md": false, "cat ../../web-token": true} {
		if got := m.preToolUse(t.Context(), ss, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}, ToolCallID: "call_" + command}); got.Ask != want {
			t.Errorf("safe %q ask = %v, want %v", command, got.Ask, want)
		}
	}

	// Assisted: an approved request in its own folder is answered.
	mustSubmit(t, m, s.id, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	for id, file := range map[string]string{"own": "notes.md", "token": "../../web-token"} {
		ix := reviewed(id, "approve", assistedApprovalModel)
		ix.Files = []string{file}
		conv.EmitInteraction(ix)
	}
	waitUntil(t, "own allowed", func() bool { return interactionOf(t, m, s.id, "own").State == agentapi.InteractionAnswered })
	if ix := interactionOf(t, m, s.id, "token"); ix.State != agentapi.InteractionPending || ix.Auto {
		t.Errorf("token = %+v, want waiting for the owner", ix)
	}

	// A Thread whose folder was swapped for a link to another's gets none.
	noErr(t, os.RemoveAll(safe.Workdir))
	noErr(t, os.Symlink(own, safe.Workdir))
	if !asks(safe.ID, agentapi.Interaction{Files: []string{"notes.md"}}) {
		t.Error("a linked folder counts as the Thread's own")
	}
}

func TestNoProjectRefusesGitInit(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	a, b := newScratchThread(t, m, prov), newScratchThread(t, m, prov)
	before, err := m.GitState(t.Context(), a.ID)
	noErr(t, err)
	_, initErr := m.GitInit(t.Context(), a.ID)
	after, err := m.GitState(t.Context(), b.ID)
	noErr(t, err)
	if before.CanInit || statusOf(initErr) != http.StatusConflict || after.Repo {
		t.Fatalf("can init = %v, init error = %v, sibling in repository = %v", before.CanInit, initErr, after.Repo)
	}
}

func TestNoProjectDeleteDuringRerun(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	source := newScratchThread(t, m, prov)
	finishTurn(prov.Last(), "first", "reply")
	waitUntil(t, "completed turn", func() bool { return mustSummary(t, m, source.ID).State == StateCompleted })
	opened, resume := make(chan struct{}), make(chan struct{})
	prov.SetOpenHook(func(*agenttest.Conversation) { close(opened); <-resume })
	done := make(chan struct{})
	var rerun SessionSummary
	var err error
	req := RerunRequest{RequestID: mustUUID(t)}
	go func() {
		defer close(done)
		rerun, err = m.Rerun(t.Context(), source.ID, req)
	}()
	within(t, "rerun to open", opened)
	_, archiveErr := m.Archive(source.ID)
	deleteErr := m.Delete(source.ID)
	close(resume)
	within(t, "rerun to finish", done)
	noErr(t, archiveErr)
	noErr(t, err)
	if statusOf(deleteErr) != http.StatusConflict || rerun.Workdir != source.Workdir || !isDir(rerun.Workdir) {
		t.Fatalf("delete = %v, rerun folder = %q, exists = %v", deleteErr, rerun.Workdir, isDir(rerun.Workdir))
	}
	noErr(t, m.Delete(source.ID))
	if !isDir(rerun.Workdir) {
		t.Fatal("deleting the source removed the rerun folder")
	}
}

func TestShutdownDuringRegistrationKeepsTheSavedFolder(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	saving, resume := make(chan struct{}), make(chan struct{})
	req := CreateRequest{Provider: prov.Name(), ProjectID: scratchOf(t, m).ID, gitlabRegister: func(*store.Config) error {
		close(saving)
		<-resume
		return nil
	}}
	var sum SessionSummary
	var err error
	done := make(chan struct{})
	go func() {
		defer close(done)
		sum, err = m.Create(req)
	}()
	within(t, "registration to enter the store", saving)
	stopped := make(chan error, 1)
	go func() { stopped <- m.Shutdown(t.Context()) }()
	select {
	case <-m.ctx.Done():
	case <-time.After(50 * time.Millisecond):
	}
	close(resume)
	within(t, "registration to finish", done)
	noErr(t, <-stopped)
	noErr(t, err)
	cfg, err := st.Load()
	noErr(t, err)
	rec := cfg.Sessions[store.Key(prov.Name(), sum.ID)]
	if rec.Workdir != sum.Workdir || !isDir(rec.Workdir) || prov.Last().Closes() != 1 {
		t.Fatalf("saved folder = %q, created folder = %q, closes = %d", rec.Workdir, sum.Workdir, prov.Last().Closes())
	}
}

// Like Add project, a restore gives no Project a folder of No Project, nor
// one reached through a link.
func TestRestoreRefusesNoProjectsFolder(t *testing.T) {
	t.Parallel()
	src := newBackupEnv(t, true, nil)
	src.addThreads(t)
	_, data := src.export(t, `{}`)
	dst := newBackupEnv(t, true, nil)
	id := dst.upload(t, data)
	var p BackupPreview
	noErr(t, json.Unmarshal(dst.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+id+"/preview", `{}`, dst.auth).Body.Bytes(), &p))
	root, err := dst.m.scratchRoot()
	noErr(t, err)
	thread, link := filepath.Join(root, "thread-1"), filepath.Join(t.TempDir(), "link")
	noErr(t, os.MkdirAll(thread, 0o700))
	noErr(t, os.Symlink(thread, link))
	for _, dir := range []string{root, thread, link} {
		body := `{"remap":{"` + p.Projects[0].ID + `":"` + dir + `","` + p.Projects[1].ID + `":"skip"}}`
		w := dst.ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/backups/"+id+"/restore", body, dst.auth)
		if !strings.Contains(w.Body.String(), "belongs to No Project") {
			t.Fatalf("restore into %s = %s", dir, w.Body.String())
		}
	}
}
