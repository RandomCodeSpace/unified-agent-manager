package web

import (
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
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func worktreeGone(path string) bool {
	_, err := os.Lstat(path)
	return errors.Is(err, fs.ErrNotExist)
}

// A prompt that reopens a settled Thread is one step with it: what is refused
// leaves the Thread settled, and what is taken brings its worktree back.
func TestPromptReopensASettledThread(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(sum.Worktree.Path) })
	att := mustUpload(t, ts.m, sum.ID, "note.txt", []byte("read me"))
	id := mustUUID(t)
	prompt := func(change func(*PromptRequest)) (Submission, error) {
		req := PromptRequest{Text: "go on", RequestID: id, Attachments: []string{att.ID}, Reopen: true}
		if change != nil {
			change(&req)
		}
		return ts.m.Submit(sum.ID, req)
	}
	for name, change := range map[string]func(*PromptRequest){
		"without reopen":  func(r *PromptRequest) { r.Reopen = false },
		"an unknown file": func(r *PromptRequest) { r.Attachments = []string{mustUUID(t)} },
		"another model":   func(r *PromptRequest) { r.Settings = &PromptSettings{Model: "gone"} },
	} {
		if _, err := prompt(change); err == nil {
			t.Errorf("%s: the prompt was taken", name)
		}
		if got := summaryOf(t, ts.m, sum.ID); got.Stage != StageSettled || got.SettledAt.IsZero() {
			t.Fatalf("%s: the thread is %q", name, got.Stage)
		}
	}
	sub, err := prompt(nil)
	if err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	if got := summaryOf(t, ts.m, sum.ID); got.Stage != StageActive || !got.SettledAt.IsZero() {
		t.Fatalf("after the prompt: stage %q, settled at %v", got.Stage, got.SettledAt)
	}
	if worktreeGone(filepath.Join(sum.Worktree.Path, "README.md")) {
		t.Error("the worktree is not back")
	}
	conv := ts.prov.Last()
	if sent := sentTexts(conv); len(sent) != 1 || sent[0] != "go on" {
		t.Fatalf("sent %q", sent)
	}
	// The page asks again when it got no answer.
	if again, err := prompt(nil); err != nil || again.Status != SubmissionAccepted || len(sentTexts(conv)) != 1 {
		t.Fatalf("asked again = %+v, %v; sent %q", again, err, sentTexts(conv))
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitIdle(t, ts.m, sum.ID)
	if _, err := ts.m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	id = mustUUID(t)
	if _, err := prompt(nil); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "archived") {
		t.Errorf("an archived thread = %v", err)
	}
	if _, err := ts.m.Upload(sum.ID, "note.txt", []byte("read me")); statusOf(err) != http.StatusConflict {
		t.Errorf("a file for an archived thread = %v", err)
	}
}

// A settled Thread whose branch the owner deleted has nothing to come back
// from: the @ list and a prompt say so, and the Thread stays settled.
func TestASettledThreadWithoutItsBranchSaysSo(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(sum.Worktree.Path) })
	if list, err := ts.m.Files(t.Context(), sum.ID, "README", 10); err != nil || list.Reason != "" || len(list.Files) != 1 {
		t.Fatalf("files of the branch = %+v, %v", list, err)
	}
	gitIn(t, repo, "branch", "-D", sum.Worktree.Branch)
	want := "branch " + sum.Worktree.Branch + " is gone"
	if list, err := ts.m.Files(t.Context(), sum.ID, "README", 10); err != nil || !strings.Contains(list.Reason, want) || len(list.Files) != 0 {
		t.Errorf("files without the branch = %+v, %v", list, err)
	}
	_, err := ts.m.Submit(sum.ID, PromptRequest{Text: "go on", RequestID: mustUUID(t), Reopen: true})
	if statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), want) {
		t.Errorf("a prompt without the branch = %v", err)
	}
	if got := summaryOf(t, ts.m, sum.ID); got.Stage != StageSettled {
		t.Errorf("the thread is %q", got.Stage)
	}
	if err := os.Rename(filepath.Join(repo, ".git"), filepath.Join(repo, "gone")); err != nil {
		t.Fatal(err)
	}
	if list, err := ts.m.Files(t.Context(), sum.ID, "README", 10); err != nil || list.Reason == "" || len(list.Files) != 0 {
		t.Errorf("files without the repository = %+v, %v", list, err)
	}
}

