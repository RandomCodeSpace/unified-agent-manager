package web

import (
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// childFilesLocked puts a count of changed files that came after s's last
// end on that end, while it is the newest event of s's card but for its
// hand-off report. The caller holds mu.
func (m *Manager) childFilesLocked(s *webSession, files int) {
	parent := m.sessions[s.origin.spawnedBy]
	last := func(t *store.WebChildThread) *store.WebChildEvent {
		n := len(t.Events)
		if n > 0 && t.Events[n-1].Kind == "report" {
			n--
		}
		if n == 0 {
			return nil
		}
		if e := &t.Events[n-1]; e.Kind == "end" && e.Files != files {
			return e
		}
		return nil
	}
	if s.origin.spawnedBy == "" || parent == nil || !slices.ContainsFunc(parent.family.childThreads, func(t store.WebChildThread) bool { return t.ID == s.id && last(&t) != nil }) {
		return
	}
	m.childEventLocked(s, store.WebChildEvent{}, func(t *store.WebChildThread) { last(t).Files = files })
}

// childEventLocked records ev (when it has a kind) of s, a Thread
// uam_create_task created, in its active creator's log of that Thread, then
// applies edit; the creator's page draws its started-Thread card from the
// log. Only a started event opens a log: a Thread started before uam kept
// logs, or whose log went past maxChildThreads, has no card to draw, and its
// notes stay lines on the page. It returns the entry, nil without an active
// creator or a log. The caller holds mu.
func (m *Manager) childEventLocked(s *webSession, ev store.WebChildEvent, edit func(*store.WebChildThread)) *store.WebChildThread {
	parent := m.sessions[s.origin.spawnedBy]
	if s.origin.spawnedBy == "" || parent == nil || parent.removed || parent.stage != StageActive {
		return nil
	}
	i := slices.IndexFunc(parent.family.childThreads, func(t store.WebChildThread) bool { return t.ID == s.id })
	evicted := ""
	if i < 0 {
		if ev.Kind != "started" {
			return nil
		}
		if len(parent.family.childThreads) >= maxChildThreads {
			evicted = parent.family.childThreads[0].ID
			parent.family.childThreads = parent.family.childThreads[1:]
		}
		parent.family.childThreads = append(parent.family.childThreads, store.WebChildThread{ID: s.id})
		i = len(parent.family.childThreads) - 1
	}
	t := &parent.family.childThreads[i]
	t.Name = firstNonEmpty(s.name, s.title, "New thread")
	if ev.Kind != "" {
		if ev.At.IsZero() {
			ev.At = m.now()
		}
		t.Events = append(t.Events, ev)
		if len(t.Events) > maxChildEvents {
			t.Events = slices.Delete(t.Events, 1, 2)
			t.Omitted++
		}
	}
	if edit != nil {
		edit(t)
	}
	m.persistLocked(parent)
	sent := cloneChildThreads(parent.family.childThreads[i : i+1])[0]
	m.broadcastLocked("child_thread", parent.id, func(seq uint64) any {
		return childThreadEvent{Seq: seq, SessionID: parent.id, Thread: sent, Evicted: evicted}
	})
	return t
}

// childMessageLocked logs the owner's message to s at now on its creator's
// card, before the provider has it, so what the message starts comes after
// it; undo takes the event back when the message was not taken. The caller
// holds mu; undo takes it.
// shortcut: on a card at maxChildEvents the event pushes the oldest kept one
// out, and undo does not bring that one back; log without trimming and trim
// once the message is taken if that ever shows.
func (m *Manager) childMessageLocked(s *webSession) (undo func()) {
	at := m.now()
	if m.childEventLocked(s, store.WebChildEvent{Kind: "message", At: at}, nil) == nil {
		return func() {}
	}
	return func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		m.childEventLocked(s, store.WebChildEvent{}, func(t *store.WebChildThread) {
			for i := len(t.Events) - 1; i > 0; i-- {
				if t.Events[i].Kind == "message" && t.Events[i].At.Equal(at) {
					t.Events = slices.Delete(t.Events, i, i+1)
					return
				}
			}
		})
	}
}

// cloneChildThreads gives a snapshot its own events.
func cloneChildThreads(in []store.WebChildThread) []store.WebChildThread {
	out := slices.Clone(in)
	for i := range out {
		out[i].Events = slices.Clone(out[i].Events)
		for j := range out[i].Events {
			store.CloneChildEvent(&out[i].Events[j])
		}
	}
	return out
}

// childAskLocked tells the creator of s that s waits for the owner on ix, a
// question or a permission request yolo mode did not claim. The caller
// holds mu.
func (m *Manager) childAskLocked(s *webSession, ix *interaction) {
	m.logAskedLocked(s, ix)
	ix.told = true
	m.childEventLocked(s, store.WebChildEvent{Kind: "ask", IX: ix.ID, Ask: askText(ix.Interaction)}, nil)
	m.childWaitingLocked(s)
}

// childAskOnceLocked is childAskLocked for a request that is the owner's again:
// its creator can know of it. The caller holds mu.
func (m *Manager) childAskOnceLocked(s *webSession, ix *interaction) {
	if !ix.told {
		m.childAskLocked(s, ix)
	} else {
		m.childWaitingLocked(s)
	}
}

