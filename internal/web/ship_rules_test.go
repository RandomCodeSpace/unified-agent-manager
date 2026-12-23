package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Ship has a switch, off by default: off, no Thread can ship and the refusal
// names the switch; a Ship that runs goes on when it goes off, and can still
// be stopped. The switch is kept across a restart.
func TestShipSwitch(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	patch := func(body string, code int) {
		t.Helper()
		h.ts.want(t, code, http.MethodPatch, "/api/settings", body, withCookie(h.ts))
	}
	patch(`{"ship":false}`, http.StatusOK)
	path := "/api/sessions/" + h.id + "/ship"
	if sum := summaryOf(t, h.m, h.id); sum.ShipBase != "" {
		t.Fatalf("off: ship base = %q", sum.ShipBase)
	}
	if body := h.ts.want(t, http.StatusConflict, http.MethodPost, path, `{"merge":true}`, withCookie(h.ts)).Body.String(); !strings.Contains(body, "Turn on Ship under Settings › Threads › Pipelines & reviews") {
		t.Fatalf("off: %s", body)
	}
	patch(`{"ship":null}`, http.StatusBadRequest)
	sub, _, err := h.m.Subscribe("")
	noErr(t, err)
	defer h.m.Unsubscribe(sub)
	patch(`{"ship":true}`, http.StatusOK)
	// The open pages learn that the Thread can ship now.
	if sum := nextSession(t, sub); sum.ID != h.id || sum.ShipBase != "main" {
		t.Fatalf("on: %s ships into %q", sum.ID, sum.ShipBase)
	}
	h.set(func(h *shipHost) { h.checks = "running" })
	h.ship(true)
	patch(`{"ship":false}`, http.StatusOK)
	h.openRequest()
	h.want(shipChecks, "")
	if sum := summaryOf(t, h.m, h.id); sum.ShipBase != "" {
		t.Fatalf("off again: ship base = %q", sum.ShipBase)
	}
	h.ts.want(t, http.StatusOK, http.MethodPost, path+"/stop", "", withCookie(h.ts))
	if v := h.view(); v != (ShipView{}) {
		t.Fatalf("after Stop shipping = %+v", v)
	}
	patch(`{"ship":true}`, http.StatusOK)
	st := h.m.store
	noErr(t, h.m.Shutdown(context.Background()))
	if m := startManager(t, st, agenttest.NewProvider("fake", allCaps)); !m.Settings().Ship {
		t.Fatal("the switch was not kept")
	}
}

// A turn that ends has the loop read the running Ships at once.
func TestShipLoopWakesAtATurnsEnd(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.set(func(h *shipHost) { h.state, h.checks = "opened", "running" })
	h.push("work.txt", "work\n")
	h.ship(true)
	h.m.review.first, h.m.review.every = 1<<40, 1<<40
	h.m.wg.Add(1)
	go h.m.supervise("test loop", h.m.githubLoop)
	h.conv.EmitTurn(agentapi.TurnWorking, "")
	h.conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the request to be read", func() bool { return h.ran("pr view 12") > 0 })
}

// opened is a Ship whose request is open with its checks as given, and old
// enough that a missing check counts.
func (h *shipHost) opened(checks string) {
	h.t.Helper()
	h.set(func(h *shipHost) { h.checks = checks })
	h.ship(true)
	h.openRequest()
	h.want(shipChecks, "")
	h.later(shipGrace)
}

func (h *shipHost) merges() int { return h.ran("pr merge") + h.ran("mr merge") }

func (h *shipHost) local() string { return gitOutput(h.t, h.wt, "rev-parse", "HEAD") }

// Without branch protection GitHub decides nothing about reviews: a writer's
// latest review that asks for changes still holds the merge.
func TestShipWaitsWhileChangesAreRequested(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.opened("running")
	h.set(func(h *shipHost) { h.checks, h.asks = "success", "CHANGES_REQUESTED" })
	h.want(shipWaiting, shipDiscussions)
	if h.merges() != 0 {
		t.Fatal("merged over a review that asks for changes")
	}
	h.set(func(h *shipHost) { h.asks = "APPROVED" })
	h.m.shipPass(t.Context())
	if v := h.view(); v.State != shipMerged {
		t.Fatalf("ship = %+v", v)
	}
}

