package web

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// undoTask is a Thread whose edit tools wrote paths in the repository at dir;
// it created the ones in created.
type undoTask struct {
	t   *testing.T
	m   *Manager
	id  string
	dir string
}

func newUndoTask(t *testing.T, dir string, edited, created []string) *undoTask {
	t.Helper()
	prov := agenttest.NewProvider("fake", agentapi.Capabilities{History: true})
	m := startManager(t, openTestStore(t), prov)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, dir)})
	noErr(t, err)
	u := &undoTask{t: t, m: m, id: sum.ID, dir: dir}
	u.edits(edited, created)
	return u
}

func (u *undoTask) edits(edited, created []string) {
	setSession(u.m, u.id, func(s *webSession) {
		s.files.edits, s.files.editsKnown, s.files.created = map[string]time.Time{}, true, map[string]bool{}
		for _, p := range append(slices.Clone(edited), created...) {
			s.files.edits[p] = time.Now()
		}
		for _, p := range created {
			s.files.created[p] = true
		}
	})
}

// listed is path as the page has it before it reverts.
func (u *undoTask) listed(path string) ChangedFile {
	u.t.Helper()
	list, err := u.m.Changes(u.t.Context(), u.id, ScopeTask)
	noErr(u.t, err)
	i := slices.IndexFunc(list.Files, func(f ChangedFile) bool { return f.Path == path })
	if i < 0 {
		u.t.Fatalf("%s is not among %+v", path, list.Files)
	}
	return list.Files[i]
}

// revert reverts a hunk or the whole of path as a page with Undo does.
func (u *undoTask) revert(path, hunk string) string {
	u.t.Helper()
	req := RevertRequest{Path: path, Hunk: hunk, Undo: true}
	if hunk == "" {
		f := u.listed(path)
		req.Digest, req.OldPath = f.Digest, f.OldPath
	}
	out, err := u.m.RevertChange(u.t.Context(), u.id, req)
	noErr(u.t, err)
	if !out.OK || out.Undo == "" {
		u.t.Fatalf("revert of %s = %+v", path, out)
	}
	return out.Undo
}

func (u *undoTask) undo(undo string) error { return u.m.UndoRevert(u.t.Context(), u.id, undo) }

// refused is the code and the message of an undo that changes nothing.
func (u *undoTask) refused(undo, code string) string {
	u.t.Helper()
	before := treeOf(u.t, u.dir)
	var refusal *Error
	if err := u.undo(undo); !errors.As(err, &refusal) || refusal.Code != code {
		u.t.Fatalf("undo = %v, want %s", err, code)
	}
	if after := treeOf(u.t, u.dir); after != before {
		u.t.Fatalf("a refused undo changed the files:\n%s\nbefore\n%s", after, before)
	}
	return refusal.Message
}

// treeOf is each path under dir but those of Git, with its mode and content.
func treeOf(t *testing.T, dir string) string {
	t.Helper()
	var b strings.Builder
	noErr(t, filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		if rel == ".git" {
			return fs.SkipDir
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		switch {
		case d.IsDir():
			fmt.Fprintf(&b, "%s/\n", rel)
		case d.Type()&fs.ModeSymlink != 0:
			target, err := os.Readlink(p)
			fmt.Fprintf(&b, "%s -> %s\n", rel, target)
			return err
		default:
			data, err := os.ReadFile(p)
			fmt.Fprintf(&b, "%s %v %q\n", rel, info.Mode(), data)
			return err
		}
		return nil
	}))
	return b.String()
}