// childWaitingLocked keeps the creator of s told which question s waits on
// for the owner: the newest one still open, when it is not the one the
// creator was last told of; a waiting note not yet delivered goes once none
// is open. Called on each question, answer and expiry. The caller holds mu.
func (m *Manager) childWaitingLocked(s *webSession) {
	parent := m.sessions[s.origin.spawnedBy]
	if s.origin.spawnedBy == "" || parent == nil || parent.removed || parent.stage != StageActive {
		return
	}
	var open *interaction
	for j := len(s.asks.all) - 1; j >= 0 && open == nil; j-- {
		if o := s.asks.all[j]; o.told && o.State == agentapi.InteractionPending && !o.claimed() {
			open = o
		}
	}
	switch {
	case open == nil:
		s.family.waitingOn = ""
		if i := slices.IndexFunc(parent.family.childNotes, func(o store.WebChildNote) bool { return o.Key == s.id+"/ask" }); i >= 0 {
			parent.family.childNotes = slices.Delete(parent.family.childNotes, i, i+1)
			m.persistLocked(parent)
		}
	case open.ID != s.family.waitingOn:
		s.family.waitingOn = open.ID
		n := store.WebChildNote{Key: s.id + "/ask", Text: childNoteHead(s) + "waits for the owner: " + strconv.Quote(askText(open.Interaction)) + "."}
		if m.queueChildNoteLocked(s, n) {
			m.count("child_owner_notes")
		}
	}
}

// childAnswerLocked tells the creator of s how the owner answered ix. The
// caller holds mu and recorded the resolution.
func (m *Manager) childAnswerLocked(s *webSession, ix *interaction, answer agentapi.Answer) {
	got := ix.Resolution
	// A secret answer stops here: the creator is an agent, and its notes are saved.
	if ix.Secret == nil && !answer.Reject && !answer.Cancel && len(answer.Answers) > 0 {
		parts := make([]string, len(answer.Answers))
		for i, a := range answer.Answers {
			parts[i] = strings.Join(a, ", ")
		}
		got = strings.Join(parts, "; ")
		// A form's chosen action goes with its fields.
		if i := slices.IndexFunc(ix.Options, func(o agentapi.Option) bool { return o.ID != "" && o.ID == answer.Decision }); i >= 0 {
			got = ix.Options[i].Label + ": " + got
		}
	}
	got = clipLine(got)
	m.childEventLocked(s, store.WebChildEvent{}, func(t *store.WebChildThread) {
		t.Answered++
		for i := range t.Events {
			if t.Events[i].Kind == "ask" && t.Events[i].IX == ix.ID {
				t.Events[i].Answer = got
			}
		}
	})
	parent := m.sessions[s.origin.spawnedBy]
	if s.origin.spawnedBy == "" || parent == nil || parent.removed || parent.stage != StageActive {
		return
	}
	m.childWaitingLocked(s)
	// Every answer not yet delivered is a line of the one answers note.
	n := store.WebChildNote{Key: s.id + "/answers"}
	if i := slices.IndexFunc(parent.family.childNotes, func(o store.WebChildNote) bool { return o.Key == n.Key }); i >= 0 {
		n = parent.family.childNotes[i]
	}
	n.Answers = append(slices.Clone(n.Answers), strconv.Quote(askText(ix.Interaction))+" → "+got)
	writeAnswers(&n, childNoteHead(s))
	if m.queueChildNoteLocked(s, n) {
		m.count("child_owner_notes")
	}
}

// childAskExpiredLocked marks the question ix of s as expired on its
// creator's card: nobody waits for that answer any more. The caller holds mu.
func (m *Manager) childAskExpiredLocked(s *webSession, ix string) {
	m.childWaitingLocked(s)
	parent := m.sessions[s.origin.spawnedBy]
	if s.origin.spawnedBy == "" || parent == nil || !slices.ContainsFunc(parent.family.childThreads, func(t store.WebChildThread) bool {
		return t.ID == s.id && slices.ContainsFunc(t.Events, func(e store.WebChildEvent) bool { return e.IX == ix && e.Answer == "" && !e.Expired })
	}) {
		return
	}
	m.childEventLocked(s, store.WebChildEvent{}, func(t *store.WebChildThread) {
		for i := range t.Events {
			if t.Events[i].IX == ix && t.Events[i].Answer == "" {
				t.Events[i].Expired = true
			}
		}
	})
}

// askText is what ix asks, on one line: its questions, else its title and
// detail. Of a request for a password it is the title alone (askOf).
func askText(ix agentapi.Interaction) string {
	what := ix.Title
	if ix.Secret != nil {
		return clipLine(what)
	}
	if len(ix.Questions) > 0 {
		qs := make([]string, len(ix.Questions))
		for i, q := range ix.Questions {
			qs[i] = q.Text
		}
		what = strings.Join(qs, " / ")
	} else if ix.Detail != "" {
		what += ": " + ix.Detail
	}
	return clipLine(what)
}

func clipLine(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if len(text) > maxChildAsk {
		text = strings.ToValidUTF8(text[:maxChildAsk], "") + "…"
	}
	return text
}
