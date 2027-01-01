package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// uncommittedAnswer is the names in an answer of the service, as "status path"
// and "status old > path", sorted: a refusal has them in uncommitted.
func uncommittedAnswer(t *testing.T, ts *testServer, code int, method, path, body string) (total int, names []string) {
	t.Helper()
	raw := ts.want(t, code, method, path, body, withCookie(ts)).Body.Bytes()
	var list feature.Uncommitted
	if code == http.StatusOK {
		noErr(t, json.Unmarshal(raw, &list))
	} else {
		var refusal struct{ Uncommitted *feature.Uncommitted }
		noErr(t, json.Unmarshal(raw, &refusal))
		if refusal.Uncommitted == nil {
			t.Fatalf("no files are named: %s", raw)
		}
		list = *refusal.Uncommitted
	}
	if list.Files == nil {
		t.Fatalf("files is no list: %s", raw)
	}
	for _, f := range list.Files {
		if f.OldPath != "" {
			f.Path = f.OldPath + " > " + f.Path
		}
		names = append(names, f.Status+" "+f.Path)
	}
	slices.Sort(names)
	return list.Total, names
}

// In its own worktree every file that is in no commit is the Thread's: the
// refusals of Settle, Archive and the removal of the folder name them, and so
// does the read that Ship and a question without a refusal use.
func TestUncommittedFilesOfAWorktreeAreNamed(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, worktreeRepo(t), "")
	dir, thread := sum.Worktree.Path, "/api/sessions/"+sum.ID
	if n, names := uncommittedAnswer(t, ts, http.StatusOK, http.MethodGet, thread+"/uncommitted", ""); n != 0 || names != nil {
		t.Fatalf("a clean worktree has %d %q", n, names)
	}
	writeRepoFile(t, dir, "README.md", "# other\n")
	writeRepoFile(t, dir, "new dir/ü.txt", "new\n")
	gitIn(t, dir, "mv", "docs/guide.md", "docs/manual.md")
	gitIn(t, dir, "rm", "-q", "shot.png")
	want := []string{"deleted shot.png", "modified README.md", "renamed docs/guide.md > docs/manual.md", "untracked new dir/ü.txt"}
	check := func(what string, code int, method, path, body string, want []string) {
		t.Helper()
		if n, names := uncommittedAnswer(t, ts, code, method, path, body); n != len(want) || !slices.Equal(names, want) {
			t.Errorf("%s: %d %q, want %q", what, n, names, want)
		}
	}
	check("the read", http.StatusOK, http.MethodGet, thread+"/uncommitted", "", want)
	check("settle", http.StatusConflict, http.MethodPost, thread+"/settle", "", want)
	check("archive", http.StatusConflict, http.MethodPost, thread+"/archive", "", want)
	check("the dry run", http.StatusConflict, http.MethodGet, thread+"/archive", "", want)
	// A removal also loses what Git leaves out.
	writeRepoFile(t, dir, ".gitignore", ".env\nnode_modules/\n")
	writeRepoFile(t, dir, ".env", "KEY=1\n")
	writeRepoFile(t, dir, "node_modules/a.js", "a\n")
	want = append([]string{"deleted shot.png", "ignored .env"}, append(want[1:], "untracked .gitignore")...)
	slices.Sort(want)
	check("the removal", http.StatusConflict, http.MethodPost, "/api/worktrees/remove", `{"path":"`+dir+`"}`, want)
}

// In a folder that Threads share only the Thread's own files are named.
func TestUncommittedFilesInASharedFolderAreTheThreadsOwn(t *testing.T) {
	t.Parallel()
	repo := sharedFolderWithOthersWork(t)
	g := newGitTask(t, repo)
	thread := "/api/sessions/" + g.id
	if n, names := uncommittedAnswer(t, g.ts, http.StatusOK, http.MethodGet, thread+"/uncommitted", ""); n != 0 || names != nil {
		t.Fatalf("others' work is named: %d %q", n, names)
	}
	g.prov.Last().EmitItem(toolEdit("e1", "edit", filepath.Join(repo, "tracked.txt"), agentapi.ToolCompleted, time.Now()))
	writeRepoFile(t, repo, "notes.txt", "new\n")
	g.prov.Last().EmitItem(toolEdit("e2", "create", "notes.txt", agentapi.ToolCompleted, time.Now()))
	want := []string{"modified tracked.txt", "untracked notes.txt"}
	for method, path := range map[string]string{http.MethodGet: "/uncommitted", http.MethodPost: "/settle"} {
		code := http.StatusOK
		if method == http.MethodPost {
			code = http.StatusConflict
		}
		if n, names := uncommittedAnswer(t, g.ts, code, method, thread+path, ""); n != 2 || !slices.Equal(names, want) {
			t.Errorf("%s: %d %q", path, n, names)
		}
	}
}

