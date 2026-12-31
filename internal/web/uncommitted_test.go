package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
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
