package web

import (
	"context"
	"errors"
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

// revertFile puts the file of HEAD at path, as the revert of a whole file does.
func revertFile(ctx context.Context, repo *gitRepo, path string) error {
	root, err := os.OpenRoot(repo.top)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	put, err := openPut(root, path, maxUndoFile)
	if err != nil {
		return revertFailed(path, err)
	}
	defer put.close()
	file, err := repo.committed(ctx, "HEAD", path)
	if err == nil {
		err = repo.stageCommitted(ctx, put, file)
	}
	if err == nil {
		err = putFiles([]*filePut{put})
	}
	return err
}

// A staged removal makes a new file at the same path untracked. If it is
// ignored, neither restore may overwrite it with the copy in HEAD.
func TestRestoreKeepsIgnoredFiles(t *testing.T) {
	t.Parallel()
	dir := worktreeRepo(t)
	f := newApprovalFixture(t, dir)
	bare := filepath.Join(t.TempDir(), "origin.git")
	gitIn(t, dir, "clone", "-q", "--bare", dir, bare)
	gitIn(t, dir, "remote", "add", "origin", bare)
	const name = "README.md"
	gitIn(t, dir, "rm", "-q", name)
	writeRepoFile(t, dir, ".git/info/exclude", name+"\n")
	writeRepoFile(t, dir, name, "private work\n")
	a := &ownerApproval{dir: dir, approvalArgs: approvalArgs{Action: "discard_changes"}}
	if _, err := f.m.previewGit(t.Context(), f.s, a); err == nil || !strings.Contains(err.Error(), name) {
		t.Errorf("discard = %v", err)
	}
	repo, _, err := openRepo(t.Context(), dir)
	noErr(t, err)
	if err := revertFile(t.Context(), repo, name); err == nil || !strings.Contains(err.Error(), name) {
		t.Errorf("revert = %v", err)
	}
	data, err := os.ReadFile(filepath.Join(dir, name))
	noErr(t, err)
	if string(data) != "private work\n" {
		t.Fatal("replaced the ignored file")
	}
	// After the owner moves the file away the ignore rule alone is safe.
	noErr(t, os.Rename(filepath.Join(dir, name), filepath.Join(dir, "saved.md")))
	_, err = f.m.previewGit(t.Context(), f.s, a)
	noErr(t, err)
	noErr(t, revertFile(t.Context(), repo, name))
}

// Git also deletes what is where a folder of the file was, and a folder where
// the file was. A discard stops only for an ignored file in there; a revert takes
// none of them away.
func TestRestoreLooksAtWhatIsInTheWay(t *testing.T) {
	t.Parallel()
	link := func(t *testing.T, dir string) {
		if err := os.Symlink(t.TempDir(), filepath.Join(dir, "docs")); err != nil {
			t.Skip("no links here:", err)
		}
	}
	file := func(name string) func(*testing.T, string) {
		return func(t *testing.T, dir string) { writeRepoFile(t, dir, name, "private work\n") }
	}
	for name, c := range map[string]struct {
		path    string // committed, then gone
		instead func(t *testing.T, dir string)
		ignored string
		want    string // the ignored file that stops a discard
		revert  string // what stops a revert
	}{
		"a file for the folder":            {path: "docs/a.md", instead: file("docs"), revert: "docs is in the place of a folder"},
		"a link for the folder":            {path: "docs/a.md", instead: link, revert: "docs is in the place of a folder"},
		"a folder for the file":            {path: "a.md", instead: file("a.md/new.txt"), revert: "a.md is a folder with files in it"},
		"an ignored file for the folder":   {path: "docs/a.md", instead: file("docs"), ignored: "docs", want: "docs", revert: "docs is in the place of a folder"},
		"an ignored link for the folder":   {path: "docs/a.md", instead: link, ignored: "docs", want: "docs", revert: "docs is in the place of a folder"},
		"a folder with an ignored file":    {path: "a.md", instead: file("a.md/keys.env"), ignored: "*.env", want: "a.md/keys.env", revert: "a.md is a folder with files in it"},
		"an ignored folder for the file":   {path: "a.md", instead: file("a.md/keys"), ignored: "a.md/", want: "a.md/keys", revert: "a.md is a folder with files in it"},
		"an ignored file beside the other": {path: "docs/a.md", instead: file("docs/b.env"), ignored: "*.env"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			dir := worktreeRepo(t)
			commitFile(t, dir, c.path, "committed\n")
			f := newApprovalFixture(t, dir)
			noErr(t, os.RemoveAll(filepath.Join(dir, strings.Split(c.path, "/")[0])))
			c.instead(t, dir)
			writeRepoFile(t, dir, ".git/info/exclude", c.ignored+"\n")
			repo, _, err := openRepo(t.Context(), dir)
			noErr(t, err)
			before := treeOf(t, dir)
			_, discard := f.m.previewGit(t.Context(), f.s, &ownerApproval{dir: dir, approvalArgs: approvalArgs{Action: "discard_changes"}})
			if c.want != "" && discard == nil {
				t.Error("discard would delete the ignored file")
			}
			revert := revertFile(t.Context(), repo, c.path)
			if c.revert == "" {
				noErr(t, revert)
				if data, err := os.ReadFile(filepath.Join(dir, c.path)); err != nil || string(data) != "committed\n" {
					t.Fatalf("restored %q, %v", data, err)
				}
				return
			}
			if revert == nil || !strings.Contains(revert.Error(), c.revert) {
				t.Errorf("revert = %v", revert)
			}
			if after := treeOf(t, dir); after != before {
				t.Fatalf("after the refused revert\n%s\nbefore\n%s", after, before)
			}
		})
	}
}