// Commits someone else put on the request are neither merged nor brought
// here: the owner is told how many. A new click accepts that head, and only
// that one.
func TestShipAsksAboutCommitsOfOthers(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.opened("running")
		before := h.local()
		theirs := func(name string) {
			h.set(func(h *shipHost) {
				h.onHost(h.branch, func(dir string) { commitFile(t, dir, name, "theirs\n") })
				h.checks = "success"
			})
		}
		theirs("one.txt")
		theirs("two.txt")
		h.want(shipNeedsYou, "2 new commits on the request are not from this Thread")
		h.later(shipGrace)
		h.want(shipNeedsYou, "2 new commits on the request are not from this Thread")
		if h.local() != before || h.merges() != 0 {
			t.Fatalf("moved to %s, %d merges", h.local(), h.merges())
		}
		h.ship(true)
		if len(sentTexts(h.conv)) != 1 {
			t.Fatalf("a message for a request that is open: %q", sentTexts(h.conv))
		}
		h.set(func(h *shipHost) { h.checks = "running" })
		h.want(shipChecks, "")
		if h.local() != h.rev("refs/heads/"+h.branch) {
			t.Fatal("the accepted head was not brought here")
		}
		theirs("three.txt")
		h.want(shipNeedsYou, "1 new commit on the request is not from this Thread")
		h.ship(true)
		h.later(shipGrace)
		h.m.shipPass(t.Context())
		h.later(shipGrace)
		h.m.shipPass(t.Context())
		if v := h.view(); v.State != shipMerged {
			t.Fatalf("ship = %+v", v)
		}
	})
}

// An update uam asked for is the Thread's own; a commit on top of it, and on
// GitHub a merge that holds more than its two sides, are not.
func TestShipTellsAnUpdateFromOtherCommits(t *testing.T) {
	t.Parallel()
	for name, more := range map[string]func(t *testing.T, dir string){
		"a commit on top": func(t *testing.T, dir string) { commitFile(t, dir, "theirs.txt", "theirs\n") },
		"a changed merge": func(t *testing.T, dir string) {
			writeRepoFile(t, dir, "theirs.txt", "theirs\n")
			gitIn(t, dir, "add", "theirs.txt")
			gitIn(t, dir, "commit", "-q", "--amend", "--no-edit")
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				h.opened("running")
				before := h.local()
				h.set(func(h *shipHost) {
					h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
					h.status = "need_rebase"
				})
				h.m.shipPass(t.Context())
				h.set(func(h *shipHost) { h.onHost(h.branch, func(dir string) { more(t, dir) }) })
				h.want(shipNeedsYou, "1 new commit on the request is not from this Thread")
				if h.local() != before {
					t.Fatal("brought another's commit here")
				}
			})
		})
	}
}

// Changed files that are not committed when the merge is due are asked about
// once, by name; a set the agent leaves as it is does not stop the merge, and
// neither do files git does not track.
func TestShipAsksOnceAboutChangedFiles(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.opened("running")
		writeRepoFile(t, h.wt, "README.md", "# changed\n")
		writeRepoFile(t, h.wt, "docs/guide.md", "changed\n")
		writeRepoFile(t, h.wt, "junk.log", "junk\n")
		h.set(func(h *shipHost) { h.checks = "success" })
		h.m.shipPass(t.Context())
		if v := h.view(); v.State != shipFixing || v.Reason != "files" || v.Round != 1 || h.merges() != 0 {
			t.Fatalf("ship = %+v, %d merges", v, h.merges())
		}
		text := h.turn(2, nil)
		if !strings.Contains(text, "These changed files are not in the request") || !strings.Contains(text, "\n> README.md\n> docs/guide.md") || strings.Contains(text, "junk.log") {
			t.Fatalf("message = %s", text)
		}
		h.m.shipPass(t.Context())
		if v := h.view(); v.State != shipMerged || len(sentTexts(h.conv)) != 2 {
			t.Fatalf("ship = %+v, messages %q", v, sentTexts(h.conv))
		}
	})
	t.Run("untracked alone", func(t *testing.T) {
		t.Parallel()
		h := newShipHost(t, false)
		h.opened("running")
		writeRepoFile(t, h.wt, "junk.log", "junk\n")
		h.set(func(h *shipHost) { h.checks = "success" })
		h.m.shipPass(t.Context())
		if v := h.view(); v.State != shipMerged || len(sentTexts(h.conv)) != 1 {
			t.Fatalf("ship = %+v, messages %q", v, sentTexts(h.conv))
		}
	})
}

// GitHub can report one fast check before the others start: a new head waits
// even when all it has passed. GitLab's pipeline counts for its own commit
// only.
func TestShipWaitsForTheHeadsOwnChecks(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.ship(true)
	h.openRequest()
	h.want(shipChecks, "")
	if h.merges() != 0 {
		t.Fatal("merged before the other checks could start")
	}
	h.later(shipGrace)
	h.m.shipPass(t.Context())
	if v := h.view(); v.State != shipMerged {
		t.Fatalf("ship = %+v", v)
	}
	lab := newShipHost(t, false)
	lab.set(func(h *shipHost) { h.other = strings.Repeat("a", 40) })
	lab.ship(true)
	lab.openRequest()
	lab.want(shipChecks, "")
	if lab.merges() != 0 {
		t.Fatal("merged on another commit's pipeline")
	}
}

