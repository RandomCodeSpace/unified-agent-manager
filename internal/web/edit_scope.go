package web

import (
	"cmp"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Copilot handles ordinary folder access. Only an owner-controlled agent
// in Allow all can cross Project boundaries. Shared specs repositories
// retain their own checks in all modes (specsEditDenyLocked, specsGitDeny).
func (m *Manager) editScopeDenyLocked(s *webSession, use agentapi.ToolUse) string {
	dir := cmp.Or(use.Workdir, s.workdir)
	across := s.allowAllOwnerAgent(use.AgentID)
	for _, path := range toolPaths(use) {
		path, ok := resolveEditPath(rawJoin(dir, path))
		if !ok {
			return fmt.Sprintf("uam scope: cannot resolve %s. Check the path and its links. Retry only with a verified target.", path)
		}
		if !across {
			if p := m.editProjectLocked(path); p != nil && p.ID != s.projectID {
				return fmt.Sprintf("uam scope: %s belongs to project %q. %s", path, p.Name, otherProjectStep(s, use, p))
			}
		}
		if deny := m.specsEditDenyLocked(s, path); deny != "" {
			return deny
		}
	}
	if across || s.place != nil && s.place.Worktree != "" {
		return ""
	}
	return walkShellCalls(use, func(words []string, assigns []*syntax.Assign) string {
		if s.allowAllOwnerThread() && gitInspection(words, assigns) {
			return ""
		}
		return gitTargets(words, assigns, dir, func(flag, value, target string) string {
			target = gitTargetDir(value, target)
			if p := m.editProjectLocked(target); target != "" && p != nil && p.ID != s.projectID {
				return fmt.Sprintf("uam scope: git %s %s is in project %q. %s", flag, value, p.Name, otherProjectStep(s, use, p))
			}
			return ""
		})
	})
}

// gitTargetDir expands a home-relative value left unresolved by gitTargets.
func gitTargetDir(value, target string) string {
	if rest, ok := strings.CutPrefix(value, "~"); ok && (rest == "" || rest[0] == '/') {
		if home, err := os.UserHomeDir(); err == nil {
			return resolvedPath(home + rest)
		}
	}
	return target
}

// otherProjectStep is what a refused change in project p asks of the agent
// of use. Only an owner-started Thread can start a Thread in p.
func otherProjectStep(s *webSession, use agentapi.ToolUse, p *Project) string {
	switch {
	case use.AgentID != "":
		return "Do not change it from here. Report it to the main agent in your result."
	case s.spawnedBy != "":
		return fmt.Sprintf("Ask your parent thread %s to handle this change in project %q. It can handle the work directly within its authority.", s.spawnedBy, p.ID)
	case s.routineID != "" || s.autoInvestigation:
		return "Stay in your assigned project and report the limitation."
	}
	return fmt.Sprintf("Only use %s for project %q if the owner explicitly requested a thread in that project. Otherwise report the remaining change briefly.", createTaskToolName, p.ID)
}

// The most specific registered folder, specs folder or tracked worktree owns
// the path. A registered folder wins a tie. Idle Threads still own their
// worktrees.
func (m *Manager) editProjectLocked(path string) *Project {
	var owner *Project
	var root string
	for _, p := range m.projects {
		if len(p.Dir) > len(root) && withinDir(p.Dir, path) {
			owner, root = p, p.Dir
		}
		if dir := m.specsDirLocked(p); len(dir) > len(root) && withinAt(dir, path) {
			owner, root = p, dir
		}
	}
	for _, s := range m.sessions {
		if s.removed || s.place == nil || s.place.Worktree == "" {
			continue
		}
		dir := s.checkout.Root
		if dir == "" {
			dir = resolvedPath(s.place.Worktree)
		}
		if p := m.projects[s.projectID]; p != nil && len(dir) > len(root) && withinDir(dir, path) {
			owner, root = p, dir
		}
	}
	return owner
}

// specsEditDenyLocked refuses direct edits in a specs repo outside s's
// Project's own folder there, including .git and other Projects' folders.
// Folders compare by identity (withinAt). The caller holds mu.
func (m *Manager) specsEditDenyLocked(s *webSession, path string) string {
	if !inSpecsRepo(path, m.specsReposLocked()) {
		return ""
	}
	own := m.specsDirLocked(m.projects[s.projectID])
	if own != "" && withinAt(own, path) {
		return ""
	}
	if own == "" {
		return fmt.Sprintf("uam scope: %s is in a specs repo this project does not use; leave it to the projects that do.", path)
	}
	return fmt.Sprintf("uam scope: %s is in the specs repo outside this project's folder %s; edit only inside %s.", path, own, own)
}

// sessionStateDirLocked is the Copilot session folder of s's conversation;
// "" without one.
func (m *Manager) sessionStateDirLocked(s *webSession) string {
	if s.convID == "" || strings.ContainsAny(s.convID, `/\`) {
		return ""
	}
	scope, err := m.configurationScope("")
	if err != nil {
		return ""
	}
	return resolvedPath(filepath.Join(scope.base, "session-state", s.convID))
}

// withinDir reports whether path is dir or below it; both are absolute and
// clean. It is the check for a folder that must not be touched.
func withinDir(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}

// withinOwnDir reports whether path is in dir as a Thread's own folder:
// within it, its worktrees folder left out (inWorktreesFolder). It is the
// check for what a Thread may treat as its own, never for what it must not
// touch.
func withinOwnDir(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && withinDir(dir, path) && !inWorktreesFolder(rel)
}

// rawJoin is path read from dir, its ".." left for resolvedPath: cleaned
// first, a ".." after a link would climb from the link, not its target.
func rawJoin(dir, path string) string {
	if filepath.IsAbs(path) || dir == "" {
		return path
	}
	return dir + string(filepath.Separator) + path
}

// resolvedPath resolves the symbolic links of path one name at a time, as
// the system does, so a link into or out of a folder is judged by its
// target and a ".." after a link climbs from the link's target, not from
// the link. The part that does not exist yet is kept as written.
func resolvedPath(path string) string {
	resolved, _ := resolveEditPath(path)
	return resolved
}

// resolveEditPath also reports whether the target is known. Follow the
// link itself even when its target is a file that has yet to be created.
func resolveEditPath(path string) (string, bool) {
	if !filepath.IsAbs(path) {
		return filepath.Clean(path), true
	}
	sep := string(filepath.Separator)
	// Inspect one relative name at a time from a fixed filesystem root.
	// Absolute links restart the walk there. The caller checks the resolved
	// destination against registered Projects and their worktrees.
	root, err := os.OpenRoot(sep)
	if err != nil {
		return filepath.Clean(path), false
	}
	defer func() { _ = root.Close() }()
	names := strings.Split(path, sep)
	cur := "."
	links := 0
	for len(names) > 0 {
		name := names[0]
		names = names[1:]
		switch name {
		case "", ".":
			continue
		case "..":
			cur = filepath.Dir(cur)
			continue
		}
		next := filepath.Join(cur, name)
		info, err := root.Lstat(next)
		if errors.Is(err, fs.ErrNotExist) || err == nil && info.Mode()&os.ModeSymlink == 0 {
			cur = next
			continue
		}
		if err != nil || links >= 40 {
			return filepath.Clean(path), false
		}
		target, err := root.Readlink(next)
		if err != nil {
			return filepath.Clean(path), false
		}
		links++
		if filepath.IsAbs(target) {
			cur = "."
		}
		names = append(strings.Split(target, sep), names...)
	}
	return filepath.Join(sep, cur), true
}