// revertChange reverts a hunk or a file as a page without Undo asks for it.
func revertChange(t *testing.T, m *Manager, id, path, hunk, digest, oldPath string) error {
	t.Helper()
	_, err := m.RevertChange(t.Context(), id, RevertRequest{Path: path, Hunk: hunk, Digest: digest, OldPath: oldPath})
	return err
}

func TestRevertChange(t *testing.T) {
	t.Parallel()
	const hunk = "@@ -1,2 +1,3 @@\n one\n-two\n+three\n+four\n"
	for _, tc := range []struct {
		name, path, hunk string
		archived         bool
		status           int
		file, want       string // want "" means the file is gone
	}{
		{name: "one hunk", path: "tracked.txt", hunk: hunk, file: "tracked.txt", want: "one\ntwo\n"},
		{name: "stale hunk", path: "tracked.txt", hunk: "@@ -1,2 +1,3 @@\n one\n-two\n+THREE\n+four\n", status: http.StatusConflict, file: "tracked.txt", want: "one\nthree\nfour\n"},
		{name: "hunk naming another file", path: "tracked.txt", hunk: hunk + "diff --git a/unchanged.txt b/unchanged.txt\n", status: http.StatusBadRequest, file: "tracked.txt", want: "one\nthree\nfour\n"},
		{name: "hunk smuggling another file's patch", path: "tracked.txt", hunk: hunk + "--- a/unchanged.txt\n+++ b/unchanged.txt\n@@ -1 +1 @@\n-same\n+evil\n", status: http.StatusBadRequest, file: "unchanged.txt", want: "same\n"},
		{name: "whole tracked file", path: "tracked.txt", file: "tracked.txt", want: "one\ntwo\n"},
		{name: "whole new file", path: "sub/new file.txt", file: "sub/new file.txt"},
		{name: "file the thread did not edit", path: "unchanged.txt", status: http.StatusBadRequest, file: "unchanged.txt", want: "same\n"},
		{name: "archived thread", path: "tracked.txt", archived: true, status: http.StatusConflict, file: "tracked.txt", want: "one\nthree\nfour\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := gitRepoFixture(t)
			prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true, SessionDiff: true, SessionDiffNeedsTracking: true})
			m := startManager(t, openTestStore(t), prov)
			sum, err := m.Create(CreateRequest{Provider: "native", ProjectID: addProject(t, m, dir)})
			if err != nil {
				t.Fatal(err)
			}
			conv := prov.Last()
			conv.EmitItem(toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
			conv.EmitItem(toolEdit("e2", "create", filepath.Join(dir, "sub/new file.txt"), agentapi.ToolCompleted, time.Now()))
			if tc.archived {
				m.mu.Lock()
				m.sessions[sum.ID].stage = StageArchived
				m.mu.Unlock()
			}
			err = revertChange(t, m, sum.ID, tc.path, tc.hunk, "", "")
			if got := statusOf(err); tc.status == 0 && err != nil || tc.status != 0 && got != tc.status {
				t.Fatalf("revert = %v (status %d), want status %d", err, got, tc.status)
			}
			data, err := os.ReadFile(filepath.Join(dir, tc.file))
			switch {
			case tc.want == "" && !errors.Is(err, fs.ErrNotExist):
				t.Fatalf("%s still exists: %q, %v", tc.file, data, err)
			case tc.want != "" && string(data) != tc.want:
				t.Fatalf("%s = %q, %v; want %q", tc.file, data, err, tc.want)
			}
		})
	}
}