// Settling removes a clean worktree, keeps its branch, and logs the
// removal; using the Thread again recreates it from the branch.
func TestSettleRemovesTheWorktreeAndReopenRecreatesIt(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	path, branch := sum.Worktree.Path, sum.Worktree.Branch
	if _, err := ts.m.Rename(sum.ID, "Fix the parser"); err != nil {
		t.Fatal(err)
	}
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(path) })
	if got := gitOutput(t, repo, "branch", "--list", branch); !strings.Contains(got, branch) {
		t.Fatalf("branch gone: %q", got)
	}
	var removed []RemovedWorktree
	waitUntil(t, "removal logged", func() bool {
		removed = ts.m.removedLog()
		return len(removed) == 1
	})
	if r := removed[0]; r.Path != path || r.Branch != branch || r.TaskID != sum.ID || r.Thread != "Fix the parser" || r.SizeBytes <= 0 {
		t.Fatalf("removed = %+v", r)
	}
	// The list is kept in memory first and written to its file after.
	waitUntil(t, "removal log file", func() bool {
		data, err := ts.m.store.Records().Read(ts.m.removedLogPath())
		return err == nil && strings.Contains(string(data), branch)
	})

	if _, err := ts.m.Reopen(sum.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := ts.m.Submit(sum.ID, PromptRequest{Text: "again", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "worktree recreated", func() bool { return !worktreeGone(filepath.Join(path, "README.md")) })
	if got := gitOutput(t, path, "symbolic-ref", "--short", "HEAD"); got != branch {
		t.Fatalf("recreated on %q", got)
	}
	// Back in use, it is listed once: among the worktrees, not as removed.
	list, err := ts.m.ListWorktrees(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(list.Worktrees, func(e WorktreeEntry) bool { return e.Path == path }) || slices.ContainsFunc(list.Removed, func(r RemovedWorktree) bool { return r.Path == path }) {
		t.Fatalf("worktrees = %+v, removed = %+v", list.Worktrees, list.Removed)
	}
}

// A worktree with changes is kept on settling and listed with them.
func TestSettleKeepsAWorktreeWithChanges(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	path := sum.Worktree.Path
	writeRepoFile(t, path, "README.md", "changed\n")
	writeRepoFile(t, path, "new.txt", "new\n")
	gitIn(t, path, "commit", "-q", "--allow-empty", "-m", "local")
	if _, err := ts.m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	var list Worktrees
	waitUntil(t, "sizes", func() bool {
		var err error
		if list, err = ts.m.ListWorktrees(t.Context()); err != nil {
			t.Fatal(err)
		}
		return len(list.Worktrees) == 1 && list.Worktrees[0].SizeBytes != nil
	})
	e := list.Worktrees[0]
	if worktreeGone(path) || e.Path != path || e.TaskID != sum.ID || e.Stage != StageArchived || e.Uncommitted != 2 || e.Unpushed != 0 || e.Branch != sum.Worktree.Branch || *e.SizeBytes <= 0 {
		t.Fatalf("listed = %+v", e)
	}
	// The Thread's summary carries the size for its branch chip.
	if got, _ := ts.m.Summary(sum.ID); got.Worktree.SizeBytes != *e.SizeBytes {
		t.Fatalf("summary size = %d, want %d", got.Worktree.SizeBytes, *e.SizeBytes)
	}
	if list.Root != ts.m.worktreeRoot+"/{repo}/{branchSlug}" || list.Disk == nil || list.Disk.TotalBytes == 0 || len(list.Removed) != 0 {
		t.Fatalf("list = %+v", list)
	}
}

// Settling keeps a worktree holding ignored files that nothing makes again,
// lists them as not committed, and Remove asks before losing them. One
// holding only regenerable folders goes.
func TestSettleKeepsAWorktreeWithIgnoredFiles(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	writeRepoFile(t, repo, ".gitignore", ".env\nout/\nnode_modules/\nbin/\n")
	gitIn(t, repo, "add", ".gitignore")
	gitIn(t, repo, "commit", "-q", "-m", "ignore")
	ts := newTestServer(t, ServerConfig{})
	kept, project := worktreeThread(t, ts, repo, "")
	clean, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree}})
	if err != nil {
		t.Fatal(err)
	}
	for _, sum := range []SessionSummary{kept, clean} {
		writeRepoFile(t, sum.Worktree.Path, "node_modules/pkg/index.js", "x\n")
		writeRepoFile(t, sum.Worktree.Path, "web/bin/tool", "x\n")
	}
	writeRepoFile(t, kept.Worktree.Path, ".env", "KEY=1\n")
	writeRepoFile(t, kept.Worktree.Path, "out/report.csv", "a,b\n")
	for _, sum := range []SessionSummary{kept, clean} {
		if _, err := ts.m.Settle(sum.ID); err != nil {
			t.Fatal(err)
		}
	}
	waitUntil(t, "regenerable-only worktree removed", func() bool { return worktreeGone(clean.Worktree.Path) })
	// What settling runs, called here so the refusal does not depend on timing.
	if err := removeWorktree(t.Context(), kept.Worktree.Path, kept.Worktree.Branch, false, nil); err == nil || !strings.Contains(err.Error(), "2 ignored files or folders would be lost") {
		t.Fatalf("unforced removal = %v", err)
	}
	for _, name := range []string{".env", "out/report.csv"} {
		if worktreeGone(filepath.Join(kept.Worktree.Path, name)) {
			t.Fatalf("%s was deleted with the worktree", name)
		}
	}
	list, err := ts.m.ListWorktrees(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Worktrees) != 1 || list.Worktrees[0].Path != kept.Worktree.Path || list.Worktrees[0].Uncommitted != 2 {
		t.Fatalf("listed = %+v", list.Worktrees)
	}
	var unsaved *Error
	if err := ts.m.RemoveWorktree(t.Context(), kept.Worktree.Path, false); !errors.As(err, &unsaved) || unsaved.Code != codeWorktreeUnsaved {
		t.Fatalf("unforced remove = %v", err)
	}
	if err := ts.m.RemoveWorktree(t.Context(), kept.Worktree.Path, true); err != nil || !worktreeGone(kept.Worktree.Path) {
		t.Fatalf("forced remove = %v", err)
	}
}

