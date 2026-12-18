package web

import (
	"cmp"
	"errors"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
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
// other.
func overlaps(a, b string) bool { return withinDir(a, b) || withinDir(b, a) }

// checkPlace refuses dir, an absolute folder with its links resolved, as a
// specs repo for where it is: the filesystem root, the home folder or a
// folder holding it, and a folder that is, is in or holds UAM's folder, the
// Copilot home, a Project folder or a tracked worktree.
func (b specsBounds) checkPlace(dir string) error {
	bad := func(format string, args ...any) error {
		return newError(http.StatusBadRequest, format, args...)
	}
	switch {
	case dir == string(filepath.Separator):
		return bad("choose a folder below the filesystem root")
	case b.home != "" && withinDir(dir, b.home):
		return bad("%s is or holds your home folder, not a specs repo", dir)
	case b.config != "" && overlaps(dir, b.config):
		return bad("%s is, is in or holds UAM's own folder, not a specs repo", dir)
	case b.copilot != "" && overlaps(dir, b.copilot):
		return bad("%s is, is in or holds the Copilot home folder, not a specs repo", dir)
	}
	for _, o := range b.owned {
		if overlaps(dir, o.dir) {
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
// but a real folder, and the folder another Project already uses there.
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
		if other != id && b.bound[other] == r {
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
func inSpecsRepo(path string, repos []string) bool {
	return slices.ContainsFunc(repos, func(r string) bool { return withinDir(r, path) })
}

// specsGitReads are the git commands that only read, allowed anywhere in
// the Thread's own specs folder; specsGitWrites change only the paths they
// name, each of which must stay in it.
var (
	specsGitReads  = []string{"status", "diff", "log", "show", "ls-files", "blame"}
	specsGitWrites = []string{"add", "commit", "rm", "mv", "restore"}
)

// specsGitDeny confines the shell calls of use that touch a specs repo,
// any Project's, to own, the Thread's Project folder in its specs repo (""
// for none). The repository there is shared by Projects, so a git call in
// it must stand in own through -C, run one of specsGitReads or
// specsGitWrites, and name each path it changes inside own: -a, --all,
// --update, --include, --amend and --pathspec-from-file, which reach the
// rest of the repository, are refused, as is a commit that names no path.
// --git-dir, --work-tree, -c core.worktree and GIT_DIR-like variables may
// not point into a specs repo, and a cd into one is refused, so that no
// later call runs there unnamed. dir is where the shell stands. It is a
// seatbelt like gitGuardToolUse, not a sandbox.
func specsGitDeny(use agentapi.ToolUse, dir, own string, repos []string) string {
	if len(repos) == 0 {
		return ""
	}
	at := func(base, value string) string {
		if rest, ok := strings.CutPrefix(value, "~"); ok {
			home, err := os.UserHomeDir()
			if err != nil || rest != "" && rest[0] != '/' {
				return ""
			}
			return resolvedPath(home + rest)
		}
		return resolvedPath(rawJoin(base, value))
	}
	return walkShellCalls(use, func(words []string, assigns []*syntax.Assign) string {
		if len(words) == 0 {
			return ""
		}
		switch path.Base(words[0]) {
		case "cd", "pushd":
			for _, w := range words[1:] {
				if !strings.HasPrefix(w, "-") && inSpecsRepo(at(dir, w), repos) {
					return "uam scope: do not cd into a specs repo; run git there with git -C " + cmp.Or(own, "<folder>") + "."
				}
			}
			return ""
		case "git":
		default:
			return ""
		}
		for _, a := range assigns {
			if a.Name != nil && slices.Contains(gitScopeEnv, a.Name.Value) && a.Value != nil && inSpecsRepo(at(dir, glabLiteral(a.Value.Parts)), repos) {
				return "uam scope: " + a.Name.Value + " may not point into a specs repo; use git -C " + cmp.Or(own, "<folder>") + "."
			}
		}
		cwd, other, i := resolvedPath(dir), "", 1
		for ; i < len(words) && strings.HasPrefix(words[i], "-"); i++ {
			flag, value, inline := strings.Cut(words[i], "=")
			if !inline && gitGlobalTakesValue(flag) && i+1 < len(words) {
				i++
				value = words[i]
			}
			switch {
			case flag == "-C":
				cwd = at(cwd, value)
			case flag == "--git-dir" || flag == "--work-tree":
				if inSpecsRepo(at(cwd, value), repos) {
					return "uam scope: git " + flag + " may not point into a specs repo; use git -C " + cmp.Or(own, "<folder>") + "."
				}
				other = flag
			case flag == "-c":
				if key, v, ok := strings.Cut(value, "="); ok && strings.EqualFold(key, "core.worktree") && inSpecsRepo(at(cwd, v), repos) {
					return "uam scope: git -c core.worktree may not point into a specs repo."
				}
				other = flag
			case flag != "--no-pager" && flag != "-P":
				other = flag
			}
		}
		if !inSpecsRepo(cwd, repos) {
			return ""
		}
		if own == "" {
			return "uam scope: " + cwd + " is in a specs repo this Project does not use; leave it to the Projects that do."
		}
		if !withinDir(own, cwd) {
			return "uam scope: " + cwd + " is in the specs repo but outside this Project's folder there; run git with -C " + own + "."
		}
		if other != "" {
			return "uam scope: in the specs repo, run git with -C " + own + " and no other option before the command, not " + other + "."
		}
		if i >= len(words) {
			return ""
		}
		sub, args := words[i], words[i+1:]
		switch {
		case slices.Contains(specsGitReads, sub):
			if slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, "--output") }) {
				return "uam scope: in the specs repo, git " + sub + " may not write --output files."
			}
			return ""
		case slices.Contains(specsGitWrites, sub):
			return specsGitPaths(sub, args, own)
		}
		return "uam scope: in the specs repo, which other Projects share, git runs only " + strings.Join(append(slices.Clone(specsGitReads), specsGitWrites...), ", ") + ". Ask the owner for anything else."
	})
}

// specsGitPaths refuses args of git sub, one of specsGitWrites, that reach
// past the paths it names in own, or name none: the paths must be relative
// and stay in the folder, with no pathspec magic.
func specsGitPaths(sub string, args []string, own string) string {
	deny := func(what string) string {
		return "uam scope: in the specs repo, git " + sub + " " + what + ". Name each path inside " + own + ", as in git -C " + own + " " + sub + " -- specs/."
	}
	shortValue := map[string]string{"commit": "mFCct", "restore": "s"}[sub]
	longValue := []string{"--message", "--file", "--reuse-message", "--reedit-message", "--author", "--date", "--template", "--fixup", "--squash", "--cleanup", "--trailer", "--source"}
	refused := []string{"--all", "--update", "--include", "--amend", "--pathspec-from-file", "--no-ignore-removal"}
	paths, options := 0, true
	for j := 0; j < len(args); j++ {
		a := args[j]
		switch {
		case options && a == "--":
			options = false
		case options && strings.HasPrefix(a, "--"):
			name, _, inline := strings.Cut(a, "=")
			if slices.Contains(refused, name) {
				return deny("may not use " + name)
			}
			if !inline && slices.Contains(longValue, name) {
				j++
			}
		case options && strings.HasPrefix(a, "-") && a != "-":
			for k := 1; k < len(a); k++ {
				if strings.ContainsRune("aAuiI", rune(a[k])) {
					return deny("may not use -" + string(a[k]))
				}
				if strings.ContainsRune(shortValue, rune(a[k])) {
					if k == len(a)-1 {
						j++
					}
					break
				}
			}
		default:
			if strings.HasPrefix(a, ":") || !filepath.IsLocal(a) {
				return deny("may not name " + a)
			}
			paths++
		}
	}
	if paths == 0 {
		return deny("names no path")
	}
	return ""
}
