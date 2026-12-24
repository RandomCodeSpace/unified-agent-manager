package web

import (
	"net/http"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestCleanBranchPrefix(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ in, want string }{
		{"", ""},
		{"  ", ""},
		{"uam/", "uam/"},
		{"feature", "feature/"},
		{" feature/ ", "feature/"},
		{"team/ak", "team/ak/"},
		{"team/ak/", "team/ak/"},
		{"ak-", "ak-"},
		{"team/ak-", "team/ak-"},
		{"v1.2_x/", "v1.2_x/"},
		{"a.lockb/", "a.lockb/"},
		{strings.Repeat("a", maxBranchPrefixBytes-1), strings.Repeat("a", maxBranchPrefixBytes-1) + "/"},
	} {
		got, err := cleanBranchPrefix(tc.in)
		if err != nil || got != tc.want {
			t.Errorf("cleanBranchPrefix(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
			continue
		}
		// What freeBranch appends: a slug, or random hex digits.
		for _, rest := range []string{"x", "fix-login", "0a1b2c3d"} {
			if out, err := exec.Command("git", "check-ref-format", "--branch", got+rest).CombinedOutput(); err != nil {
				t.Errorf("git refuses %q: %s", got+rest, out)
			}
		}
	}
	for _, in := range []string{
		"/", "/a", "a//b", "-a", ".a", "a/.b", "a/-b", "a..b", "a.lock/", "a/b.lock/",
		"a b", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b", "a@{b", "@", "a\x00", "ü/",
		strings.Repeat("a", maxBranchPrefixBytes),
	} {
		if got, err := cleanBranchPrefix(in); err == nil {
			t.Errorf("cleanBranchPrefix(%q) = %q, want an error", in, got)
		}
	}
}

func TestBranchPrefixSetting(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	if ts.m.Settings().BranchPrefix != nil || ts.m.Settings().branchPrefix() != store.DefaultBranchPrefix {
		t.Fatalf("default prefix = %v", ts.m.Settings().BranchPrefix)
	}
	prefix := "feature"
	got, err := ts.m.UpdateSettings(SettingsPatch{BranchPrefix: &prefix})
	if err != nil || got.branchPrefix() != "feature/" {
		t.Fatalf("set = %v, %v", got.BranchPrefix, err)
	}
	bad := "a..b"
	if _, err := ts.m.UpdateSettings(SettingsPatch{BranchPrefix: &bad}); err == nil || ts.m.Settings().branchPrefix() != "feature/" {
		t.Fatalf("invalid prefix = %v, setting %v", err, ts.m.Settings().BranchPrefix)
	}
	cfg, _ := ts.m.store.Load()
	if p := cfg.WebSettings.BranchPrefix; p == nil || *p != "feature/" {
		t.Fatalf("stored = %v", p)
	}
	none := ""
	if got, err := ts.m.UpdateSettings(SettingsPatch{BranchPrefix: &none}); err != nil || got.BranchPrefix == nil || *got.BranchPrefix != "" {
		t.Fatalf("no prefix = %v, %v", got.BranchPrefix, err)
	}
	def := store.DefaultBranchPrefix
	if _, err := ts.m.UpdateSettings(SettingsPatch{BranchPrefix: &def}); err != nil {
		t.Fatal(err)
	}
	if cfg, _ := ts.m.store.Load(); cfg.WebSettings.BranchPrefix != nil {
		t.Fatalf("the default is stored as %q", *cfg.WebSettings.BranchPrefix)
	}
}

// New branches take the global prefix, or the Project's own; each is
// recorded as uam's in the store, and its worktree folder keeps uam-….
func TestFreeBranchUsesTheGlobalAndTheProjectPrefix(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	prefix := "feat/"
	if _, err := ts.m.UpdateSettings(SettingsPatch{BranchPrefix: &prefix}); err != nil {
		t.Fatal(err)
	}
	worktree := func(name string) SessionSummary {
		t.Helper()
		sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: name, Place: &PlaceRequest{Mode: placeWorktree}})
		if err != nil {
			t.Fatal(err)
		}
		return sum
	}
	global := worktree("Fix login")
	if global.Worktree.Branch != "feat/fix-login" || filepath.Base(global.Worktree.Path) != "uam-feat-fix-login" {
		t.Fatalf("global prefix: branch %q, folder %q", global.Worktree.Branch, global.Worktree.Path)
	}
	own := "team-"
	if _, err := ts.m.patchProject(project, projectPatch{BranchPrefix: &own}); err != nil {
		t.Fatal(err)
	}
	if p, _ := ts.m.store.Load(); p.WebProjects[project].BranchPrefix != "team-" {
		t.Fatalf("stored project prefix %q", p.WebProjects[project].BranchPrefix)
	}
	scoped := worktree("Add docs")
	if scoped.Worktree.Branch != "team-add-docs" || filepath.Base(scoped.Worktree.Path) != "uam-team-add-docs" {
		t.Fatalf("project prefix: branch %q, folder %q", scoped.Worktree.Branch, scoped.Worktree.Path)
	}
	common := repoOf(t.Context(), repo)
	cfg, _ := ts.m.store.Load()
	if want := []string{"feat/fix-login", "team-add-docs"}; !slices.Equal(cfg.WebBranches[common], want) {
		t.Fatalf("recorded %v, want %v", cfg.WebBranches, want)
	}
	// A branch and worktree of the owner's under the same prefix is not uam's.
	gitIn(t, repo, "worktree", "add", "-q", "-b", "feat/own", filepath.Join(t.TempDir(), "own"))
	got := ts.m.uamWorktrees(t.Context(), repo)
	if len(got) != 2 || slices.ContainsFunc(got, func(p string) bool { return strings.HasSuffix(p, "own") }) {
		t.Fatalf("uam worktrees = %v", got)
	}
	// Changing the prefix leaves existing branches as they are.
	other := "x/"
	if _, err := ts.m.UpdateSettings(SettingsPatch{BranchPrefix: &other}); err != nil {
		t.Fatal(err)
	}
	if !branchExists(t, repo, "feat/fix-login") || summaryOf(t, ts.m, global.ID).Branch != "feat/fix-login" {
		t.Fatal("an existing branch changed")
	}
}

