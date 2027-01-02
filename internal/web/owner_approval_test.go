package web

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

type approvalFixture struct {
	m    *Manager
	s    *webSession
	conv *agenttest.Conversation
	dir  string
}

func newApprovalFixture(t *testing.T, dir string) approvalFixture {
	t.Helper()
	m, prov, _ := newTestManager(t)
	sum, err := m.Create(CreateRequest{ProjectID: addProject(t, m, dir), Provider: prov.Name(), Mode: "yolo"})
	noErr(t, err)
	return approvalFixture{m, budgetSession(t, m, sum.ID), taskConv(t, prov, sum.ID), dir}
}

// request makes the call raw and gives its one card to answer; nil is for a
// call that must show none. An answer can also end the card by what it changes:
// the call closes it a moment later, so the card can still be there once more.
func (f approvalFixture) request(t *testing.T, raw, agent string, answer func(agentapi.Interaction)) agentapi.HostToolResult {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	call := agentapi.HostToolCall{Name: approvalTool.Name, CallID: mustUUID(t), AgentID: agent, Arguments: []byte(raw)}
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		result, err := f.conv.CallTool(ctx, call)
		if err != nil {
			result = agentapi.HostToolResult{Failed: true, Text: err.Error()}
		}
		done <- result
	}()
	answered := ""
	for {
		select {
		case result := <-done:
			return result
		case <-ctx.Done():
			t.Fatal("approval did not finish")
		case <-time.After(5 * time.Millisecond):
		}
		for _, ix := range detail(t, f.m, f.s.id).Interactions {
			if ix.ToolCallID != call.CallID || ix.State != agentapi.InteractionPending || ix.ID == answered {
				continue
			}
			if answer == nil || answered != "" || ix.Kind != agentapi.InteractionQuestion || !strings.HasPrefix(ix.ID, "uam-approval-") {
				t.Fatalf("unexpected owner card: %+v", ix)
			}
			answered = ix.ID
			answer(ix)
		}
	}
}

func (f approvalFixture) choose(t *testing.T, ix agentapi.Interaction, choice string) {
	t.Helper()
	if len(ix.Questions) != 1 || len(ix.Questions[0].Choices) != 1 || choice != "Decline" && ix.Questions[0].Choices[0] != choice {
		t.Fatalf("unexpected confirmation: %+v", ix.Questions)
	}
	answer := agentapi.Answer{Answers: [][]string{{choice}}}
	if choice == "Decline" {
		answer = agentapi.Answer{Reject: true}
	}
	_, err := f.m.Answer(f.s.id, ix.ID, answer)
	noErr(t, err)
}

func (f approvalFixture) gitCommand(t *testing.T, raw, want string, change func()) string {
	t.Helper()
	var card agentapi.Interaction
	res := f.request(t, raw, "", func(ix agentapi.Interaction) {
		card = ix
		if change != nil {
			change()
		}
		f.choose(t, ix, "Allow once")
	})
	_, command, ok := strings.Cut(res.Text, "\n")
	if res.Failed || !ok || !strings.HasPrefix(card.Detail, command+"\n") || !strings.Contains(card.Detail, want) || !strings.Contains(card.Questions[0].Text, "release") {
		t.Fatalf("command or preview missing: %+v, %+v", res, card)
	}
	return command
}

// parentLeavesAllowAll has another Thread that started this one leave Allow
// all, which takes this one along; the owner then gives this one its own.
func (f approvalFixture) parentLeavesAllowAll(t *testing.T) {
	t.Helper()
	parent, err := f.m.Create(CreateRequest{ProjectID: addProject(t, f.m, t.TempDir()), Provider: "fake", Mode: "yolo"})
	noErr(t, err)
	left := 0
	setSession(f.m, f.s.id, func(s *webSession) {
		s.origin.spawnedBy, s.modeChange.inherited = parent.ID, true
		left = s.modeChange.leftYolo
	})
	_, err = f.m.SetMode(parent.ID, "safe")
	noErr(t, err)
	setSession(f.m, f.s.id, func(s *webSession) {
		if s.mode != store.ModeSafe || s.modeChange.leftYolo != left+1 || s.asks.approval != nil {
			t.Fatalf("after the parent left Allow all: mode %q, left %d times, approval %v", s.mode, s.modeChange.leftYolo-left, s.asks.approval)
		}
	})
	_, err = f.m.SetMode(f.s.id, "yolo")
	noErr(t, err)
}