// An undo brings back exactly what the revert took away, and only that.
func TestUndoBringsBackExactlyWhatARevertTookAway(t *testing.T) {
	t.Parallel()
	write := func(name, text string, mode fs.FileMode) func(*testing.T, string) {
		return func(t *testing.T, dir string) {
			writeRepoFile(t, dir, name, text)
			noErr(t, os.Chmod(filepath.Join(dir, name), mode))
		}
	}
	remove := func(name string) func(*testing.T, string) {
		return func(t *testing.T, dir string) { noErr(t, os.RemoveAll(filepath.Join(dir, name))) }
	}
	link := func(target, name string) func(*testing.T, string) {
		return func(t *testing.T, dir string) {
			noErr(t, os.RemoveAll(filepath.Join(dir, name)))
			if err := os.Symlink(target, filepath.Join(dir, name)); err != nil {
				t.Skip("no links here:", err)
			}
		}
	}
	steps := func(all ...func(*testing.T, string)) func(*testing.T, string) {
		return func(t *testing.T, dir string) {
			for _, one := range all {
				one(t, dir)
			}
		}
	}
	for name, c := range map[string]struct {
		path, hunk string
		work       func(*testing.T, string) // what the Thread did
		created    bool
	}{
		"a changed file":         {path: "tracked.txt", work: write("tracked.txt", "one\r\nzwei\x00\xff", 0o600)},
		"a part of a file":       {path: "tracked.txt", hunk: "@@ -1,2 +1,2 @@\n one\n-two\n+zwei\n", work: write("tracked.txt", "one\nzwei\n", 0o640)},
		"a file that may be run": {path: "tracked.txt", work: write("tracked.txt", "one\ntwo\n", 0o755)},
		"an empty file":          {path: "tracked.txt", work: write("tracked.txt", "", 0o644)},
		"a new file":             {path: "new/deep/a.sh", work: write("new/deep/a.sh", "echo a\n", 0o750), created: true},
		"a new link":             {path: "a.link", work: link("not/there", "a.link"), created: true},
		"a file made a link":     {path: "tracked.txt", work: link("unchanged.txt", "tracked.txt")},
		"a file that is gone":    {path: "tracked.txt", work: remove("tracked.txt")},
		"a folder that is gone":  {path: "docs/deep/a.md", work: remove("docs")},
		"a file for the folder":  {path: "docs/deep/a.md", work: steps(remove("docs"), write("docs", "mine\n", 0o600))},
		"a link for the folder":  {path: "docs/deep/a.md", work: steps(remove("docs"), link("sub", "docs"))},
		"a link to a folder like it": {path: "docs/deep/a.md", work: steps(remove("docs"),
			write("other/deep/a.md", "behind the link\n", 0o644), link("other", "docs"))},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := gitRepoFixture(t)
			commitFile(t, dir, "docs/deep/a.md", "committed\n")
			c.work(t, dir)
			// Dated back, as the Thread starts after the commit.
			u := newUndoTask(t, dir, []string{c.path}, nil)
			if c.created {
				u.edits(nil, []string{c.path})
			}
			before := treeOf(t, dir)
			undo := u.revert(c.path, c.hunk)
			if treeOf(t, dir) == before {
				t.Fatal("the revert changed nothing")
			}
			noErr(t, u.undo(undo))
			if after := treeOf(t, dir); after != before {
				t.Errorf("after the undo\n%s\nbefore\n%s", after, before)
			}
			u.refused(undo, codeUndoGone)
		})
	}
}

// A committed rename comes back under its new name, and its old one goes.
func TestUndoOfARenameBringsBackTheNewName(t *testing.T) {
	dir := gitRepoFixture(t)
	u := newUndoTask(t, dir, []string{"tracked.txt", "moved.txt"}, nil)
	t.Setenv("GIT_COMMITTER_DATE", "@"+strconv.FormatInt(time.Now().Add(time.Minute).Unix(), 10))
	writeRepoFile(t, dir, "tracked.txt", "one\ntwo\n")
	gitIn(t, dir, "mv", "tracked.txt", "moved.txt")
	gitIn(t, dir, "commit", "-q", "-m", "move")
	if f := u.listed("moved.txt"); f.OldPath != "tracked.txt" {
		t.Skipf("git found no rename: %+v", f)
	}
	before := treeOf(t, dir)
	undo := u.revert("moved.txt", "")
	if _, err := os.Lstat(filepath.Join(dir, "tracked.txt")); err != nil {
		t.Fatal(err)
	}
	writeRepoFile(t, dir, "tracked.txt", "the owner's\n")
	u.refused(undo, codeUndoChanged)
	writeRepoFile(t, dir, "tracked.txt", "one\ntwo\n")
	noErr(t, u.undo(undo))
	if after := treeOf(t, dir); after != before {
		t.Errorf("after the undo\n%s\nbefore\n%s", after, before)
	}
}

// Two reverts of one file are undone in the reverse order, and an undo of the
// first one says so. Reverts of other files are undone in any order.
func TestTwoRevertsOfOneFileAreUndoneInReverseOrder(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	const middle = "2\n3\n4\n5\n6\n7\n8\n"
	commitFile(t, dir, "long.txt", "a\n"+middle+"b\n")
	noErr(t, os.RemoveAll(filepath.Join(dir, "docs")))
	u := newUndoTask(t, dir, []string{"long.txt", "tracked.txt"}, nil)
	writeRepoFile(t, dir, "long.txt", "A\n"+middle+"B\n")
	both := treeOf(t, dir)
	first := u.revert("long.txt", "@@ -1,4 +1,4 @@\n-a\n+A\n 2\n 3\n 4\n")
	one := treeOf(t, dir)
	other := u.revert("tracked.txt", "")
	second := u.revert("long.txt", "@@ -6,4 +6,4 @@\n 6\n 7\n 8\n-b\n+B\n")
	if why := u.refused(first, codeUndoChanged); !strings.Contains(why, "Undo the later revert of long.txt first") {
		t.Errorf("why = %q", why)
	}
	noErr(t, u.undo(second))
	noErr(t, u.undo(other))
	if after := treeOf(t, dir); after != one {
		t.Fatalf("after the undo of the second\n%s\nwant\n%s", after, one)
	}
	noErr(t, u.undo(first))
	if after := treeOf(t, dir); after != both {
		t.Fatalf("after both\n%s\nwant\n%s", after, both)
	}
}

