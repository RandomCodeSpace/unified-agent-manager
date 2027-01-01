package web

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// maxAskedCalls bounds a Thread's asks.calls; a call past it is refused.
const maxAskedCalls = 64

// preToolUse is shared by the Task and its subagents. Lint never holds mu.
func (m *Manager) preToolUse(ctx context.Context, s *webSession, use agentapi.ToolUse) agentapi.ToolVerdict {
	// Asked first: the routines take mu inside their own lock.
	alone := use.Tool == "task" && m.runsAlone(s)
	m.mu.Lock()
	if m.closed || s.removed || s.base == StateClosed || m.sessions[s.id] != s {
		m.mu.Unlock()
		return agentapi.ToolVerdict{Deny: "uam: the thread has closed"}
	}
	out := m.localPreToolUseLocked(s, use, alone)
	gitDeny := m.gitDenyLocked(s, use)
	// The CLI runs some shell commands without a request, and others once the
	// owner allowed their kind for the session. One that uses UAM must raise a
	// request, which autoAllowLocked then holds for the owner without judging it
	// again. A yolo Thread holds nothing for the owner.
	if s.mode != store.ModeYolo || s.modeChange.unknown {
		out.AskReason = m.usesUAMLocked(shellText(use))
		out.Ask = out.AskReason != ""
	}
	m.mu.Unlock()
	if out.Deny == "" {
		var approvable bool
		if out.Deny, approvable = gitDeny(ctx); approvable {
			if out.Deny = m.consumeGitApproval(ctx, s, use, out.Deny); out.Deny == "" {
				return out // Never rewrite an approved command after matching it.
			}
			if out.Deny == pushDeletes {
				if out.Args, out.Deny = m.deleteMergedRemote(ctx, s, use); out.Deny == "" {
					// Nor the command that deletes what was checked.
					out.Context = strings.TrimSpace(out.Context + "\nuam git guard: merged, so it may go. UAM made the command delete each branch only at the commit it checked.")
					return out
				}
			}
		}
		if out.Deny != "" {
			m.count("git_guard")
		}
	}
	if out.Deny == "" {
		if args := m.stampGitLabCommit(ctx, s, use); args != nil {
			out.Args = args
		}
	}
	if out.Deny == "" && out.Ask {
		// Only a call that goes on to a request is recorded: a refused one
		// raises none, so it would never be cleared. A call whose request
		// cannot be matched to it, or one past the bound, is refused rather
		// than left to a second judgement.
		m.mu.Lock()
		switch id := use.ToolCallID; {
		case id == "" || !validToolCallID(id):
			out.Deny = "uam: this call needs the owner's approval, but its request could not be matched to it; run it again on its own"
		case slices.Contains(s.asks.calls, id):
		case len(s.asks.calls) >= maxAskedCalls:
			out.Deny = "uam: too many calls already wait for the owner; wait for an answer before running another"
		default:
			s.asks.calls = append(s.asks.calls, id)
		}
		m.mu.Unlock()
	}
	if out.Deny == "" {
		out.Context = strings.TrimSpace(out.Context + "\n" + m.repeatHint(s, use))
	}
	if out.Deny != "" {
		m.count("tool_refusals")
		log.Info("tool call refused before a permission request", "thread", s.id, "call", use.ToolCallID)
	}
	return out
}

// gitDenyLocked is uam's git rules for use in s, to run without mu: why they
// refuse it, "" when they do not, and whether an owner approval can lift the
// refusal. The caller holds mu.
func (m *Manager) gitDenyLocked(s *webSession, use agentapi.ToolUse) func(context.Context) (deny string, approvable bool) {
	worktree := ""
	if s.folder.place != nil && s.folder.place.Mode == placeWorktree {
		worktree = s.folder.place.Worktree
	}
	approvable := s.allowAllAgent(use.AgentID)
	folder := s.workdir
	return func(ctx context.Context) (string, bool) {
		deny := gitGuardToolUse(use, gitGuard{
			worktree: worktree, folder: folder, approvable: approvable,
			shared: func(dir string) bool { return m.sharesFolder(ctx, s, dir) },
			otherCheckout: func(dir string) bool {
				target := gitCheckout(ctx, dir)
				return target != "" && target != cmp.Or(gitCheckout(ctx, folder), realPath(folder))
			},
		})
		return deny, deny != "" && approvable
	}
}

// localPreToolUseLocked is what the Thread itself says of the call; alone is
// runsAlone's answer. The caller holds mu.
func (m *Manager) localPreToolUseLocked(s *webSession, use agentapi.ToolUse, alone bool) agentapi.ToolVerdict {
	out := agentapi.ToolVerdict{Context: m.trailContextLocked(s, use)}
	if use.AgentID == "" {
		out.QuietContext = m.takeNotesLocked(s, true)
		// First, so the adapter records it as a notice (uam thread:).
		out.Context = strings.TrimSpace(m.takeChildNotesLocked(s) + "\n" + s.memory.takePinLocked() + "\n" + out.Context)
	}
	deny, note := m.budgetToolLocked(s, use.AgentID)
	out.Context = strings.TrimSpace(out.Context + "\n" + note)
	if deny != "" {
		out.Deny = deny
		return out
	}
	switch {
	case use.Tool != "task":
	case use.AgentID != "":
		out.Deny = "Report any need for more agents to your main agent in your result."
	case alone:
		out.Deny = "The Subagents switch of this routine is off, so its run cannot start one now. Do the work yourself. If the owner asks for subagents, say that they can turn the switch on, also during the run."
	}
	return out
}

func (m *Manager) failedToolUse(ctx context.Context, s *webSession, use agentapi.ToolUse, failure string) string {
	// A compound shell call may commit successfully before a later command fails.
	m.succeededToolUse(ctx, s, use)
	return m.failureHint(ctx, s, use, failure)
}

func permissionToolKind(tool string) string {
	switch tool {
	case "bash", "powershell", "shell":
		return "shell"
	case "view", "read_file":
		return "read"
	}
	return ""
}
