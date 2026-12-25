package web

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// staleClone is a Project whose origin has a commit on main (pushed.txt) that
// the last copy of it here, and main itself, do not have yet. Its folder is on
// the branch feature. It returns the folder, the Project and origin.
func staleClone(t *testing.T, ts *testServer) (repo, project, origin string) {
	t.Helper()
	repo = worktreeRepo(t)
	origin = filepath.Join(t.TempDir(), "origin.git")
	gitIn(t, repo, "init", "-q", "--bare", origin)
	gitIn(t, repo, "remote", "add", "origin", origin)
	commitFile(t, repo, "pushed.txt", "only on origin\n")
	gitIn(t, repo, "push", "-q", "origin", "main")
	gitIn(t, repo, "reset", "-q", "--hard", "HEAD~1")
	gitIn(t, repo, "update-ref", "refs/remotes/origin/main", "main")
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	gitIn(t, repo, "switch", "-q", "feature")
	useWorktreeRoot(t, ts.m)
	return repo, addProject(t, ts.m, repo), origin
}

func has(sum SessionSummary, name string) bool {
	_, err := os.Stat(filepath.Join(sum.Workdir, name))
	return err == nil
}

// A new worktree that names no base starts from the newest commit of origin's
// default branch, whatever the folder has checked out. A base that is given is
// what is here, "HEAD" for the folder's own, and no place is the folder.
func TestNewWorktreeStartsFromTheRemote(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	repo, project, _ := staleClone(t, ts)
	for place, want := range map[string]struct {
		base            string
		pushed, feature bool
	}{
		`{"mode":"worktree"}`:                             {"main", true, false},
		`{"mode":"worktree","remote":true}`:               {"main", true, false},
		`{"mode":"worktree","base":"main","remote":true}`: {"main", true, false},
		`{"mode":"worktree","base":"HEAD"}`:               {"feature", false, true},
		`{"mode":"worktree","base":"feature"}`:            {"feature", false, true},
	} {
		code, sum, no := createWithPlace(t, ts, project, place)
		if code != http.StatusCreated || sum.Worktree.Base != want.base || has(sum, "pushed.txt") != want.pushed || has(sum, "feature-only.go") != want.feature {
			t.Fatalf("%s = %d %+v %+v, pushed %v, feature %v", place, code, no, sum.Worktree, has(sum, "pushed.txt"), has(sum, "feature-only.go"))
		}
	}
	if code, sum, _ := createWithPlace(t, ts, project, `null`); code != http.StatusCreated || sum.Workdir != repo || sum.Worktree.Path != "" {
		t.Fatalf("without a place = %d %+v", code, sum)
	}
	// Copilot's own setting for the repository, said explicitly, wins.
	writeRepoFile(t, repo, ".github/copilot/settings.json", `{"worktreeBaseRef":"head"}`)
	if code, sum, no := createWithPlace(t, ts, project, `{"mode":"worktree"}`); code != http.StatusCreated || sum.Worktree.Base != "feature" || !has(sum, "feature-only.go") {
		t.Fatalf("with worktreeBaseRef head = %d %+v %+v", code, no, sum.Worktree)
	}
}

