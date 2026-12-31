package web

import (
	"errors"
	"io/fs"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// putAll reads each path, lets meanwhile happen, and puts the new texts, ""
// for no file.
func putAll(t *testing.T, dir string, texts [][2]string, meanwhile func()) error {
	t.Helper()
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	var puts []*filePut
	for _, c := range texts {
		p, err := openPut(root, c[0], maxUndoFile)
		noErr(t, err)
		defer p.close()
		if c[1] != "" {
			noErr(t, p.stage(0o640, true, fillWith([]byte(c[1]))))
		}
		puts = append(puts, p)
	}
	if meanwhile != nil {
		meanwhile()
	}
	return putFiles(puts)
}

// Files are put in place all or none, and what came after the look at them
// stays, also on a disk that cannot give two files each other's name.
func TestFilesArePutAllOrNone(t *testing.T) {
	for _, disk := range []string{"a disk with exchange", "a disk without"} {
		t.Run(disk, func(t *testing.T) {
			if disk == "a disk without" {
				old := exchangeIn
				exchangeIn = func(*os.File, string, string) error { return syscall.EINVAL }
				t.Cleanup(func() { exchangeIn = old })
			}
			write := func(name, text string) func(string) {
				return func(dir string) { noErr(t, os.WriteFile(filepath.Join(dir, name), []byte(text), 0o600)) }
			}
			remove := func(name string) func(string) {
				return func(dir string) { noErr(t, os.Remove(filepath.Join(dir, name))) }
			}
			all := [][2]string{{"new/deep.txt", "made\n"}, {"a.txt", "A\n"}, {"b.txt", ""}, {"c.txt", "C\n"}}
			for name, meanwhile := range map[string]func(string){
				"nothing":                 nil,
				"the first is made":       func(dir string) { write("new/deep.txt", "theirs\n")(dir) },
				"a file gets other words": write("a.txt", "x\n"),
				"a file gets a mode":      func(dir string) { noErr(t, os.Chmod(filepath.Join(dir, "a.txt"), 0o755)) },
				"a file goes":             remove("a.txt"),
				"one to remove changes":   write("b.txt", "y\n"),
				"one to remove goes":      remove("b.txt"),
				"the last changes":        write("c.txt", "z\n"),
				"the last becomes a folder": func(dir string) {
					remove("c.txt")(dir)
					noErr(t, os.Mkdir(filepath.Join(dir, "c.txt"), 0o700))
					write("c.txt/in.txt", "in\n")(dir)
				},
			} {
				dir := t.TempDir()
				for _, f := range []string{"a.txt", "b.txt", "c.txt"} {
					write(f, f+"\n")(dir)
				}
				if name == "the first is made" { // its folder is there before the put
					noErr(t, os.Mkdir(filepath.Join(dir, "new"), 0o755))
				}
				var want string
				err := putAll(t, dir, all, func() {
					if meanwhile != nil {
						meanwhile(dir)
						want = treeOf(t, dir)
					}
				})
				got := treeOf(t, dir)
				if meanwhile == nil {
					noErr(t, err)
					if want = "./\na.txt -rw-r----- \"A\\n\"\nc.txt -rw-r----- \"C\\n\"\nnew/\nnew/deep.txt -rw-r----- \"made\\n\"\n"; got != want {
						t.Errorf("%s\nwant\n%s", got, want)
					}
					continue
				}
				var changed *changedError
				if !errors.As(err, &changed) || len(changed.left) > 0 {
					t.Errorf("%s: err = %v", name, err)
				}
				// The new files that waited beside the old ones are gone too, and so are their folders.
				var kept []string
				for _, line := range strings.SplitAfter(want, "\n") {
					if !strings.Contains(line, besidePrefix) && (line != "new/\n" || name == "the first is made") {
						kept = append(kept, line)
					}
				}
				if want = strings.Join(kept, ""); got != want {
					t.Errorf("%s:\n%s\nwant\n%s", name, got, want)
				}
			}
		})
	}
}

// When the way back meets a new text too, both texts are still there, and the
// answer says where.
func TestTheWayBackLosesNoText(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	file := filepath.Join(dir, "a.txt")
	noErr(t, os.WriteFile(file, []byte("first\n"), 0o600))
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	p, err := openPut(root, "a.txt", maxUndoFile)
	noErr(t, err)
	defer p.close()
	noErr(t, p.stage(0o600, true, fillWith([]byte("mine\n"))))
	noErr(t, p.swap())
	noErr(t, os.WriteFile(file, []byte("second\n"), 0o600))
	if p.back() || p.beside == "" {
		t.Fatal("the second text has no place")
	}
	for name, want := range map[string]string{file: "first\n", filepath.Join(dir, p.beside): "second\n"} {
		if data, err := os.ReadFile(name); err != nil || string(data) != want {
			t.Errorf("%s = %q, %v; want %q", name, data, err, want)
		}
	}
	p.beside = ""
}

// A revert and its undo run no hook of the repository, and a text that comes
// while Git gives the committed file stays.
func TestARevertRunsNoHookAndKeepsWhatComesMeanwhile(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	hook := filepath.Join(dir, ".git/hooks/post-checkout")
	writeRepoFile(t, dir, ".git/hooks/post-checkout", "#!/bin/sh\necho hook >> tracked.txt\nexit 1\n")
	noErr(t, os.Chmod(hook, 0o755))
	u := newUndoTask(t, dir, []string{"tracked.txt"}, nil)
	before := treeOf(t, dir)
	undo := u.revert("tracked.txt", "")
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\ntwo\n" {
		t.Fatalf("after the revert %q", data)
	}
	noErr(t, u.undo(undo))
	if after := treeOf(t, dir); after != before {
		t.Fatalf("after the undo\n%s\nbefore\n%s", after, before)
	}
	// Git runs the program of a filter as it gives the file: a text that comes just then.
	gitIn(t, dir, "config", "filter.late.smudge", "cat; echo theirs > tracked.txt")
	writeRepoFile(t, dir, ".git/info/attributes", "tracked.txt filter=late\n")
	var refusal *Error
	if _, err := u.m.RevertChange(t.Context(), u.id, RevertRequest{Path: "tracked.txt", Undo: true}); !errors.As(err, &refusal) || !strings.Contains(refusal.Message, "changed") {
		t.Fatalf("revert = %v", err)
	}
	if after, want := treeOf(t, dir), strings.Replace(before, strconv.Quote("one\nthree\nfour\n"), strconv.Quote("theirs\n"), 1); after != want {
		t.Fatalf("after the refused revert\n%s\nwant\n%s", after, want)
	}
}

