package web

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestRemoteAddressesAgreeOnThePort(t *testing.T) {
	t.Parallel()
	const origin = "git@gitlab.example.com:o/r.git"
	for address, same := range map[string]bool{
		"ssh://git@gitlab.example.com/o/r.git":      true,
		"ssh://git@gitlab.example.com:22/o/r.git":   true,
		"https://gitlab.example.com/o/r":            true,
		"ssh://git@gitlab.example.com:2223/o/r.git": false,
		"https://gitlab.example.com:8443/o/r":       false,
	} {
		if sameRepository(origin, address) != same || sameRepository(address, origin) != same {
			t.Errorf("same repository at %s = %v", address, !same)
		}
	}
	h := newShipHost(t, false)
	mergedOnHost(t, h)
	r := h.goneHere()
	gitIn(t, h.repo, "config", "ssh.variant", "ssh")
	gitIn(t, h.repo, "remote", "set-url", "--push", "origin", "ssh://git@gitlab.example.com:2223/o/r.git")
	if got, _ := h.m.deleteRemoteBranch(t.Context(), r); got != remoteRefused || !h.onRemote(h.branch) {
		t.Fatalf("another port = %v", got)
	}
	gitIn(t, h.repo, "remote", "set-url", "--push", "origin", origin)
	if got, err := h.m.deleteRemoteBranch(t.Context(), r); got != remoteGone || err != nil || h.onRemote(h.branch) {
		t.Fatalf("same port = %v, %v", got, err)
	}
}

func TestReadRemoteDelete(t *testing.T) {
	t.Parallel()
	for command, want := range map[string]remoteDelete{
		"git push origin --delete a":                          {"/repo", "origin", []string{"a"}},
		"git push -d origin a b a":                            {"/repo", "origin", []string{"a", "b"}},
		"git push --quiet origin :a :refs/heads/b":            {"/repo", "origin", []string{"a", "b"}},
		`/usr/bin/git -C sub push fork -q -d 'refs/heads/a'`:  {"/repo/sub", "fork", []string{"a"}},
		"git -C /other push origin --delete 'odd name' # why": {"/other", "origin", []string{"odd name"}},
	} {
		if got, ok := readRemoteDelete(shellUse(command), "/repo"); !ok || got.dir != want.dir || got.remote != want.remote || !slices.Equal(got.branches, want.branches) {
			t.Errorf("%s = %+v, %v", command, got, ok)
		}
	}
	many := "git push origin --delete"
	for i := range maxRemoteDeletes + 1 {
		many += fmt.Sprintf(" b%d", i)
	}
	for _, command := range []string{
		"", "git push origin", "git push --delete a", "git push origin --delete", many, "git push origin --delete a; true", "git push origin --delete a && git push origin main",
		"git push origin --delete a | tail -1", "git push origin --delete a 2>&1", "git push origin --delete a &", "! git push origin --delete a",
		"GIT_DIR=/other git push origin --delete a", "git push origin --delete $b", "git push origin --delete \"$(cat list)\"", "for b in a; do git push origin --delete $b; done",
		"git -c remote.origin.url=/other push origin --delete a", "git --git-dir=/other push origin --delete a", "git push --all origin --delete a", "git push origin --delete a --tags",
		"git push origin main :a", "git push origin --delete :a", "git push origin :", "git push origin --delete refs/tags/v1", "git push origin :refs/tags/v1",
		"env git push origin --delete a", "git push --receive-pack=x origin --delete a", "git push origin --delete 'a", "git fetch origin a b",
	} {
		if got, ok := readRemoteDelete(shellUse(command), "/repo"); ok {
			t.Errorf("%s was read as %+v", command, got)
		}
	}
	if _, ok := readRemoteDelete(agentapi.ToolUse{Tool: "read_bash", Args: map[string]any{"command": "git push origin --delete a"}}, "/repo"); ok {
		t.Error("a call of another tool was read as a command")
	}
}

// yolo makes h's Thread the owner's Allow all Thread.
func (h *shipHost) yolo() approvalFixture {
	setSession(h.m, h.id, func(s *webSession) { s.mode = store.ModeYolo })
	return approvalFixture{h.m, budgetSession(h.t, h.m, h.id), h.conv, h.wt}
}