// Remove asks before losing changes, keeps the branch, and needs a path
// from the list.
func TestRemoveWorktreeRoute(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	path := sum.Worktree.Path
	writeRepoFile(t, path, "new.txt", "new\n")
	auth := withCookie(ts)
	remove := func(body any) (int, map[string]any) {
		raw, _ := json.Marshal(body)
		w := ts.do(http.MethodPost, "/api/worktrees/remove", string(raw), auth)
		var reply map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &reply)
		return w.Code, reply
	}
	if code, reply := remove(map[string]any{"path": path}); code != http.StatusConflict || reply["code"] != codeWorktreeUnsaved || reply["error"] != "1 file is not committed and would be lost." {
		t.Fatalf("unforced = %d %v", code, reply)
	}
	for _, bad := range []string{repo, filepath.Dir(path), path + "/..", "/etc"} {
		if code, _ := remove(map[string]any{"path": bad, "force": true}); code != http.StatusNotFound {
			t.Fatalf("%s = %d", bad, code)
		}
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateWorking })
	if code, reply := remove(map[string]any{"path": path, "force": true}); code != http.StatusConflict || !strings.Contains(reply["error"].(string), "is working in this worktree") {
		t.Fatalf("working = %d %v", code, reply)
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateCompleted })
	if code, reply := remove(map[string]any{"path": path, "force": true}); code != http.StatusNoContent {
		t.Fatalf("forced = %d %v", code, reply)
	}
	if !worktreeGone(path) || !strings.Contains(gitOutput(t, repo, "branch", "--list", sum.Worktree.Branch), sum.Worktree.Branch) {
		t.Fatal("not removed, or the branch went with it")
	}
	// The owner's removal is not one on settling.
	if got := ts.m.removedLog(); len(got) != 0 {
		t.Fatalf("logged = %+v", got)
	}
	w := ts.do(http.MethodGet, "/api/worktrees", "", auth)
	var list Worktrees
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil || w.Code != http.StatusOK || len(list.Worktrees) != 0 {
		t.Fatalf("list = %d %s", w.Code, w.Body)
	}
	// An empty log is [], never null: the Settings page reads its length.
	if !strings.Contains(w.Body.String(), `"removed":[]`) {
		t.Fatalf("removed not an empty array: %s", w.Body)
	}
}

func TestMetaCarriesTheDisk(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.m.worktreeRoot = filepath.Join(t.TempDir(), "not", "made", "yet")
	w := ts.do(http.MethodGet, "/api/meta", "", withCookie(ts))
	var meta Meta
	if err := json.Unmarshal(w.Body.Bytes(), &meta); err != nil || meta.Disk == nil || meta.Disk.TotalBytes == 0 || meta.Disk.FreeBytes > meta.Disk.TotalBytes {
		t.Fatalf("meta = %d %s", w.Code, w.Body)
	}
	if meta.Disk.Low != (float64(meta.Disk.FreeBytes) < 0.1*float64(meta.Disk.TotalBytes)) {
		t.Fatalf("low = %+v", meta.Disk)
	}
}

// Run again on a worktree Thread runs in its worktree, recreated from the
// branch when settling removed it, and the worktree stays while the new
// Thread is active.
func TestRunAgainRunsInTheWorktree(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	path, branch := sum.Worktree.Path, sum.Worktree.Branch
	finishTurn(ts.prov.Last(), "fix it", "done")
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(path) })

	again, err := ts.m.Rerun(t.Context(), sum.ID, RerunRequest{RequestID: mustUUID(t)})
	if err != nil {
		t.Fatal(err)
	}
	if again.Workdir != sum.Workdir || again.Worktree.Path != path || again.Worktree.Branch != branch || again.Branch != branch {
		t.Fatalf("run again = workdir %q, worktree %+v, branch %q", again.Workdir, again.Worktree, again.Branch)
	}
	if opens := ts.prov.Opens(); opens[len(opens)-1].Workdir != sum.Workdir {
		t.Fatalf("conversation opened in %q", opens[len(opens)-1].Workdir)
	}
	if got := gitOutput(t, path, "symbolic-ref", "--short", "HEAD"); got != branch {
		t.Fatalf("recreated on %q", got)
	}
	if sends := ts.prov.Last().Sends(); !slices.Equal(sends, []string{"fix it"}) {
		t.Fatalf("run again sent %q", sends)
	}
	ts.m.mu.Lock()
	inUse := ts.m.worktreeInUseLocked(path, resolvedPath(path))
	ts.m.mu.Unlock()
	if !inUse {
		t.Fatal("the new Thread's worktree would be removed with the settled one")
	}
}