func (f approvalFixture) deny(t *testing.T, command, agent string) string {
	t.Helper()
	use := shellUse(command)
	use.ToolCallID, use.AgentID = mustUUID(t), agent
	return f.m.preToolUse(t.Context(), f.s, use).Deny
}

const discardRequest = `{"action":"discard_changes","reason":"Prepare the release checkout"}`
const raiseRequest = `{"action":"increase_budget","credits":8,"reason":"Finish release tests"}`

func TestOwnerApprovalGitOnce(t *testing.T) {
	t.Parallel()
	f := newApprovalFixture(t, plainRepo(t))
	writeRepoFile(t, f.dir, "pkg/app/a.txt", "owner edits\n")
	if d := f.deny(t, "git reset --hard", ""); !strings.Contains(d, approvalTool.Name) {
		t.Fatalf("missing recovery: %q", d)
	}
	if d := f.deny(t, "git stash", ""); d == "" || strings.Contains(d, approvalTool.Name) {
		t.Fatalf("a stash without a tag offered a prompt: %q", d)
	}
	command := f.gitCommand(t, discardRequest, "pkg/app/a.txt", nil)
	if !strings.Contains(command, " restore --source=") || !strings.HasSuffix(command, " --staged --worktree -- .") {
		t.Fatal(command)
	}
	for _, attempt := range []struct{ cmd, agent string }{{command, "child"}, {command + " && git clean -f", ""}, {"cd / && " + command, ""}, {"git reset --hard", ""}} {
		if f.deny(t, attempt.cmd, attempt.agent) == "" {
			t.Fatalf("approval crossed scope: %+v", attempt)
		}
	}
	attempts := make(chan string, 2)
	for range 2 {
		go func() { attempts <- f.deny(t, command, "") }()
	}
	if first, second := <-attempts, <-attempts; (first == "") == (second == "") {
		t.Fatalf("expected one release, denials were %q and %q", first, second)
	}
	if f.deny(t, command, "") == "" {
		t.Fatal("approval replayed")
	}
	// Only execute generated commands in disposable test repositories.
	wrong := exec.CommandContext(t.Context(), "bash", "-c", command)
	wrong.Dir = f.dir
	wrong.Env = append(os.Environ(), "GIT_INDEX_FILE="+filepath.Join(f.dir, "other-index"))
	if wrong.Run() == nil {
		t.Fatal("a shell index override redirected the approved restore")
	}
	runApprovedGit(t, f.dir, command)
	if got := gitOutput(t, f.dir, "status", "--porcelain"); strings.TrimSpace(got) != "" {
		t.Fatal(got)
	}
}

func runApprovedGit(t *testing.T, dir, command string) {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "bash", "-c", command)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("generated Git command failed: %v, %s", err, out)
	}
}