// delete is the guard's answer to command: the command to run, or the refusal.
func (f approvalFixture) delete(t *testing.T, command string) (run, deny string) {
	t.Helper()
	use := shellUse(command)
	use.ToolCallID = mustUUID(t)
	out := f.m.preToolUse(t.Context(), f.s, use)
	if out.Deny == "" {
		run, _ = out.Args["command"].(string)
		if run == "" || !strings.Contains(out.Context, "merged") || use.Args["command"] != command {
			t.Fatalf("%s went on as %+v", command, out)
		}
	}
	return run, out.Deny
}

// old makes a branch on the host whose commit is in the default branch.
func (h *shipHost) old(name string) {
	h.t.Helper()
	gitIn(h.t, h.bare, "branch", name, "main~1")
}

// Every spelling of the deletion goes for merged branches: one that the host
// squashed, and one whose commit is in the default branch. It runs in the
// repository that was read, wherever the shell stands.
func TestAgentDeletesMergedBranchesOnTheRemote(t *testing.T) {
	t.Parallel()
	for _, form := range []string{"git push origin --delete %s %s", "git push -d origin %s %s", "git push origin :%s :refs/heads/%s"} {
		t.Run(form, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				mergedOnHost(t, h) // the default branch is newer there than here
				h.old("old/one")
				f := h.yolo()
				run, deny := f.delete(t, fmt.Sprintf(form, h.branch, "old/one"))
				if deny != "" {
					t.Fatal(deny)
				}
				if !h.onRemote(h.branch) || !h.onRemote("old/one") {
					t.Fatal("the check itself deleted a branch")
				}
				runApprovedGit(t, t.TempDir(), run)
				if h.onRemote(h.branch) || h.onRemote("old/one") || !h.onRemote("main") || !branchExists(t, h.repo, h.branch) {
					t.Fatalf("after %s: %s", run, gitOutput(t, h.bare, "branch"))
				}
			})
		})
	}
}

// A commit pushed between the check and the command keeps the branch.
func TestRemoteBranchThatMovesAfterTheCheckStays(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	run, deny := h.yolo().delete(t, "git push origin --delete "+h.branch)
	if deny != "" {
		t.Fatal(deny)
	}
	h.onHost(h.branch, func(dir string) { commitFile(t, dir, "late.txt", "late\n") })
	if out, err := exec.CommandContext(t.Context(), "bash", "-c", run).CombinedOutput(); err == nil || !strings.Contains(string(out), "stale info") || !h.onRemote(h.branch) {
		t.Fatalf("push = %v, %s", err, out)
	}
}

// The answers about requests are of the repository that origin named before them. When
// it names another one after them, they say nothing of the branch that goes.
func TestRemoteBranchStaysWhenOriginChanges(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	h.set(func(h *shipHost) {
		h.heard = func(line string) {
			if strings.HasPrefix(line, "pr list") {
				gitIn(t, h.repo, "remote", "set-url", "origin", "git@github.com:o/another.git")
			}
		}
	})
	if run, deny := h.yolo().delete(t, "git push origin --delete "+h.branch); run != "" || !strings.Contains(deny, "UAM only asks the Git host of origin") {
		t.Fatalf("ran %q, refusal = %q", run, deny)
	}
}