// The hourly sweep deletes only branches uam made: recorded ones, whatever
// the prefix, and legacy uam/… ones; never an owner's branch under the
// configured prefix. A deleted branch's record goes with it, and so does
// the record of one someone else deleted.
func TestSweepTakesOnlyBranchesUamMade(t *testing.T) {
	repo := worktreeRepo(t)
	commitFile(t, repo, "long.txt", longFile("1", "20"))
	gitIn(t, repo, "remote", "add", "origin", filepath.Join(t.TempDir(), "remote.git"))
	land := func() { gitIn(t, repo, "update-ref", "refs/remotes/origin/main", "main") }
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	ts := newTestServer(t, ServerConfig{})
	prefix := "feat/"
	if _, err := ts.m.UpdateSettings(SettingsPatch{BranchPrefix: &prefix}); err != nil {
		t.Fatal(err)
	}
	sum, _ := worktreeThread(t, ts, repo, "")
	mine := sum.Worktree.Branch
	if !strings.HasPrefix(mine, "feat/") {
		t.Fatalf("branch %q", mine)
	}
	commitFile(t, sum.Worktree.Path, "work.txt", "work\n")
	gitIn(t, repo, "merge", "-q", "--no-ff", "-m", "merge", mine)
	gitIn(t, repo, "branch", "feat/owners", "main")
	gitIn(t, repo, "branch", "uam/legacy", "main")
	gitIn(t, repo, "branch", "uam/unknown", "main")
	common := repoOf(t.Context(), repo)
	ts.m.recordBranch(common, "feat/deleted-by-hand")
	ts.m.recordBranch(common, "uam/legacy")
	if _, err := ts.m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "worktree removed", func() bool { return worktreeGone(sum.Worktree.Path) })
	land()
	ts.m.removeLandedBranches()
	if !branchExists(t, repo, "uam/unknown") {
		t.Fatal("removed a branch uam only knows by its name")
	}
	if branchExists(t, repo, mine) || branchExists(t, repo, "uam/legacy") {
		t.Fatalf("kept uam's branches: %q %v, uam/legacy %v", mine, branchExists(t, repo, mine), branchExists(t, repo, "uam/legacy"))
	}
	if !branchExists(t, repo, "feat/owners") || !branchExists(t, repo, "feature") {
		t.Fatal("removed a branch uam did not make")
	}
	if ts.m.madeBranch(common, mine) || ts.m.madeBranch(common, "feat/deleted-by-hand") {
		t.Fatal("a deleted branch is still recorded")
	}
	if cfg, _ := ts.m.store.Load(); cfg.WebBranches != nil {
		t.Fatalf("records left: %v", cfg.WebBranches)
	}
}

// Auto-settle acts only on a branch uam made (madeBranch), whatever its
// prefix: a Thread whose branch has no record and no uam/ stays active.
func TestAutoSettleUsesTheRecord(t *testing.T) {
	repo := worktreeRepo(t)
	commitFile(t, repo, "long.txt", longFile("1", "20"))
	gitIn(t, repo, "remote", "add", "origin", filepath.Join(t.TempDir(), "remote.git"))
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	ts := newTestServer(t, ServerConfig{})
	prefix := "feat/"
	if _, err := ts.m.UpdateSettings(SettingsPatch{BranchPrefix: &prefix}); err != nil {
		t.Fatal(err)
	}
	sum, _ := worktreeThread(t, ts, repo, "")
	commitFile(t, sum.Worktree.Path, "work.txt", "work\n")
	gitIn(t, repo, "merge", "-q", "--no-ff", "-m", "merge", sum.Worktree.Branch)
	gitIn(t, repo, "update-ref", "refs/remotes/origin/main", "main")
	common := repoOf(t.Context(), repo)
	ts.m.forgetBranch(common, sum.Worktree.Branch)
	ts.m.settleMerged()
	if got := summaryOf(t, ts.m, sum.ID); got.Stage != StageActive {
		t.Fatalf("settled a Thread on a branch uam has no record of: %+v", got.Stage)
	}
	ts.m.recordBranch(common, sum.Worktree.Branch)
	ts.m.settleMerged()
	// git branch --list reads worktree metadata that cleanup is still deleting.
	waitUntil(t, "removal logged", func() bool {
		return len(ts.m.removedLog()) == 1
	})
	if branchExists(t, repo, sum.Worktree.Branch) {
		t.Fatalf("kept merged branch %q", sum.Worktree.Branch)
	}
	if got := summaryOf(t, ts.m, sum.ID); got.Stage != StageSettled || ts.m.madeBranch(common, sum.Worktree.Branch) {
		t.Fatalf("stage %q, still recorded %v", got.Stage, ts.m.madeBranch(common, sum.Worktree.Branch))
	}
}