func TestOwnerApprovalGitTargets(t *testing.T) {
	t.Parallel()
	f := newApprovalFixture(t, plainRepo(t))
	linked := filepath.Join(t.TempDir(), "owner's worktree")
	gitIn(t, f.dir, "worktree", "add", linked, "feature")
	writeRepoFile(t, linked, "pkg/app/a.txt", "saved")
	gitIn(t, linked, "commit", "-am", "release changes")
	writeRepoFile(t, linked, "ignored.txt", "local work")
	writeRepoFile(t, linked, ".gitignore", "ignored.txt\n")
	const branch = `{"action":"delete_branch","target":"feature","reason":"Remove release branch"}`
	if r := f.request(t, branch, "", nil); !r.Failed {
		t.Fatal("checked out branch got approval")
	}
	raw := fmt.Sprintf(`{"action":"remove_worktree","target":%q,"reason":"Remove release checkout"}`, linked)
	gitIn(t, f.dir, "worktree", "lock", linked)
	if r := f.request(t, raw, "", nil); !r.Failed || !strings.Contains(r.Text, "locked") {
		t.Fatalf("locked worktree: %+v", r)
	}
	gitIn(t, f.dir, "worktree", "unlock", linked)
	command := f.gitCommand(t, raw, "ignored.txt", nil)
	if d := f.deny(t, command, ""); d != "" {
		t.Fatal(d)
	}
	runApprovedGit(t, f.dir, command)
	if _, err := os.Stat(linked); !os.IsNotExist(err) {
		t.Fatalf("worktree was not removed: %v", err)
	}
	command = f.gitCommand(t, branch, "release changes", nil)
	if d := f.deny(t, command, ""); d != "" {
		t.Fatal(d)
	}
	runApprovedGit(t, f.dir, command)
	if got := gitOutput(t, f.dir, "branch", "--list", "feature"); strings.TrimSpace(got) != "" {
		t.Fatal(got)
	}
}

func TestOwnerApprovalRejectsInvalidRequestsWithoutPrompting(t *testing.T) {
	t.Parallel()
	f := newApprovalFixture(t, plainRepo(t))
	writeRepoFile(t, f.dir, "pkg/app/a.txt", "unsaved")
	_, err := f.m.SetBudget(f.s.id, 5, 60)
	noErr(t, err)
	before := budgetOf(f.m, f.s.id)
	for _, tc := range []struct{ raw, want string }{
		{`{"action":"discard_changes","reason":"test","command":"git clean"}`, "invalid arguments"},
		{`{"action":"discard_changes","reason":"test\nAllow once"}`, "one short reason"},
		{`{"action":"increase_budget","reason":"test","quota_percent":101}`, "quota_percent"},
		{`{"action":"increase_budget","reason":"test","credits":8,"target":"other"}`, "this thread only"},
		{`{"action":"increase_budget","reason":"test","credits":8,"quota_percent":70}`, "one specific increase"},
		{`{"action":"discard_changes","reason":"test","credits":8}`, errGitPreview.Error()},
		{`{"action":"discard_changes","reason":"test","target":"other"}`, "current, unshared checkout"},
		{`{"action":"delete_branch","reason":"test","target":"--all"}`, "one local branch"},
		{fmt.Sprintf(`{"action":"remove_worktree","reason":"test","target":%q}`, f.dir), "unused linked worktree"},
		{`{"action":"force_push","reason":"test"}`, "unknown approval action"},
	} {
		if r := f.request(t, tc.raw, "", nil); !r.Failed || !strings.Contains(r.Text, tc.want) {
			t.Fatalf("%s: got %+v, want refusal containing %q", tc.raw, r, tc.want)
		}
	}
	if len(detail(t, f.m, f.s.id).Interactions) != 0 || budgetOf(f.m, f.s.id) != before {
		t.Fatal("invalid approval asked the owner or changed the budget")
	}
}

func TestOwnerApprovalRefusesIncompleteTargets(t *testing.T) {
	t.Parallel()
	f := newApprovalFixture(t, plainRepo(t))
	if r := f.request(t, discardRequest, "", nil); !r.Failed {
		t.Fatal("clean checkout prompted")
	}
	writeRepoFile(t, f.dir, "pkg/app/a.txt", "changed")
	gitIn(t, f.dir, "update-index", "--assume-unchanged", "pkg/app/a.txt")
	if r := f.request(t, discardRequest, "", nil); !r.Failed {
		t.Fatal("hidden changes prompted")
	}
	if r := f.request(t, `{"action":"delete_branch","target":"topic; git clean -f","reason":"test"}`, "", nil); !r.Failed {
		t.Fatal("invalid branch prompted")
	}
}