// A Thread whose worktree was removed keeps showing its branch.
func TestSettledWorktreeThreadKeepsItsBranch(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, project := worktreeThread(t, ts, repo, "")
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(sum.Worktree.Path) })
	ts.m.refreshBranches(t.Context(), true, project)
	if got, _ := ts.m.Summary(sum.ID); got.Branch != sum.Worktree.Branch || got.Worktree.Branch != sum.Worktree.Branch {
		t.Fatalf("branch = %q, worktree %+v", got.Branch, got.Worktree)
	}
}

// A removed log that cannot be read is kept as it is: a removal is listed
// in memory but does not overwrite the file and lose its history. A missing
// file is only an empty log.
func TestRemovedLogKeepsAnUnreadableFile(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	m.logRemoved(RemovedWorktree{Path: "/first"})
	if data := savedRecord(t, m, m.removedLogPath()); !strings.Contains(data, "/first") {
		t.Fatalf("missing log not written: %q", data)
	}

	other, _, _ := newTestManager(t)
	const bad = "{not json"
	noErr(t, other.store.Records().Write(other.removedLogPath(), "", []byte(bad)))
	other.logRemoved(RemovedWorktree{Path: "/second"})
	if got := other.removedLog(); len(got) != 1 || got[0].Path != "/second" {
		t.Fatalf("removed = %+v", got)
	}
	if data := savedRecord(t, other, other.removedLogPath()); data != bad {
		t.Fatalf("unreadable log overwritten: %q", data)
	}
}

// A worktree with a Terminal command running is in use: settling its Thread keeps it.
func TestWorktreeWithAnOpenTerminalIsInUse(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, project := worktreeThread(t, ts, repo, "")
	path := sum.Worktree.Path
	live := startLiveCommand(t, ts, project, map[string]string{"command": jobCommand, "task_id": sum.ID})
	live.pids(t)
	assertRemovalBusy(t, ts.m, path)
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	ts.m.mu.Lock()
	inUse := ts.m.worktreeInUseLocked(path, resolvedPath(path))
	ts.m.mu.Unlock()
	if !inUse {
		t.Fatal("a worktree with a Terminal command running would be removed")
	}
	cancelCommand(t, ts, project, live.start.RunID, "the command does not run")
	waitUntil(t, "the worktree to be free after its Terminal closed", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return !ts.m.worktreeInUseLocked(path, resolvedPath(path))
	})
	if held := len(ts.m.worktrees.held); held != 0 {
		t.Fatalf("%d folders are held without a command", held)
	}
}

// A folder is checked and held in one step for a removal, without mu, and is
// free again once each hold on it ended. A failed check holds nothing.
func TestHoldFolder(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	dir := t.TempDir()
	reserved := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.worktreeReservedLocked(dir, resolvedPath(dir))
	}
	hold := func(fail error) (func(), error) {
		return core{m}.HoldFolder(func() (string, error) {
			if m.worktrees.ops.TryLock() {
				t.Error("a removal could run during the check")
				m.worktrees.ops.Unlock()
			}
			_ = m.Settings() // takes mu
			return filepath.Join(dir, "below"), fail
		})
	}
	if release, err := hold(errProjectNotFound); err != errProjectNotFound || release != nil || reserved() {
		t.Fatalf("a failed check = %v, reserved %v", err, reserved())
	}
	first, err := hold(nil)
	noErr(t, err)
	second, err := hold(nil)
	noErr(t, err)
	first()
	if !reserved() {
		t.Fatal("the end of one command freed the folder of another")
	}
	second()
	if reserved() || len(m.worktrees.held) != 0 {
		t.Fatal("the folder is held after the last command")
	}
}

// A worktree that is named through a link stays while a command runs in it,
// with a Thread in it or none, and also for a Thread that came later.
func TestHoldFolderThroughALink(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	real := filepath.Join(resolvedPath(t.TempDir()), "tree")
	noErr(t, os.MkdirAll(filepath.Join(real, "sub"), 0o700))
	link := filepath.Join(t.TempDir(), "link")
	noErr(t, os.Symlink(real, link))
	for _, dir := range []string{link, filepath.Join(link, "sub"), filepath.Join(real, "sub")} {
		release, err := core{m}.HoldFolder(func() (string, error) { return dir, nil })
		noErr(t, err)
		later := newSession("later", "copilot", "", filepath.Join(link, "sub"), "", time.Now())
		later.folder.place = &store.WebPlace{Worktree: link}
		check := func(want bool) {
			t.Helper()
			m.mu.Lock()
			defer m.mu.Unlock()
			for _, path := range []string{link, real} {
				if got := m.worktreeInUseLocked(path, resolvedPath(path)); got != want {
					t.Errorf("a command in %s: %s is in use = %v", dir, path, got)
				}
			}
			if got := m.worktreeReservedLocked(link, later.realWorktree()); got != want {
				t.Errorf("a command in %s: the later Thread's worktree is in use = %v", dir, got)
			}
		}
		check(true)
		release()
		check(false)
	}
}

