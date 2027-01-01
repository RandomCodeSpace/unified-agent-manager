package web

import (
	"crypto/rand"
	"net/http"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A group belongs to the list alone. Creation by another Thread and a fork
// join it, and the owner edits it. Reruns and messages have no effect on it.
func groupSource(spawnedBy string, fork *store.ForkLineage) string {
	if fork != nil {
		return fork.SourceTaskID
	}
	return spawnedBy
}

// Capture the topic once. A rename updates links to the Thread, but it
// must not rename the group. No model call is needed for a group title.
func groupTopic(source *webSession) string {
	if source == nil {
		return ""
	}
	title := strings.Join(strings.Fields(firstNonEmpty(source.name, source.title)), " ")
	for _, sep := range []string{": ", " — ", " – ", " | "} {
		if topic, _, ok := strings.Cut(title, sep); ok && topic != "" {
			title = topic
		}
	}
	return clipRunes(title, 80)
}

// loadThreadGroupsLocked follows earlier records' links once, after all
// Threads are loaded. A missing source still gives siblings the same ID.
// Reading old data does not write it back.
func (m *Manager) loadThreadGroupsLocked() {
	// A new child already has its group in the registration transaction.
	// The first save of its source may not have run before a service stop.
	for _, s := range m.sessions {
		if root := m.sessions[s.group.ID]; root != nil && root.group == (store.WebThreadGroup{}) {
			root.group = s.group
		}
	}
	for _, s := range m.sessions {
		if s.group.ID != "" || s.group.Left || groupSource(s.origin.spawnedBy, s.origin.fork) == "" {
			continue
		}
		var path []*webSession
		for s.group.ID == "" {
			path = append(path, s)
			s.group.ID = s.id // also ends a cycle in a damaged record
			from := groupSource(s.origin.spawnedBy, s.origin.fork)
			if from == "" {
				break
			}
			parent := m.sessions[from]
			if parent == nil || parent.group.Left {
				s.group.ID = from
				break
			}
			s = parent
		}
		if s.group.Name == "" {
			s.group.Name = groupTopic(m.sessions[s.group.ID])
		}
		for _, member := range path {
			member.group = s.group
		}
	}
}

// keepGroupRoots saves the original root for older records that lose an
// intermediate Thread. It runs in the transaction that deletes the source,
// including when a whole Project is removed.
func keepGroupRoots(cfg *store.Config, removed map[string]string) {
	for key, rec := range cfg.Sessions {
		if rec.Surface != store.SurfaceWeb || rec.Web == nil || rec.Web.ThreadGroup != (store.WebThreadGroup{}) {
			continue
		}
		if id := removed[groupSource(rec.Web.SpawnedBy, rec.Web.Fork)]; id != "" {
			web := *rec.Web
			web.ThreadGroup.ID = id
			rec.Web = &web
			cfg.Sessions[key] = rec
		}
	}
}

// setGroupLocked changes only how the list shows a Thread. It does not
// change activity, notify the agent or send a child event.
func (m *Manager) setGroupLocked(s *webSession, group store.WebThreadGroup) {
	if s.group == group {
		return
	}
	s.group = group
	m.persistLocked(s)
	summary := m.summaryLocked(s)
	m.broadcastLocked("session", "", func(seq uint64) any { return sessionEvent{Seq: seq, Session: summary} })
}

// ThreadGroup is the group of a Thread as a page sees it.
type ThreadGroup struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// GroupEdit is the owner's change of one group. Without an ID it starts a
// new one.
type GroupEdit struct {
	ID string `json:"id"`
	// Name is the new name, "" for a title drawn from the Threads; null
	// keeps the one it has.
	Name   *string  `json:"name"`
	Add    []string `json:"add"`
	Remove []string `json:"remove"`
}

// EditGroup renames a group and changes its members, all or nothing. It
// takes what changes and not the whole list, so that a Thread an agent starts
// meanwhile stays in the group.
func (m *Manager) EditGroup(edit GroupEdit) (ThreadGroup, error) {
	// A new member must be listed before this or inherit the new name.
	m.registerMu.Lock()
	defer m.registerMu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return ThreadGroup{}, errShuttingDown
	}
	group := store.WebThreadGroup{ID: edit.ID}
	var members []*webSession
	if edit.ID == "" {
		group.ID = rand.Text()
	} else if members = m.groupLocked(edit.ID); len(members) == 0 {
		return ThreadGroup{}, newError(http.StatusNotFound, "this group is gone")
	} else {
		group.Name = members[0].group.Name
	}
	var joins []*webSession
	for _, id := range edit.Add {
		s := m.sessions[id]
		switch {
		case s == nil || s.removed:
			return ThreadGroup{}, newError(http.StatusNotFound, msgSessionNotFound)
		case s.stage == StageArchived:
			return ThreadGroup{}, s.readOnlyLocked()
		}
		joins = append(joins, s)
	}
	if edit.ID == "" && len(joins) == 0 {
		return ThreadGroup{}, newError(http.StatusBadRequest, "a new group needs a thread")
	}
	if edit.Name != nil {
		clean, err := cleanTaskName(*edit.Name)
		if err != nil {
			return ThreadGroup{}, err
		}
		group.Name = clean
	}
	if group.Name == "" {
		first := m.sessions[group.ID]
		if first == nil && len(joins) > 0 {
			first = joins[0]
		}
		group.Name = groupTopic(first)
	}
	for _, s := range members {
		if slices.Contains(edit.Remove, s.id) {
			m.setGroupLocked(s, store.WebThreadGroup{Left: true})
		} else {
			m.setGroupLocked(s, group)
		}
	}
	for _, s := range joins {
		m.setGroupLocked(s, group)
	}
	return ThreadGroup{ID: group.ID, Name: group.Name}, nil
}

// DropGroup takes all Threads out of a group, and so ends it.
func (m *Manager) DropGroup(id string) error {
	m.registerMu.Lock()
	defer m.registerMu.Unlock()
	m.mu.Lock()
	defer m.mu.Unlock()
	members := m.groupLocked(id)
	switch {
	case m.closed:
		return errShuttingDown
	case len(members) == 0:
		return newError(http.StatusNotFound, "this group is gone")
	}
	for _, s := range members {
		m.setGroupLocked(s, store.WebThreadGroup{Left: true})
	}
	return nil
}

// groupLocked returns the Threads of a group, also the archived ones.
func (m *Manager) groupLocked(id string) []*webSession {
	var members []*webSession
	if id == "" {
		return nil
	}
	for _, s := range m.sessions {
		if s.group.ID == id {
			members = append(members, s)
		}
	}
	return members
}

func (s *Server) handleEditGroup(w http.ResponseWriter, r *http.Request) {
	var edit GroupEdit
	if !decodeBody(w, r, &edit) {
		return
	}
	group, err := s.m.EditGroup(edit)
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, group)
}

func (s *Server) handleDropGroup(w http.ResponseWriter, r *http.Request) {
	if err := s.m.DropGroup(r.PathValue("id")); err != nil {
		writeFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