// The filters of the repository make the committed file, and one that fails
// changes nothing.
func TestARevertUsesTheFiltersOfTheRepository(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	gitIn(t, dir, "config", "filter.loud.smudge", "tr a-z A-Z")
	writeRepoFile(t, dir, ".git/info/attributes", "tracked.txt filter=loud\n")
	u := newUndoTask(t, dir, []string{"tracked.txt"}, nil)
	noErr(t, u.undo(u.revert("tracked.txt", "")))
	u.revert("tracked.txt", "")
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "ONE\nTWO\n" {
		t.Fatalf("after the revert %q", data)
	}
	writeRepoFile(t, dir, "tracked.txt", "edited\n")
	gitIn(t, dir, "config", "filter.loud.smudge", "false")
	gitIn(t, dir, "config", "filter.loud.required", "true")
	u.stays(RevertRequest{Path: "tracked.txt", Undo: true}, "", "git cat-file failed")
}

// A file in the place of a committed folder is a file of its own: its revert
// removes it, and then the files of the folder come back.
func TestRevertOfAFileInThePlaceOfAFolder(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	commitFile(t, dir, "docs/a.md", "committed\n")
	noErr(t, os.RemoveAll(filepath.Join(dir, "docs")))
	writeRepoFile(t, dir, "docs", "mine\n")
	u := newUndoTask(t, dir, []string{"docs/a.md"}, []string{"docs"})
	before := treeOf(t, dir)
	u.stays(RevertRequest{Path: "docs/a.md", Undo: true}, "", "Revert or move docs first")
	u.stays(RevertRequest{Path: "docs/a.md"}, "", "Revert or move docs first")
	file := u.revert("docs", "")
	folder := u.revert("docs/a.md", "")
	if data, err := os.ReadFile(filepath.Join(dir, "docs/a.md")); err != nil || string(data) != "committed\n" {
		t.Fatalf("docs/a.md = %q, %v", data, err)
	}
	u.refused(file, codeUndoChanged)
	noErr(t, u.undo(folder))
	noErr(t, u.undo(file))
	if after := treeOf(t, dir); after != before {
		t.Fatalf("after both\n%s\nbefore\n%s", after, before)
	}
	// One that the thread did not create is not its own to remove.
	u.edits([]string{"docs/a.md", "docs"}, nil)
	u.stays(RevertRequest{Path: "docs", Undo: true}, "", "this thread did not create it")
}

