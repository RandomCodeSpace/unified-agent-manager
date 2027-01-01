package web

import (
	"cmp"
	"context"
	"net/http"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Rename sets the Task's typed name. An empty name shows the Task's title
// again. An open conversation takes the name the Task now shows, as it takes
// a generated title (titles.go), so the provider's own session list matches;
// a closed one keeps its name. A title job running meanwhile leaves the Task
// alone.
func (m *Manager) Rename(id, name string) (SessionSummary, error) {
	return m.rename(id, name, m.now())
}

// rename sets the name; by is when the owner did it, zero for an agent.
func (m *Manager) rename(id, name string, by time.Time) (SessionSummary, error) {
	clean, err := cleanTaskName(name)
	if err != nil {
		return SessionSummary{}, err
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if s.stage == StageArchived {
		err := s.readOnlyLocked()
		m.mu.Unlock()
		return SessionSummary{}, err
	}
	before := m.summaryLocked(s)
	if !by.IsZero() {
		s.ownerAt = by
	}
	s.name = clean
	s.titles.renames++
	m.changedLocked(s, before)
	sum := m.summaryLocked(s)
	conv, shown := s.conv, cmp.Or(clean, s.title)
	m.mu.Unlock()
	if conv == nil || shown == "" {
		return sum, nil
	}
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	err = conv.SetTitle(ctx, shown)
	cancel()
	if err != nil {
		log.Info("task renamed; the provider kept its own title", "thread", id, "error", err)
	}
	return sum, nil
}