// The worktree of a Thread without links comes from its folder, in the
// repository's top folder or below it.
func TestRealWorktree(t *testing.T) {
	t.Parallel()
	for _, c := range []struct{ workdir, real, want string }{
		{"/link/tree", "", "/link/tree"},
		{"/link/tree", "/real/tree", "/real/tree"},
		{"/link/tree/sub/dir", "/real/tree/sub/dir", "/real/tree"},
		{"/link/tree/sub", "/elsewhere", "/link/tree"}, // sub is a link itself
		{"/other", "/real/other", "/link/tree"},
	} {
		s := &webSession{workdir: c.workdir, realWorkdir: c.real, folder: threadFolder{place: &store.WebPlace{Worktree: "/link/tree"}}}
		if got := s.realWorktree(); got != c.want {
			t.Errorf("a Thread in %s (%s): %s, want %s", c.workdir, c.real, got, c.want)
		}
	}
}

// A worktree whose HEAD left the Thread's branch is never removed: a commit
// made on a detached HEAD is on no branch and would go with it. The owner's
// force only answers for unsaved files. Settle, Archive and the quiet-week
// sweep refuse first, naming why.
func TestAWorktreeOffItsBranchIsKept(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		leave func(t *testing.T, wt string)
		says  string
	}{
		"commit on a detached HEAD": {leave: func(t *testing.T, wt string) {
			gitIn(t, wt, "switch", "-q", "--detach")
			commitFile(t, wt, "side.txt", "side\n")
		}, says: "is on a detached HEAD, not on its branch "},
		"commit on another branch": {leave: func(t *testing.T, wt string) {
			gitIn(t, wt, "switch", "-q", "-c", "other")
			commitFile(t, wt, "side.txt", "side\n")
		}, says: "is on other, not on its branch "},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			repo := worktreeRepo(t)
			ts := newTestServer(t, ServerConfig{})
			sum, _ := worktreeThread(t, ts, repo, "")
			path, branch := sum.Worktree.Path, sum.Worktree.Branch
			tc.leave(t, path)
			commit := gitOutput(t, path, "rev-parse", "HEAD")
			refused := func(what string, err error) {
				t.Helper()
				var e *Error
				if !errors.As(err, &e) || e.Status != http.StatusConflict || !strings.Contains(e.Message, tc.says+branch) {
					t.Fatalf("%s = %v", what, err)
				}
			}
			refused("settle check", ts.m.checkUnsaved(t.Context(), sum.ID))
			refused("owner's unforced remove", ts.m.RemoveWorktree(t.Context(), path, false))
			writeRepoFile(t, path, "draft.txt", "draft\n")
			refused("owner's forced remove", ts.m.RemoveWorktree(t.Context(), path, true))
			refused("forced removal", removeWorktree(t.Context(), path, branch, true, nil))
			noErr(t, os.Remove(filepath.Join(path, "draft.txt")))
			setNow(ts.m, summaryOf(t, ts.m, sum.ID).UpdatedAt.Add(autoSettleAfter))
			ts.m.autoSettle()
			if got := summaryOf(t, ts.m, sum.ID); got.Stage != StageActive {
				t.Fatalf("settled by the quiet-week sweep: %+v", got)
			}
			// Settled anyway, its worktree stays. What settling runs is called
			// here, so that nothing of it runs on behind the test.
			setSession(ts.m, sum.ID, func(s *webSession) { s.stage = StageSettled })
			refused("removal on settling", removeWorktree(t.Context(), path, branch, false, nil))
			ts.m.removeThreadWorktree(threadPutAway{place: placeOf(ts.m, sum.ID), dir: repo})
			if worktreeGone(path) || gitOutput(t, path, "rev-parse", "HEAD") != commit || len(ts.m.removedLog()) != 0 {
				t.Fatalf("worktree gone %v, removed %+v", worktreeGone(path), ts.m.removedLog())
			}
			// Back on its branch, a commit made while detached still needs
			// a branch. A commit made on another branch already has one.
			gitIn(t, path, "switch", "-q", branch)
			if name == "commit on a detached HEAD" {
				if err := ts.m.checkUnsaved(t.Context(), sum.ID); err == nil || !strings.Contains(err.Error(), commit) {
					t.Errorf("settle check after switch = %v", err)
				}
				if err := removeWorktree(t.Context(), path, branch, false, nil); err == nil || worktreeGone(path) {
					t.Fatal("removed the worktree with a commit on no branch")
				}
				gitIn(t, path, "branch", "saved", commit)
				noErr(t, ts.m.checkUnsaved(t.Context(), sum.ID))
			}
			if err := ts.m.RemoveWorktree(t.Context(), path, false); err != nil || !worktreeGone(path) {
				t.Fatalf("remove on its branch = %v", err)
			}
		})
	}
}