func TestLoadedPlaceUsesTheRecord(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	place := func(mode, branch string, existing bool) *store.WebPlace {
		return &store.WebPlace{Mode: mode, Branch: branch, Existing: existing}
	}
	if m.loadedPlace(place(placeBranch, "feat/x", false)) != nil || m.loadedPlace(place(placeWorktree, "feat/x", false)) != nil {
		t.Fatal("loaded a place on a branch uam has no record of")
	}
	if m.loadedPlace(place(placeBranch, "uam/x", false)) == nil || m.loadedPlace(place(placeWorktree, "main", true)) == nil {
		t.Fatal("dropped a legacy or an existing branch's place")
	}
	m.recordBranch("/repo/.git", "feat/x")
	if m.loadedPlace(place(placeBranch, "feat/x", false)) == nil || m.loadedPlace(place(placeWorktree, "feat/x", false)) == nil {
		t.Fatal("dropped a recorded branch's place")
	}
	m.forgetBranch("/repo/.git", "feat/x")
	merged := place(placeWorktree, "feat/x", false)
	if merged.BranchRemoved = true; m.loadedPlace(merged) == nil {
		t.Fatal("dropped the place of a branch that uam deleted as merged")
	}
	if m.recordedAnywhere("feat/x") || m.madeBranch("", "uam/x") {
		t.Fatal("record kept")
	}
}

func TestBranchPrefixRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	for body, want := range map[string]int{
		`{"branch_prefix":null}`:   http.StatusBadRequest,
		`{"branch_prefix":"a..b"}`: http.StatusBadRequest,
		`{"branch_prefix":"feat"}`: http.StatusOK,
	} {
		if w := ts.do(http.MethodPatch, "/api/settings", body, auth); w.Code != want {
			t.Fatalf("PATCH %s = %d %s", body, w.Code, w.Body)
		}
	}
	if w := ts.do(http.MethodGet, "/api/settings", "", auth); !strings.Contains(w.Body.String(), `"branch_prefix":"feat/"`) {
		t.Fatalf("GET settings = %s", w.Body)
	}
	id := addProject(t, ts.m, t.TempDir())
	if w := ts.do(http.MethodPatch, "/api/projects/"+id, `{"branch_prefix":"-x"}`, auth); w.Code != http.StatusBadRequest {
		t.Fatalf("PATCH project = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPatch, "/api/projects/"+id, `{"branch_prefix":"team"}`, auth); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"branch_prefix":"team/"`) {
		t.Fatalf("PATCH project = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPatch, "/api/projects/"+id, `{"branch_prefix":""}`, auth); w.Code != http.StatusOK || strings.Contains(w.Body.String(), "branch_prefix") {
		t.Fatalf("clear project prefix = %d %s", w.Code, w.Body)
	}
}

// A Thread whose branch went as merged opens again after a restart, whatever
// the branch prefix is.
func TestMergedThreadWithItsOwnPrefixOpensAfterARestart(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	const own = "team/own-name"
	gitIn(t, h.wt, "branch", "-m", own)
	common := repoOf(t.Context(), h.repo)
	h.m.forgetBranch(common, h.branch)
	h.m.recordBranch(common, own)
	setSession(h.m, h.id, func(s *webSession) { s.folder.place.Branch, s.folder.branch = own, own })
	h.branch = own
	mergedOnHost(t, h)
	h.m.settleMerged()
	waitUntil(t, "the branch to go", func() bool { return worktreeGone(h.wt) && !branchExists(t, h.repo, own) })
	waitUntil(t, "the mark", func() bool { return placeOf(h.m, h.id).BranchRemoved })
	st := h.m.store
	noErr(t, h.m.Shutdown(t.Context()))
	h.start(st, agenttest.NewProvider("fake", allCaps))
	if _, err := h.m.Reopen(h.id); err != nil {
		t.Fatal(err)
	}
	mustSubmit(t, h.m, h.id, "again", mustUUID(t), ModeSend, SubmissionAccepted)
	if worktreeGone(h.wt) || !branchExists(t, h.repo, own) {
		t.Fatalf("worktree gone %v, branch %v", worktreeGone(h.wt), branchExists(t, h.repo, own))
	}
}
