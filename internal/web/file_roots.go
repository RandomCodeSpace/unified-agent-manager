package web

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// fileRoots are the folders the file links of a Thread are read from: its
// own, and for a Thread in a worktree its Project's, where the same relative
// path names the same file.
type fileRoots struct {
	own     string
	project string // "" for a Thread without a worktree of its own
}

// Why the Project's folder answers for a Thread in a worktree.
const (
	worktreeRemoved = "removed" // the worktree is not there any more
	worktreeLacks   = "missing" // the worktree does not have the file
)

// headerFromProject names the reason on a file served from the Project's
// folder.
const headerFromProject = "Uam-From-Project"

func (m *Manager) fileRootsLocked(s *webSession) fileRoots {
	roots := fileRoots{own: s.workdir}
	if p := m.projects[s.projectID]; p != nil && s.place != nil && s.place.Worktree != "" {
		roots.project = p.Dir
	}
	return roots
}

func (m *Manager) fileRoots(id string) (fileRoots, error) {
	s, err := m.lookup(id)
	if err != nil {
		return fileRoots{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.fileRootsLocked(s), nil
}

func (r fileRoots) whyProject() string {
	if _, err := os.Stat(r.own); errors.Is(err, fs.ErrNotExist) {
		return worktreeRemoved
	}
	return worktreeLacks
}

// inProject is p, a path of the Thread's folder, as the path of the same file
// in the Project's folder. It is "" when that folder does not answer for p:
// other Threads' worktrees in it are not the Project's files.
func (r fileRoots) inProject(p string) string {
	if r.project == "" {
		return ""
	}
	p = filepath.Clean(filepath.FromSlash(p))
	if filepath.IsAbs(p) {
		rel, err := filepath.Rel(r.own, p)
		if err != nil {
			return ""
		}
		p = rel
	}
	if !filepath.IsLocal(p) || inWorktreesFolder(p) {
		return ""
	}
	return filepath.ToSlash(p)
}

// folder is the root whose folder dir ("" for the root itself) is listed, and
// why that is the Project's.
func (r fileRoots) folder(dir string) (root, why string) {
	has := func(root string) bool {
		if dir != "" {
			return taskFolder(root, dir)
		}
		info, err := os.Stat(root)
		return err == nil && info.IsDir()
	}
	if r.inProject(dir) == "" || has(r.own) || !has(r.project) {
		return r.own, ""
	}
	return r.project, r.whyProject()
}

// view opens the file at rel for the view route, from the Project's folder
// with project.
func (r fileRoots) view(rel string, project bool) (*ServedFile, error) {
	if !project {
		return openView(r.own, rel)
	}
	if r.inProject(strings.TrimSuffix("./"+rel, "/")) == "" {
		return nil, errFileNotFound
	}
	return openView(r.project, rel)
}

// viewFromProject says whether the view route takes rel from the Project's
// folder: the Thread's own folder does not have it.
func (r fileRoots) viewFromProject(rel string) bool {
	has := func(project bool) bool {
		f, err := r.view(rel, project)
		if err == nil {
			_ = f.File.Close()
		}
		return err == nil || errors.Is(err, errViewFolder)
	}
	return r.project != "" && !has(false) && has(true)
}

// fileProject names the Project a file is in when that is not the Thread's
// own folder.
type fileProject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ofProject finds the file that the absolute path p names in the folder of
// one of projects, the innermost one, less the worktrees there.
func ofProject(projects []Project, p string) (*fileProject, string) {
	p = filepath.Clean(p)
	var in *Project
	inDir, target := "", ""
	for i := range projects {
		if projects[i].Scratch { // the folders of the Threads without a Project
			continue
		}
		for _, dir := range []string{projects[i].Dir, resolvedPath(projects[i].Dir)} {
			rel, err := filepath.Rel(dir, p)
			if err == nil && rel != "." && filepath.IsLocal(rel) && !inWorktreesFolder(rel) && len(dir) > len(inDir) {
				in, inDir, target = &projects[i], dir, filepath.ToSlash(rel)
			}
		}
	}
	if in == nil || !readableTaskFile(in.Dir, target) {
		return nil, ""
	}
	return &fileProject{in.ID, in.Name}, target
}

// ViewProjectFile opens one file of the Project id, for a reply that names it
// by its absolute path.
func (m *Manager) ViewProjectFile(id, rel string) (*ServedFile, error) {
	m.mu.Lock()
	p := m.projects[id]
	roots := fileRoots{}
	if p != nil && !p.Scratch {
		roots.project = p.Dir
	}
	m.mu.Unlock()
	return roots.view(rel, true)
}