// What an agent usually does with git leaves commits in the history of the
// worktree that are on no branch, but no work that only they have.
func TestUsualWorkInAWorktreeIsNotHeldBack(t *testing.T) {
	t.Parallel()
	const branch = "uam/x"
	side := func(t *testing.T, wt string) {
		commitFile(t, wt, "first.txt", "first\n")
		gitIn(t, wt, "switch", "-q", "-c", "side", "HEAD~1")
		commitFile(t, wt, "side.txt", "side\n")
	}
	for name, work := range map[string]func(t *testing.T, wt string){
		"a branch squashed and deleted": func(t *testing.T, wt string) {
			side(t, wt)
			gitIn(t, wt, "switch", "-q", branch)
			gitIn(t, wt, "merge", "-q", "--squash", "side")
			gitIn(t, wt, "commit", "-q", "-m", "side work")
			gitIn(t, wt, "branch", "-D", "side")
		},
		"a branch rebased, merged and deleted": func(t *testing.T, wt string) {
			side(t, wt)
			gitIn(t, wt, "rebase", "-q", branch)
			gitIn(t, wt, "switch", "-q", branch)
			gitIn(t, wt, "merge", "-q", "side")
			gitIn(t, wt, "branch", "-D", "side")
		},
		"a fixup squashed": func(t *testing.T, wt string) {
			commitFile(t, wt, "a.txt", "one\n")
			commitFile(t, wt, "b.txt", "two\n")
			writeRepoFile(t, wt, "a.txt", "one\nmore\n")
			gitIn(t, wt, "commit", "-q", "-a", "--fixup", "HEAD~1")
			gitIn(t, wt, "-c", "sequence.editor=true", "rebase", "-q", "-i", "--autosquash", "main")
		},
		"an amend and a look at an old commit": func(t *testing.T, wt string) {
			commitFile(t, wt, "a.txt", "one\n")
			writeRepoFile(t, wt, "a.txt", "two\n")
			gitIn(t, wt, "commit", "-q", "-a", "--amend", "-m", "again")
			gitIn(t, wt, "switch", "-q", "--detach", "HEAD~1")
			gitIn(t, wt, "switch", "-q", branch)
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			wt := filepath.Join(t.TempDir(), "wt")
			gitIn(t, worktreeRepo(t), "worktree", "add", "-q", "-b", branch, wt)
			work(t, wt)
			noErr(t, offBranch(t.Context(), wt, branch))
		})
	}
}

// A worktree whose Thread was deleted is kept too while its detached HEAD has
// commits on no branch, also with the owner's force, and the list says it is
// held. With the commits on a branch it goes.
func TestAnOrphanWorktreeWithCommitsOnNoBranchIsKept(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	path := sum.Worktree.Path
	gitIn(t, path, "switch", "-q", "--detach")
	commitFile(t, path, "side.txt", "side\n")
	commit := gitOutput(t, path, "rev-parse", "HEAD")
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := ts.m.Archive(sum.ID); err != nil {
		t.Fatal(err)
	}
	noErr(t, ts.m.Delete(sum.ID))
	held := func() bool {
		t.Helper()
		var list Worktrees
		w := ts.do(http.MethodGet, "/api/worktrees", "", withCookie(ts))
		noErr(t, json.Unmarshal(w.Body.Bytes(), &list))
		if len(list.Worktrees) != 1 || list.Worktrees[0].Path != path || list.Worktrees[0].TaskID != "" {
			t.Fatalf("worktrees = %s", w.Body)
		}
		return slices.Contains(list.Worktrees[0].Unavailable, optionRemove)
	}
	for _, force := range []bool{false, true} {
		if err := ts.m.RemoveWorktree(t.Context(), path, force); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "on no branch") {
			t.Errorf("remove, force %v = %v", force, err)
		}
	}
	if err := removeWorktree(t.Context(), path, "", true, nil); statusOf(err) != http.StatusConflict {
		t.Errorf("forced removal = %v", err)
	}
	if worktreeGone(path) || gitOutput(t, path, "rev-parse", "HEAD") != commit {
		t.Fatal("the worktree and its commits are gone")
	}
	if !held() {
		t.Error("the list offers to remove it")
	}
	gitIn(t, path, "branch", "rescued")
	if held() {
		t.Error("held with its commits on a branch")
	}
	if err := ts.m.RemoveWorktree(t.Context(), path, false); err != nil || !worktreeGone(path) {
		t.Fatalf("remove with the commits on a branch = %v", err)
	}
	if gitOutput(t, repo, "rev-parse", "rescued") != commit {
		t.Fatal("the branch lost the commits")
	}
}

