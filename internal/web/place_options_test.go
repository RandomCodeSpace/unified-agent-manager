package web

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// seedRepo is a repository with a tracked folder pkg/app on main, and a
// branch topic.
func seedRepo(t *testing.T) string {
	t.Helper()
	repo := branchRepo(t)
	writeRepoFile(t, repo, "pkg/app/a.txt", "a\n")
	gitIn(t, repo, "add", ".")
	gitIn(t, repo, "commit", "-q", "-m", "seed")
	gitIn(t, repo, "branch", "topic")
	return repo
}

// plainRepo is a repository without a remote: main checked out, and feature.
func plainRepo(t *testing.T) string {
	t.Helper()
	repo := seedRepo(t)
	gitIn(t, repo, "branch", "-m", "topic", "feature")
	return repo
}

// clonedRepo is a clone of a bare origin that holds main and topic: main
// checked out and tracking origin's, and feature, a local branch only. It
// returns the clone and its origin.
func clonedRepo(t *testing.T) (dir, origin string) {
	t.Helper()
	root := t.TempDir()
	origin, dir = filepath.Join(root, "origin.git"), filepath.Join(root, "work")
	gitIn(t, root, "clone", "-q", "--bare", seedRepo(t), origin)
	gitIn(t, root, "clone", "-q", origin, dir)
	writeGitIdentity(t, dir)
	gitIn(t, dir, "branch", "--no-track", "feature", "main")
	return dir, origin
}