// Without origin a Thread starts from the last copy that is here, and is told
// so once. A folder on no branch can start from the remote too.
func TestNewWorktreeStartsOffline(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	repo, project, origin := staleClone(t, ts)
	gitIn(t, repo, "switch", "-q", "--detach")
	if off := projectUnavailable(t.Context(), repo, ""); len(off) != 1 || off[0] != optionDetectLink {
		t.Fatalf("on a detached HEAD without = %v", off)
	}
	noErr(t, os.Rename(origin, origin+".away"))
	code, sum, no := createWithPlace(t, ts, project, `{"mode":"worktree"}`)
	if code != http.StatusCreated || has(sum, "pushed.txt") || has(sum, "feature-only.go") || sum.Worktree.Base != "main" {
		t.Fatalf("offline = %d %+v %+v", code, no, sum.Worktree)
	}
	for range 2 {
		if _, err := ts.m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeQueue}); err != nil {
			t.Fatal(err)
		}
	}
	said := strings.Join(noticeTexts(t, ts.m, sum.ID), "\n")
	if want := "UAM could not fetch origin/main. This worktree starts from the last copy on this machine, commit " + gitOutput(t, repo, "rev-parse", "--short", "main"); strings.Count(said, want) != 1 {
		t.Fatalf("notices = %q, want once %q", said, want)
	}
	// No copy at all: origin's cannot be had.
	if code, _, no := createWithPlace(t, ts, project, `{"mode":"worktree","base":"other","remote":true}`); code == http.StatusCreated || !strings.Contains(no.Error, "Could not fetch origin/other") {
		t.Fatalf("without a copy = %d %+v", code, no)
	}
	// Nobody asked for origin's: the folder's commit does.
	gitIn(t, repo, "update-ref", "-d", "refs/remotes/origin/main")
	code, sum, no = createWithPlace(t, ts, project, `{"mode":"worktree"}`)
	if code != http.StatusCreated || !has(sum, "feature-only.go") || !strings.HasPrefix(placeOf(ts.m, sum.ID).CopyNote, "UAM could not fetch origin/main and has no copy of it.") {
		t.Fatalf("from the folder = %d %+v %+v", code, no, sum.Worktree)
	}
	gitIn(t, repo, "symbolic-ref", "-d", "refs/remotes/origin/HEAD")
	if code, _, no := createWithPlace(t, ts, project, `{"mode":"worktree","remote":true}`); code == http.StatusCreated || !strings.Contains(no.Error, "needs a base branch") {
		t.Fatalf("no branch to name = %d %+v", code, no)
	}
}

// A child of a Thread in the Project's folder starts from the remote too, but
// not when the folder has commits origin does not: its creator writes of them.
func TestChildWorktreeHasItsCreatorsCommits(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.m.spawnWait = time.Minute // git is slow on a busy computer
	repo, project, _ := staleClone(t, ts)
	creator, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "creator"})
	noErr(t, err)
	conv := taskConv(t, ts.prov, creator.ID)
	args := fmt.Sprintf(`{"project":%q,"prompt":"p"}`, project)
	if sum, _ := spawnOK(t, ts.m, ts.prov, conv, "ahead", args); sum.Worktree.Base != "feature" || !has(sum, "feature-only.go") {
		t.Fatalf("with commits of its own = %+v", sum.Worktree)
	}
	gitIn(t, repo, "switch", "-q", "main")
	if sum, _ := spawnOK(t, ts.m, ts.prov, conv, "behind", args); sum.Worktree.Base != "main" || !has(sum, "pushed.txt") {
		t.Fatalf("without = %+v", sum.Worktree)
	}
}

// A routine saved with a new worktree and no base keeps its start, the
// folder's branch, unless Copilot's worktreeBaseRef says the default branch.
func TestRoutineWorktreeKeepsItsStart(t *testing.T) {
	m, _, _, _, project, repo, _ := worktreeRoutineManager(t)
	origin := filepath.Join(t.TempDir(), "origin.git")
	gitIn(t, repo, "clone", "-q", "--bare", repo, origin)
	gitIn(t, repo, "remote", "add", "origin", origin)
	gitIn(t, repo, "fetch", "-q", "origin")
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	gitIn(t, repo, "switch", "-q", "feature")
	in := hourly("Night check")
	in.Place = &routines.Place{Mode: placeWorktree}
	r := mustRoutine(t, m, project, in)
	if sum := mustSummary(t, m, runNow(t, m, project, r.ID).TaskID); sum.Worktree.Base != "feature" || !has(sum, "feature-only.go") {
		t.Fatalf("run = %+v", sum.Worktree)
	}
}