// offBranch lets a missing folder and a worktree of no Thread through, and
// refuses when git cannot say where HEAD is.
func TestOffBranchEdges(t *testing.T) {
	t.Parallel()
	plain := t.TempDir()
	if err := offBranch(t.Context(), filepath.Join(plain, "gone"), "uam/x"); err != nil {
		t.Fatalf("missing folder = %v", err)
	}
	if err := offBranch(t.Context(), plain, ""); err != nil {
		t.Fatalf("no branch = %v", err)
	}
	if err := offBranch(t.Context(), plain, "uam/x"); err == nil {
		t.Fatalf("not a repository = %v", err)
	}
	git, err := lookGit()
	noErr(t, err)
	if err := worktreeHistory(t.Context(), git, plain, "main"); statusOf(err) != http.StatusConflict {
		t.Fatalf("no HEAD = %v", err)
	}
	repo := branchRepo(t)
	if err := worktreeHistory(t.Context(), git, repo, "gone"); statusOf(err) != http.StatusConflict {
		t.Fatalf("branch gone = %v", err)
	}
	// A new checkout with no reflog has no previous commits to check.
	gitIn(t, repo, "config", "core.logAllRefUpdates", "false")
	path := filepath.Join(plain, "worktree")
	gitIn(t, repo, "worktree", "add", "-q", "-b", "new", path)
	noErr(t, offBranch(t.Context(), path, "new"))
}

// A branch that went without uam removing it is not made again from the
// default branch: the open fails and says so, and works once it is back.
func TestReopenFailsWhenTheBranchIsGone(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	path, branch := sum.Worktree.Path, sum.Worktree.Branch
	commitFile(t, path, "work.txt", "work\n")
	tip := gitOutput(t, path, "rev-parse", "HEAD")
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "removal logged", func() bool { return len(ts.m.removedLog()) == 1 })
	gitIn(t, repo, "branch", "-q", "-D", branch)
	if _, err := ts.m.Reopen(sum.ID); err != nil {
		t.Fatal(err)
	}
	opens := len(ts.prov.Opens())
	sub, err := ts.m.Submit(sum.ID, PromptRequest{Text: "again", RequestID: mustUUID(t)})
	want := "could not restore this thread's worktree: branch " + branch + " is gone, and uam has no record of removing it"
	if err != nil || sub.Status != SubmissionRejected || !strings.Contains(sub.Error, want) {
		t.Fatalf("submit = %+v, %v", sub, err)
	}
	if got := summaryOf(t, ts.m, sum.ID); got.State != StateFailed || !strings.Contains(got.StateDetail, want) {
		t.Fatalf("summary = %+v", got)
	}
	if !worktreeGone(path) || branchExists(t, repo, branch) || len(ts.prov.Opens()) != opens {
		t.Fatalf("worktree gone %v, branch %v, opens %d -> %d", worktreeGone(path), branchExists(t, repo, branch), opens, len(ts.prov.Opens()))
	}
	gitIn(t, repo, "branch", "-q", branch, tip)
	if sub, err := ts.m.Submit(sum.ID, PromptRequest{Text: "again", RequestID: mustUUID(t)}); err != nil || sub.Status == SubmissionRejected {
		t.Fatalf("submit with the branch back = %+v, %v", sub, err)
	}
	if got := gitOutput(t, path, "rev-parse", "HEAD"); got != tip {
		t.Fatalf("recreated at %s, want %s", got, tip)
	}
}

// A listed worktree reports Remove as unavailable exactly while
// RemoveWorktree refuses it whatever the owner confirms: its Thread is
// working, git has it locked, it is not on its Thread's branch, or git no
// longer reads it as a worktree.
func TestListedWorktreeReportsWhenRemoveCannotWork(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	path, branch := sum.Worktree.Path, sum.Worktree.Branch
	held := func() bool {
		list, err := ts.m.ListWorktrees(t.Context())
		noErr(t, err)
		if len(list.Worktrees) != 1 || list.Worktrees[0].Unpushed != 0 {
			t.Fatalf("worktrees = %+v", list.Worktrees)
		}
		return slices.Contains(list.Worktrees[0].Unavailable, optionRemove)
	}
	// check holds the worktree with hold, where even a forced Remove (or, for
	// force false, a plain one) is refused, then lets it go with release.
	check := func(what string, force bool, hold, release func()) {
		t.Helper()
		hold()
		waitUntil(t, what+": Remove unavailable", held)
		if err := ts.m.RemoveWorktree(t.Context(), path, force); err == nil {
			t.Fatalf("%s: Remove worked", what)
		}
		release()
		waitUntil(t, what+": Remove offered again", func() bool { return !held() })
	}
	if held() {
		t.Fatal("a quiet worktree reports Remove as unavailable")
	}
	check("working", true, func() {
		_, err := ts.m.Submit(sum.ID, PromptRequest{Text: "go", RequestID: mustUUID(t)})
		noErr(t, err)
	}, func() { finishTurn(ts.prov.Last(), "go", "done") })
	check("locked", true, func() { gitIn(t, repo, "worktree", "lock", path) }, func() { gitIn(t, repo, "worktree", "unlock", path) })
	check("off its branch", false, func() { gitIn(t, path, "checkout", "-q", "--detach") }, func() { gitIn(t, path, "switch", "-q", branch) })
	link := filepath.Join(path, ".git")
	check("no longer a worktree", true, func() { noErr(t, os.Rename(link, link+".gone")) }, func() { noErr(t, os.Rename(link+".gone", link)) })
	noErr(t, ts.m.RemoveWorktree(t.Context(), path, false))
}

