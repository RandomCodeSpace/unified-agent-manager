package web

import (
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// linkedRepo is gitRepoFixture reached through links too: outside is a link
// to it, docs in it one to its sub folder, AGENTS.md in it one to tracked.txt.
func linkedRepo(t *testing.T) (dir, outside string) {
	t.Helper()
	dir = gitRepoFixture(t)
	outside = filepath.Join(t.TempDir(), "linked")
	noErr(t, os.Symlink(dir, outside))
	noErr(t, os.Symlink("sub", filepath.Join(dir, "docs")))
	noErr(t, os.Symlink("tracked.txt", filepath.Join(dir, "AGENTS.md")))
	return dir, outside
}

// A file written through a link is the file it changed, as git lists it.
func TestTaskChangesThroughLinks(t *testing.T) {
	t.Parallel()
	dir, outside := linkedRepo(t)
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, dir)
	for _, tc := range []struct{ name, tool, path, want string }{
		{"a link to the repository", "edit", filepath.Join(outside, "tracked.txt"), "tracked.txt"},
		{"a linked folder in it", "create", filepath.Join(dir, "docs", "new file.txt"), "sub/new file.txt"},
		{"a relative linked folder", "create", "docs/new file.txt", "sub/new file.txt"},
		{"a linked file", "edit", filepath.Join(dir, "AGENTS.md"), "tracked.txt"},
	} {
		sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project})
		noErr(t, err)
		prov.Last().EmitItem(toolEdit("e1", tc.tool, tc.path, agentapi.ToolCompleted, time.Now()))
		out, paths := scopePaths(t, m, sum.ID, ScopeTask)
		if !slices.Contains(paths, tc.want) {
			t.Errorf("%s: task files = %q, want %q", tc.name, paths, tc.want)
			continue
		}
		if f := out.Files[slices.Index(paths, tc.want)]; f.SessionTracked || f.NoRevert {
			t.Errorf("%s: file = %+v, want the Thread's own edit, which reverts", tc.name, f)
		}
		if slices.ContainsFunc(out.Others, func(f ChangedFile) bool { return f.Path == tc.want }) {
			t.Errorf("%s: %q is also among the folder's other files", tc.name, tc.want)
		}
		if _, err := m.FileChange(t.Context(), sum.ID, ScopeTask, tc.want); err != nil {
			t.Errorf("%s: diff: %v", tc.name, err)
		}
	}
}

// A link the session made is the link alone: what it points to is not the
// Thread's change, and a file it created and then replaced by a link does
// not make the link's target its own to delete.
func TestLinksAreNotTheirTargets(t *testing.T) {
	t.Parallel()
	dir, _ := linkedRepo(t)
	writeRepoFile(t, dir, "by-hand.txt", "the owner's\n")
	m, prov, _ := newTestManager(t)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir)})
	noErr(t, err)
	setSession(m, sum.ID, func(s *webSession) { s.files.nativePaths = []string{"AGENTS.md"} })
	if _, paths := scopePaths(t, m, sum.ID, ScopeTask); !slices.Equal(paths, []string{"AGENTS.md"}) {
		t.Fatalf("task files = %q, want the tracked link alone", paths)
	}

	prov.Last().EmitItem(toolEdit("e1", "create", "made.txt", agentapi.ToolCompleted, time.Now()))
	noErr(t, os.Symlink("by-hand.txt", filepath.Join(dir, "made.txt")))
	out, paths := scopePaths(t, m, sum.ID, ScopeTask)
	if i := slices.Index(paths, "by-hand.txt"); i >= 0 && !out.Files[i].NoRevert {
		t.Fatalf("by-hand.txt = %+v, want no revert: the Thread did not create it", out.Files[i])
	}
	var refusal *Error
	if err := m.RevertChange(t.Context(), sum.ID, "by-hand.txt", "", "", ""); !errors.As(err, &refusal) {
		t.Fatalf("revert of the owner's file = %v, want a refusal", err)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "by-hand.txt")); string(data) != "the owner's\n" {
		t.Fatalf("the owner's file = %q", data)
	}
}

// Another Thread's edit through a link counts as an edit of the same file, so
// a whole-file revert never takes its work.
func TestRevertFileRefusedWhenAnotherThreadEditedItThroughALink(t *testing.T) {
	t.Parallel()
	dir, outside := linkedRepo(t)
	prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true})
	m := startManager(t, openTestStore(t), prov)
	project := addProject(t, m, dir)
	a, err := m.Create(CreateRequest{Provider: "native", ProjectID: project})
	noErr(t, err)
	prov.Last().EmitItem(toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
	_, err = m.Create(CreateRequest{Provider: "native", ProjectID: project})
	noErr(t, err)
	prov.Last().EmitItem(toolEdit("e2", "edit", filepath.Join(outside, "tracked.txt"), agentapi.ToolCompleted, time.Now()))

	var refusal *Error
	err = m.RevertChange(t.Context(), a.ID, "tracked.txt", "", "", "")
	if !errors.As(err, &refusal) || refusal.Status != http.StatusConflict || refusal.Code != codeSharedFolder || !strings.Contains(refusal.Message, "also edited") {
		t.Fatalf("whole-file revert = %v, want 409 %s", err, codeSharedFolder)
	}
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\nthree\nfour\n" {
		t.Fatalf("tracked.txt = %q, want it untouched", data)
	}
}

// One file written by two names is one file of the turn, under the name
// Changes lists it by.
func TestTurnFilesThroughLinks(t *testing.T) {
	t.Parallel()
	dir, outside := linkedRepo(t)
	now := time.Now()
	facts := turnFacts{start: now.Add(-time.Minute)}
	edits := map[string]time.Time{}
	for _, p := range []string{"AGENTS.md", filepath.Join(outside, "tracked.txt"), "tracked.txt", "docs/new file.txt", "unchanged.txt"} {
		edits[p] = now
		facts.edits = append(facts.edits, turnEdit{p, now})
	}
	var paths []string
	for _, f := range turnFiles(t.Context(), dir, edits, facts) {
		paths = append(paths, f.Path)
		if counted := f.Additions != nil; counted != (f.Path != "unchanged.txt") {
			t.Errorf("%s: has line counts = %v", f.Path, counted)
		}
	}
	if !slices.Equal(paths, []string{"tracked.txt", "sub/new file.txt", "unchanged.txt"}) {
		t.Fatalf("turn files = %q", paths)
	}
}
