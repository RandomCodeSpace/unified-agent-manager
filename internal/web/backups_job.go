package web

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// backupEventGap is the least time between two progress events.
const backupEventGap = 250 * time.Millisecond

// noteBackupLocked sends the backups event: always when force, else at most
// every backupEventGap. The caller holds mu.
func (m *Manager) noteBackupLocked(force bool, items *[]backup.Item) {
	now := time.Now()
	if !force && now.Sub(m.backups.sentAt) < backupEventGap {
		return
	}
	m.backups.sentAt = now
	var running *BackupRunning
	if r := m.backups.running; r != nil {
		c := *r
		running = &c
	}
	m.broadcastLocked("backups", "", func(seq uint64) any { return backupsEvent{Seq: seq, Running: running, Items: items} })
}

// setBackupPhase moves the running job to phase with total bytes to go.
func (m *Manager) setBackupPhase(id, phase string, total int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if r := m.backups.running; r != nil && r.ID == id {
		r.Phase, r.DoneBytes, r.TotalBytes = phase, 0, total
		m.noteBackupLocked(true, nil)
	}
}

func (m *Manager) backupProgress(id string) func(int64) {
	return func(done int64) {
		m.mu.Lock()
		defer m.mu.Unlock()
		if r := m.backups.running; r != nil && r.ID == id {
			r.DoneBytes = done
			m.noteBackupLocked(false, nil)
		}
	}
}

// startBackupJob claims the one job slot for id, refused while Threads run
// or another job runs.
func (m *Manager) startBackupJob(id, kind string) (context.Context, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, errShuttingDown
	}
	if r := m.backups.running; r != nil && r.Phase != backupFailed {
		return nil, newError(http.StatusConflict, "a backup or restore is already running")
	}
	if err := m.refuseBusyLocked(); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(m.ctx)
	m.backups.running = &BackupRunning{ID: id, Kind: kind, Phase: backupCollect}
	m.backups.cancel = cancel
	m.backups.hold = make(chan struct{})
	m.noteBackupLocked(true, nil)
	return ctx, nil
}

// endBackupJob ends the job id: cleared on success, kept as failed with why
// otherwise, and the list sent again. Turns start again, except after a
// restore that is ready: its restart comes first.
func (m *Manager) endBackupJob(id string, err error) {
	items := m.listForEvent()
	m.mu.Lock()
	defer m.mu.Unlock()
	r := m.backups.running
	if r == nil || r.ID != id {
		return
	}
	if m.backups.cancel != nil {
		m.backups.cancel()
		m.backups.cancel = nil
	}
	switch {
	case err == nil && r.Kind == kindRestore:
		// The row stays at its restart phase until the service restarts.
	case err == nil:
		m.backups.running = nil
	case errors.Is(err, context.Canceled):
		m.backups.running = nil
		m.logLater(slog.LevelInfo, "backup cancelled", "backup", id)
	default:
		m.logLater(slog.LevelWarn, "backup failed", "backup", id, "error", err)
		r.Phase, r.Note = backupFailed, err.Error()
	}
	if err != nil || r.Kind != kindRestore {
		m.releaseTurnsLocked()
	}
	m.noteBackupLocked(true, items)
}

// goBackupJob runs the job id on its own. A stop of the service ends it
// through its context and waits until its files are put away.
func (m *Manager) goBackupJob(what, id string, job func() error) {
	m.wg.Go(func() { m.runBackupJob(what, id, job) })
}

// runBackupJob runs the job id and ends it, also after a panic, so no turn
// waits for a job that is gone.
func (m *Manager) runBackupJob(what, id string, job func() error) {
	err := errors.New("it stopped on an internal error; see the log")
	defer func() { m.endBackupJob(id, err) }()
	defer log.Recover(what, &m.mu)
	err = job()
}
