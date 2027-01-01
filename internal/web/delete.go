package web

import (
	"fmt"
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Delete deletes an archived Task's record and its stored attachments, and
// a No Project Thread's folder no other Thread runs in. It is refused for
// any other stage. The conversation is never deleted at the provider.
func (m *Manager) Delete(id string) error {
	return m.deleteTask(id, false)
}

// deleteTask is Delete; folderGone is the No Project sweep's delete of a
// Thread whose folder was deleted, in any stage but never while it is busy.
func (m *Manager) deleteTask(id string, folderGone bool) error {
	done, err := m.beginChange()
	if err != nil {
		return err // the sweep tries again in a minute
	}
	defer done()
	s, err := m.lookup(id)
	if err != nil {
		return err
	}
	if !folderGone {
		s.op.Lock()
	} else if !s.op.TryLock() {
		// The sweep never waits: it tries again in a minute.
		return newError(http.StatusConflict, "the thread is busy")
	}
	defer s.op.Unlock()
	m.mu.Lock()
	gone, closed, archived, busy := s.removed, m.closed, s.stage == StageArchived, s.runsOrWaitsLocked()
	groupID := s.group.ID
	p := m.projects[s.projectID]
	scratch := p != nil && p.Scratch
	m.mu.Unlock()
	switch {
	case gone:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case closed:
		return errShuttingDown
	case folderGone && busy:
		return newError(http.StatusConflict, "the thread is running or waiting for input")
	case !folderGone && !archived:
		return newError(http.StatusConflict, "only an archived thread can be deleted; archive it first")
	}
	var dropped []store.WebFork
	shared, dir := false, ""
	if scratch {
		if !s.scratchUse.TryLock() {
			return newError(http.StatusConflict, "another thread is opening in this folder. Wait for it to finish.")
		}
		defer s.scratchUse.Unlock()
		dir = resolvedPath(s.workdir) // as removeScratchFolder judges it
	}
	if err := m.store.Update(func(cfg *store.Config) error {
		dropped = nil
		key := store.Key(s.provider, s.id)
		if rec, ok := cfg.Sessions[key]; ok && rec.ID == s.id && rec.Surface == store.SurfaceWeb {
			delete(cfg.Sessions, key)
		}
		if groupID != "" && groupID != s.id {
			keepGroupRoots(cfg, map[string]string{s.id: groupID})
		}
		// Its unresolved branch requests can no longer be reconciled.
		for requestID, pending := range cfg.WebForks {
			if pending.Provider == s.provider && pending.Lineage.SourceTaskID == s.id {
				dropped = append(dropped, pending)
				delete(cfg.WebForks, requestID)
			}
		}
		// A No Project folder stays while another Thread record, or a
		// branch still being made, runs in it.
		shared = false
		for _, rec := range cfg.Sessions {
			shared = shared || scratch && resolvedPath(rec.Workdir) == dir
		}
		for _, pending := range cfg.WebForks {
			shared = shared || scratch && pending.Folder != "" && resolvedPath(pending.Folder) == dir
		}
		pruneGitLabCommits(cfg)
		return nil
	}); err != nil {
		return fmt.Errorf("delete web session: %w", err)
	}
	m.mu.Lock()
	conv := m.forgetLocked(s)
	m.kickWorktreeRemoveLocked(s)
	m.kickForkWorktreesRemoveLocked(dropped)
	m.mu.Unlock()
	if conv != nil {
		m.closeConversation(conv)
	}
	if scratch && !shared {
		m.removeScratchFolder(s.workdir)
	}
	m.removeUploads(m.taskUploadDir(s.id))
	m.features.browser.ThreadEnded(s.id)
	m.logThread(id, "thread deleted")
	return nil
}

// forgetLocked drops a session whose record was deleted and returns its open
// conversation for the caller to close. The caller holds s.op.
func (m *Manager) forgetLocked(s *webSession) agentapi.Conversation {
	if s.removed || m.sessions[s.id] != s {
		return nil
	}
	conv := s.conv
	s.conv = nil
	s.gen++
	s.removed = true
	s.ship.endReview()
	s.loops.endGateLocked(true)
	s.history.stopReadLocked()
	s.items.stopPreviews()
	s.items.text = nil
	m.archive.forget(s.id)
	m.forgetThreadSecretsLocked(s)
	m.endMessagesLocked(s, "deleted") // while the notes of it find its name
	delete(m.sessions, s.id)
	for grants := range m.fileGrants {
		grants.revokeTask(s.id)
	}
	delete(m.dirty, s.id)
	m.broadcastLocked("session_removed", "", func(seq uint64) any { return sessionRemovedEvent{Seq: seq, SessionID: s.id} })
	m.startWaitingLocked()
	return conv
}

func (s *Server) handleDelete(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.Delete(r.PathValue("id")))
}
