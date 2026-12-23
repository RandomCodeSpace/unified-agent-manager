package web

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// maxAskedCalls bounds a Thread's askedCalls; a call past it is refused.
const maxAskedCalls = 64

// preToolUse is shared by the Task and its subagents. Lint never holds mu.
func (m *Manager) preToolUse(ctx context.Context, s *webSession, use agentapi.ToolUse) agentapi.ToolVerdict {
	m.mu.Lock()
	if m.closed || s.removed || s.base == StateClosed || m.sessions[s.id] != s {
		m.mu.Unlock()
		return agentapi.ToolVerdict{Deny: "uam: the thread has closed"}
	}
	out := m.localPreToolUseLocked(s, use)
	typed, shell, left := s.keysWithLine(use)
	gitDeny := m.gitDenyLocked(s, typed)
	// A yolo Thread holds nothing for the owner (autoAllowLocked), so it
	// neither refuses keys nor raises a request.
	holds := s.mode != store.ModeYolo || s.modeUnknown
	keys := ""
	if holds {
		keys = m.neverAutoKeysLocked(s, typed)
	}
	// The CLI runs some shell commands without a request, and every file
	// tool once the owner allowed its kind for the session; a
	// never-automatic call must raise one, which autoAllowLocked then holds
	// for the owner without judging it again. No folder is passed for a
	// command: the hook's is the session's, and a shell can stand anywhere.
	if holds {
		var call interaction
		if permissionToolKind(use.Tool) == "shell" {
			call.Command, _ = use.Args["command"].(string)
		} else {
			call.Files, call.patterns, call.FileWrite = openedFiles(use, cmp.Or(use.Workdir, s.workdir))
		}
		out.AskReason = m.neverAutoWhyLocked(s, &call)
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
		out.Deny = keys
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
		case slices.Contains(s.askedCalls, id):
		case len(s.askedCalls) >= maxAskedCalls:
			out.Deny = "uam: too many calls already wait for the owner; wait for an answer before running another"
		default:
			s.askedCalls = append(s.askedCalls, id)
		}
		m.mu.Unlock()
	}
	if out.Deny == "" {
		out.Context = strings.TrimSpace(out.Context + "\n" + m.repeatHint(s, use))
	}
	if out.Deny != "" {
		m.count("tool_refusals")
	} else if use.Tool == "write_bash" {
		m.mu.Lock()
		if left == "" || len(s.unfinished) >= maxAskedCalls {
			delete(s.unfinished, shell)
		} else if s.unfinished == nil {
			s.unfinished = map[string]string{shell: left}
		} else {
			s.unfinished[shell] = left
		}
		m.mu.Unlock()
	}
	return out
}

// openedFiles are the files a file tool opens and the file name patterns a
// search tool is given, read from dir, and whether it writes the files. A
// web_fetch is not among the tools: the CLI raises a request for each.
func openedFiles(use agentapi.ToolUse, dir string) (files, patterns []string, write bool) {
	files = toolPaths(use)
	write = len(files) > 0
	// ~ is the home folder.
	from := func(dir, name string) string {
		if name == "~" || strings.HasPrefix(name, "~/") {
			return name
		}
		return rawJoin(dir, name)
	}
	name, _ := use.Args["path"].(string)
	pattern := ""
	switch use.Tool {
	case "view", "read_file":
		files = []string{name}
	case "grep":
		files = []string{name}
		pattern, _ = use.Args["glob"].(string)
	case "glob":
		files = []string{name}
		pattern, _ = use.Args["pattern"].(string)
	}
	if pattern != "" {
		patterns = []string{from(from(dir, name), pattern)}
	}
	files = slices.DeleteFunc(files, func(file string) bool { return file == "" })
	for i, file := range files {
		files[i] = from(dir, file)
	}
	return files, patterns, write
}

// gitDenyLocked is uam's git rules for use in s, to run without mu: why they
// refuse it, "" when they do not, and whether an owner approval can lift the
// refusal. The caller holds mu.
func (m *Manager) gitDenyLocked(s *webSession, use agentapi.ToolUse) func(context.Context) (deny string, approvable bool) {
	worktree := ""
	if s.place != nil && s.place.Mode == placeWorktree {
		worktree = s.place.Worktree
	}
	approvable := s.allowAllOwnerAgent(use.AgentID)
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

func (m *Manager) localPreToolUseLocked(s *webSession, use agentapi.ToolUse) agentapi.ToolVerdict {
	out := agentapi.ToolVerdict{Context: m.trailContextLocked(s, use)}
	if use.AgentID == "" {
		// First, so the adapter records it as a notice (uam thread:).
		out.Context = strings.TrimSpace(m.takeChildNotesLocked(s) + "\n" + m.takeMemoryPinLocked(s) + "\n" + out.Context)
	}
	deny, note := m.budgetToolLocked(s)
	out.Context = strings.TrimSpace(out.Context + "\n" + note)
	if deny != "" {
		out.Deny = deny
		return out
	}
	if use.Tool == "task" {
		switch {
		case use.AgentID != "":
			out.Deny = "Report any need for more agents to your main agent in your result."
		case s.spawnedBy != "":
			out.Deny = "Ask the thread that started you for assistance: in your final reply, or with uam_send when it is offered. It decides whether to delegate."
		}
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
	case "edit", "create", "apply_patch":
		return "write"
	case "view", "read_file":
		return "read"
	}
	return ""
}