// A revert never removes content the Thread did not write: a file no commit
// holds is only reverted when a call of the Thread created it, and a whole
// file only while it is as the listing showed it.
func TestRevertKeepsWhatTheThreadDidNotWrite(t *testing.T) {
	for _, tc := range []struct {
		name, path, hunk, digest string
		noCommit, commit         bool
		status                   int
		want                     string // "" means the file is gone
	}{
		{name: "whole file the owner had, edited by the thread", path: "notes.txt", status: http.StatusConflict, want: "mine\nand the thread's\n"},
		{name: "its only hunk", path: "notes.txt", hunk: "@@ -0,0 +1,2 @@\n+mine\n+and the thread's\n", status: http.StatusConflict, want: "mine\nand the thread's\n"},
		{name: "whole file a patch added", path: "added.txt"},
		{name: "its only hunk", path: "added.txt", hunk: "@@ -0,0 +1 @@\n+new\n", want: ""},
		{name: "whole file changed since the diff was read", path: "tracked.txt", digest: "stale", status: http.StatusConflict, want: "one\nthree\nfour\n"},
		{name: "whole file as the listing showed it", path: "tracked.txt", digest: "listed", want: "one\ntwo\n"},
		// Once committed, git holds the content, so the revert is the Thread's to make.
		{name: "whole file the owner had, committed since", path: "notes.txt", commit: true},
		{name: "whole file a patch added, committed since", path: "added.txt", commit: true},
		{name: "no commit: a file the owner had", path: "notes.txt", noCommit: true, status: http.StatusConflict, want: "mine\nand the thread's\n"},
		{name: "no commit: a file the thread created", path: "added.txt", noCommit: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := gitRepoFixture(t)
			if tc.noCommit {
				dir = t.TempDir()
				gitIn(t, dir, "init", "-q")
			}
			for name, text := range map[string]string{"notes.txt": "mine\nand the thread's\n", "added.txt": "new\n"} {
				if err := os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true, SessionDiff: true, SessionDiffNeedsTracking: true})
			m := startManager(t, openTestStore(t), prov)
			sum, err := m.Create(CreateRequest{Provider: "native", ProjectID: addProject(t, m, dir)})
			if err != nil {
				t.Fatal(err)
			}
			conv := prov.Last()
			conv.EmitItem(toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
			conv.EmitItem(toolEdit("e2", "edit", "notes.txt", agentapi.ToolCompleted, time.Now()))
			conv.EmitItem(agentapi.Item{ID: "e3", Kind: agentapi.ItemTool, Time: time.Now(), Tool: &agentapi.ToolCall{Name: "apply_patch", Status: agentapi.ToolCompleted,
				Input: `"*** Begin Patch\n*** Add File: added.txt\n+new\n*** End Patch\n"`}})
			if tc.commit {
				// Dated after the Thread started: commits are told apart by the second.
				t.Setenv("GIT_COMMITTER_DATE", "@"+strconv.FormatInt(time.Now().Add(time.Minute).Unix(), 10))
				gitIn(t, dir, "add", "--", "notes.txt", "added.txt")
				gitIn(t, dir, "commit", "-q", "-m", "the thread's commit")
			}
			digest := tc.digest
			if digest == "listed" {
				list, err := m.Changes(t.Context(), sum.ID, ScopeTask)
				if err != nil {
					t.Fatal(err)
				}
				for _, f := range list.Files {
					if f.Path == tc.path {
						digest = f.Digest
					}
				}
			}
			err = revertChange(t, m, sum.ID, tc.path, tc.hunk, digest, "")
			if got := statusOf(err); tc.status == 0 && err != nil || tc.status != 0 && got != tc.status {
				t.Fatalf("revert = %v (status %d), want status %d", err, got, tc.status)
			}
			data, err := os.ReadFile(filepath.Join(dir, tc.path))
			switch {
			case tc.want == "" && tc.hunk == "" && !errors.Is(err, fs.ErrNotExist):
				t.Fatalf("%s still exists: %q, %v", tc.path, data, err)
			case (tc.want != "" || tc.hunk != "") && string(data) != tc.want:
				t.Fatalf("%s = %q, %v; want %q", tc.path, data, err, tc.want)
			}
		})
	}
}