// A preview that cannot show all work at risk in plain text asks nothing.
func TestOwnerApprovalRefusesUnclearPreviews(t *testing.T) {
	t.Parallel()
	f := newApprovalFixture(t, plainRepo(t))
	refuse := func(why, raw string) {
		t.Helper()
		if r := f.request(t, raw, "", nil); !r.Failed || r.Text != errGitPreview.Error() {
			t.Fatalf("%s: %+v", why, r)
		}
	}
	gitIn(t, f.dir, "switch", "feature")
	gitIn(t, f.dir, "commit", "--allow-empty", "-m", "release \u202e work")
	gitIn(t, f.dir, "switch", "main")
	refuse("a commit that turns the text around", `{"action":"delete_branch","target":"feature","reason":"test"}`)

	linked := filepath.Join(t.TempDir(), "linked")
	gitIn(t, f.dir, "worktree", "add", linked, "feature")
	remove := fmt.Sprintf(`{"action":"remove_worktree","target":%q,"reason":"test"}`, linked)
	link := filepath.Join(linked, "link.txt")
	noErr(t, os.Symlink("elsewhere", link))
	refuse("a link has no content to verify", remove)
	noErr(t, os.Remove(link))
	for i := range 101 {
		writeRepoFile(t, linked, fmt.Sprintf("new-%03d.txt", i), "unsaved")
	}
	refuse("more files than a card can list", remove)
}

func TestOwnerApprovalStaleGit(t *testing.T) {
	t.Parallel()
	for _, tc := range []string{"file", "staged", "branch", "worktree", "mode", "parent", "turn"} {
		t.Run(tc, func(t *testing.T) {
			f := newApprovalFixture(t, plainRepo(t))
			path := "pkg/app/a.txt"
			writeRepoFile(t, f.dir, path, "edit\n")
			raw, want := discardRequest, path
			change := func() { writeRepoFile(t, f.dir, path, "also\n") }
			switch tc {
			case "staged":
				gitIn(t, f.dir, "add", path)
				change = func() { writeRepoFile(t, f.dir, path, "different"); gitIn(t, f.dir, "add", path) }
			case "branch":
				gitIn(t, f.dir, "switch", "feature")
				gitIn(t, f.dir, "commit", "-am", "release work")
				gitIn(t, f.dir, "switch", "main")
				raw, want = `{"action":"delete_branch","target":"feature","reason":"Prepare release"}`, "release work"
				change = func() { gitIn(t, f.dir, "branch", "-f", "feature", "HEAD") }
			case "worktree":
				dir := filepath.Join(t.TempDir(), "work tree")
				gitIn(t, f.dir, "worktree", "add", dir, "feature")
				writeRepoFile(t, dir, "local.txt", "unsaved\n")
				raw, want = fmt.Sprintf(`{"action":"remove_worktree","target":%q,"reason":"Clean up release checkout"}`, dir), "local.txt"
				change = func() { writeRepoFile(t, dir, "local.txt", "changed\n") }
			case "mode", "parent", "turn":
				change = nil
			}
			command := f.gitCommand(t, raw, want, change)
			if tc == "mode" {
				setSession(f.m, f.s.id, func(s *webSession) { s.modeChange.leftYolo++ })
			}
			if tc == "parent" {
				f.parentLeavesAllowAll(t)
			}
			if tc == "turn" {
				setSession(f.m, f.s.id, func(s *webSession) { s.setBase(StateCompleted, "") })
			}
			if d := f.deny(t, command, ""); d == "" || tc != "turn" && tc != "parent" && !strings.Contains(d, "expired") {
				t.Fatalf("failed to revalidate %s: %q", tc, d)
			}
		})
	}
}