// placeStates are the repository states the place picker meets. unavailable
// is what the Project reports, rows what each branch reports ("origin/x" is
// a remote one; a branch not named reports nothing). offline marks a remote
// that cannot be reached: no cheap check shows that, so what needs a fetch
// stays offered. A new branch then starts from the copy of origin's that is
// here (copied) and says so; without one it fails with a message that says
// what to do, as does the worktree on a branch of the remote.
var placeStates = []struct {
	name        string
	build       func(t *testing.T) string
	offline     bool
	copied      bool
	unavailable []string
	rows        map[string][]string
}{
	{
		name: "not a repository",
		build: func(t *testing.T) string {
			dir := t.TempDir()
			writeRepoFile(t, dir, "a.txt", "a\n")
			return dir
		},
		unavailable: []string{optionBranch, optionSwitch, optionWorktree, optionWorktreeRemote, optionDetectLink},
	},
	{
		name: "no commits",
		build: func(t *testing.T) string {
			dir := t.TempDir()
			gitIn(t, dir, "init", "-q", "-b", "main")
			return dir
		},
		unavailable: []string{optionBranch, optionSwitch, optionWorktree, optionWorktreeRemote, optionDetectLink},
	},
	{
		name: "bare repository",
		build: func(t *testing.T) string {
			dir := filepath.Join(t.TempDir(), "bare.git")
			gitIn(t, filepath.Dir(dir), "clone", "-q", "--bare", seedRepo(t), dir)
			return dir
		},
		unavailable: []string{optionBranch, optionSwitch, optionWorktree, optionWorktreeRemote, optionDetectLink},
	},
	{
		name:        "no remote",
		build:       plainRepo,
		unavailable: []string{optionWorktreeRemote, optionDetectLink},
		rows:        map[string][]string{"main": {optionWorktree}},
	},
	{
		name: "remote",
		build: func(t *testing.T) string {
			dir, _ := clonedRepo(t)
			return dir
		},
		unavailable: []string{optionDetectLink}, // a path is no address to link to
		rows:        map[string][]string{"main": {optionWorktree}, "origin/main": {optionWorktree}},
	},
	{
		name: "remote that cannot be reached",
		build: func(t *testing.T) string {
			dir, origin := clonedRepo(t)
			noErr(t, os.RemoveAll(origin))
			return dir
		},
		offline:     true,
		copied:      true,
		unavailable: []string{optionDetectLink},
		rows:        map[string][]string{"main": {optionWorktree}, "origin/main": {optionWorktree}},
	},
	{
		name: "remote with a web address",
		build: func(t *testing.T) string {
			repo := plainRepo(t)
			gitIn(t, repo, "remote", "add", "origin", "https://github.com/acme/demo.git")
			return repo
		},
		offline: true,
		rows:    map[string][]string{"main": {optionWorktree}},
	},
	{
		name: "local branch named as a remote one",
		build: func(t *testing.T) string {
			dir, _ := clonedRepo(t)
			gitIn(t, dir, "branch", "--no-track", "topic", "main")
			return dir
		},
		unavailable: []string{optionDetectLink},
		rows: map[string][]string{
			"main": {optionWorktree}, "origin/main": {optionWorktree},
			"origin/topic": {optionSwitch, optionWorktree},
		},
	},
	{
		name: "detached HEAD",
		build: func(t *testing.T) string {
			dir, _ := clonedRepo(t)
			gitIn(t, dir, "checkout", "-q", "--detach")
			return dir
		},
		unavailable: []string{optionDetectLink}, // from origin's default branch
		rows:        map[string][]string{"origin/main": {optionWorktree}},
	},
	{
		name: "branch checked out in another worktree",
		build: func(t *testing.T) string {
			repo := plainRepo(t)
			gitIn(t, repo, "worktree", "add", "-q", filepath.Join(t.TempDir(), "other"), "feature")
			return repo
		},
		unavailable: []string{optionWorktreeRemote, optionDetectLink},
		rows:        map[string][]string{"main": {optionWorktree}, "feature": {optionSwitch, optionWorktree}},
	},
	{
		name: "changed files in the folder",
		build: func(t *testing.T) string {
			repo := plainRepo(t)
			writeRepoFile(t, repo, "pkg/app/a.txt", "changed\n")
			return repo
		},
		unavailable: []string{optionWorktreeRemote, optionDetectLink},
		rows:        map[string][]string{"main": {optionWorktree}},
	},
	{
		name:        "folder inside a repository",
		build:       func(t *testing.T) string { return filepath.Join(plainRepo(t), "pkg", "app") },
		unavailable: []string{optionWorktreeRemote, optionDetectLink},
		rows:        map[string][]string{"main": {optionWorktree}},
	},
	{
		name: "untracked folder inside a repository",
		build: func(t *testing.T) string {
			repo := plainRepo(t)
			writeRepoFile(t, repo, "scratch/n.txt", "n\n")
			return filepath.Join(repo, "scratch")
		},
		unavailable: []string{optionWorktree, optionWorktreeRemote, optionDetectLink},
		rows:        map[string][]string{"main": {optionWorktree}},
	},
	{
		name: "Project in a linked worktree",
		build: func(t *testing.T) string {
			linked := filepath.Join(t.TempDir(), "linked")
			gitIn(t, plainRepo(t), "worktree", "add", "-q", "-b", "linked", linked)
			return linked
		},
		unavailable: []string{optionWorktreeRemote, optionDetectLink},
		rows:        map[string][]string{"linked": {optionWorktree}, "main": {optionSwitch, optionWorktree}},
	},
	{
		name: "submodule",
		build: func(t *testing.T) string {
			super := plainRepo(t)
			gitIn(t, super, "-c", "protocol.file.allow=always", "submodule", "add", "-q", seedRepo(t), "sub")
			gitIn(t, super, "commit", "-q", "-m", "add sub")
			writeGitIdentity(t, filepath.Join(super, "sub", ".."))
			return filepath.Join(super, "sub")
		},
		unavailable: []string{optionDetectLink},
		rows:        map[string][]string{"main": {optionWorktree}, "origin/main": {optionWorktree}},
	},
}

// fetchNeed is what an option needs of the remote.
type fetchNeed int

const (
	needsNothing fetchNeed = iota
	needsCopy              // origin's branch, or the last copy of it here
	needsFetch             // the remote itself
)

// saysWhatInstead: an answer about a remote that is gone names another place.
var saysWhatInstead = regexp.MustCompile(`so no worktree was made\. (?:Pick another branch|Choose a new worktree from )`)