func TestCreatedPaths(t *testing.T) {
	t.Parallel()
	call := func(name, input string, status agentapi.ToolStatus) *agentapi.ToolCall {
		return &agentapi.ToolCall{Name: name, Input: input, Status: status}
	}
	patch := `"*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: b.txt\n@@\n-x\n+y\n*** Delete File: c.txt\n*** End Patch\n"`
	for _, tc := range []struct {
		name string
		tool *agentapi.ToolCall
		want []string
	}{
		{"create", call("create", `{"path":"a.txt"}`, agentapi.ToolCompleted), []string{"a.txt"}},
		{"a patch's added files only", call("apply_patch", patch, agentapi.ToolCompleted), []string{"a.txt"}},
		{"edit", call("edit", `{"path":"a.txt"}`, agentapi.ToolCompleted), nil},
		{"write may replace a file", call("write", `{"path":"a.txt"}`, agentapi.ToolCompleted), nil},
		{"a create that failed", call("create", `{"path":"a.txt"}`, agentapi.ToolFailed), nil},
		{"a create still running", call("create", `{"path":"a.txt"}`, agentapi.ToolRunning), nil},
	} {
		if got := createdPaths(tc.tool); !slices.Equal(got, tc.want) {
			t.Errorf("%s: created = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestRevertChangeRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := createSession(t, ts.m, ts.prov)
	w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/changes/revert", `{"path":"x.txt"}`, withCookie(ts))
	if w.Code == http.StatusNotFound || w.Code == http.StatusMethodNotAllowed || w.Code == http.StatusOK {
		t.Fatalf("revert route = %d %s", w.Code, w.Body)
	}
}

// The task scope marks each file whose revert the service refuses: in no
// commit and not created by the Thread. Changes then neither offers that
// revert nor promises to delete the file; every unmarked file reverts.
func TestChangesMarkWhatRevertRefuses(t *testing.T) {
	for _, tc := range []struct {
		name             string
		noCommit, commit bool
		refused          map[string]bool
	}{
		{name: "in a repository", refused: map[string]bool{"notes.txt": true, "added.txt": false, "tracked.txt": false}},
		{name: "committed since", commit: true, refused: map[string]bool{"notes.txt": false, "added.txt": false, "tracked.txt": false}},
		{name: "no commit yet", noCommit: true, refused: map[string]bool{"notes.txt": true, "added.txt": false}},
	} {
		for path, refused := range tc.refused {
			t.Run(tc.name+" "+path, func(t *testing.T) {
				dir := gitRepoFixture(t)
				if tc.noCommit {
					dir = t.TempDir()
					gitIn(t, dir, "init", "-q")
				}
				for name, text := range map[string]string{"notes.txt": "mine\nand the thread's\n", "added.txt": "new\n"} {
					noErr(t, os.WriteFile(filepath.Join(dir, name), []byte(text), 0o644))
				}
				prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true})
				m := startManager(t, openTestStore(t), prov)
				sum, err := m.Create(CreateRequest{Provider: "native", ProjectID: addProject(t, m, dir)})
				noErr(t, err)
				conv := prov.Last()
				conv.EmitItem(toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
				conv.EmitItem(toolEdit("e2", "edit", "notes.txt", agentapi.ToolCompleted, time.Now()))
				conv.EmitItem(agentapi.Item{ID: "e3", Kind: agentapi.ItemTool, Time: time.Now(), Tool: &agentapi.ToolCall{Name: "apply_patch", Status: agentapi.ToolCompleted,
					Input: `"*** Begin Patch\n*** Add File: added.txt\n+new\n*** End Patch\n"`}})
				if tc.commit {
					t.Setenv("GIT_COMMITTER_DATE", "@"+strconv.FormatInt(time.Now().Add(time.Minute).Unix(), 10))
					gitIn(t, dir, "add", "--", "notes.txt", "added.txt")
					gitIn(t, dir, "commit", "-q", "-m", "the thread's commit")
				}
				list, err := m.Changes(t.Context(), sum.ID, ScopeTask)
				noErr(t, err)
				i := slices.IndexFunc(list.Files, func(f ChangedFile) bool { return f.Path == path })
				if i < 0 || list.Files[i].NoRevert != refused {
					t.Fatalf("listed files = %+v; want %s with no_revert %v", list.Files, path, refused)
				}
				err = revertChange(t, m, sum.ID, path, "", "", "")
				if got := statusOf(err) == http.StatusConflict; got != refused {
					t.Fatalf("revert = %v; want refused %v", err, refused)
				}
			})
		}
	}
}
