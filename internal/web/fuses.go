package web

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// fetchFusesFile keeps the web_fetch refusals beside the store, so a host the
// network blocks stays skipped across restarts.
const fetchFusesFile = "fetch-fuses.json"

// fetchBlockTTL is how long a host that refused a fetch (401, 403, 407, 451)
// is skipped by every Thread (owner, 2026-10-28: 3–4 days). The first fetch
// is always made; each refusal after the block lapses starts a new one.
const fetchBlockTTL = 4 * 24 * time.Hour

// maxFetchFuses bounds the shared refusals; the oldest goes first.
const maxFetchFuses = 512

// maxAskedCalls bounds a Thread's askedCalls; a call past it is refused.
const maxAskedCalls = 64

// fetchFuse is a web_fetch refusal shared by every Thread on this server, for
// "host/first-segment", or "host/*" once two segments of the host refused.
type fetchFuse struct {
	At     time.Time `json:"at"`
	Until  time.Time `json:"until"`
	Status string    `json:"status"`
}

type fuseKey struct{ kind, key string }
type fuseEntry struct {
	at       time.Time
	count    int
	commands []string
	warned   bool
}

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
		if args := m.specKitEnvArgs(s, use, out.Args); args != nil {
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
	scope := ""
	if s.place != nil && s.place.Mode == placeWorktree {
		scope = s.place.Worktree
	}
	mergeBranch, _ := m.mergesIntoCreatorLocked(s)
	across, readAcross := s.allowAllOwnerAgent(use.AgentID), s.allowAllOwnerThread()
	folder := s.workdir
	specs := m.specsDirLocked(m.projects[s.projectID])
	specsRepos, shellDir := m.specsReposLocked(), cmp.Or(use.Workdir, s.workdir)
	return func(ctx context.Context) (string, bool) {
		if mergeBranch != "" {
			if deny := noPushToolUse(use, mergeBranch); deny != "" {
				return deny, false
			}
		}
		if deny := specsGitDeny(use, shellDir, specs, specsRepos); deny != "" {
			return deny, false
		}
		deny := gitGuardToolUse(use, gitGuard{
			worktree: scope, specs: specs, across: across, readAcross: readAcross, folder: folder,
			shared: func(dir string) bool { return m.sharesFolder(ctx, s, dir) },
			known: func(dir string) bool {
				m.mu.Lock()
				defer m.mu.Unlock()
				return m.editProjectLocked(dir) != nil
			},
			otherCheckout: func(dir string) bool {
				target := gitCheckout(ctx, dir)
				return target != "" && target != cmp.Or(gitCheckout(ctx, folder), realPath(folder))
			},
		})
		return deny, deny != "" && across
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
		if out.Deny != "" {
			return out
		}
	}
	if deny := m.editScopeDenyLocked(s, use); deny != "" {
		out.Deny = deny
		return out
	}
	kind := use.PermissionKind
	if kind == "" {
		kind = permissionToolKind(use.Tool)
	}
	if e := s.fuses[fuseKey{kind: "permission", key: kind}]; e != nil && e.count >= 2 {
		note := fmt.Sprintf("uam fuse: %s permission was denied twice: %s. Stop retrying this kind of action until permissions change.", kind, strings.Join(e.commands, ", "))
		if !e.warned {
			out.Context = strings.TrimSpace(out.Context + "\n" + note)
			e.warned = true
		}
		out.Deny = note
		m.count("fuse_permission")
		return out
	}
	key := fetchFuseKey(use)
	if key == "" {
		return out
	}
	host, _, _ := strings.Cut(key, "/")
	fuses := m.fetchFusesLocked()
	for _, k := range []string{key, host + "/*"} {
		if e := fuses[k]; e != nil && m.now().Before(e.Until) {
			m.count("fuse_fetch")
			out.Deny = fmt.Sprintf("uam fuse: %s refused %s at %s UTC; every thread skips it until %s UTC. Do not retry it: use another source, or say it is unreachable.", k, e.Status, e.At.UTC().Format("2006-01-02 15:04"), e.Until.UTC().Format("2006-01-02 15:04"))
			return out
		}
	}
	return out
}

// fetchFusesLocked is the shared web_fetch refusals, read from their file on
// first use; a missing or unreadable file starts empty.
func (m *Manager) fetchFusesLocked() map[string]*fetchFuse {
	if m.fetchFuses != nil {
		return m.fetchFuses
	}
	m.fetchFuses = map[string]*fetchFuse{}
	if path := m.fetchFusesPath(); path != "" {
		var saved map[string]*fetchFuse
		if b, err := os.ReadFile(path); err == nil && json.Unmarshal(b, &saved) == nil { // #nosec G304 -- uam's own file beside the store.
			for k, e := range saved {
				if e != nil && m.now().Before(e.Until) {
					m.fetchFuses[k] = e
				}
			}
		}
	}
	return m.fetchFuses
}

func (m *Manager) fetchFusesPath() string {
	if m.store == nil {
		return ""
	}
	return filepath.Join(filepath.Dir(m.store.Path()), fetchFusesFile)
}