// What a Project and its branches report as unavailable is exactly what the
// service refuses, state by state: nothing left on offer fails, and nothing
// that works is hidden. Each option is tried on a fresh copy of the state.
// The two exceptions are named: a remote that cannot be reached, and the
// folder's changed files, which the branch menu shows as its own guard
// (BranchList.Uncommitted).
func TestUnavailableOptionsAreTheOnesRefused(t *testing.T) {
	for _, st := range placeStates {
		t.Run(st.name, func(t *testing.T) {
			t.Parallel()
			ts := newTestServer(t, ServerConfig{})
			add := func() (id string, p Project) {
				id = addProject(t, ts.m, st.build(t))
				return id, ts.m.Projects()[slices.IndexFunc(ts.m.Projects(), func(p Project) bool { return p.ID == id })]
			}
			id, p := add()
			if !slices.Equal(p.Unavailable, st.unavailable) {
				t.Errorf("project unavailable = %v, want %v", p.Unavailable, st.unavailable)
			}
			list, err := ts.m.ProjectBranches(t.Context(), id)
			noErr(t, err)
			got := map[string][]string{}
			for _, b := range list.Branches {
				if b.Unavailable != nil {
					got[b.Name] = b.Unavailable
				}
			}
			if fmt.Sprint(got) != fmt.Sprint(cmpOrMap(st.rows)) {
				t.Errorf("branches unavailable = %v, want %v", got, st.rows)
			}

			// try asks for place on a fresh copy of the state, and checks the
			// answer against what was reported: offered must work.
			try := func(what string, offered bool, need fetchNeed, place string) {
				id, _ := add()
				code, sum, no := createWithPlace(t, ts, id, place)
				worked := code == http.StatusCreated
				t.Logf("MATRIX | %s | %s | offered=%t | %d %s", st.name, what, offered, code, no.Error)
				switch {
				case st.offline && st.copied && need == needsCopy:
					// It works, and the Thread says that this may be old.
					note := ""
					if worked {
						note = placeOf(ts.m, sum.ID).CopyNote
					}
					if !strings.HasPrefix(note, "UAM could not fetch origin/main. This worktree starts from the last copy on this machine") {
						t.Errorf("%s from the copy answered %d %s, note %q", what, code, no.Error, note)
					}
				case st.offline && need != needsNothing:
					// Offered, since nothing local knows the remote is gone:
					// the answer says what to do instead.
					if worked || offered && !saysWhatInstead.MatchString(no.Error) {
						t.Errorf("%s without its remote answered %d %s", what, code, no.Error)
					}
				case worked != offered:
					t.Errorf("%s: offered=%t, but the service answered %d %s", what, offered, code, no.Error)
				}
			}
			off := func(list []string, option string) bool { return slices.Contains(list, option) }
			try("folder: new branch", !off(p.Unavailable, optionBranch), needsNothing, `{"mode":"branch"}`)
			try("worktree: new branch", !off(p.Unavailable, optionWorktree), needsNothing, `{"mode":"worktree"}`)
			base := ""
			if p.Branch != "" {
				base = `"base":"` + p.Branch + `",`
			}
			try("worktree: new branch from origin", !off(p.Unavailable, optionWorktreeRemote), needsCopy, `{"mode":"worktree",`+base+`"remote":true}`)
			for _, b := range list.Branches {
				name, remote, need := b.Name, "", needsNothing
				if b.Remote {
					remote, need = `,"remote":true`, needsFetch
				}
				place := `"branch":"` + name + `"` + remote + `}`
				// The menu's own guard: changed files keep the folder on its branch.
				dirty := list.Uncommitted > 0 && (b.Remote || name != p.Branch)
				try("folder: switch to "+name, !off(p.Unavailable, optionSwitch) && !off(b.Unavailable, optionSwitch) && !dirty, needsNothing, `{"mode":"switch",`+place)
				try("worktree: on "+name, !off(p.Unavailable, optionWorktree) && !off(b.Unavailable, optionWorktree), need, `{"mode":"worktree",`+place)
			}

			w := ts.do(http.MethodPost, "/api/projects/"+id+"/branch-link/detect", "", withCookie(ts))
			t.Logf("MATRIX | %s | detect branch link | offered=%t | %d %s", st.name, !off(p.Unavailable, optionDetectLink), w.Code, strings.TrimSpace(w.Body.String()))
			if (w.Code == http.StatusOK) == off(p.Unavailable, optionDetectLink) {
				t.Errorf("detect: unavailable=%t, but the service answered %d %s", off(p.Unavailable, optionDetectLink), w.Code, w.Body)
			}
		})
	}
}

// cmpOrMap is m, or an empty map for nil, so the two print alike.
func cmpOrMap(m map[string][]string) map[string][]string {
	if m == nil {
		return map[string][]string{}
	}
	return m
}
