package web

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/daemonruntime"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// No Project (docs/guide/threads.md "Projects") is a stored Project whose
// Threads each run in a new folder of their own under the scratch root, and
// are deleted when that folder is.

const scratchName = "No Project"

// scratchUnavailable are the options No Project never offers: its Threads'
// folders have no branches to make or switch, and it has no remote.
var scratchUnavailable = []string{optionBranch, optionSwitch, optionWorktree, optionWorktreeRemote, optionDetectLink}

// scratchMarker is the file in the root that holds when the root was made.
// The sweep judges only Threads made at or after that time, so a root that
// was deleted and made again never deletes the Threads of the old one.
const scratchMarker = ".uam-scratch"

// scratchRoots are the No Project roots of this process's Managers; git run
// in one never looks above its config folder (gitCeiling).
var scratchRoots sync.Map

// gitCeiling is the environment that stops git run in dir, when dir is in a
// No Project root, from finding a repository that holds the config folder.
// It is empty for any other dir.
func gitCeiling(dir string) []string {
	var env []string
	scratchRoots.Range(func(k, _ any) bool {
		root := k.(string)
		if dir != root && !strings.HasPrefix(dir, root+string(filepath.Separator)) {
			return true
		}
		ceiling := filepath.Dir(root)
		if old := os.Getenv("GIT_CEILING_DIRECTORIES"); old != "" {
			ceiling += string(filepath.ListSeparator) + old
		}
		env = []string{"GIT_CEILING_DIRECTORIES=" + ceiling}
		return false
	})
	return env
}

// scratchRoot is the folder No Project's Thread folders are made in, beside
// the config file. It is read from the config path every time, never from a
// stored Project, and is not the system temp folder, which a reboot empties.
func (m *Manager) scratchRoot() (string, error) {
	return filepath.Abs(filepath.Join(filepath.Dir(m.store.Path()), "scratch"))
}

// ensureScratch adds No Project to cfg when it has none, and points it at
// root. It reports whether it changed cfg. The record must always exist:
// without it assignProjects would make every Thread folder a Project.
func ensureScratch(cfg *store.Config, root string, now time.Time) (bool, error) {
	for id, p := range cfg.WebProjects {
		if !p.Scratch {
			continue
		}
		if p.Dir == root {
			return false, nil
		}
		p.Dir = root
		cfg.WebProjects[id] = p
		return true, nil
	}
	id, err := newUUID()
	if err != nil {
		return false, fmt.Errorf("generate project id: %w", err)
	}
	if cfg.WebProjects == nil {
		cfg.WebProjects = map[string]store.WebProject{}
	}
	cfg.WebProjects[id] = store.WebProject{ID: id, Name: scratchName, Dir: root, CreatedAt: now, Scratch: true}
	return true, nil
}

// scratchFolder makes a new No Project Thread's folder (mode 0700) in the
// root, making the root and its marker first when they are missing, and
// returns it with the function that removes it if the Thread is not made.
func (m *Manager) scratchFolder() (string, func(), error) {
	root, err := m.scratchRoot()
	if err == nil {
		err = daemonruntime.EnsureDir(root)
	}
	if err == nil {
		err = m.markScratch(root)
	}
	if err != nil {
		return "", nil, fmt.Errorf("make the thread's folder: %w", err)
	}
	dir, err := os.MkdirTemp(root, "thread-")
	if err != nil {
		return "", nil, fmt.Errorf("make the thread's folder: %w", err)
	}
	return dir, func() { _ = os.RemoveAll(dir) }, nil
}

// markScratch writes the root's marker with the time now unless it holds a
// time already; one that cannot be read is replaced.
// Replacing only moves the time later, which keeps more Threads.
func (m *Manager) markScratch(root string) error {
	if _, ok := scratchMade(root); ok {
		return nil
	}
	return atomicfile.Write(filepath.Join(root, scratchMarker), scratchMarker+"-*", []byte(m.now().UTC().Format(time.RFC3339Nano)))
}

// scratchMade is the time in root's marker; false without a root or a
// marker that can be read.
func scratchMade(root string) (time.Time, bool) {
	b, err := os.ReadFile(filepath.Join(root, scratchMarker)) // #nosec G304 -- a fixed name in the config folder.
	if err != nil {
		return time.Time{}, false
	}
	made, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(string(b)))
	return made, err == nil
}

// inScratch reports whether dir is the root or a folder in it, links
// resolved: no other Project has its folder there. A root that cannot be
// named counts, so nothing gets past it.
func (m *Manager) inScratch(dir string) bool {
	root, err := m.scratchRoot()
	return err != nil || withinDir(resolvedPath(root), resolvedPath(dir))
}

// isScratchFolder reports whether dir is a real folder made directly in the
// root, as a No Project Thread's folder is: never a link, never the root
// itself, links above it resolved.
func (m *Manager) isScratchFolder(dir string) bool {
	root, err := m.scratchRoot()
	if err != nil {
		return false
	}
	info, err := lstatInParent(dir)
	return err == nil && info.IsDir() && filepath.Dir(resolvedPath(dir)) == resolvedPath(root)
}

// removeScratchFolder deletes a deleted No Project Thread's folder dir, but
// only one isScratchFolder accepts. The caller checked no other Thread
// record runs in it.
func (m *Manager) removeScratchFolder(dir string) {
	if !m.isScratchFolder(dir) {
		return
	}
	if err := os.RemoveAll(dir); err != nil {
		log.Warn("remove a no project thread's folder failed", "error", err)
	}
}

// sweepScratch deletes each No Project Thread whose folder in the root was
// deleted. Only a folder that does not exist, while the root and its marker
// do, counts, and only for a Thread made at or after the marker's time; any
// other error, a missing root or marker, or a busy Thread leaves it be.
func (m *Manager) sweepScratch() {
	root, err := m.scratchRoot()
	if err != nil {
		return
	}
	type thread struct {
		id, dir string
		created time.Time
	}
	var threads []thread
	m.mu.Lock()
	for _, s := range m.sessions {
		if p := m.projects[s.projectID]; p != nil && p.Scratch && !s.removed && filepath.Dir(s.workdir) == root {
			threads = append(threads, thread{s.id, s.workdir, s.createdAt})
		}
	}
	m.mu.Unlock()
	for _, t := range threads {
		if _, err := os.Lstat(t.dir); !errors.Is(err, fs.ErrNotExist) {
			continue
		}
		// Read for each Thread: the root may go, or be made again, meanwhile.
		if made, ok := scratchMade(root); !ok || t.created.Before(made) {
			continue
		}
		if err := m.deleteTask(t.id, true); err != nil {
			log.Debug("no project thread kept for now", "session", t.id, "error", err)
		}
	}
}
