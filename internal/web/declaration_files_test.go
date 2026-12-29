package web

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func TestDeclarationValidatorUsesExistingWorkdirAndTempRulesWithoutGrant(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	workdir := t.TempDir()
	project := addProject(t, m, workdir)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project, Name: "declaration"})
	if err != nil {
		t.Fatal(err)
	}
	workFile := filepath.Join(workdir, "report.txt")
	if err := os.WriteFile(workFile, []byte("private bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	validate := m.declarationValidator(sum.ID, workdir)
	if got, err := validate(context.Background(), "report.txt"); err != nil || got != workFile {
		t.Fatalf("workdir = %q, %v", got, err)
	}
	tempDir, runtimeDir := t.TempDir(), t.TempDir()
	roots, err := openGrantRoots(tempDir, runtimeDir)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	g := &tempGrants{manager: m, ctx: ctx, cancel: cancel, roots: roots, entries: make(map[string]*tempGrant), ops: make(chan struct{}, maxGrantOps)}
	m.mu.Lock()
	if m.fileGrants == nil {
		m.fileGrants = make(map[*tempGrants]struct{})
	}
	m.fileGrants[g] = struct{}{}
	m.mu.Unlock()
	t.Cleanup(func() { g.close() })
	tempFile := filepath.Join(tempDir, "owned.txt")
	if err := os.WriteFile(tempFile, []byte("private bytes"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := validate(context.Background(), tempFile); err != nil || got != tempFile {
		t.Fatalf("temporary = %q, %v", got, err)
	}
	if relative, err := filepath.Rel(workdir, tempFile); err == nil {
		if got, err := validate(context.Background(), relative); err == nil {
			t.Fatalf("relative temporary escape = %q", got)
		}
	}
	if len(g.entries) != 0 {
		t.Fatal("declaration minted a temporary grant")
	}
	if _, err := validate(context.Background(), filepath.Join(tempDir, "missing")); !errors.Is(err, errShowMissing) {
		t.Fatalf("missing temporary file = %v", err)
	}
	for _, candidate := range []string{tempDir, runtimeDir, filepath.Join(tempDir, "missing"), filepath.Join(t.TempDir(), "outside")} {
		if got, err := validate(context.Background(), candidate); err == nil {
			t.Fatalf("accepted %q as %q", candidate, got)
		}
	}
	for _, candidate := range []string{tempDir + "/./owned.txt", tempDir + "/x/../owned.txt"} {
		if got, err := validate(context.Background(), candidate); err == nil {
			t.Fatalf("accepted dot-segment temporary path %q as %q", candidate, got)
		}
	}
	// A temporary file with a second name cannot be granted, and one of a closed
	// server's folder cannot either.
	twice := filepath.Join(tempDir, "twice.txt")
	noErr(t, os.WriteFile(twice, []byte("text"), 0o600))
	noErr(t, os.Link(twice, filepath.Join(tempDir, "again.txt")))
	closed := &tempGrants{manager: m, ctx: ctx, cancel: cancel, ops: make(chan struct{}, 1), closed: true}
	for g, path := range map[*tempGrants]string{g: twice, closed: tempFile, nil: tempFile} {
		if got, err := g.shown(t.Context(), path); got != "" || !errors.Is(err, errShowOutside) {
			t.Fatalf("temporary file %q = %q, %v", path, got, err)
		}
	}
	if err := os.Symlink(runtimeDir, filepath.Join(tempDir, "alias")); err != nil {
		t.Fatal(err)
	}
	if got, err := validate(context.Background(), filepath.Join(tempDir, "alias", "anything")); err == nil {
		t.Fatalf("accepted runtime alias %q", got)
	}
}

// The tool shows the files that a link in a reply opens, and it counts why it
// refused one.
func TestDeclarationValidatorFollowsTheLinksOfAReply(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, projectDir, worktree := worktreeTask(t, ts)
	noErr(t, os.WriteFile(filepath.Join(projectDir, "only-project.txt"), []byte("project"), 0o600))
	other, outside := t.TempDir(), t.TempDir()
	addProject(t, ts.m, other)
	for _, path := range []string{filepath.Join(other, "docs", "plan.md"), filepath.Join(other, ".env"), filepath.Join(other, ".git", "config"), filepath.Join(outside, "a.txt")} {
		noErr(t, os.MkdirAll(filepath.Dir(path), 0o755))
		noErr(t, os.WriteFile(path, []byte("text"), 0o600))
	}
	noErr(t, os.Symlink(filepath.Join(outside, "a.txt"), filepath.Join(other, "to-outside.txt")))
	// The folders of this test are in the temporary folder, whose files all open.
	ts.m.mu.Lock()
	clear(ts.m.fileGrants)
	ts.m.mu.Unlock()
	validate := ts.m.declarationValidator(id, worktree)
	plan := filepath.Join(other, "docs", "plan.md")
	relative, err := filepath.Rel(worktree, plan)
	noErr(t, err)

	for path, want := range map[string]string{
		"only.txt":         filepath.Join(worktree, "only.txt"),
		"only-project.txt": filepath.Join(worktree, "only-project.txt"),
		filepath.Join(projectDir, "only-project.txt"): filepath.Join(projectDir, "only-project.txt"),
		plan: plan,
		filepath.Join(other, "docs", "..", "docs", "plan.md"): plan,
	} {
		got, err := validate(t.Context(), path)
		if err != nil || got != want {
			t.Errorf("%s = %q, %v; want %q", path, got, err, want)
			continue
		}
		// The page opens the path that the card gives it.
		found, err := ts.m.resolveFiles(t.Context(), id, []string{got}, true)
		noErr(t, err)
		if found[0].Kind != "file" {
			t.Errorf("the page does not open %s: %+v", got, found[0])
		}
	}

	refused := map[error][]string{
		errShowMissing: {"gone.txt", filepath.Join(other, "gone.txt")},
		errShowFolder:  {"page", other, filepath.Join(other, "docs")},
		errShowOutside: {
			relative, filepath.Join(outside, "a.txt"), filepath.Join(other, "to-outside.txt"),
			filepath.Join(other, ".env"), filepath.Join(other, ".git", "config"),
			filepath.Join(projectDir, ".env"), filepath.Join(projectDir, "to-worktree.txt"),
			// The answer does not tell whether something is there.
			outside, filepath.Join(outside, "gone.txt"), filepath.Join(other, ".git", "gone"),
		},
	}
	for want, paths := range refused {
		for _, path := range paths {
			if got, err := validate(t.Context(), path); got != "" || !errors.Is(err, want) {
				t.Errorf("%s = %q, %v; want %v", path, got, err, want)
			}
		}
		if n := ts.m.counted(showCounts[want]); n != len(paths) {
			t.Errorf("%s = %d, want %d", showCounts[want], n, len(paths))
		}
	}
}

func TestDeclarationOfAWorktreeFolderWithAProjectFileOfTheSameName(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, project, worktree := worktreeTask(t, ts)
	file := filepath.Join(project, "page")
	noErr(t, os.WriteFile(file, []byte("project"), 0o600))
	validate := ts.m.declarationValidator(id, worktree)
	for _, path := range []string{"page", filepath.Join(worktree, "page")} {
		if _, err := validate(t.Context(), path); !errors.Is(err, errShowFolder) {
			t.Errorf("worktree folder: got %v, want a folder", err)
		}
	}
	for _, path := range []string{file, filepath.Join(worktree, "page", "index.html")} {
		if got, err := validate(t.Context(), path); err != nil || got != path {
			t.Errorf("file: got %q, %v, want %q", got, err, path)
		}
	}
}

// A call that cannot be judged is refused, and nothing is counted for it.
func TestDeclarationValidatorRefusesWhatItCannotJudge(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	workdir := m.sessions[sum.ID].workdir
	noErr(t, os.WriteFile(filepath.Join(workdir, "a.txt"), []byte("text"), 0o600))
	validate := m.declarationValidator(sum.ID, workdir)
	stopped, stop := context.WithCancel(t.Context())
	stop()
	for name, call := range map[string]func() (string, error){
		"no path":                func() (string, error) { return validate(t.Context(), "") },
		"a path that is no text": func() (string, error) { return validate(t.Context(), "a\xff.txt") },
		"a stopped call":         func() (string, error) { return validate(stopped, "a.txt") },
		"another folder":         func() (string, error) { return m.declarationValidator(sum.ID, t.TempDir())(t.Context(), "a.txt") },
		"an unknown thread":      func() (string, error) { return m.declarationValidator("gone", workdir)(t.Context(), "a.txt") },
	} {
		if got, err := call(); got != "" || err == nil {
			t.Errorf("%s = %q, %v", name, got, err)
		}
	}
	for _, count := range showCounts {
		if n := m.counted(count); n != 0 {
			t.Errorf("%s = %d", count, n)
		}
	}
	// A folder that is gone has no files, and says no more.
	noErr(t, os.RemoveAll(workdir))
	if _, err := validate(t.Context(), "a.txt"); !errors.Is(err, errShowOutside) {
		t.Errorf("a removed folder = %v", err)
	}
}

func TestDeclarationReadableForeignOwnedWorkdirFileMatchesView(t *testing.T) {
	t.Parallel()
	if os.Geteuid() == 0 {
		t.Skip("root bypasses discretionary file permissions")
	}
	m, prov, _ := newTestManager(t)
	workdir := t.TempDir()
	project := addProject(t, m, workdir)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project, Name: "readable workdir file"})
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(workdir, "other-readable.txt")
	if err := os.WriteFile(path, []byte("visible through other permissions"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0004); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(path, 0, 0); err != nil {
		if err := exec.Command("sudo", "-n", "chown", "0:0", path).Run(); err != nil {
			t.Skipf("cannot prepare a foreign-owned permission fixture: %v", err)
		}
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid == uint32(os.Geteuid()) || info.Mode().Perm()&0400 != 0 || info.Mode().Perm()&0004 == 0 {
		t.Fatalf("fixture does not require other-read permission: mode=%v stat=%v", info.Mode(), info.Sys())
	}
	served, err := m.ViewFile(sum.ID, "other-readable.txt")
	if err != nil {
		t.Fatalf("existing workdir opener rejected readable file: %v", err)
	}
	_ = served.File.Close()
	if got, err := m.declarationValidator(sum.ID, workdir)(context.Background(), path); err != nil || got != path {
		t.Fatalf("declaration differs from workdir opener: path=%q error=%v", got, err)
	}
}

func TestDeclarationMetadataSurvivesCompactAndNewestCardCap(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	makeItem := func(i int) agentapi.Item {
		return agentapi.Item{ID: fmt.Sprintf("tool-%03d", i), Kind: agentapi.ItemTool, Time: time.Unix(int64(i+1), 0), Tool: &agentapi.ToolCall{Name: "uam_show_file", Status: agentapi.ToolCompleted, Input: `{"path":"private"}`, Output: `{"artifact_id":"id"}`, Declaration: &agentapi.FileDeclaration{ArtifactID: fmt.Sprintf("artifact-%03d", i), Path: fmt.Sprintf("/tmp/report-%03d.txt", i), Title: "Report"}}}
	}
	first := projectItem(clampItem(makeItem(0), time.Now()))
	if first.Tool == nil || first.Tool.Declaration == nil || first.Tool.Declaration.Path != "/tmp/report-000.txt" || first.Tool.Input != "" || first.Tool.Output != "" || len(first.Tool.FilePaths) != 1 || first.Tool.FilePaths[0] != first.Tool.Declaration.Path {
		t.Fatalf("compact declaration = %+v", first.Tool)
	}
	bad := makeItem(0)
	bad.Tool.Declaration.Path = strings.Repeat("x", maxGrantPathBytes+1)
	if clampItem(bad, time.Now()).Tool.Declaration != nil {
		t.Fatal("oversized declaration survived clamp")
	}
	items := make([]agentapi.Item, 130)
	for i := range items {
		items[i] = makeItem(i)
	}
	m.mu.Lock()
	s := m.sessions[sum.ID]
	m.applyHistoryLocked(s, agentapi.History{Items: items}, false)
	count := 0
	for i, item := range s.items.all {
		if item.Tool.Declaration != nil {
			count++
		} else if i >= 2 {
			t.Fatalf("new card %d was dropped", i)
		}
	}
	if count != maxDeclarationCards {
		t.Fatalf("history retained %d cards", count)
	}
	m.upsertItemLocked(s, makeItem(130), false)
	count = 0
	for _, item := range s.items.all {
		if item.Tool.Declaration != nil {
			count++
		}
	}
	m.mu.Unlock()
	if count != maxDeclarationCards {
		t.Fatalf("live retained %d cards", count)
	}
}