// Moving the branch here never replaces a file git does not track, an ignored
// one either: the checkout stays, and the request goes on without it.
func TestShipKeepsIgnoredFiles(t *testing.T) {
	t.Parallel()
	for name, there := range map[string]string{"the same file": "data", "a folder in its place": "data/new.txt"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bothHosts(t, func(t *testing.T, h *shipHost) {
				noErr(t, os.WriteFile(filepath.Join(h.repo, ".git", "info", "exclude"), []byte("/data\n"), 0o600))
				h.opened("running")
				writeRepoFile(t, h.wt, "data", "only here\n")
				before := h.local()
				h.set(func(h *shipHost) {
					h.onHost("main", func(dir string) {
						writeRepoFile(t, dir, there, "from the base\n")
						gitIn(t, dir, "add", "-f", there)
						gitIn(t, dir, "commit", "-q", "-m", "data")
					})
					h.status = "need_rebase"
				})
				h.want(shipChecks, "")
				if got, err := os.ReadFile(filepath.Join(h.wt, "data")); err != nil || string(got) != "only here\n" || h.local() != before {
					t.Fatalf("the ignored file = %q, %v; at %s, was %s", got, err, h.local(), before)
				}
				h.later(shipGrace)
				h.set(func(h *shipHost) { h.checks = "success" })
				h.m.shipPass(t.Context())
				if v := h.view(); v.State != shipMerged {
					t.Fatalf("ship = %+v", v)
				}
			})
		})
	}
}

// A commit the host's update dropped is not left behind here, a refused
// update leaves no head for the proof of the cleanup, and one the host made
// although its answer was lost goes on.
func TestShipLosesNoCommitToAnUpdate(t *testing.T) {
	t.Parallel()
	behind := func(h *shipHost) {
		h.set(func(h *shipHost) {
			h.onHost("main", func(dir string) { commitFile(h.t, dir, "other.txt", "other\n") })
			h.status = "need_rebase"
		})
	}
	updated := func(h *shipHost) []string { return h.m.shipOf(h.id).Updated }
	t.Run("a dropped commit", func(t *testing.T) {
		t.Parallel()
		h := newShipHost(t, false)
		h.opened("running")
		h.push("second.txt", "second\n")
		h.set(func(h *shipHost) { h.lose = true })
		behind(h)
		before := h.local()
		h.m.shipPass(t.Context())
		h.want(shipNeedsYou, "1 commit here is not in the request after its update")
		if h.local() != before {
			t.Fatal("left a commit behind")
		}
	})
	t.Run("refused", func(t *testing.T) {
		t.Parallel()
		bothHosts(t, func(t *testing.T, h *shipHost) {
			h.opened("running")
			h.set(func(h *shipHost) {
				h.fail["mr rebase"], h.fail["api --method PUT"] = errors.New("not allowed"), errors.New("not allowed")
			})
			behind(h)
			h.want(shipChecks, "")
			if got := updated(h); len(got) != 0 {
				t.Fatalf("a refused update is remembered as made: %q", got)
			}
		})
	})
	t.Run("answer lost", func(t *testing.T) {
		t.Parallel()
		h := newShipHost(t, false)
		h.opened("running")
		h.set(func(h *shipHost) { h.fail["mr rebase"] = errors.New("signal: killed") })
		behind(h)
		before := h.local()
		h.want(shipChecks, "")
		h.set(func(h *shipHost) { h.update() })
		h.want(shipChecks, "")
		if h.local() != h.rev("refs/heads/"+h.branch) || !slices.Equal(updated(h), []string{before}) {
			t.Fatalf("at %s, updated %q", h.local(), updated(h))
		}
	})
	t.Run("after a merge of the base", func(t *testing.T) {
		t.Parallel()
		h := newShipHost(t, false)
		h.opened("running")
		h.set(func(h *shipHost) {
			h.onHost("main", func(dir string) { commitFile(t, dir, "first.txt", "first\n") })
		})
		gitIn(t, h.wt, "fetch", "-q", "origin")
		gitIn(t, h.wt, "merge", "-q", "--no-ff", "-m", "merge the base", "origin/main")
		gitIn(t, h.wt, "push", "-q", "origin", h.branch)
		h.want(shipChecks, "")
		behind(h)
		h.want(shipChecks, "")
		if h.local() != h.rev("refs/heads/"+h.branch) {
			t.Fatalf("ship = %+v", h.view())
		}
	})
}

