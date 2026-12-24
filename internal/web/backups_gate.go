package web

import (
	"errors"
	"fmt"
	"net/http"
)

// refuseBusyLocked is the 409 for Threads that work or wait and for work that
// changes the data (beginChange), nil when there is none. The caller holds mu.
func (m *Manager) refuseBusyLocked() error {
	if n := m.busyTasksLocked(); n > 0 {
		return &busyError{n}
	}
	if m.backups.changes.Load() > 0 {
		return newError(http.StatusConflict, "UAM is starting or changing a thread; try again in a moment")
	}
	return nil
}

var (
	errBackupRunning = newError(http.StatusConflict, "UAM is making a backup; try again when it is done")
	errRestoring     = newError(http.StatusConflict, "UAM is restoring a backup, which replaces its threads; try again if the restore stops")
)

// beginChange marks work that changes what a backup copies or a restore
// replaces, more than one write of the state file: a Thread made, removed,
// rewound or sent a command, a message on its way, a routine's run. No job
// starts until done is called. While one runs, the work is refused with the
// reason. Work that began may begin more inside it.
func (m *Manager) beginChange() (done func(), err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return nil, errShuttingDown
	}
	if err := m.refuseHeldLocked(); err != nil {
		return nil, err
	}
	return m.markChangeLocked(), nil
}

// awaitChange is beginChange for work UAM starts by itself, which waits for
// the job to end. It fails only when the service stops. The caller holds no
// lock.
func (m *Manager) awaitChange() (done func(), err error) {
	for {
		m.mu.Lock()
		hold := m.backups.hold
		m.mu.Unlock()
		if hold == nil {
			if done, err = m.beginChange(); err == nil || errors.Is(err, errShuttingDown) {
				return done, err
			}
			continue // a job began in between
		}
		select {
		case <-hold:
		case <-m.ctx.Done():
			return nil, errShuttingDown
		}
	}
}

// markChangeLocked is beginChange once nothing refuses it. The caller holds
// mu; the returned func takes no lock, so it also runs after a panic under mu.
func (m *Manager) markChangeLocked() func() {
	m.backups.changes.Add(1)
	return func() { m.backups.changes.Add(-1) }
}

// refuseHeldLocked refuses work that changes the data while a backup or
// restore runs, nil while none does. The caller holds mu.
func (m *Manager) refuseHeldLocked() error {
	switch r := m.backups.running; {
	case m.backups.hold == nil:
		return nil
	case r != nil && r.Kind == kindRestore:
		return errRestoring
	}
	return errBackupRunning
}

// holdPromptLocked reports whether a prompt, or a command when it names one,
// waits in the queue for the running backup. It refuses a command, which
// cannot wait there, and during a restore every prompt: the restored data
// would replace the queue. The caller holds mu.
func (m *Manager) holdPromptLocked(command string) (bool, error) {
	err := m.refuseHeldLocked()
	if err == errBackupRunning && command == "" {
		return true, nil
	}
	return false, err
}

// turnWaitLocked is closed when what keeps a turn in the real path dir from
// starting ends: a backup or restore, or a git action that writes there. nil
// when nothing does. The caller holds mu.
func (m *Manager) turnWaitLocked(dir string) chan struct{} {
	if m.backups.hold != nil {
		return m.backups.hold
	}
	return m.gitWriteLocked(dir)
}

// releaseTurnsLocked lets turns and other work start again, and sends and
// fires what waited for the job. The caller holds mu.
func (m *Manager) releaseTurnsLocked() {
	if m.backups.hold == nil {
		return
	}
	close(m.backups.hold)
	m.backups.hold = nil
	for _, s := range m.sessions {
		if !busy(s.state()) {
			m.kickDrainLocked(s)
		}
	}
	m.startWaitingLocked()
	m.kickRoutines()
	if m.binary != nil {
		m.binary.nudge()
	}
}

type busyError struct{ running int }

func (e *busyError) Error() string {
	return fmt.Sprintf("%d threads are running; wait for them to finish or stop them", e.running)
}