// What keeps a branch, and that the refusal names the reason and the next
// step. ask is set when the owner can approve it.
func TestAgentKeepsBranchesOnTheRemote(t *testing.T) {
	t.Parallel()
	other := func(t *testing.T, h *shipHost, dir string, change func(*webSession)) {
		project := summaryOf(t, h.m, h.id).ProjectID
		if dir != h.repo {
			p, err := h.m.AddProject(dir, "")
			noErr(t, err)
			project = p.ID
		}
		sum, err := h.m.Create(CreateRequest{ProjectID: project, Provider: "fake", Name: "Other work"})
		noErr(t, err)
		setSession(h.m, sum.ID, change)
	}
	clone := func(t *testing.T, h *shipHost, url string) string {
		dir := filepath.Join(t.TempDir(), "clone")
		gitIn(t, h.repo, "clone", "-q", h.bare, dir)
		gitIn(t, dir, "remote", "set-url", "origin", url)
		return dir
	}
	for name, tc := range map[string]struct {
		setup   func(t *testing.T, h *shipHost)
		command string
		want    string // "" when it may go
		ask     bool
	}{
		"not merged":             {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.state = "" }) }, want: "main does not have its last commit.", ask: true},
		"merged from a fork":     {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.fork = true }) }, want: "main does not have its last commit.", ask: true},
		"closed without a merge": {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.state = "closed" }) }, want: "main does not have its last commit.", ask: true},
		"moved after the merge": {setup: func(t *testing.T, h *shipHost) {
			h.onHost(h.branch, func(dir string) { commitFile(t, dir, "after.txt", "after\n") })
		}, want: "it moved after ", ask: true},
		"another request is open, which the list of all leaves out": {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.second, h.hidden = true, true }) }, want: "14 is open", ask: true},
		"another request is open":                                   {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.second = true }) }, want: "14 is open", ask: true},
		"a request merges into it":                                  {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.onTop = true }) }, want: "20 merges into it", ask: true},
		"the host is silent":                                        {setup: func(t *testing.T, h *shipHost) { h.set(func(h *shipHost) { h.fail["pr list"] = errors.New("down") }) }, want: "the Git host did not answer", ask: true},
		"the default branch":                                        {command: "git push origin --delete main", want: `"main" stays: it is the default branch`},
		"no such branch":                                            {command: "git push origin --delete gone", want: `"gone" stays: there is no such branch`},
		"a tag":                                                     {setup: func(t *testing.T, h *shipHost) { gitIn(t, h.bare, "tag", "v1", "main") }, command: "git push origin --delete v1", want: `"v1" stays: there is no such branch`},
		"one of two":                                                {setup: func(t *testing.T, h *shipHost) { h.old("old") }, command: "git push origin --delete old main", want: `nothing was deleted. "main" stays`},
		"no branch name":                                            {command: "git push origin --delete 'a*'", want: "is not a branch name"},
		"no such remote":                                            {command: "git push elsewhere --delete a", want: "has no remote"},
		"an address for a remote":                                   {command: "git push git@github.com:o/r.git --delete a", want: "has no remote"},
		"not a repository":                                          {command: "git -C / push origin --delete a", want: "could not read a Git repository"},
		"a name the shell computes":                                 {command: `for b in a b; do git push origin ":$b"; done`, want: "name each branch: run git push <remote> --delete <branch> alone"},
		"beside another command":                                    {command: "git push origin --delete a && echo done", want: "alone in one bash call"},
		"the remote does not answer":                                {setup: func(t *testing.T, h *shipHost) { gitIn(t, h.repo, "config", "core.sshCommand", "false") }, want: "did not answer"},
		"the default is not known":                                  {setup: func(t *testing.T, h *shipHost) { gitIn(t, h.bare, "update-ref", "--no-deref", "HEAD", "main") }, want: "does not say which branch is its default"},
		"it pushes to somewhere else":                               {setup: func(t *testing.T, h *shipHost) { gitIn(t, h.repo, "remote", "set-url", "--push", "origin", h.bare) }, want: "pushes to another"},
		"a thread in this repository": {setup: func(t *testing.T, h *shipHost) {
			other(t, h, h.repo, func(s *webSession) { s.folder.branch = h.branch })
		}, want: "“Other work” works on it"},
		"a thread in another clone": {setup: func(t *testing.T, h *shipHost) {
			url := gitOutput(t, h.repo, "remote", "get-url", "origin")
			other(t, h, clone(t, h, url), func(s *webSession) { s.folder.place = &store.WebPlace{Branch: h.branch} })
		}, want: "“Other work” works on it"},
		"a thread in another repository": {setup: func(t *testing.T, h *shipHost) {
			other(t, h, clone(t, h, "git@github.com:o/another.git"), func(s *webSession) { s.folder.branch = h.branch })
		}},
		"a thread that is settled": {setup: func(t *testing.T, h *shipHost) {
			other(t, h, h.repo, func(s *webSession) { s.folder.branch, s.stage = h.branch, StageSettled })
		}},
		"in the default branch, and the host is silent": {setup: func(t *testing.T, h *shipHost) {
			h.old("old")
			h.set(func(h *shipHost) { h.fail["pr list"] = errors.New("down") })
		}, command: "git push origin --delete old", want: "main has its last commit, but the Git host did not answer", ask: true},
		"in the default branch of a remote whose host is not asked": {setup: func(t *testing.T, h *shipHost) {
			h.old("old")
			gitIn(t, h.repo, "remote", "add", "copy", h.bare)
		}, command: "git push copy --delete old", want: "main has its last commit, but UAM only asks the Git host of origin", ask: true},
		"a remote whose host is not asked": {setup: func(t *testing.T, h *shipHost) { gitIn(t, h.repo, "remote", "add", "copy", h.bare) }, command: "git push copy --delete BRANCH", want: "main does not have its last commit, and UAM only asks", ask: true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				mergedOnHost(t, h)
				if tc.setup != nil {
					tc.setup(t, h)
				}
				command := strings.ReplaceAll(tc.command, "BRANCH", h.branch)
				if command == "" {
					command = "git push origin --delete " + h.branch
				}
				_, deny := h.yolo().delete(t, command)
				if (deny == "") != (tc.want == "") || !strings.Contains(deny, tc.want) || strings.Contains(deny, approvalTool.Name) != tc.ask {
					t.Fatalf("refusal = %q", deny)
				}
			})
		})
	}
}

