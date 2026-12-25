package web

import (
	"cmp"
	"context"
	"fmt"
	"net"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

const (
	// maxHintNames and maxHintNameBytes bound the names in a hint.
	maxHintNames     = 40
	maxHintNameBytes = 1500
	// viewHintTime is how long the search for a missing path can take.
	viewHintTime = 2 * time.Second
)

// maxFailedHosts bounds the hosts a Thread keeps a count of failed fetches of.
const maxFailedHosts = 256

// noPageRE matches a web_fetch error of a host that answers and has no such
// page: "Error: Failed to fetch <url> - status code 404".
var noPageRE = regexp.MustCompile(`status code (?:404|410)\b`)

// failureHint is one line for the agent after a view of a missing path or a
// patch whose lines no longer match: the one file the path most likely meant,
// else the files of that name or the names in the nearest folder that exists,
// or that another Thread edited the file this turn. It says only what uam can show, never file
// content, and "" otherwise. The CLI texts matched are "Path does not exist"
// and "Failed to apply patch: Error: Failed to find expected lines in
// <path>:"; a reworded text gives no hint. A web_fetch of a host that failed
// before gets the count (fetchHint).
func (m *Manager) failureHint(ctx context.Context, s *webSession, use agentapi.ToolUse, failure string) string {
	switch use.Tool {
	case "view":
		if strings.Contains(strings.ToLower(failure), "does not exist") {
			return m.viewHint(ctx, s, use)
		}
	case "apply_patch":
		if strings.Contains(failure, "expected lines") {
			return m.patchHint(s, use, failure)
		}
	case "web_fetch":
		return m.fetchHint(s, use, failure)
	}
	return ""
}

// fetchHint counts a failed web_fetch by its host, for the main agent and the
// subagents of the Thread together, and says from the second one how many
// failed. The counts are in memory only. A server of this computer gets none:
// an agent asks its own again until it is up.
func (m *Manager) fetchHint(s *webSession, use agentapi.ToolUse, failure string) string {
	raw, _ := use.Args["url"].(string)
	page, err := url.Parse(raw)
	if err != nil {
		return ""
	}
	host := strings.ToLower(page.Host)
	if name := strings.ToLower(page.Hostname()); name == "" || len(host) > 255 || hintName(host) != host || name == "localhost" || net.ParseIP(name).IsLoopback() {
		return ""
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.hintableLocked(s) {
		return ""
	}
	if s.hints.failedHosts == nil || s.hints.failedHosts[host] == 0 && len(s.hints.failedHosts) >= maxFailedHosts {
		s.hints.failedHosts = map[string]int{}
	}
	n := s.hints.failedHosts[host] + 1
	s.hints.failedHosts[strings.Clone(host)] = n // host alone, not the address it is a part of
	if n < 2 {
		return ""
	}
	m.count("hints_web_fetch")
	if noPageRE.MatchString(failure) {
		return fmt.Sprintf("uam: this page does not exist. %s failed %d times in this thread: guessing other addresses of this host did not work so far.", host, n)
	}
	return fmt.Sprintf("uam: %s failed %d times in this thread. Use another source.", host, n)
}

func (m *Manager) hintableLocked(s *webSession) bool {
	return !m.closed && !s.removed && s.base != StateClosed && m.sessions[s.id] == s
}

// viewHint names the one file of the Thread's folder that a missing path
// inside it means, by its path there or else its bare name. It names them all
// when they are several (namesakes), and without one what is in the nearest
// folder of the path (folderHint).
func (m *Manager) viewHint(ctx context.Context, s *webSession, use agentapi.ToolUse) string {
	raw, _ := use.Args["path"].(string)
	raw = strings.ReplaceAll(raw, `\`, "/") // As an agent writes a path for Windows.
	m.mu.Lock()
	live := m.hintableLocked(s)
	in := s.nameSearchLocked()
	workdir := s.workdir
	m.mu.Unlock()
	if !live || !validResolvePath(raw) || workdir == "" {
		return ""
	}
	name := raw
	if filepath.IsAbs(raw) {
		name = ""
		for _, root := range in.roots {
			if r, err := filepath.Rel(root, filepath.Clean(raw)); root != "" && err == nil && filepath.IsLocal(r) {
				name = r
				break
			}
		}
	}
	if name == "" || readableTaskFile(workdir, name) {
		return ""
	}
	files := []resolvedFile{{Path: name}}
	if base := path.Base(filepath.ToSlash(filepath.Clean(name))); base != filepath.ToSlash(filepath.Clean(name)) {
		files = append(files, resolvedFile{Path: base})
	}
	// An unfinished search proves nothing unique, so a slow folder gives no hint.
	ctx, cancel := context.WithTimeout(ctx, m.hintTime)
	defer cancel()
	if m.findTargets(ctx, in, files, true) != nil {
		return ""
	}
	for _, f := range files {
		// A file in another Thread's worktree is never what this one looks for.
		if f.Target == "" || !isProjectFile(workdir, f.Target) {
			continue
		}
		if found := hintName(filepath.Join(workdir, filepath.FromSlash(f.Target))); found != "" {
			m.count("hints_view_path")
			return "uam: did you mean " + found + "?"
		}
	}
	// The search above read this list a moment ago, if it was too old.
	list, err := m.filesUnder(ctx, workdir, time.Time{})
	if err != nil {
		return ""
	}
	if last := files[len(files)-1]; last.Target != "" || len(last.Matches) > 0 {
		if folder, names := hintName(workdir), namesakes(ctx, workdir, name, list); folder != "" && names != "" {
			m.count("hints_view_matches")
			return "uam: there is no such file. Files with this name in " + folder + ": " + names + "."
		}
	}
	return m.folderHint(ctx, workdir, name, list)
}

// namesakes are the files of list with the bare name of name, a missing path of
// workdir, first those that have the most folders in common with it. The list
// decides and not the Thread's record, which can have files that git ignores.
func namesakes(ctx context.Context, workdir, name string, list *fileList) string {
	name = filepath.ToSlash(filepath.Clean(name))
	folders, base := strings.Split(path.Dir(name), "/"), path.Base(name)
	var entries []hintEntry
	for _, p := range list.named([]string{base})[base] {
		if ctx.Err() != nil {
			return ""
		}
		if privatePath(p) {
			continue
		}
		like := likeness(p, name)
		for folder := range strings.SplitSeq(path.Dir(p), "/") {
			if slices.Contains(folders, folder) {
				like += 1000 // More than any likeness.
			}
		}
		entries = append(entries, hintEntry{p, like})
	}
	return hintNames(ctx, workdir, ".", entries)
}

// folderHint names the nearest folder of name, a missing path of workdir, and
// what is in it, the names most like the missing one first. It names only what
// is in list, and nothing private (children).
func (m *Manager) folderHint(ctx context.Context, workdir, name string, list *fileList) string {
	dir, missing := nearestFolder(workdir, name)
	if missing == "" {
		return ""
	}
	var entries []hintEntry
	for _, child := range list.children(ctx, dir) {
		if ctx.Err() != nil {
			return ""
		}
		entries = append(entries, hintEntry{path.Join(dir, child), max(likeness(child, missing), likeness(child, path.Base(name)))})
	}
	folder, names := hintName(filepath.Join(workdir, dir)), hintNames(ctx, workdir, dir, entries)
	if folder == "" || names == "" {
		return ""
	}
	m.count("hints_view_names")
	return "uam: the nearest folder that exists is " + folder + ". It has " + names + ". Not listed: ignored files, links, credentials."
}

// hintEntry is a path of a Thread's folder, and how much it is like the missing
// one.
type hintEntry struct {
	path string
	like int
}

// hintNames lists the entries that are there, the most alike first, by their paths
// from dir. It says how many more there are, without a number when it did not look
// at all of them. Links are left out, as in the search.
func hintNames(ctx context.Context, workdir, dir string, entries []hintEntry) string {
	slices.SortFunc(entries, func(a, b hintEntry) int {
		return cmp.Or(cmp.Compare(b.like, a.like), cmp.Compare(a.path, b.path))
	})
	root, err := os.OpenRoot(workdir)
	if err != nil {
		return ""
	}
	defer func() { _ = root.Close() }()
	var names []string
	size, more, all := 0, 0, true
	for i, e := range entries {
		if i == maxNamedChecks || ctx.Err() != nil {
			all = false
			break
		}
		// Git also lists a file that is gone.
		info, err := root.Lstat(e.path)
		if err != nil || !info.IsDir() && !info.Mode().IsRegular() {
			continue
		}
		shown := strings.TrimPrefix(e.path, dir+"/")
		if info.IsDir() {
			shown += "/"
		}
		if shown = hintName(shown); shown == "" {
			continue
		}
		if size += len(shown) + len(", "); more > 0 || len(names) == maxHintNames || size > maxHintNameBytes {
			more++
			continue
		}
		names = append(names, shown)
	}
	switch text := strings.Join(names, ", "); {
	case text == "" || all && more == 0:
		return text
	case all:
		return fmt.Sprintf("%s and %d more", text, more)
	default:
		return text + " and more"
	}
}

// hintName is a path as a hint shows it: in double quotes when it has a space, a
// comma or a quote, so that it ends where it ends and reads as a name. It is ""
// for a path with control characters, which nobody can open as it is shown.
func hintName(p string) string {
	if displaytext.Sanitize(p) != p {
		return ""
	}
	if strings.ContainsFunc(p, func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune(",\"'`", r) }) {
		return strconv.Quote(p)
	}
	return p
}

// nearestFolder is the last folder of workdir on the way to name that exists,
// relative to workdir, and the first name that is missing in it. Both are ""
// when name exists, or when a link on the way leads out of workdir.
func nearestFolder(workdir, name string) (dir, missing string) {
	root := resolvedPath(workdir)
	file, known := resolveEditPath(filepath.Join(root, name))
	if !known || !withinDir(root, file) {
		return "", ""
	}
	for at := file; ; at = filepath.Dir(at) {
		info, err := os.Lstat(at)
		switch {
		case err == nil && info.IsDir():
			rel, _ := filepath.Rel(root, at)
			return filepath.ToSlash(rel), missing
		case err == nil, at == root:
			return "", ""
		}
		missing = filepath.Base(at)
	}
}

// likeness is how many of their letter pairs two names have in common, in
// percent, whatever the case.
func likeness(a, b string) int {
	a, b = strings.ToLower(a), strings.ToLower(b)
	pairs := map[string]int{}
	for i := range len(a) - 1 {
		pairs[a[i:i+2]]++
	}
	same := 0
	for i := range len(b) - 1 {
		if pair := b[i : i+2]; pairs[pair] > 0 {
			pairs[pair]--
			same++
		}
	}
	return 200 * same / max(len(a)+len(b)-2, 1)
}

// patchHint says another Thread of the Project edited a patched file the
// failure names after this turn began and after this Thread's own last edit
// of it, unless a trail note already said so for this turn.
func (m *Manager) patchHint(s *webSession, use agentapi.ToolUse, failure string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.hintableLocked(s) || s.turn.start.IsZero() {
		return ""
	}
	now := m.now()
	for _, p := range trailPaths(use) {
		if !strings.Contains(failure, p) || s.hints.trailTurn.Equal(s.turn.start) && s.hints.trailPaths[[2]string{use.AgentID, p}] {
			continue
		}
		since := s.turn.start
		for q, at := range s.files.edits {
			if editPath(s.workdir, q) == p && at.After(since) {
				since = at
			}
		}
		for _, edit := range m.siblingEditsLocked(s, p) {
			if edit.At.After(since) && !edit.At.After(now) {
				m.count("hints_patch_changed")
				return "uam: another Thread edited " + p + " this turn; view it again."
			}
		}
	}
	return ""
}