// The undo of a rename looks at both places first.
func TestUndoOfARenameLooksAtBothPlacesFirst(t *testing.T) {
	dir := gitRepoFixture(t)
	u := newUndoTask(t, dir, []string{"tracked.txt", "new/moved.txt"}, nil)
	t.Setenv("GIT_COMMITTER_DATE", "@"+strconv.FormatInt(time.Now().Add(time.Minute).Unix(), 10))
	writeRepoFile(t, dir, "tracked.txt", "one\ntwo\n")
	noErr(t, os.Mkdir(filepath.Join(dir, "new"), 0o755))
	gitIn(t, dir, "mv", "tracked.txt", "new/moved.txt")
	gitIn(t, dir, "commit", "-q", "-m", "move")
	if f := u.listed("new/moved.txt"); f.OldPath != "tracked.txt" {
		t.Skipf("git found no rename: %+v", f)
	}
	before := treeOf(t, dir)
	undo := u.revert("new/moved.txt", "")
	noErr(t, os.Remove(filepath.Join(dir, "new")))
	writeRepoFile(t, dir, "new", "theirs\n")
	if why := u.refused(undo, codeUndoChanged); !strings.HasPrefix(why, "new changed") {
		t.Errorf("why = %q", why)
	}
	noErr(t, os.Remove(filepath.Join(dir, "new")))
	noErr(t, u.undo(undo))
	if after := treeOf(t, dir); after != before {
		t.Fatalf("after the undo\n%s\nbefore\n%s", after, before)
	}
}

// Two reverts that leave the same text are undone in the reverse order too,
// also those of two threads.
func TestRevertsToTheSameTextAreUndoneInReverseOrder(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	a := newUndoTask(t, dir, []string{"tracked.txt"}, nil)
	first := a.revert("tracked.txt", "")
	writeRepoFile(t, dir, "tracked.txt", "second\n")
	second := a.revert("tracked.txt", "")
	writeRepoFile(t, dir, "tracked.txt", "third\n")
	sum, err := a.m.Create(CreateRequest{Provider: "fake", ProjectID: summaryOf(t, a.m, a.id).ProjectID})
	noErr(t, err)
	b := &undoTask{t: t, m: a.m, id: sum.ID, dir: dir}
	a.edits(nil, nil) // whose file it is now is not the question here
	b.edits([]string{"tracked.txt"}, nil)
	third := b.revert("tracked.txt", "")
	for _, early := range []string{first, second} {
		if why := a.refused(early, codeUndoChanged); why != "Undo the later revert of tracked.txt first." {
			t.Errorf("why = %q", why)
		}
	}
	noErr(t, b.undo(third))
	writeRepoFile(t, dir, "tracked.txt", "one\ntwo\n")
	noErr(t, a.undo(second))
	writeRepoFile(t, dir, "tracked.txt", "one\ntwo\n")
	noErr(t, a.undo(first))
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\nthree\nfour\n" {
		t.Fatalf("after all undos %q", data)
	}
}