// What somebody did after the revert stays: also a mode, a link to another
// place, and a file in the folders that the revert made.
func TestUndoLosesNoLaterWork(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		path        string
		work, after func(t *testing.T, dir string)
	}{
		"other words":  {path: "tracked.txt", after: func(t *testing.T, dir string) { writeRepoFile(t, dir, "tracked.txt", "one\ntwo!\n") }},
		"another mode": {path: "tracked.txt", after: func(t *testing.T, dir string) { noErr(t, os.Chmod(filepath.Join(dir, "tracked.txt"), 0o755)) }},
		"no file":      {path: "tracked.txt", after: func(t *testing.T, dir string) { noErr(t, os.Remove(filepath.Join(dir, "tracked.txt"))) }},
		"a new file at the place of the deleted one": {path: "new.txt", after: func(t *testing.T, dir string) { writeRepoFile(t, dir, "new.txt", "mine\n") }},
		"another folder under the same name": {path: "sub/new.txt", after: func(t *testing.T, dir string) {
			noErr(t, os.Rename(filepath.Join(dir, "sub"), filepath.Join(dir, "sub2")))
			if err := os.Symlink("sub2", filepath.Join(dir, "sub")); err != nil {
				t.Skip("no links here:", err)
			}
		}},
		"a file beside the one that came back": {path: "docs/a.md",
			work: func(t *testing.T, dir string) {
				noErr(t, os.RemoveAll(filepath.Join(dir, "docs")))
				writeRepoFile(t, dir, "docs", "mine\n")
			},
			after: func(t *testing.T, dir string) { writeRepoFile(t, dir, "docs/b.md", "more\n") }},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := gitRepoFixture(t)
			commitFile(t, dir, "docs/a.md", "committed\n")
			writeRepoFile(t, dir, "new.txt", "new\n")
			writeRepoFile(t, dir, "sub/new.txt", "new\n")
			if c.work != nil {
				c.work(t, dir)
			}
			u := newUndoTask(t, dir, []string{"tracked.txt", "docs/a.md"}, []string{"new.txt", "sub/new.txt"})
			undo := u.revert(c.path, "")
			c.after(t, dir)
			u.refused(undo, codeUndoChanged)
		})
	}
}

// A file that cannot be kept says so in the listing, a page that offers Undo is
// refused before anything changes, and one that asked first goes on as ever.
func TestARevertWithoutUndoSaysSoFirst(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		path string
		work func(t *testing.T, dir string)
	}{
		"a large file": {path: "tracked.txt", work: func(t *testing.T, dir string) {
			writeRepoFile(t, dir, "tracked.txt", strings.Repeat("x", maxUndoFile+1))
		}},
		"a folder in the place of the file": {path: "tracked.txt", work: func(t *testing.T, dir string) {
			noErr(t, os.Remove(filepath.Join(dir, "tracked.txt")))
			writeRepoFile(t, dir, "tracked.txt/mine.txt", "mine\n")
		}},
		"a large file in the place of a folder": {path: "docs/a.md", work: func(t *testing.T, dir string) {
			noErr(t, os.RemoveAll(filepath.Join(dir, "docs")))
			writeRepoFile(t, dir, "docs", strings.Repeat("x", maxUndoFile+1))
		}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := gitRepoFixture(t)
			commitFile(t, dir, "docs/a.md", "committed\n")
			c.work(t, dir)
			u := newUndoTask(t, dir, []string{"tracked.txt", "docs/a.md"}, nil)
			if f := u.listed(c.path); f.Undoable {
				t.Fatalf("listed as undoable: %+v", f)
			}
			before := treeOf(t, dir)
			var refusal *Error
			if _, err := u.m.RevertChange(t.Context(), u.id, RevertRequest{Path: c.path, Undo: true}); !errors.As(err, &refusal) || refusal.Code != codeNoUndo {
				t.Fatalf("revert with undo = %v", err)
			}
			if treeOf(t, dir) != before {
				t.Fatal("a refused revert changed the files")
			}
			out, err := u.m.RevertChange(t.Context(), u.id, RevertRequest{Path: c.path})
			noErr(t, err)
			if !out.OK || out.Undo != "" {
				t.Fatalf("revert = %+v", out)
			}
		})
	}
	dir := gitRepoFixture(t)
	if f := newUndoTask(t, dir, []string{"tracked.txt"}, nil).listed("tracked.txt"); !f.Undoable {
		t.Fatalf("a small file has no undo: %+v", f)
	}
}

