package web

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

type shutdownMode uint8

const (
	shutdownNormal shutdownMode = iota
	shutdownIdleOnly
	shutdownForceRestart
)

// Shutdown ends every conversation this service drives: running turns and
// background work are recorded as interrupted, conversations are closed, and
// every provider is asked to stop the runtimes it started.
func (m *Manager) Shutdown(ctx context.Context) error {
	_, err := m.shutdown(ctx, shutdownNormal)
	return err
}

// shutdownIfIdle is Shutdown unless a Task works or waits, a backup runs or a
// CLI update installs, decided under mu, so no turn starts in between. It reports
// whether the manager is shut down.
func (m *Manager) shutdownIfIdle(ctx context.Context) (bool, error) {
	return m.shutdown(ctx, shutdownIdleOnly)
}

// shutdownForRestart shuts down for a binary restart. When force is false it
// waits until no Task works or waits, no backup runs and no CLI update installs; when force is
// true only a CLI update holds it back.
func (m *Manager) shutdownForRestart(ctx context.Context, force bool) (bool, error) {
	if force {
		return m.shutdown(ctx, shutdownForceRestart)
	}
	return m.shutdown(ctx, shutdownIdleOnly)
}
func (m *Manager) shutdown(ctx context.Context, mode shutdownMode) (bool, error) {
	m.registerMu.Lock()
	m.mu.Lock()
	m.registerMu.Unlock()
	if m.closed {
		m.mu.Unlock()
		return true, nil
	}
	if m.shutdownWaitsLocked(mode) {
		m.mu.Unlock()
		return false, nil
	}
	m.closed = true
	for _, s := range m.sessions {
		s.items.stopPreviews()
		if s.asks.secretRun != nil {
			s.asks.secretRun(errShuttingDown)
		}
	}
	var convs []agentapi.Conversation
	for _, s := range m.sessions {
		convs = append(convs, m.stopThreadLocked(s)...)
	}
	for sub := range m.subs {
		m.dropLocked(sub)
	}
	m.mu.Unlock()
	// Abort in-flight opens, sends and utility jobs; their outcome is
	// recorded as usual. Utility jobs delete their throwaway conversations
	// before the providers stop.
	m.cancel()
	m.features.terminal.Stop()
	m.features.terminal.Wait(ctx)
	m.features.browser.Stop()
	m.features.serverBrowser.Stop()
	m.features.computer.Stop()
	m.features.browser.Wait(ctx)
	m.features.serverBrowser.Wait(ctx)
	m.features.computer.Wait(ctx)
	wait(ctx, &m.secretRuns)
	wait(ctx, &m.titles)
	closeConversations(ctx, convs)
	firstErr := m.stopProviders(ctx)
	wait(ctx, &m.wg)
	if err := m.flush(); err != nil && firstErr == nil {
		firstErr = fmt.Errorf("persist web sessions: %w", err)
	}
	m.counts.close()
	m.threadLog.flush(ctx)
	return true, firstErr
}

// shutdownWaitsLocked reports whether a shutdown in mode does not go now. The
// caller holds mu.
func (m *Manager) shutdownWaitsLocked(mode shutdownMode) bool {
	switch mode {
	case shutdownIdleOnly:
		return m.restartWaitsLocked() || m.updatingCLI()
	case shutdownForceRestart:
		return m.updatingCLI()
	}
	return false
}

// stopThreadLocked records that the service stops while s is as it is, and
// takes its conversations, which the caller closes without mu. The caller
// holds mu.
func (m *Manager) stopThreadLocked(s *webSession) []agentapi.Conversation {
	var convs []agentapi.Conversation
	// A prompt that reopened it and has not reached the agent never will.
	if conv := m.settleAgainLocked(s); conv != nil {
		convs = append(convs, conv)
	}
	before := m.summaryLocked(s)
	m.interruptForStopLocked(s, before.State)
	if s.conv != nil {
		convs = append(convs, s.conv)
		s.conv = nil
	}
	s.gen++
	if s.retry.timer != nil {
		s.retry.timer.Stop() // the wait is saved, for the next start
	}
	m.expirePendingLocked(s, "the uam web service stopped")
	m.endSubagentsLocked(s)
	m.forgetBackgroundTaskStateLocked(s)
	// The queue stays for the last save; the next start loads it paused,
	// but for what waits to start.
	m.changedLocked(s, before)
	return convs
}

// interruptForStopLocked marks s interrupted when the stop cuts its turn or its
// background work, and saves what the next start continues. shown is the state
// its pages saw. The caller holds mu.
func (m *Manager) interruptForStopLocked(s *webSession, shown string) {
	st, work := s.state(), s.runningWork()
	cut := busy(st) && st != StateStarting
	if !cut && work == nil {
		return
	}
	s.setBase(StateInterrupted, s.interruptedWhy(cut, work))
	for i := range s.queue.prompts {
		// What waited behind the turn loads paused, as it does without
		// a limit (interruptedTurn.queueOpen).
		s.queue.prompts[i].Waits = s.queue.prompts[i].Waits && !cut
	}
	m.logThread(s.id, "UAM stops while the thread works", "state", st, "resumes", m.resumesLocked(s))
	// Before the conversations close: what the CLI records after it is this stop's doing.
	s.resume.interruptedAt = m.now()
	s.retry.cancelLocked(false)
	if failedOrInterrupted(shown) {
		// The end of its work is new. noteEndLocked marks the first
		// end of a Thread only.
		s.unseenEnd = !m.onScreenLocked(s.id)
	}
	if !cut {
		st = resumeBackground
	}
	if m.resumesLocked(s) {
		s.resume.state = st
	}
	if work != nil {
		stopped := *work
		stopped.Stopped = true
		s.resume.stoppedWork = &stopped
	}
}

// closeConversations closes convs together, within the shutdown's time: one
// after another, a hung runtime would take each one's whole timeout.
func closeConversations(ctx context.Context, convs []agentapi.Conversation) {
	var closing sync.WaitGroup
	for _, conv := range convs {
		closing.Go(func() {
			if err := conv.Close(ctx); err != nil && !errors.Is(err, agentapi.ErrClosed) {
				log.Warn("close web conversation failed", "error", err)
			}
		})
	}
	closing.Wait()
}

// stopProviders asks every provider to stop the runtimes it started, and
// returns the first error.
func (m *Manager) stopProviders(ctx context.Context) error {
	var firstErr error
	for _, name := range m.order {
		if err := m.providers[name].Shutdown(ctx); err != nil {
			log.Warn("web provider shutdown failed", "provider", name, "error", err)
			if firstErr == nil {
				firstErr = fmt.Errorf("shut down %s: %w", name, err)
			}
		}
	}
	return firstErr
}

// wait waits for wg until ctx ends.
func wait(ctx context.Context, wg *sync.WaitGroup) {
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-ctx.Done():
	}
}
