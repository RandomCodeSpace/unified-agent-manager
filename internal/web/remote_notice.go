package web

import (
	"net/http"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// uam deletes no branch on origin before a page has said that it does
// (Settings.RemoteNotice), so an upgrade never starts that in silence. The same
// notice says where new Threads start.

// remoteGrace is how long after that the first deletion waits: time to turn it
// off.
const remoteGrace = 10 * time.Minute

// remoteNotice is when a page first showed the notice, zero for never, and
// whether the owner closed it.
type remoteNotice struct {
	at     time.Time
	closed bool
}

// noticeForUpdate reports whether the pages show the notice from the start: to
// an owner with Threads from before, who has set neither of what it tells.
func noticeForUpdate(cfg store.WebSettings, threads int) bool {
	return threads > 0 && cfg.RemoteNoticeAt.IsZero() && !cfg.KeepRemoteBranches && !cfg.ThreadsInFolder
}

// remoteTold reports whether the owner had the time to read that uam deletes
// branches on origin. Until a page said so, it has the pages say it.
func (m *Manager) remoteTold() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if at := m.remoteNotice.at; !at.IsZero() {
		return m.now().Sub(at) >= remoteGrace
	}
	m.showRemoteNoticeLocked(true)
	return false
}

func (m *Manager) showRemoteNoticeLocked(show bool) {
	if m.settings.RemoteNotice == show {
		return
	}
	m.settings.RemoteNotice = show
	next := m.settings
	m.broadcastLocked("settings", "", func(seq uint64) any { return settingsEvent{Seq: seq, Settings: next} })
}

// RemoteNoticeShown records that a page shows the notice, or that the owner
// closed it there.
func (m *Manager) RemoteNoticeShown(closed bool) {
	m.mu.Lock()
	before := m.remoteNotice
	if m.remoteNotice.at.IsZero() {
		m.remoteNotice.at = m.now()
	}
	if closed {
		m.remoteNotice.closed = true
		m.showRemoteNoticeLocked(false)
	}
	changed := m.remoteNotice != before
	m.mu.Unlock()
	if changed {
		m.saveRemoteNotice()
	}
}

// tellRemoteNow is the owner's click on a clean-up that names origin: nothing
// waits for the notice any more, which still comes, for what else it says.
func (m *Manager) tellRemoteNow() {
	m.mu.Lock()
	if m.settings.KeepRemoteBranches {
		m.mu.Unlock()
		return
	}
	if m.remoteNotice.at.IsZero() {
		m.showRemoteNoticeLocked(true)
	}
	if at := m.now().Add(-remoteGrace); m.remoteNotice.at.IsZero() || m.remoteNotice.at.After(at) {
		m.remoteNotice.at = at
	}
	m.mu.Unlock()
	m.saveRemoteNotice()
}

func (m *Manager) saveRemoteNotice() {
	if err := m.store.Update(func(cfg *store.Config) error {
		m.mu.Lock()
		defer m.mu.Unlock()
		cfg.WebSettings.RemoteNoticeAt, cfg.WebSettings.RemoteNoticeClosed = m.remoteNotice.at, m.remoteNotice.closed
		return nil
	}); err != nil {
		log.Warn("notice of the deletions on the remote not saved", "error", err)
	}
}

func (s *Server) handleRemoteNotice(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Closed bool `json:"closed"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	s.m.RemoteNoticeShown(body.Closed)
	w.WriteHeader(http.StatusNoContent)
}