// A settled thread cannot undo, so nothing waits for its revert: the file alone
// says whether an earlier one can be undone.
func TestNoUndoWaitsForASettledThread(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	a := newUndoTask(t, dir, []string{"tracked.txt"}, nil)
	first := a.revert("tracked.txt", "")
	sum, err := a.m.Create(CreateRequest{Provider: "fake", ProjectID: summaryOf(t, a.m, a.id).ProjectID})
	noErr(t, err)
	b := &undoTask{t: t, m: a.m, id: sum.ID, dir: dir}
	a.edits(nil, nil)
	b.edits([]string{"tracked.txt"}, nil)
	writeRepoFile(t, dir, "tracked.txt", "second\n")
	second := b.revert("tracked.txt", "")
	a.refused(first, codeUndoChanged)
	setSession(a.m, b.id, func(s *webSession) { s.stage = StageSettled })
	writeRepoFile(t, dir, "tracked.txt", "third\n")
	if why := a.refused(first, codeUndoChanged); why != "tracked.txt changed after the revert. Undo would lose that change." {
		t.Errorf("why = %q", why)
	}
	writeRepoFile(t, dir, "tracked.txt", "one\ntwo\n")
	noErr(t, a.undo(first))
	setSession(a.m, b.id, func(s *webSession) { s.stage = StageActive })
	b.refused(second, codeUndoChanged)
}

// The file of another thread in the place of a folder stays.
func TestARevertKeepsTheFileOfAnotherThreadInTheWay(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	commitFile(t, dir, "docs/a.md", "committed\n")
	noErr(t, os.RemoveAll(filepath.Join(dir, "docs")))
	a := newUndoTask(t, dir, []string{"docs/a.md"}, nil)
	sum, err := a.m.Create(CreateRequest{Provider: "fake", ProjectID: summaryOf(t, a.m, a.id).ProjectID})
	noErr(t, err)
	writeRepoFile(t, dir, "docs", "the other thread's\n")
	(&undoTask{t: t, m: a.m, id: sum.ID, dir: dir}).edits(nil, []string{"docs"})
	a.stays(RevertRequest{Path: "docs/a.md", Undo: true}, "", "Revert or move docs first")
}

// A link that is newer than the edit can lead to another file than the edit
// changed: that file is no longer the thread's to revert.
func TestARevertFollowsOnlyLinksThatWereThere(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	commitFile(t, dir, "owner/kept.txt", "committed\n")
	writeRepoFile(t, dir, "owner/mine.txt", "the owner's\n")
	writeRepoFile(t, dir, "owner/kept.txt", "the owner's\n")
	writeRepoFile(t, dir, "old/mine.txt", "the thread's\n")
	u := newUndoTask(t, dir, []string{"old/kept.txt"}, []string{"old/mine.txt"})
	time.Sleep(20 * time.Millisecond) // the clock of a file system has steps
	noErr(t, os.Rename(filepath.Join(dir, "old"), filepath.Join(dir, "older")))
	if err := os.Symlink("owner", filepath.Join(dir, "old")); err != nil {
		t.Skip("no links here:", err)
	}
	for _, path := range []string{"owner/mine.txt", "owner/kept.txt"} {
		if f := u.listed(path); !f.NoRevert || f.Undoable {
			t.Errorf("listed as revertable: %+v", f)
		}
		u.stays(RevertRequest{Path: path, Undo: true}, "", "newer than the thread's edit")
	}
	// Edits after the link was made went where it leads.
	u.edits([]string{"old/kept.txt"}, []string{"old/mine.txt"})
	u.revert("owner/mine.txt", "")
	u.revert("owner/kept.txt", "")
}

// What the commands of another thread changed counts as its work: as its
// conversation tracks it now, and as it was last read when that is closed.
func TestAWholeFileRevertKeepsWhatAnotherThreadsCommandsChanged(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true, SessionDiff: true, SessionDiffNeedsTracking: true})
	m := startManager(t, openTestStore(t), prov)
	project := addProject(t, m, dir)
	sum, err := m.Create(CreateRequest{Provider: "native", ProjectID: project})
	noErr(t, err)
	a := &undoTask{t: t, m: m, id: sum.ID, dir: dir}
	a.edits([]string{"tracked.txt"}, nil)
	other, err := m.Create(CreateRequest{Provider: "native", ProjectID: project})
	noErr(t, err)
	whole := RevertRequest{Path: "tracked.txt", Undo: true}
	prov.Last().SetDiff([]agentapi.FileDiff{{Path: "tracked.txt", Status: "modified"}}, nil)
	a.stays(whole, codeSharedFolder, "also edited")
	prov.Last().SetDiff(nil, errors.New("not now"))
	setSession(m, other.ID, func(s *webSession) { s.files.nativePaths = nil })
	a.stays(whole, codeSharedFolder, "could not read")
	setSession(m, other.ID, func(s *webSession) { s.conv, s.files.nativePaths = nil, []string{"tracked.txt"} })
	a.stays(whole, codeSharedFolder, "also edited")
	setSession(m, other.ID, func(s *webSession) { s.files.nativePaths = []string{"unchanged.txt"} })
	a.revert("tracked.txt", "")
}

