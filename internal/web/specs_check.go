package web

import (
	"cmp"
	"errors"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// specsRepoRemoved is the note a Project shows after UAM dropped a specs
// repo choice that no longer passed validSpecsRepoLocked.
const specsRepoRemoved = "Specs repo setting was invalid and was removed"

// specsBounds are the folders a specs repo must keep clear of, with their
// links resolved: the home folder, UAM's folder, the Copilot home, every
// Project folder and tracked worktree, and the other Projects' choices.
type specsBounds struct {
	home, config, copilot string
	owned                 []specsOwner
	bound                 map[string]store.WebSpecsRepo
}

// specsOwner is a Project folder or tracked worktree and its Project name.
type specsOwner struct{ name, dir string }

// overlaps reports whether a and b are the same folder or one holds the
// other, by path.
func overlaps(a, b string) bool { return withinDir(a, b) || withinDir(b, a) }

// chainOf is the identity of path and of each folder above it, path first;
// nil when path is not there. Identities match a folder however it is
// named: in another case on a case-insensitive filesystem or through a bind
// mount.
func chainOf(path string) []os.FileInfo {
	var out []os.FileInfo
	for p := path; ; p = filepath.Dir(p) {
		info, err := os.Stat(p) // #nosec G703 -- a folder of the owner's choice or UAM's own; only its identity is read.
		switch {
		case err == nil:
			out = append(out, info)
		case len(out) == 0:
			return nil
		}
		if filepath.Dir(p) == p {
			return out
		}
	}
}

// inChain reports whether chain holds the folder info.
func inChain(chain []os.FileInfo, info os.FileInfo) bool {
	return slices.ContainsFunc(chain, func(c os.FileInfo) bool { return os.SameFile(c, info) })
}

// overlapsAt is overlaps by path or by identity.
func overlapsAt(a, b string) bool {
	if overlaps(a, b) {
		return true
	}
	ca, cb := chainOf(a), chainOf(b)
	return len(ca) > 0 && len(cb) > 0 && (inChain(ca, cb[0]) || inChain(cb, ca[0]))
}

// sameDir reports whether a and b name one folder, by path or identity.
func sameDir(a, b string) bool {
	if a == b {
		return true
	}
	ia, errA := os.Stat(a) // #nosec G703 -- stored specs repo folders; only their identity is read.
	ib, errB := os.Stat(b) // #nosec G703 -- as above.
	return errA == nil && errB == nil && os.SameFile(ia, ib)
}

// checkPlace refuses dir, an absolute folder with its links resolved, as a
// specs repo for where it is: the filesystem root, the home folder or a
// folder holding it, and a folder that is, is in or holds UAM's folder, the
// Copilot home, a Project folder or a tracked worktree.
// Folders compare by path and by identity (chainOf). dir need not exist
// yet: a folder about to be made is in what its parent is in.
func (b specsBounds) checkPlace(dir string) error {
	bad := func(format string, args ...any) error {
		return newError(http.StatusBadRequest, format, args...)
	}
	here := chainOf(dir)
	in := here
	if here == nil {
		in = chainOf(filepath.Dir(dir))
	}
	// isIn: dir is or is in root; holds: dir is or holds root.
	isIn := func(root string) bool {
		rc := chainOf(root)
		return withinDir(root, dir) || len(rc) > 0 && inChain(in, rc[0])
	}
	holds := func(root string) bool {
		return withinDir(dir, root) || here != nil && inChain(chainOf(root), here[0])
	}
	near := func(root string) bool { return root != "" && (isIn(root) || holds(root)) }
	switch {
	case dir == string(filepath.Separator):
		return bad("choose a folder below the filesystem root")
	case b.home != "" && holds(b.home):
		return bad("%s is or holds your home folder, not a specs repo", dir)
	case near(b.config):
		return bad("%s is, is in or holds UAM's own folder, not a specs repo", dir)
	case near(b.copilot):
		return bad("%s is, is in or holds the Copilot home folder, not a specs repo", dir)
	}
	for _, o := range b.owned {
		if near(o.dir) {
			return bad("%s is, is in or holds a UAM Project (%s), not a specs repo", dir, o.name)
		}
	}
	return nil
}

// checkRepo refuses dir as a specs repo whatever the Project folder in it:
// a path that is not absolute, clean and free of links, no folder, a place
// checkPlace refuses, and a folder whose .git is not a folder, as in a
// linked worktree or a submodule.
func (b specsBounds) checkRepo(dir string) error {
	if err := checkPathText("specs repo", dir); err != nil {
		return err
	}
	resolved, err := filepath.EvalSymlinks(dir)
	switch {
	case filepath.Clean(dir) != dir:
		return newError(http.StatusBadRequest, "use the clean folder path")
	case err != nil:
		return newError(http.StatusConflict, "specs repo not found: %s", dir)
	case resolved != dir:
		return newError(http.StatusBadRequest, "use the resolved folder path %q", resolved)
	}
	if info, err := os.Stat(dir); err != nil || !info.IsDir() { // #nosec G703 -- a clean absolute folder the owner chose, links resolved; only its type is read.
		return newError(http.StatusBadRequest, "%s is not a folder", dir)
	}
	if err := b.checkPlace(dir); err != nil {
		return err
	}
	if !gitTop(dir) {
		return newError(http.StatusBadRequest, "%s is not a git repo: choose the top folder of a repository, not a worktree or submodule", dir)
	}
	return nil
}

// check refuses r as Project id's specs repo: checkRepo, a Project folder
// name that is not one plain name, a Project folder that exists as anything
// but a real folder, and the folder another Project already uses there,
// whatever the case of its name.
func (b specsBounds) check(r store.WebSpecsRepo, id string) error {
	if err := checkSpecsFolder(r.Folder); err != nil {
		return err
	}
	if err := b.checkRepo(r.Dir); err != nil {
		return err
	}
	info, err := os.Lstat(filepath.Join(r.Dir, r.Folder))
	if err == nil && !info.IsDir() || err != nil && !errors.Is(err, fs.ErrNotExist) {
		return newError(http.StatusBadRequest, "%s in the specs repo is not a folder", r.Folder)
	}
	for _, other := range slices.Sorted(maps.Keys(b.bound)) {
		if o := b.bound[other]; other != id && strings.EqualFold(o.Folder, r.Folder) && sameDir(o.Dir, r.Dir) {
			return newError(http.StatusBadRequest, "another Project already keeps its specs in %s", filepath.Join(r.Dir, r.Folder))
		}
	}
	return nil
}

// specsBoundsLocked are the bounds for a specs repo as UAM runs now. The
// caller holds mu.
func (m *Manager) specsBoundsLocked() specsBounds {
	b := specsBounds{config: resolvedPath(m.configDir()), bound: map[string]store.WebSpecsRepo{}}
	if home, err := m.userHomeDir(); err == nil && filepath.IsAbs(home) {
		b.home = resolvedPath(filepath.Clean(home))
	}
	if copilot, err := m.copilotHomeDir(); err == nil && filepath.IsAbs(copilot) {
		b.copilot = resolvedPath(filepath.Clean(copilot))
	}
	for _, p := range m.projects {
		if p.Dir != "" {
			b.owned = append(b.owned, specsOwner{p.Name, resolvedPath(p.Dir)})
		}
		if p.SpecsRepo != nil {
			b.bound[p.ID] = *p.SpecsRepo
		}
	}
	for _, s := range m.sessions {
		if s.removed || s.place == nil || s.place.Worktree == "" {
			continue
		}
		dir := cmp.Or(s.checkout.Root, resolvedPath(s.place.Worktree))
		if p := m.projects[s.projectID]; p != nil {
			b.owned = append(b.owned, specsOwner{p.Name, dir})
		}
	}
	return b
}

// specsBoundsOf are the bounds for a specs repo in cfg, a configuration
// UAM is about to load, on a machine with these folders.
func specsBoundsOf(cfg *store.Config, home, config, copilot string) specsBounds {
	b := specsBounds{config: resolvedPath(config), bound: map[string]store.WebSpecsRepo{}}
	if filepath.IsAbs(home) {
		b.home = resolvedPath(filepath.Clean(home))
	}
	if filepath.IsAbs(copilot) {
		b.copilot = resolvedPath(filepath.Clean(copilot))
	}
	for id, p := range cfg.WebProjects {
		if filepath.IsAbs(p.Dir) {
			b.owned = append(b.owned, specsOwner{p.Name, resolvedPath(filepath.Clean(p.Dir))})
		}
		if p.SpecsRepo != nil {
			b.bound[id] = *p.SpecsRepo
		}
	}
	for _, rec := range cfg.Sessions {
		if rec.Web == nil || rec.Web.Place == nil || !filepath.IsAbs(rec.Web.Place.Worktree) {
			continue
		}
		b.owned = append(b.owned, specsOwner{cfg.WebProjects[rec.Web.ProjectID].Name, resolvedPath(filepath.Clean(rec.Web.Place.Worktree))})
	}
	return b
}

// specsBoundsFor are the bounds for a specs repo in cfg on this machine.
func (m *Manager) specsBoundsFor(cfg *store.Config) specsBounds {
	home, _ := m.userHomeDir()
	copilot, _ := m.copilotHomeDir()
	return specsBoundsOf(cfg, home, m.configDir(), copilot)
}

// validSpecsRepoLocked refuses dir and folder as Project projectID's specs
// repo. Every save, create, load, restore and use goes through it, so a
// choice that stopped being valid, such as a folder swapped for a link,
// grants nothing. The caller holds mu.
func (m *Manager) validSpecsRepoLocked(dir, folder, projectID string) error {
	return m.specsBoundsLocked().check(store.WebSpecsRepo{Dir: dir, Folder: folder}, projectID)
}

// specsRepoGone reports whether dir is not on this machine: a choice of it
// is kept, and grants nothing until it is back.
func specsRepoGone(dir string) bool {
	_, err := os.Lstat(dir) // #nosec G703 -- a stored folder path, only its presence is read.
	return errors.Is(err, fs.ErrNotExist)
}

// dropInvalidSpecsRepos removes from cfg each specs repo choice that bounds
// refuses for a reason other than the repo being gone, leaving the note on
// its Project, in Project ID order so that of two Projects with the same
// choice the later one keeps it. It reports the Projects it changed.
func dropInvalidSpecsRepos(cfg *store.Config, b specsBounds) []string {
	var dropped []string
	for _, id := range slices.Sorted(maps.Keys(cfg.WebProjects)) {
		p := cfg.WebProjects[id]
		if p.SpecsRepo == nil {
			continue
		}
		err := b.check(*p.SpecsRepo, id)
		if err == nil || filepath.IsAbs(p.SpecsRepo.Dir) && filepath.Clean(p.SpecsRepo.Dir) == p.SpecsRepo.Dir && specsRepoGone(p.SpecsRepo.Dir) {
			continue
		}
		log.Warn("invalid specs repo removed", "project", id, "error", err)
		p.SpecsRepo, p.SpecsRepoNote = nil, specsRepoRemoved
		cfg.WebProjects[id] = p
		delete(b.bound, id)
		dropped = append(dropped, id)
	}
	return dropped
}

// specsReposLocked are the specs repos of every Project that can use one
// now. The caller holds mu.
func (m *Manager) specsReposLocked() []string {
	var repos []string
	for _, p := range m.projects {
		if m.specsDirLocked(p) != "" && !slices.Contains(repos, p.SpecsRepo.Dir) {
			repos = append(repos, p.SpecsRepo.Dir)
		}
	}
	return repos
}

// inSpecsRepo reports whether path is in one of repos.
// It compares by path and by identity: path's nearest existing folder and
// those above it against each repo.
func inSpecsRepo(path string, repos []string) bool {
	return slices.ContainsFunc(repos, func(r string) bool { return withinAt(r, path) })
}

// withinAt reports whether path is dir or below it, by identity when dir
// exists (comparing dir against path's nearest existing ancestor and those
// above it) and by path otherwise.
func withinAt(dir, path string) bool {
	if dir == "" || path == "" {
		return false
	}
	info, err := os.Stat(dir) // #nosec G703 -- a specs repo or folder UAM checked; only its identity is read.
	if err != nil {
		return withinDir(dir, path)
	}
	for p := resolvedPath(path); ; p = filepath.Dir(p) {
		if chain := chainOf(p); chain != nil {
			return inChain(chain, info)
		}
		if filepath.Dir(p) == p {
			return false
		}
	}
}

// openSpecsRoot opens dir, a Project folder in the specs repo repo, through
// an os.Root on the repo: dir must be a real folder in it, not a link, and
// the root refuses any path that leaves the repo.
func openSpecsRoot(repo, dir string) (*os.Root, error) {
	rel, err := filepath.Rel(repo, dir)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return nil, fs.ErrNotExist
	}
	r, err := os.OpenRoot(repo)
	if err != nil {
		return nil, err
	}
	defer func() { _ = r.Close() }()
	if info, err := r.Lstat(rel); err != nil || !info.IsDir() {
		return nil, fs.ErrNotExist
	}
	return r.OpenRoot(rel)
}
