package web

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// gitTargetDir expands a home-relative value left unresolved by gitTargets.
func gitTargetDir(value, target string) string {
	if rest, ok := strings.CutPrefix(value, "~"); ok && (rest == "" || rest[0] == '/') {
		if home, err := os.UserHomeDir(); err == nil {
			return resolvedPath(home + rest)
		}
	}
	return target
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
// within it, its worktrees folder left out (feature.InWorktreesFolder). It is the
// check for what a Thread may treat as its own, never for what it must not
// touch.
func withinOwnDir(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && withinDir(dir, path) && !feature.InWorktreesFolder(rel)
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
	resolved, _, known := followLinks(path)
	return resolved, known
}

// followLinks is resolveEditPath, and says when the newest of the links on the
// way last changed: zero when there is none.
func followLinks(path string) (resolved string, newest time.Time, known bool) {
	if !filepath.IsAbs(path) {
		return filepath.Clean(path), newest, true
	}
	sep := string(filepath.Separator)
	// Inspect one relative name at a time from a fixed filesystem root.
	// Absolute links restart the walk there. The caller checks the resolved
	// destination against registered Projects and their worktrees.
	root, err := os.OpenRoot(sep)
	if err != nil {
		return filepath.Clean(path), newest, false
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
			return filepath.Clean(path), newest, false
		}
		target, err := root.Readlink(next)
		if err != nil {
			return filepath.Clean(path), newest, false
		}
		links++
		if at := changeTime(info); at.After(newest) {
			newest = at
		}
		if filepath.IsAbs(target) {
			cur = "."
		}
		names = append(strings.Split(target, sep), names...)
	}
	return filepath.Join(sep, cur), newest, true
}