// A text of the same length and time is another text.
func TestTheDigestSeesATextOfTheSameLengthAndTime(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	u := newUndoTask(t, dir, []string{"tracked.txt"}, nil)
	file := filepath.Join(dir, "tracked.txt")
	for _, size := range []int{10, maxUndoFile + 1} {
		noErr(t, os.WriteFile(file, []byte(strings.Repeat("a", size)), 0o644))
		info, err := os.Stat(file)
		noErr(t, err)
		seen := u.listed("tracked.txt").Digest
		time.Sleep(20 * time.Millisecond)
		noErr(t, os.WriteFile(file, []byte(strings.Repeat("b", size)), 0o644))
		noErr(t, os.Chtimes(file, info.ModTime(), info.ModTime()))
		if now := u.listed("tracked.txt").Digest; now == seen {
			t.Errorf("%d bytes: the digest stays %q", size, now)
		}
		u.stays(RevertRequest{Path: "tracked.txt", Digest: seen}, "", "changed since this diff was read")
	}
}

// One hunk goes back without a change to another line or to the mode: Git
// shows the lines without the CR that it does not store.
func TestRevertOfOneHunkKeepsEveryOtherByte(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct{ attributes, committed, now, hunk, want string }{
		"other line ends than Git stores": {attributes: "* text eol=lf\n", committed: "a\nb\nc\nd\ne\n",
			now: "a\r\nB\r\nc\r\nd\ne\r\n", hunk: "@@ -1,5 +1,5 @@\n a\n-b\n+B\n c\n d\n e\n", want: "a\r\nb\r\nc\r\nd\ne\r\n"},
		"a CR that the diff shows": {committed: "a\nb\n", now: "a\nb\r\n", hunk: "@@ -1,2 +1,2 @@\n a\n-b\n+b\r\n", want: "a\nb\n"},
		"no line end at the end": {committed: "a\nb", now: "a\nc\n",
			hunk: "@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n", want: "a\nb"},
		"a line end that went": {committed: "a\nb\n", now: "a\nb",
			hunk: "@@ -1,2 +1,2 @@\n a\n-b\n+b\n\\ No newline at end of file\n", want: "a\nb\n"},
		"lines that went": {attributes: "* text eol=lf\n", committed: "a\nb\nc\n", now: "a\r\nc\r\n", hunk: "@@ -1,3 +1,2 @@\n a\n-b\n c\n", want: "a\r\nb\r\nc\r\n"},
		"the first lines": {attributes: "* text eol=lf\n", committed: "a\nb\n", now: "b\r\n", hunk: "@@ -1,2 +1 @@\n-a\n b\n", want: "a\r\nb\r\n"},
		"every line":      {committed: "a\nb\n", now: "", hunk: "@@ -1,2 +0,0 @@\n-a\n-b\n", want: "a\nb\n"},
		"at another line": {committed: "1\n2\nx\ny\n", now: "0\n1\n2\nX\ny\n", hunk: "@@ -2,3 +2,3 @@\n 2\n-x\n+X\n y\n", want: "0\n1\n2\nx\ny\n"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := gitRepoFixture(t)
			commitFile(t, dir, "file.txt", c.committed)
			writeRepoFile(t, dir, ".git/info/attributes", c.attributes)
			writeRepoFile(t, dir, "file.txt", c.now)
			noErr(t, os.Chmod(filepath.Join(dir, "file.txt"), 0o600))
			u := newUndoTask(t, dir, []string{"file.txt"}, nil)
			before := treeOf(t, dir)
			undo := u.revert("file.txt", c.hunk)
			data, err := os.ReadFile(filepath.Join(dir, "file.txt"))
			noErr(t, err)
			info, err := os.Stat(filepath.Join(dir, "file.txt"))
			if noErr(t, err); string(data) != c.want || info.Mode() != 0o600 {
				t.Errorf("after the revert %q %v, want %q", data, info.Mode(), c.want)
			}
			noErr(t, u.undo(undo))
			if after := treeOf(t, dir); after != before {
				t.Errorf("after the undo\n%s\nbefore\n%s", after, before)
			}
		})
	}
	for name, c := range map[string][2]string{
		"lines that are there twice": {"0\na\nX\nb\na\nX\nb\n", "@@ -1,3 +1,3 @@\n a\n-x\n+X\n b\n"},
		"other lines":                {"a\nY\nb\n", "@@ -1,3 +1,3 @@\n a\n-x\n+X\n b\n"},
		"a file with lines again":    {"a\n", "@@ -1,2 +0,0 @@\n-a\n-b\n"},
	} {
		if out, err := revertHunk([]byte(c[0]), c[1]); statusOf(err) != 409 {
			t.Errorf("%s: %q, %v", name, out, err)
		}
	}
}