// ask raises a permission request for command in folder cwd and says whether
// the Ship allowed it; one it left to the owner is denied.
func (h *shipHost) ask(id, command, cwd string) bool {
	h.t.Helper()
	h.conv.EmitInteraction(agentapi.Interaction{
		ID: id, Kind: agentapi.InteractionPermission, Title: "Run shell command", Command: command, Cwd: cwd, State: agentapi.InteractionPending,
		Options: []agentapi.Option{{ID: "once", Label: "Allow once", AllowOnce: true}, {ID: "deny", Label: "Deny", Reject: true}},
	})
	allowed := false
	waitUntil(h.t, "the request "+command, func() bool {
		d := detail(h.t, h.m, h.id)
		i := slices.IndexFunc(d.Interactions, func(ix agentapi.Interaction) bool { return ix.ID == id })
		if i < 0 {
			return false
		}
		ix := d.Interactions[i]
		allowed = ix.State == agentapi.InteractionAnswered && ix.Resolution == shipResolution
		return allowed || ix.State == agentapi.InteractionPending && !ix.Auto
	})
	if !allowed {
		if _, err := h.m.Answer(h.id, id, agentapi.Answer{Decision: "deny"}); err != nil {
			h.t.Fatal(err)
		}
	}
	return allowed
}

// In Safe and in Assisted the click allows the plain commands of a Ship in
// the Thread's own folder: no option of git add beyond the listed ones, no
// text from a file outside, and no request without its two branches.
func TestShipAllowsOnlyItsOwnCommands(t *testing.T) {
	t.Parallel()
	for _, mode := range []store.Mode{store.ModeSafe, store.ModeAssisted} {
		t.Run(string(mode), func(t *testing.T) {
			t.Parallel()
			h := newShipHost(t, true)
			h.m.mu.Lock()
			h.m.sessions[h.id].mode = mode
			h.m.mu.Unlock()
			outside := t.TempDir()
			writeRepoFile(t, outside, "private.md", "private\n")
			writeRepoFile(t, h.wt, "notes.md", "It adds work.\n")
			writeRepoFile(t, h.wt, "docs/notes.md", "It adds work.\n")
			noErr(t, os.Symlink(filepath.Join(outside, "private.md"), filepath.Join(h.wt, "link.md")))
			noErr(t, os.Symlink("notes.md", filepath.Join(h.wt, "near.md")))
			noErr(t, os.Symlink(outside, filepath.Join(h.wt, "away")))
			create := "gh pr create --base main --head " + h.branch + " --title T"
			h.ship(true)
			h.turn(1, func() {
				for i, tc := range []struct {
					command, cwd string
					want         bool
				}{
					{"git push -u origin " + h.branch, h.wt, true},
					{"git push -u origin " + h.branch, filepath.Join(h.wt, "docs"), true},
					{"git push -u origin " + h.branch, "", false},
					{"git push -u origin " + h.branch, h.repo, false},
					{"git push -u origin " + h.branch, outside, false},
					{"git push -u origin " + h.branch, filepath.Join(h.wt, "away"), false},
					{"git add -A", h.wt, true},
					{"git add -v --update -- work.txt -odd", h.wt, true},
					{"git add work.txt docs", h.wt, true},
					{"git add --pathspec-from-file=notes.md", h.wt, false},
					{"git add -f work.txt", h.wt, false},
					{"git add -p", h.wt, false},
					{create + " --body 'It is.'", h.wt, true},
					{create + " --body-file notes.md", h.wt, true},
					{create + " --body-file near.md", h.wt, true},
					{create + " --body-file notes.md", filepath.Join(h.wt, "docs"), true},
					{create + " --body-file link.md", h.wt, false},
					{create + " --body-file away/private.md", h.wt, false},
					{create + " --body-file '~/notes.md'", h.wt, false},
					{create + " --body-file ~/notes.md", h.wt, false},
					{create + " --body-file " + filepath.Join(h.wt, "notes.md"), h.wt, false},
					{create + " --body-file ../notes.md", filepath.Join(h.wt, "docs"), false},
					{create + " --body-file missing.md", h.wt, false},
					{"gh pr create --base main --title T --body B", h.wt, false},
					{"gh pr create --head " + h.branch + " --title T --body B", h.wt, false},
					{"glab mr create --target-branch main --source-branch " + h.branch + " --title T --description D --yes", h.wt, true},
					{"glab mr create --target-branch main --title T --description D --yes", h.wt, false},
				} {
					if got := h.ask(fmt.Sprintf("p%d", i), tc.command, tc.cwd); got != tc.want {
						t.Errorf("%s in %q: allowed %v", tc.command, tc.cwd, got)
					}
				}
			})
		})
	}
	// The message says the command as the rule wants it.
	for _, github := range []bool{true, false} {
		h := newShipHost(t, github)
		h.ship(true)
		want := "`glab mr create --target-branch main --source-branch " + h.branch + " --yes`"
		if github {
			want = "`gh pr create --base main --head " + h.branch + "`"
		}
		if text := h.turn(1, nil); !strings.Contains(text, want) {
			t.Errorf("message = %s", text)
		}
	}
}