// An answer names 200 files and says how many there are.
func TestUncommittedFilesAreBounded(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, worktreeRepo(t), "")
	for i := range maxUncommittedFiles + 30 {
		writeRepoFile(t, sum.Worktree.Path, fmt.Sprintf("many/%03d.txt", i), "x\n")
	}
	if n, names := uncommittedAnswer(t, ts, http.StatusOK, http.MethodGet, "/api/sessions/"+sum.ID+"/uncommitted", ""); n != maxUncommittedFiles+30 || len(names) != maxUncommittedFiles {
		t.Fatalf("%d files, %d names", n, len(names))
	}
	if n, names := uncommittedAnswer(t, ts, http.StatusConflict, http.MethodPost, "/api/worktrees/remove", `{"path":"`+sum.Worktree.Path+`"}`); n != maxUncommittedFiles+30 || len(names) != maxUncommittedFiles {
		t.Fatalf("removal: %d files, %d names", n, len(names))
	}
}

// A list that is longer than what UAM reads at once is counted to its end.
func TestAVeryLongListOfUncommittedFilesIsCounted(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, worktreeRepo(t), "")
	const files = 20_000
	var index strings.Builder
	for i := range files {
		fmt.Fprintf(&index, "100644 e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 0\t%s/%05d.txt\n", strings.Repeat("long", 55), i)
	}
	cmd := exec.Command("git", "-C", sum.Worktree.Path, "update-index", "--index-info")
	cmd.Stdin = strings.NewReader(index.String())
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	if index.Len() <= maxStatusBytes {
		t.Fatalf("the list is too short to test: %d bytes", index.Len())
	}
	thread := "/api/sessions/" + sum.ID
	if n, _ := uncommittedAnswer(t, ts, http.StatusOK, http.MethodGet, thread+"/uncommitted", ""); n != files {
		t.Errorf("the read counts %d", n)
	}
	if refused := unsavedRefusal(t, ts.m, sum.ID); refused == nil || refused.Pending.Uncommitted != files {
		t.Errorf("settle = %+v", refused)
	}
	if n, _ := uncommittedAnswer(t, ts, http.StatusConflict, http.MethodPost, "/api/worktrees/remove", `{"path":"`+sum.Worktree.Path+`"}`); n != files {
		t.Errorf("the removal counts %d", n)
	}
}

// What cannot be read is not taken for nothing: Settle, Archive and the removal
// of the folder ask first.
func TestUnreadableUncommittedFilesAreAskedAbout(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, worktreeRepo(t), "")
	dir := sum.Worktree.Path
	index := gitOutput(t, dir, "rev-parse", "--path-format=absolute", "--git-path", "index")
	noErr(t, os.WriteFile(index, []byte("no index"), 0o600))
	refused := unsavedRefusal(t, ts.m, sum.ID)
	if refused == nil || refused.Uncommitted == nil || !refused.Uncommitted.Incomplete || refused.Message != "UAM could not read what is not committed here." {
		t.Errorf("settle = %+v", refused)
	}
	var failed *Error
	if err := ts.m.RemoveWorktree(t.Context(), dir, false); !errors.As(err, &failed) || failed.Code != codeWorktreeUnsaved || !failed.Uncommitted.Incomplete {
		t.Errorf("the removal = %v", err)
	}
	if failed == nil || failed.Message != "UAM could not read what is not committed in this worktree. All of its files would be lost." {
		t.Errorf("the removal says %v", failed)
	}
	list, err := ts.m.ListWorktrees(t.Context())
	if err != nil || len(list.Worktrees) != 1 || !list.Worktrees[0].Incomplete {
		t.Errorf("the list = %+v, %v", list.Worktrees, err)
	}
	if worktreeGone(dir) {
		t.Fatal("the worktree is gone")
	}
	// The owner's word after that question still removes it.
	if err := ts.m.RemoveWorktree(t.Context(), dir, true); err != nil || !worktreeGone(dir) {
		t.Fatalf("the forced removal = %v", err)
	}
}