// Only the main agent of the owner's own Allow all Thread gets the check, and
// only for a deletion: nothing else asks the host.
func TestRemoteDeletionIsOnlyForTheOwnersMainAgent(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	h.old("old")
	f := h.yolo()
	asked := h.ran("")
	command := "git push origin --delete old"
	for _, who := range []string{"subagent", "routine", "investigation", "safe", "assisted", "unknown"} {
		setSession(h.m, h.id, func(s *webSession) {
			s.origin.routineID, s.mode, s.modeChange.unknown, s.origin.autoInvestigation = "", store.ModeYolo, who == "unknown", who == "investigation"
			switch who {
			case "routine":
				s.origin.routineID = "routine"
			case "safe", "assisted":
				s.mode = store.Mode(who)
			}
		})
		agent := ""
		if who == "subagent" {
			agent = "child"
		}
		if d := f.deny(t, command, agent); d != pushDeletes {
			t.Errorf("%s: %q", who, d)
		}
	}
	// A child in Allow all may do it as any other Thread.
	setSession(h.m, h.id, func(s *webSession) { s.modeChange.unknown, s.origin.spawnedBy = false, "parent" })
	h.yolo()
	for _, refused := range []string{"git push --mirror origin", "git push --prune origin", "git push --prune origin --delete old"} {
		if d := f.deny(t, refused, ""); !strings.Contains(d, "--mirror and --prune") {
			t.Errorf("%s: %q", refused, d)
		}
	}
	if d := f.deny(t, "git push origin HEAD", ""); d != "" {
		t.Error(d)
	}
	if n := h.ran(""); n != asked {
		t.Fatalf("the host was asked %d times", n-asked)
	}
	if run, d := f.delete(t, command); run == "" {
		t.Fatal(d)
	}
}

// The owner can let a branch go that is not merged: the card says what is only
// there, and the approval holds for this branch as it was shown, once.
func TestOwnerApprovesARemoteBranch(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.push("work.txt", "work\n")
		gitIn(t, h.bare, "update-ref", "refs/heads/spike/a", h.branch)
		h.onHost("spike/a", func(dir string) { commitFile(t, dir, "spike.txt", "spike\n") })
		f := h.yolo()
		const raw = `{"action":"delete_remote_branch","target":"origin/spike/a","reason":"Clean up for the release"}`
		_, deny := f.delete(t, "git push origin --delete spike/a")
		if !strings.Contains(deny, "action delete_remote_branch, target origin/<branch>") {
			t.Fatal(deny)
		}
		var card agentapi.Interaction
		look := func(answer string) func(agentapi.Interaction) {
			return func(ix agentapi.Interaction) { card = ix; f.choose(t, ix, answer) }
		}
		res := f.request(t, raw, "", look("Allow once"))
		_, command, _ := strings.Cut(res.Text, "\n")
		if text := card.Questions[0].Text; res.Failed || !strings.Contains(text, `the branch "spike/a" on the remote "origin"? 1 commit is only there`) || !strings.Contains(text, "main does not have its last commit") ||
			!strings.Contains(card.Detail, "change spike.txt") || strings.Contains(card.Detail, "change work.txt") {
			t.Fatalf("card = %+v, result %+v", card, res)
		}
		if d := f.deny(t, command, ""); d != "" {
			t.Fatal(d)
		}
		if d := f.deny(t, command, ""); d == "" {
			t.Fatal("the approval counted twice")
		}
		// It moves after the answer: neither the guard nor git lets it go.
		res = f.request(t, raw, "", look("Allow once"))
		_, stale, _ := strings.Cut(res.Text, "\n")
		h.onHost("spike/a", func(dir string) { commitFile(t, dir, "more.txt", "more\n") })
		if d := f.deny(t, stale, ""); !strings.Contains(d, "expired") {
			t.Fatalf("a moved branch: %q", d)
		}
		if exec.CommandContext(t.Context(), "bash", "-c", stale).Run() == nil || !h.onRemote("spike/a") {
			t.Fatal("git deleted a branch that moved")
		}
		res = f.request(t, raw, "", look("Allow once"))
		_, command, _ = strings.Cut(res.Text, "\n")
		if d := f.deny(t, command, ""); d != "" {
			t.Fatal(d)
		}
		runApprovedGit(t, t.TempDir(), command)
		if h.onRemote("spike/a") || !h.onRemote(h.branch) {
			t.Fatalf("on the host: %s", gitOutput(t, h.bare, "branch"))
		}
	})
}

