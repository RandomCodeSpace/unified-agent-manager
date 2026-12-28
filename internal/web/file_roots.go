package web

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// fileRoots are the folders the file links of a Thread are read from: its
// own, and for a Thread in a worktree its Project's, where the same relative
// path names the same file.
type fileRoots struct {
	written  string // the Thread's folder, as its replies spell it
	own      string // the same, or "" when its worktree is not there any more
	worktree string // "" for a Thread without a worktree of its own
	project  string // "" likewise
}

// Why the Project's folder answers for a Thread in a worktree.
const (
	worktreeRemoved = "removed" // the worktree is not there any more
	worktreeLacks   = "missing" // the worktree does not have the file
)

// headerFromProject names the reason on a file served from the Project's
// folder.
const headerFromProject = "Uam-From-Project"

// fileRootsLocked is what the Thread's record says; standing then looks at
// the disk, without the lock.
func (m *Manager) fileRootsLocked(s *webSession) fileRoots {
	roots := fileRoots{written: s.workdir, own: s.workdir}
	if s.folder.place != nil && s.folder.place.Worktree != "" {
		roots.worktree = s.folder.place.Worktree
		if p := m.projects[s.projectID]; p != nil {
			roots.project = p.Dir
		}
	}
	return roots
}

// standing drops the Thread's own folder when its worktree is not a real
// folder: removed, or a symbolic link or a file took a place on the way to
// it, which would lead out of the repository.
func (r fileRoots) standing() fileRoots {
	if r.worktree == "" {
		return r
	}
	way := []string{r.worktree}
	if parent := filepath.Dir(r.worktree); filepath.Base(parent) == feature.WorktreesFolder {
		way = append(way, parent)
	}
	for dir := filepath.Clean(r.own); dir != r.worktree && withinDir(r.worktree, dir); dir = filepath.Dir(dir) {
		way = append(way, dir)
	}
	if slices.ContainsFunc(way, func(dir string) bool {
		info, err := os.Lstat(dir)
		return err != nil || !info.IsDir()
	}) {
		r.own = ""
	}
	return r
}

func (m *Manager) fileRoots(id string) (fileRoots, error) {
	s, err := m.lookup(id)
	if err != nil {
		return fileRoots{}, err
	}
	m.mu.Lock()
	roots := m.fileRootsLocked(s)
	m.mu.Unlock()
	return roots.standing(), nil
}

// hasOwn reports whether p names a readable file of the Thread's own folder.
func (r fileRoots) hasOwn(p string) bool { return r.own != "" && readableTaskFile(r.own, p) }

func (r fileRoots) whyProject() string {
	if r.own == "" {
		return worktreeRemoved
	}
	return worktreeLacks
}

// privatePath reports whether rel, a path in a Project's folder, is none that
// another folder's Thread links to: it is git's, in another Thread's worktree,
// or a file that holds credentials. A disk that ignores the case of names has
// them under each spelling.
func privatePath(rel string) bool {
	rel = filepath.ToSlash(rel)
	return feature.CredentialName(rel) || slices.ContainsFunc(strings.Split(rel, "/"), func(part string) bool {
		return strings.EqualFold(part, ".git") || strings.EqualFold(part, feature.WorktreesFolder)
	})
}

// inProject is p, a path of the Thread's folder, as the path of the same file
// in the Project's folder; "" when that folder does not answer for p.
func (r fileRoots) inProject(p string) string {
	if r.project == "" {
		return ""
	}
	p = filepath.Clean(filepath.FromSlash(p))
	if filepath.IsAbs(p) {
		rel, err := filepath.Rel(r.written, p)
		if err != nil {
			return ""
		}
		p = rel
	}
	if !filepath.IsLocal(p) || privatePath(p) {
		return ""
	}
	return filepath.ToSlash(p)
}