// blockFetchLocked records that key refused with status until until, and the
// whole host once two of its segments refused. The caller then saves them
// (saveFetchFuses).
func (m *Manager) blockFetchLocked(key, status string, until time.Time) {
	now := m.now()
	fuses := m.fetchFusesLocked()
	maps.DeleteFunc(fuses, func(_ string, e *fetchFuse) bool { return !now.Before(e.Until) })
	fuses[key] = &fetchFuse{At: now, Until: until, Status: status}
	host, _, _ := strings.Cut(key, "/")
	if status != "429" {
		segments := 0
		for k, e := range fuses {
			segments += b2i(e.Status != "429" && strings.HasPrefix(k, host+"/") && k != host+"/*")
		}
		if segments >= 2 {
			fuses[host+"/*"] = &fetchFuse{At: now, Until: until, Status: status}
		}
	}
	for len(fuses) > maxFetchFuses {
		oldest := ""
		for k, e := range fuses {
			if oldest == "" || e.At.Before(fuses[oldest].At) || e.At.Equal(fuses[oldest].At) && k < oldest {
				oldest = k
			}
		}
		delete(fuses, oldest)
	}
}

// saveFetchFuses writes the shared refusals beside the store, without holding
// mu for the disk. Each write reads them once the file is its own, so a later
// write never carries older ones.
func (m *Manager) saveFetchFuses() {
	path := m.fetchFusesPath()
	if path == "" {
		return
	}
	m.fetchFusesMu.Lock()
	defer m.fetchFusesMu.Unlock()
	m.mu.Lock()
	b, err := json.Marshal(m.fetchFuses)
	m.mu.Unlock()
	if err == nil {
		_ = atomicfile.Write(path, ".fetch-fuses-*", b)
	}
}

func (m *Manager) failedToolUse(ctx context.Context, s *webSession, use agentapi.ToolUse, failure string) string {
	// A compound shell call may commit successfully before a later command fails.
	m.succeededToolUse(ctx, s, use)
	// No fuse handles view or apply_patch, so a hint ends the call.
	if hint := m.failureHint(ctx, s, use, failure); hint != "" {
		return hint
	}
	if m.noteFailure(s, use, failure) {
		m.saveFetchFuses()
	}
	return ""
}

// noteFailure counts a refused permission or web_fetch of s, and reports
// whether it added a shared refusal, for the caller to save.
func (m *Manager) noteFailure(s *webSession, use agentapi.ToolUse, failure string) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || s.removed || s.base == StateClosed || m.sessions[s.id] != s {
		return false
	}
	now := m.now()
	if use.PermissionKind != "" && (failure == "denied-by-permission-request-hook" || failure == "denied-by-rules" || failure == "denied-by-content-exclusion-policy" || failure == "denied-no-approval-rule-and-could-not-request-from-user") {
		e := s.fuseEntry(fuseKey{kind: "permission", key: use.PermissionKind}, now)
		if e.count < 2 {
			e.count++
		}
		command, _ := use.Args["command"].(string)
		if command == "" {
			command = use.Tool
		}
		if len(e.commands) < 3 {
			e.commands = append(e.commands, fmt.Sprintf("%q", clipRunes(command, 80)))
		}
		return false
	}
	key := fetchFuseKey(use)
	if key == "" {
		return false
	}
	// The live CLI probe returned precisely this suffix; do not infer status
	// from unrelated digits, a page body, a timeout, or a successful result.
	_, status, ok := strings.Cut(failure, " - status code ")
	if !ok || !strings.HasPrefix(failure, "Error: Failed to fetch ") {
		return false
	}
	ttl := fetchBlockTTL
	switch status {
	case "401", "403", "407", "451":
	case "429":
		ttl = 10 * time.Minute
	default:
		return false
	}
	m.blockFetchLocked(key, status, now.Add(ttl))
	m.count("fuse_fetch_blocks")
	return true
}

func (s *webSession) fuseEntry(key fuseKey, now time.Time) *fuseEntry {
	if e := s.fuses[key]; e != nil {
		return e
	}
	if s.fuses == nil {
		s.fuses = make(map[fuseKey]*fuseEntry)
	}
	if len(s.fuses) >= 512 {
		var oldest fuseKey
		var first *fuseEntry
		for k, e := range s.fuses {
			if first == nil || e.at.Before(first.at) || e.at.Equal(first.at) && (k.kind+"/"+k.key) < (oldest.kind+"/"+oldest.key) {
				oldest, first = k, e
			}
		}
		delete(s.fuses, oldest)
	}
	e := &fuseEntry{at: now}
	s.fuses[key] = e
	return e
}

func permissionToolKind(tool string) string {
	switch tool {
	case "bash", "powershell", "shell":
		return "shell"
	case "edit", "create", "apply_patch":
		return "write"
	case "view", "read_file":
		return "read"
	case "web_fetch":
		return "url"
	}
	return ""
}

func fetchFuseKey(use agentapi.ToolUse) string {
	if use.Tool != "web_fetch" {
		return ""
	}
	raw, _ := use.Args["url"].(string)
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	segment, _, _ := strings.Cut(strings.TrimPrefix(u.EscapedPath(), "/"), "/")
	key := strings.ToLower(u.Host) + "/" + segment
	if len(key) > 2048 {
		return ""
	}
	return key
}
