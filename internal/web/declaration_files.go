package web

import (
	"context"
	"errors"
	"io/fs"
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
	errShowOutside = newError(http.StatusNotFound, "UAM opens files of this thread's folder, temporary files up to 20 MiB and, by absolute path, files of a Project's folder, but not of .git, with credentials or of another thread's worktree; if the owner needs this file, copy it into the thread's folder")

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
		shown, err := declaredFile(ctx, roots.standing(), projects, grants, candidate, path)
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if err != nil {
			m.count(showCounts[err])
		}
		return shown, err
	}
}

// declaredFile is the absolute path under which the owner's page opens the
// file at path. The order and the rules are those of the links in a reply
// (resolveFiles): the Thread's folder, for a worktree the same file of its
// Project's, and the folder of a Project. A temporary file has a route of its
// own, which takes the path as the agent wrote it, candidate.
//
// The reason of a refusal comes only from a look into these folders. For
// every other path it is errShowOutside, which does not tell whether
// something is there.
func declaredFile(ctx context.Context, roots fileRoots, projects []Project, grants *tempGrants, candidate, path string) (string, error) {
	if root, rel, err := resolveTaskFile(roots.own, path); err == nil && readable(root, rel) {
		return filepath.Join(roots.own, rel), nil
	}
	own := whyNotIn(roots.own, path)
	if own == errShowFolder {
		return "", own
	}
	reasons := []error{own}
	if same := roots.inProject(path); same != "" {
		if isProjectFile(roots.project, same) {
			return path, nil
		}
		reasons = append(reasons, whyNotIn(roots.project, filepath.Join(roots.project, same)))
	}
	if filepath.IsAbs(candidate) {
		temp, err := grants.shown(ctx, candidate)
		if err == nil {
			return temp, nil
		}
		if project, _ := ofProject(projects, path); project != nil {
			return path, nil
		}
		_, dir, _ := projectAround(projects, path)
		reasons = append(reasons, err, whyNotIn(dir, path))
	}
	for _, reason := range reasons {
		if reason != errShowOutside {
			return "", reason
		}
	}
	return "", errShowOutside
}

// whyNotIn is why the file at path, which cannot be shown, is not one of the
// folder dir. It does not look at a path outside dir.
func whyNotIn(dir, path string) error {
	rel, err := filepath.Rel(dir, path)
	if dir == "" || err != nil || !filepath.IsLocal(rel) {
		return errShowOutside
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return errShowOutside
	}
	defer func() { _ = root.Close() }()
	return whyNot(root, rel)
}

func whyNot(root *os.Root, rel string) error {
	info, err := root.Stat(rel)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return errShowMissing
	case err == nil && info.IsDir():
		return errShowFolder
	}
	return errShowOutside
}

// shown is the real path of the temporary file at candidate, or why it cannot
// be granted. It grants nothing.
func (g *tempGrants) shown(ctx context.Context, candidate string) (string, error) {
	if g == nil {
		return "", errShowOutside
	}
	ctx, release, err := g.operation(ctx)
	if err != nil {
		return "", errShowOutside
	}
	defer release()
	roots, err := g.rootsForUse()
	if err != nil {
		return "", errShowOutside
	}
	rel, err := roots.relative(candidate)
	if err != nil {
		return "", errShowOutside
	}
	f, err := roots.checkedOpen(ctx, rel, nil, nil)
	if err != nil {
		return "", whyNot(roots.temp, rel)
	}
	defer func() { _ = f.Close() }()
	if _, err := grantFileInfo(f); err != nil || ctx.Err() != nil {
		return "", errShowOutside
	}
	return filepath.Join(roots.canonical, rel), nil
}
