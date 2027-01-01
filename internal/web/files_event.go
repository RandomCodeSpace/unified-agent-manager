package web

import (
	"cmp"
	"context"
	"crypto/sha256"
	"maps"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// filesDelay is how long a files frame collects what changes files, so that a
// burst of tools gives one. Tests shorten it.
var filesDelay = 500 * time.Millisecond

// filesEvent says that the files of a Thread changed: a page that shows the
// Thread reads its list of changes again. FilesAt is also in the detail, for a
// page that had no stream when the frame went out.
type filesEvent struct {
	Seq       uint64    `json:"seq"`
	SessionID string    `json:"session_id"`
	FilesAt   time.Time `json:"files_at"`
}

// filesNews is what the next files frames say.
type filesNews struct {
	// since is the time in the detail of a Thread that had no frame yet.
	since time.Time
	// folders are those where files changed, and with false those where only a
	// command ended: most commands change none. They are as they were named:
	// which repository each is in can become known until their frames go out.
	folders map[string]bool
	// timer is set from the first of them until their frames went out.
	timer *time.Timer
	// marks are the filesMark of the folders that a page shows, as it was
	// before the last frame.
	marks map[string]string
}

// filesFolderLocked is the repository that the folder dir is in, else dir.
func (m *Manager) filesFolderLocked(dir string) string { return cmp.Or(m.pendingTop[dir], dir) }

// filesChangedLocked says that files in dir changed, or without sure that a
// command ended that may have changed some. It concerns each Thread that works
// in that repository: a Thread's list also has what others do to its files.
func (m *Manager) filesChangedLocked(dir string, sure bool) {
	if m.files.folders == nil {
		m.files.folders = map[string]bool{}
	}
	m.files.folders[dir] = m.files.folders[dir] || sure
	m.armFilesLocked()
}

func (m *Manager) armFilesLocked() {
	if m.files.timer == nil && len(m.files.folders) > 0 {
		m.files.timer = time.AfterFunc(filesDelay, m.flushFiles)
	}
}

func (m *Manager) flushFiles() {
	defer log.Recover("files frames", &m.mu)
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.wg.Add(1)
	defer m.wg.Done()
	// folders are the repositories, or the folders in none, of the Threads that
	// it concerns, and places those Threads.
	folders, places := map[string]bool{}, map[*webSession]string{}
	for dir, sure := range m.files.folders {
		dir = m.filesFolderLocked(dir)
		for _, s := range m.sessions {
			if folder := m.filesFolderLocked(s.workdir); feature.InDir(folder, dir) {
				folders[folder] = folders[folder] || sure
				places[s] = folder
			}
		}
	}
	m.files.folders = nil
	marks := map[string]string{}
	for id := range m.sessionSubs {
		if folder, ok := places[m.sessions[id]]; ok {
			marks[folder] = ""
		}
	}
	m.mu.Unlock()
	// Before the frames: a page that reads its list after them sees at least this.
	for folder := range marks {
		marks[folder] = filesMark(m.ctx, folder)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.files.marks == nil {
		m.files.marks = map[string]string{}
	}
	for folder, sure := range folders {
		mark, shown := marks[folder]
		before, known := m.files.marks[folder]
		if shown {
			m.files.marks[folder] = mark
		} else {
			delete(m.files.marks, folder)
		}
		if shown && known && !sure && mark == before {
			delete(folders, folder)
		}
	}
	for s, folder := range places {
		if _, ok := folders[folder]; ok && !s.removed {
			m.tellFilesLocked(s)
		}
	}
	m.dropFilesMarksLocked()
	m.files.timer = nil
	m.armFilesLocked()
}

// dropFilesMarksLocked forgets the marks of the folders that no page shows.
func (m *Manager) dropFilesMarksLocked() {
	if len(m.files.marks) == 0 {
		return
	}
	shown := map[string]bool{}
	for id := range m.sessionSubs {
		if s := m.sessions[id]; s != nil {
			shown[m.filesFolderLocked(s.workdir)] = true
		}
	}
	maps.DeleteFunc(m.files.marks, func(folder, _ string) bool { return !shown[folder] })
}

// tellFilesLocked sends the files frame of s.
func (m *Manager) tellFilesLocked(s *webSession) {
	s.files.toldAt = time.Now()
	m.broadcastLocked("files", s.id, func(seq uint64) any { return filesEvent{seq, s.id, s.files.toldAt} })
}

// statusFields is how many fields a line of git status --porcelain=v2 has
// before the path, by its first one.
var statusFields = map[string]int{"1": 8, "2": 9, "u": 10, "?": 1}

// filesMark changes whenever a list of the changes in the repository at top
// does: with its commit, the files that differ from it, and their content by
// fileStamp. It is the same for each folder that is in no repository.
func filesMark(ctx context.Context, top string) string {
	git, err := execpath.Resolve("git")
	if err != nil {
		return ""
	}
	if top = repoTop(ctx, git, top); top == "" {
		return ""
	}
	out, code, _, err := runGit(ctx, git, top, maxStatusBytes+1, "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all")
	if err != nil || code != 0 || len(out) > maxStatusBytes {
		return time.Now().String() // not known, so not the same
	}
	root, err := os.OpenRoot(top)
	if err != nil {
		return time.Now().String()
	}
	defer func() { _ = root.Close() }()
	hash := sha256.New()
	_, _ = hash.Write(out)
	for field := range strings.SplitSeq(string(out), "\x00") {
		kind, _, _ := strings.Cut(field, " ")
		if before := statusFields[kind]; before > 0 {
			if parts := strings.SplitN(field, " ", before+1); len(parts) > before {
				_, _ = hash.Write([]byte(stampAt(root, parts[before]) + "\x00"))
			}
		}
	}
	return string(hash.Sum(nil))
}

// editTools are the tools that write files, also in a call that failed half way.
var editTools = map[string]bool{"apply_patch": true, "edit": true, "create": true, "write": true}

// noteFilesLocked says that files changed when the call it ended. What a tool
// did that is neither an edit nor a command shows at the end of the turn.
func (m *Manager) noteFilesLocked(s *webSession, it agentapi.Item) {
	if it.Tool == nil || it.Tool.Status != agentapi.ToolCompleted && it.Tool.Status != agentapi.ToolFailed {
		return
	}
	if name := strings.ToLower(it.Tool.Name); editTools[name] || commandTools[name] {
		m.filesChangedLocked(s.workdir, editTools[name])
	}
}

// commandEnded reports whether a command that ran in before runs no more.
func commandEnded(before *agentapi.BackgroundTasks, now agentapi.BackgroundTasks) bool {
	return before != nil && slices.ContainsFunc(before.Tasks, func(old agentapi.BackgroundTask) bool {
		return old.Running() && !slices.ContainsFunc(now.Tasks, func(t agentapi.BackgroundTask) bool { return t.ID == old.ID && t.Running() })
	})
}
