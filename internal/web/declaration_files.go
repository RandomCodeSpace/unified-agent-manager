package web

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"unicode/utf8"
)

// The reasons why a file cannot be shown, for the agent, and the names under
// which the statistics count them.
var (
	errShowMissing = newError(http.StatusNotFound, "there is no file at this path; correct the path")
	errShowFolder  = newError(http.StatusNotFound, "this is a folder; name one file")
	errShowOutside = newError(http.StatusNotFound, "UAM opens files of this thread's folder, temporary files and, by absolute path, files of a Project's folder, but not of .git, with credentials or of another thread's worktree; if the owner needs this file, copy it into the thread's folder")

	showCounts = map[error]string{errShowMissing: "show_file_missing", errShowFolder: "show_file_folder", errShowOutside: "show_file_outside"}
)

// declarationValidator checks display intent only. File-opening authority
// stays with the existing workdir view, Project file and exact-file grant
// routes.
func (m *Manager) declarationValidator(id, workdir string) func(context.Context, string) (string, error) {
	return func(ctx context.Context, candidate string) (string, error) {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if candidate == "" || len(candidate) > maxGrantPathBytes || !utf8.ValidString(candidate) {
			return "", errShowMissing
		}
		path := candidate
		if !filepath.IsAbs(path) {
			path = filepath.Join(workdir, path)
		}
		path = filepath.Clean(path)
		m.mu.Lock()
		s := m.sessions[id]
		if m.closed || s == nil || s.removed || s.workdir != workdir {
			m.mu.Unlock()
			return "", errors.New("the thread is no longer open")
		}
		roots, projects := m.fileRootsLocked(s), m.projectsLocked()
		var grants *tempGrants
		for g := range m.fileGrants {
			grants = g
			break
		}
		m.mu.Unlock()
		shown := declaredFile(ctx, roots.standing(), projects, grants, candidate, path)
		if err := ctx.Err(); err != nil {
			return "", err
		}
		if shown != "" {
			return shown, nil
		}
		err := errShowOutside
		if info, statErr := os.Stat(path); statErr != nil {
			err = errShowMissing
		} else if info.IsDir() {
			err = errShowFolder
		}
		m.count(showCounts[err])
		return "", err
	}
}

// declaredFile is the absolute path under which the owner's page opens the
// file at path, or "". The order and the rules are those of the links in a
// reply (resolveFiles): the Thread's folder, for a worktree the same file of
// its Project's, and the folder of a Project. A temporary file has a route of
// its own, which takes the path as the agent wrote it, candidate.
func declaredFile(ctx context.Context, roots fileRoots, projects []Project, grants *tempGrants, candidate, path string) string {
	if root, rel, err := resolveTaskFile(roots.own, path); err == nil && readable(root, rel) {
		return filepath.Join(roots.own, rel)
	}
	if same := roots.inProject(path); same != "" && isProjectFile(roots.project, same) {
		return path
	}
	if !filepath.IsAbs(candidate) {
		return ""
	}
	if temp := grants.shown(ctx, candidate); temp != "" {
		return temp
	}
	if project, _ := ofProject(projects, path); project != nil {
		return path
	}
	return ""
}

// shown is the real path of the temporary file at candidate, or "" when it
// cannot be granted. It grants nothing.
func (g *tempGrants) shown(ctx context.Context, candidate string) string {
	if g == nil {
		return ""
	}
	ctx, release, err := g.operation(ctx)
	if err != nil {
		return ""
	}
	defer release()
	roots, err := g.rootsForUse()
	if err != nil {
		return ""
	}
	rel, err := roots.relative(candidate)
	if err != nil {
		return ""
	}
	f, err := roots.checkedOpen(ctx, rel, nil, nil)
	if err != nil {
		return ""
	}
	defer func() { _ = f.Close() }()
	if _, err := grantFileInfo(f); err != nil || ctx.Err() != nil {
		return ""
	}
	return filepath.Join(roots.canonical, rel)
}