// Nothing is undone while a turn runs. After it, the undo holds where the turn
// left the file alone, and not where it wrote it again.
func TestUndoWaitsForTheTurn(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	u := newUndoTask(t, dir, []string{"tracked.txt"}, []string{"new.txt"})
	writeRepoFile(t, dir, "new.txt", "new\n")
	kept, lost := u.revert("tracked.txt", ""), u.revert("new.txt", "")
	setSession(u.m, u.id, func(s *webSession) { s.base = StateWorking })
	if _, err := u.m.RevertChange(t.Context(), u.id, RevertRequest{Path: "tracked.txt", Undo: true}); statusOf(err) != http.StatusConflict {
		t.Fatalf("revert in a turn = %v", err)
	}
	u.refused(kept, codeGitBusy)
	writeRepoFile(t, dir, "new.txt", "the agent's\n")
	setSession(u.m, u.id, func(s *webSession) { s.base = StateCompleted })
	u.refused(lost, codeUndoChanged)
	noErr(t, u.undo(kept))
	setSession(u.m, u.id, func(s *webSession) { s.stage = StageSettled })
	if err := u.undo(lost); statusOf(err) != http.StatusConflict {
		t.Fatalf("undo in a settled thread = %v", err)
	}
}

// Two windows: each has the undo of its own revert, and one that both have
// works once.
func TestUndoFromTwoWindows(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	dir := gitRepoFixture(t)
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: addProject(t, ts.m, dir)})
	noErr(t, err)
	setEdits(ts.m, sum.ID, true, "tracked.txt")
	call := func(code int, route, body string) (out struct{ Undo, Code string }) {
		t.Helper()
		w := ts.want(t, code, http.MethodPost, "/api/sessions/"+sum.ID+"/changes/"+route, body, withCookie(ts))
		if w.Body.Len() > 0 {
			noErr(t, json.Unmarshal(w.Body.Bytes(), &out))
		}
		return out
	}
	a := call(http.StatusOK, "revert", `{"path":"tracked.txt","undo":true}`)
	b := call(http.StatusOK, "revert", `{"path":"tracked.txt"}`) // nothing is left to revert
	if a.Undo == "" || b.Undo == "" || a.Undo == b.Undo {
		t.Fatalf("undo of a window = %q, of the other %q", a.Undo, b.Undo)
	}
	call(http.StatusNoContent, "undo", `{"undo":"`+a.Undo+`"}`)
	if out := call(http.StatusGone, "undo", `{"undo":"`+a.Undo+`"}`); out.Code != codeUndoGone {
		t.Fatalf("a second undo = %+v", out)
	}
	if out := call(http.StatusConflict, "undo", `{"undo":"`+b.Undo+`"}`); out.Code != codeUndoChanged {
		t.Fatalf("the other window's undo = %+v", out)
	}
	call(http.StatusGone, "undo", `{"undo":"x"}`)
	other, _ := createSession(t, ts.m, ts.prov)
	w := ts.do(http.MethodPost, "/api/sessions/"+other.ID+"/changes/undo", `{"undo":"`+b.Undo+`"}`, withCookie(ts))
	if w.Code == http.StatusNoContent {
		t.Fatal("another thread undid it")
	}
}

// A Thread keeps so many reverts and so many bytes; the oldest go.
func TestUndosAreBounded(t *testing.T) {
	t.Parallel()
	one := func(id string, size int) *revertUndo {
		return &revertUndo{id: id, files: []undoFile{{before: pathState{data: make([]byte, size)}}}}
	}
	var files threadChangedFiles
	for i := range maxUndos + 3 {
		files.keepUndo(one(strconv.Itoa(i), 1))
	}
	if len(files.undos) != maxUndos || files.undos[0].id != "3" {
		t.Fatalf("%d kept, from %s", len(files.undos), files.undos[0].id)
	}
	files.keepUndo(one("large", maxUndoBytes-1))
	if len(files.undos) != 2 || files.undos[1].id != "large" {
		t.Fatalf("%d kept with a large one", len(files.undos))
	}
}
