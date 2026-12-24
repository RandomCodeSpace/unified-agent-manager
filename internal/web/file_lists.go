package web

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	// maxFileListBytes and maxFileListWalk bound a folder's list: what git
	// may print, and the entries a walk without git visits.
	maxFileListBytes = 32 << 20
	maxFileListWalk  = 200_000
	// fileListAge is how long a list answers new questions, or a failure to
	// read it; one that took longer answers for ten times as long as that
	// took, at most maxFileListAge.
	fileListAge    = 2 * time.Second
	maxFileListAge = 30 * time.Second
	// maxFileListReads bounds the folders read at once.
	maxFileListReads = 2
	// maxNamedChecks bounds the files looked at for one name.
	maxNamedChecks = 200
)

// fileList is a folder's files, for a name that says no folder (`gen.py`) or
// only the last ones (`lib/gen.py`). Each path ends in a NUL byte.
type fileList struct {
	started time.Time
	done    chan struct{} // closed once the fields below are set
	paths   string
	// complete is false when the folder has more files than a list holds,
	// which leaves a name's uniqueness unproven: then it has no paths.
	complete bool
	err      error
}

// filesUnder is dir's list, not older than its age (fileListAge) and read at
// or after since. One read of a folder runs at a time, for every question that
// waits for it, and a question that is given up does not stop it.
func (m *Manager) filesUnder(ctx context.Context, dir string, since time.Time) (*fileList, error) {
	dir = resolvedPath(dir)
	for {
		m.mu.Lock()
		list := m.fileLists[dir]
		if list == nil {
			if m.closed {
				m.mu.Unlock()
				return nil, errShuttingDown
			}
			list = &fileList{started: time.Now(), done: make(chan struct{})}
			if m.fileLists == nil {
				m.fileLists = map[string]*fileList{}
			}
			m.fileLists[dir] = list
			m.wg.Add(1)
			go m.readFileList(dir, list)
		}
		m.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-list.done:
		}
		if !list.started.Before(since) {
			return list, list.err
		}
		m.dropFileList(dir, list)
	}
}

// dropFileList forgets list, so the next question reads dir again.
func (m *Manager) dropFileList(dir string, list *fileList) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.fileLists[dir] == list {
		delete(m.fileLists, dir)
	}
}

func (m *Manager) readFileList(dir string, list *fileList) {
	defer m.wg.Done()
	defer log.Recover("list a folder's files", &m.mu)
	list.err = errors.New("the folder's files were not read")
	defer func() {
		age := min(max(m.fileListAge, 10*time.Since(list.started)), maxFileListAge)
		close(list.done)
		time.AfterFunc(age, func() { m.dropFileList(dir, list) })
	}()
	select {
	case m.fileListReads <- struct{}{}:
		defer func() { <-m.fileListReads }()
	case <-m.ctx.Done():
		return
	}
	list.paths, list.complete, list.err = readFileNames(m.ctx, dir)
}

// readFileNames lists dir's files as git knows them: tracked ones and new ones
// that no .gitignore names. Without git it walks the folder. A folder with
// more files than a list holds has no paths and is not complete.
func readFileNames(ctx context.Context, dir string) (paths string, complete bool, err error) {
	repo, _, err := openRepo(ctx, dir)
	if err != nil {
		return "", false, err
	}
	if repo == nil {
		timed, cancel := context.WithTimeout(ctx, gitTimeout)
		defer cancel()
		paths, complete = walkFiles(timed, dir, maxFileListWalk, maxFileListBytes)
		return paths, complete, ctx.Err()
	}
	raw, code, stderr, err := runGit(ctx, repo.git, dir, maxFileListBytes+1, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
	if err != nil {
		return "", false, err
	}
	if code != 0 {
		return "", false, newError(http.StatusBadGateway, "git ls-files failed: %s", gitMessage(stderr))
	}
	if len(raw) > maxFileListBytes {
		return "", false, nil
	}
	return string(raw), true, nil
}

// walkFiles is readFileNames for a folder without git, less its node_modules.
// More entries or a longer list than the bounds, or the end of ctx, leave it
// without paths and not complete.
func walkFiles(ctx context.Context, dir string, entries, bytes int) (paths string, complete bool) {
	var out strings.Builder
	visited := 0
	errStop := errors.New("stop")
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if visited++; visited > entries || out.Len() > bytes || ctx.Err() != nil {
			return errStop
		}
		if d.IsDir() {
			if p != dir && (d.Name() == ".git" || d.Name() == "node_modules" || d.Name() == feature.WorktreesFolder) {
				return filepath.SkipDir
			}
			return nil
		}
		if rel, err := filepath.Rel(dir, p); err == nil && d.Type().IsRegular() {
			out.WriteString(filepath.ToSlash(rel))
			out.WriteByte(0)
		}
		return nil
	})
	if err != nil || out.Len() > bytes {
		return "", false
	}
	return out.String(), true
}

// named maps each of names to the paths of the list that are the name or end
// in "/" and the name.
func (l *fileList) named(names []string) map[string][]string {
	byBase := make(map[string][]string, len(names))
	for _, name := range names {
		base := path.Base(name)
		byBase[base] = append(byBase[base], name)
	}
	found := make(map[string][]string, len(names))
	last := ""
	for p := range strings.SplitSeq(l.paths, "\x00") {
		// Git lists a path with a merge conflict once for each side.
		if p == last {
			continue
		}
		last = p
		for _, name := range byBase[p[strings.LastIndexByte(p, '/')+1:]] {
			if p == name || strings.HasSuffix(p, "/"+name) {
				found[name] = append(found[name], p)
			}
		}
	}
	return found
}

// children are the names of the files and folders directly in the folder dir of
// the list, "." for its top, less private files and the folders that have no
// other. The end of ctx gives none.
func (l *fileList) children(ctx context.Context, dir string) []string {
	prefix := strings.TrimPrefix(dir+"/", "./")
	seen := map[string]bool{}
	var names []string
	for p := range strings.SplitSeq(l.paths, "\x00") {
		rest, ok := strings.CutPrefix(p, prefix)
		name, _, _ := strings.Cut(rest, "/")
		if !ok || name == "" || seen[name] {
			continue
		}
		if ctx.Err() != nil {
			return nil
		}
		if !privatePath(p) {
			seen[name] = true
			names = append(names, name)
		}
	}
	return names
}