func assertRemovalBusy(t *testing.T, m *Manager, path string) {
	t.Helper()
	for _, force := range []bool{false, true} {
		if err := m.RemoveWorktree(t.Context(), path, force); statusOf(err) != http.StatusConflict || worktreeGone(path) {
			t.Fatalf("remove with force=%v: %v, gone=%v", force, err, worktreeGone(path))
		}
	}
	list, err := m.ListWorktrees(t.Context())
	noErr(t, err)
	if !slices.ContainsFunc(list.Worktrees, func(w WorktreeEntry) bool {
		return w.Path == path && slices.Contains(w.Unavailable, optionRemove)
	}) {
		t.Fatal("Remove offered for a reserved worktree")
	}
}

func TestRemoveWorktreeWhileRerunIsOpening(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "")
	s, err := ts.m.lookup(sum.ID)
	noErr(t, err)
	ts.m.mu.Lock()
	place := s.folder.clonedPlace()
	ts.m.mu.Unlock()
	release, err := ts.m.keepWorktree(t.Context(), Project{ID: sum.ProjectID, Dir: repo}, sum.Workdir, place)
	noErr(t, err)
	defer release()
	assertRemovalBusy(t, ts.m, place.Worktree)
}

func TestRestoreWaitsForBranchRemoval(t *testing.T) {
	t.Parallel()
	ts, repo, sum, land := mergedThread(t)
	m, path, branch := ts.m, sum.Worktree.Path, sum.Worktree.Branch
	// Settled before the merge, so its branch stays.
	_, err := m.Settle(sum.ID)
	noErr(t, err)
	waitUntil(t, "worktree removed", func() bool { return len(m.removedLog()) == 1 })
	gitIn(t, repo, "merge", "-q", "--no-ff", "-m", "merge", branch)
	land()
	_, err = m.Reopen(sum.ID)
	noErr(t, err)
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	// A sweep already chose this branch before the Thread reopened.
	gitIn(t, repo, "branch", "-d", branch)
	s.op.Lock()
	defer s.op.Unlock()
	m.worktrees.ops.Lock()
	started, restored := make(chan struct{}), make(chan error, 1)
	go func() {
		close(started)
		restored <- m.restoreWorktree(t.Context(), s)
	}()
	<-started
	select {
	case err := <-restored:
		m.worktrees.ops.Unlock()
		t.Fatalf("restore overtook the sweep: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	m.markBranchRemoved(repoOf(t.Context(), repo), branch, "", "")
	m.worktrees.ops.Unlock()
	noErr(t, <-restored)
	if got, want := gitOutput(t, path, "rev-parse", "HEAD"), gitOutput(t, repo, "rev-parse", "origin/main"); got != want {
		t.Fatalf("restored tip = %s, want %s", got, want)
	}
}

// The log of removals is read without the Manager's lock: a slow disk under it
// holds up no Thread.
func TestRemovedLogIsReadWithoutTheLock(t *testing.T) {
	t.Parallel()
	m, _, st := newTestManager(t)
	noErr(t, st.Records().Write(m.removedLogPath(), "", []byte(`[{"path":"/first"}]`)))
	busy, disk, saved := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	go func() {
		saved <- st.Update(func(*store.Config) error { close(busy); <-disk; return nil }) // a read waits for the end of the save
	}()
	<-busy
	read := make(chan []RemovedWorktree, 1)
	go func() { read <- m.removedLog() }()
	waitUntil(t, "the read to begin", func() bool {
		begun := !m.worktrees.logging.TryLock()
		if !begun {
			m.worktrees.logging.Unlock()
		}
		return begun
	})
	free := lockWithin(&m.mu, 5*time.Second)
	if free {
		m.mu.Unlock()
	}
	close(disk)
	noErr(t, <-saved)
	if got := <-read; !free || len(got) != 1 || got[0].Path != "/first" {
		t.Fatalf("lock free while it is read %v, removed = %+v", free, got)
	}
}

// A worktree stays while an action works in it, also for a forced removal.
func TestWorktreeRemovalWaitsForAnAction(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, worktreeRepo(t), "")
	dir := sum.Worktree.Path
	end, err := ts.m.beginWrite(filepath.Join(dir, "docs"))
	noErr(t, err)
	for _, force := range []bool{false, true} {
		var busy *Error
		if err := ts.m.RemoveWorktree(t.Context(), dir, force); !errors.As(err, &busy) || busy.Code != codeGitBusy || worktreeGone(dir) {
			t.Fatalf("force %v: %v", force, err)
		}
	}
	end()
	if err := ts.m.RemoveWorktree(t.Context(), dir, false); err != nil || !worktreeGone(dir) {
		t.Fatalf("after the action: %v", err)
	}
}