// After a restart UAM reads the record of the Thread again to know its files.
// When it cannot, or when the record is cut, it asks first.
func TestUncommittedFilesAfterARestart(t *testing.T) {
	t.Parallel()
	repo := sharedFolderWithOthersWork(t)
	g := newGitTask(t, repo)
	edit := toolEdit("e1", "edit", filepath.Join(repo, "tracked.txt"), agentapi.ToolCompleted, time.Now())
	for _, c := range []struct {
		name       string
		history    agentapi.History
		err        error
		files      int
		incomplete bool
	}{
		{"it edited nothing", agentapi.History{}, nil, 0, false},
		{"it edited a file", agentapi.History{Items: []agentapi.Item{edit}}, nil, 1, false},
		{"no record", agentapi.History{}, errors.New("no record"), 0, true},
		{"a cut record", agentapi.History{Truncated: true}, nil, 0, true},
		{"a cut record with a file", agentapi.History{Items: []agentapi.Item{edit}, Truncated: true}, nil, 1, true},
	} {
		g.prov.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) { return c.history, c.err })
		setSession(g.m, g.id, func(s *webSession) { s.files.edits, s.files.editsKnown, s.files.editsCut = nil, false, false })
		refused := unsavedRefusal(t, g.m, g.id)
		switch {
		case c.files == 0 && !c.incomplete:
			if refused != nil {
				t.Errorf("%s: %+v", c.name, refused)
			}
		case refused == nil || refused.Pending.Uncommitted != c.files || refused.Uncommitted.Incomplete != c.incomplete:
			t.Errorf("%s: %+v", c.name, refused)
		}
	}
	gitIn(t, repo, "commit", "-q", "-am", "all")
	gitIn(t, repo, "clean", "-q", "-fd")
	setSession(g.m, g.id, func(s *webSession) { s.files.edits, s.files.editsKnown, s.files.editsCut = nil, false, false })
	if refused := unsavedRefusal(t, g.m, g.id); refused != nil {
		t.Errorf("a folder without changes: %+v", refused)
	}
}

// The folder of the Project can have another name in the worktree of the Thread.
func TestUncommittedFilesOfAWorktreeWhoseFolderMoved(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, filepath.Join(worktreeRepo(t), "docs"), "")
	dir := sum.Worktree.Path
	if sum.Workdir != filepath.Join(dir, "docs") {
		t.Fatalf("the thread works in %s", sum.Workdir)
	}
	noErr(t, os.Rename(filepath.Join(dir, "docs"), filepath.Join(dir, "manual")))
	want := []string{"deleted docs/guide.md", "untracked manual/guide.md"}
	thread := "/api/sessions/" + sum.ID
	if n, names := uncommittedAnswer(t, ts, http.StatusOK, http.MethodGet, thread+"/uncommitted", ""); n != 2 || !slices.Equal(names, want) {
		t.Errorf("the read: %d %q", n, names)
	}
	if n, names := uncommittedAnswer(t, ts, http.StatusConflict, http.MethodPost, thread+"/archive", ""); !slices.Equal(names, want) {
		t.Errorf("archive: %d %q", n, names)
	}
}

// A folder that is in no repository has nothing to commit.
func TestNoUncommittedFilesOutsideARepository(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, conv := createSession(t, ts.m, ts.prov)
	conv.EmitItem(toolEdit("e1", "edit", "a.txt", agentapi.ToolCompleted, time.Now()))
	if n, names := uncommittedAnswer(t, ts, http.StatusOK, http.MethodGet, "/api/sessions/"+sum.ID+"/uncommitted", ""); n != 0 || names != nil {
		t.Fatalf("%d %q", n, names)
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/missing/uncommitted", "", withCookie(ts))
}