// resolveProjectFile is resolveTaskFile for a file of a Project's folder that
// a Thread names. What counts is where the file really is: a symbolic link
// into another Thread's worktree leads to no file of the Project.
func resolveProjectFile(dir, rel string) (*os.Root, string, error) {
	if privatePath(rel) {
		return nil, "", errFileNotFound
	}
	root, name, err := resolveTaskFile(dir, rel)
	if err == nil && privatePath(name) {
		_ = root.Close()
		return nil, "", errFileNotFound
	}
	return root, name, err
}

// isProjectFile is readableTaskFile with the rules of resolveProjectFile.
func isProjectFile(dir, rel string) bool {
	root, name, err := resolveProjectFile(dir, rel)
	return err == nil && readable(root, name)
}

// folder is the root whose folder dir ("" for the root itself) is listed, and
// why that is the Project's; "" when neither has it.
func (r fileRoots) folder(dir string) (root, why string) {
	has := func(root string) bool {
		if root == "" || dir != "" {
			return root != "" && taskFolder(root, dir)
		}
		info, err := os.Stat(root)
		return err == nil && info.IsDir()
	}
	if r.inProject(dir) == "" || has(r.own) || !has(r.project) {
		return r.own, ""
	}
	return r.project, r.whyProject()
}

// viewProject opens the one regular file at rel in the Project's folder,
// never a folder's page.
func (r fileRoots) viewProject(rel string) (*ServedFile, error) {
	same := r.inProject("./" + rel)
	if same == "" || strings.HasSuffix(rel, "/") {
		return nil, errFileNotFound
	}
	root, name, err := resolveProjectFile(r.project, same)
	if err != nil {
		return nil, err
	}
	return serveFile(root, name)
}

// viewFromProject says whether the view route takes rel from the Project's
// folder: the Thread's own folder does not have it.
func (r fileRoots) viewFromProject(rel string) bool {
	if r.project == "" || strings.HasSuffix(rel, "/") {
		return false
	}
	if r.own != "" {
		f, err := openView(r.own, rel)
		if err == nil {
			_ = f.File.Close()
		}
		if err == nil || errors.Is(err, errViewFolder) {
			return false
		}
	}
	same := r.inProject("./" + rel)
	return same != "" && isProjectFile(r.project, same)
}

// fileProject names the Project a file is in when that is not the Thread's
// own folder.
type fileProject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ofProject finds the file that the absolute path p names in the folder of
// one of projects, the innermost one.
func ofProject(projects []Project, p string) (*fileProject, string) {
	in, _, target := projectAround(projects, p)
	if in == nil || !isProjectFile(in.Dir, target) {
		return nil, ""
	}
	return &fileProject{in.ID, in.Name}, target
}

// projectAround finds the innermost of projects whose folder, inDir, has the
// absolute path p at target, unless that is private there. It looks only at
// the names.
func projectAround(projects []Project, p string) (in *Project, inDir, target string) {
	p = filepath.Clean(p)
	for i := range projects {
		if projects[i].Scratch { // the folders of the Threads without a Project
			continue
		}
		for _, dir := range []string{projects[i].Dir, resolvedPath(projects[i].Dir)} {
			rel, err := filepath.Rel(dir, p)
			if err == nil && filepath.IsLocal(rel) && !privatePath(rel) && len(dir) > len(inDir) {
				in, inDir, target = &projects[i], dir, filepath.ToSlash(rel)
			}
		}
	}
	return in, inDir, target
}

// ViewProjectFile opens the one file at rel for the Thread id: of its own
// Project's folder, or of the Project other, whose file a reply names by its
// absolute path.
func (m *Manager) ViewProjectFile(id, other, rel string) (*ServedFile, error) {
	roots, err := m.fileRoots(id)
	if err != nil {
		return nil, err
	}
	if other != "" {
		m.mu.Lock()
		roots.project = ""
		if p := m.projects[other]; p != nil && !p.Scratch {
			roots.project = p.Dir
		}
		m.mu.Unlock()
	}
	return roots.viewProject(rel)
}