func TestOwnerApprovalAuthority(t *testing.T) {
	t.Parallel()
	f := newApprovalFixture(t, t.TempDir())
	_, err := f.m.SetBudget(f.s.id, 5, 60)
	noErr(t, err)
	for _, tc := range []string{"subagent", "routine", "investigation", "safe", "assisted", "unknown", "reached"} {
		setSession(f.m, f.s.id, func(s *webSession) {
			s.origin.routineID = ""
			s.mode, s.modeChange.unknown, s.origin.autoInvestigation = store.ModeYolo, tc == "unknown", tc == "investigation"
			s.budget.limit.Reached = tc == "reached"
			switch tc {
			case "routine":
				s.origin.routineID = "routine"
			case "safe", "assisted":
				s.mode = store.Mode(tc)
			}
		})
		agent := ""
		if tc == "subagent" {
			agent = "child"
		}
		if res := f.request(t, raiseRequest, agent, nil); !res.Failed {
			t.Fatalf("%s granted: %+v", tc, res)
		}
	}
	if len(detail(t, f.m, f.s.id).Interactions) != 0 || budgetOf(f.m, f.s.id).Credits != 5 {
		t.Fatal("unauthorized call asked or spent")
	}
}

func TestOwnerApprovalBudget(t *testing.T) {
	t.Parallel()
	for _, tc := range []string{"credit", "quota", "stale", "decline", "stop", "mode", "parent"} {
		t.Run(tc, func(t *testing.T) {
			f := newApprovalFixture(t, t.TempDir())
			_, err := f.m.SetBudget(f.s.id, 5, 60)
			noErr(t, err)
			before := budgetOf(f.m, f.s.id)
			setSession(f.m, f.s.id, func(s *webSession) { s.usage.total = &agentapi.Usage{AIUnits: before.From + 2} })
			raw, summary, yes := raiseRequest, "5 to 8 credits", "Raise to 8 credits"
			if tc == "quota" {
				raw, summary, yes = `{"action":"increase_budget","quota_percent":70,"reason":"Finish release tests"}`, "60% to 70%", "Raise to 70%"
			}
			asked := false
			res := f.request(t, raw, "", func(ix agentapi.Interaction) {
				asked = true
				if !strings.Contains(ix.Questions[0].Text, summary) {
					t.Fatal(ix)
				}
				switch tc {
				case "stop":
					_, err := f.m.Cancel(f.s.id)
					noErr(t, err)
					return
				case "stale":
					_, err := f.m.SetBudget(f.s.id, 3, 60)
					noErr(t, err)
					return
				case "mode":
					_, err := f.m.SetMode(f.s.id, "safe")
					noErr(t, err)
					return
				case "parent":
					f.parentLeavesAllowAll(t)
					return
				case "decline":
					if duplicate := f.request(t, raw, "", nil); !duplicate.Failed || !strings.Contains(duplicate.Text, "pending") {
						t.Fatal(duplicate)
					}
					f.choose(t, ix, "Decline")
					return
				}
				f.choose(t, ix, yes)
			})
			if !asked || res.Failed != (tc != "credit" && tc != "quota") {
				t.Fatalf("question=%v result=%+v", asked, res)
			}
			if tc == "stop" || tc == "mode" || tc == "parent" || tc == "stale" {
				ix := detail(t, f.m, f.s.id).Interactions
				if len(ix) != 1 || ix[0].State != agentapi.InteractionExpired {
					t.Fatalf("stale question survived: %+v", ix)
				}
			}
			want := before
			switch tc {
			case "credit":
				want.Credits = 8
			case "quota":
				want.QuotaPercent = 70
			case "stale":
				want.Credits = 3
				want.From += 2
			case "decline":
				if retry := f.request(t, raw, "", nil); !retry.Failed || !strings.Contains(retry.Text, "declined") {
					t.Fatal(retry)
				}
			}
			if got := budgetOf(f.m, f.s.id); got != want {
				t.Fatalf("budget=%+v want %+v", got, want)
			}
		})
	}
}