// Without all hunks of its diff, the last one first, a file is the old one again.
func TestRevertOfAllHunksGivesTheOldFile(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	random := rand.New(rand.NewPCG(7, 7)) // #nosec G404 -- the same files each time
	words := []string{"a", "a", "b", "", "}", "\t", "  ", "end", "é", "x\r"}
	lines := func(n int) []string {
		out := make([]string, n)
		for i := range out {
			out[i] = words[random.IntN(len(words))]
		}
		return out
	}
	file := func(lines []string) string {
		end := "\n"
		if len(lines) == 0 || random.IntN(4) == 0 {
			end = ""
		}
		return strings.Join(lines, "\n") + end
	}
	hunks := 0
	for range 60 {
		was := lines(1 + random.IntN(40))
		is := slices.Clone(was)
		for range 1 + random.IntN(4) {
			at := random.IntN(len(is) + 1)
			is = slices.Replace(is, at, min(len(is), at+random.IntN(3)), lines(random.IntN(3))...)
		}
		old, now := file(was), file(is)
		writeRepoFile(t, dir, "random.txt", old)
		gitIn(t, dir, "add", "random.txt")
		writeRepoFile(t, dir, "random.txt", now)
		gitIn(t, dir, "diff", "--output=.git/random.diff", "--", "random.txt")
		diff, err := os.ReadFile(filepath.Join(dir, ".git/random.diff"))
		noErr(t, err)
		parts := strings.Split(strings.TrimSuffix(string(diff), "\n"), "\n@@")
		text := []byte(now)
		for _, part := range slices.Backward(parts[1:]) {
			hunk := "@@" + part + "\n"
			if text, err = revertHunk(text, hunk); err != nil {
				t.Fatalf("%v\nold %q\nnow %q\nhunk %q", err, old, now, hunk)
			}
			hunks++
		}
		if len(parts) > 1 && string(text) != old {
			t.Fatalf("got %q\nold %q\nnow %q", text, old, now)
		}
	}
	if hunks < 60 {
		t.Fatalf("only %d hunks", hunks)
	}
}

// A file that is private stays so when the committed text comes back.
func TestARevertKeepsThePermissions(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		mode, want fs.FileMode
		runs       bool
	}{
		"private":                 {mode: 0o600, want: 0o600},
		"made to run":             {mode: 0o750, want: 0o640},
		"committed to run":        {mode: 0o640, want: 0o750, runs: true},
		"private, it runs in Git": {mode: 0o600, want: 0o700, runs: true},
	} {
		dir := gitRepoFixture(t)
		file := filepath.Join(dir, "tracked.txt")
		if c.runs {
			gitIn(t, dir, "update-index", "--chmod=+x", "tracked.txt")
			gitIn(t, dir, "commit", "-q", "-m", "run it")
		}
		noErr(t, os.Chmod(file, c.mode))
		newUndoTask(t, dir, []string{"tracked.txt"}, nil).revert("tracked.txt", "")
		if info, err := os.Stat(file); err != nil || info.Mode() != c.want {
			t.Errorf("%s: %v, %v, want %v", name, info.Mode(), err, c.want)
		}
	}
}