// What an approval cannot be asked for, and a decline that holds.
func TestApprovalOfARemoteBranchHasLimits(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	h.old("old")
	gitIn(t, h.repo, "push", "-q", "origin", "feature")
	f := h.yolo()
	ask := func(target string) string {
		return fmt.Sprintf(`{"action":"delete_remote_branch","target":%q,"reason":"Clean up"}`, target)
	}
	for target, want := range map[string]string{
		"origin/main":        "it is the default branch",
		"origin/gone":        "there is no such branch",
		"origin":             "is not a branch name",
		"elsewhere/a":        "has no remote",
		"origin/old":         "needs no approval. Run git push origin --delete old",
		"origin/" + h.branch: "needs no approval",
	} {
		if r := f.request(t, ask(target), "", nil); !r.Failed || !strings.Contains(r.Text, want) {
			t.Errorf("%s: %+v", target, r)
		}
	}
	// Its commit is on a branch here too, so nothing is only there.
	res := f.request(t, ask("origin/feature"), "", func(ix agentapi.Interaction) {
		if !strings.Contains(ix.Questions[0].Text, "Another branch or a tag here has all its commits.") {
			t.Errorf("card = %+v", ix)
		}
		f.choose(t, ix, "Decline")
	})
	if !res.Failed {
		t.Fatalf("declined = %+v", res)
	}
	// The owner's no holds, also once it is merged.
	h.onHost("main", func(dir string) { gitIn(t, dir, "merge", "-q", "-m", "merge", "origin/feature") })
	if _, deny := f.delete(t, "git push origin --delete feature"); !strings.Contains(deny, "the owner declined") {
		t.Fatal(deny)
	}
}

// The card lists a hundred commits and says how many more there are.
func TestApprovalOfALongRemoteBranch(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.set(func(h *shipHost) { h.state = "" })
	tree := gitOutput(t, h.bare, "rev-parse", "main^{tree}")
	tip := h.rev("main")
	for i := range 102 {
		tip = gitOutput(t, h.bare, "commit-tree", "-p", tip, "-m", fmt.Sprintf("step %d", i), tree)
	}
	gitIn(t, h.bare, "branch", "long", tip)
	f := h.yolo()
	f.request(t, `{"action":"delete_remote_branch","target":"origin/long","reason":"Clean up"}`, "", func(ix agentapi.Interaction) {
		if !strings.Contains(ix.Questions[0].Text, "102 commits are only there") || !strings.HasSuffix(ix.Detail, "… and 2 more") || strings.Count(ix.Detail, " step ") != 100 {
			t.Errorf("card = %+v", ix)
		}
		f.choose(t, ix, "Decline")
	})
}

// A mode the owner changes while uam asks the host counts at once.
func TestRemoteDeletionEndsWithAllowAll(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	mergedOnHost(t, h)
	f := h.yolo()
	h.m.useGH(t, func(_ context.Context, _ string, args ...string) (string, error) {
		setSession(h.m, h.id, func(s *webSession) { s.mode = store.ModeSafe })
		return h.gh(args)
	})
	if d := f.deny(t, "git push origin --delete "+h.branch, ""); d != pushDeletes {
		t.Fatalf("refusal = %q", d)
	}
}
