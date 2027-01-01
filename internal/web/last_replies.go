package web

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

const (
	// maxLastReplies is how many Threads one request of Home names.
	maxLastReplies = 20
	// maxLastReplyRunes is the part of a reply that one row of Home can show.
	maxLastReplyRunes = 600
)

// shownReply is the start of a Thread's last reply as it was at a time. It is
// in memory only: the record of a list never holds what a message says.
type shownReply struct {
	at   time.Time
	text string
}

// LastReplies returns the start of the last reply of each Thread that has one.
// A conversation that is not in memory is read from its record, once for each
// state of the Thread, and is not opened. A record that cannot be read has no
// reply here: the row then says how the turn ended.
func (m *Manager) LastReplies(ctx context.Context, ids []string) map[string]string {
	out := make(map[string]string, len(ids))
	for _, id := range ids {
		if text := m.lastReply(ctx, id); text != "" {
			out[id] = text
		}
	}
	return out
}

func (m *Manager) lastReply(ctx context.Context, id string) string {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil || s.removed {
		m.mu.Unlock()
		return ""
	}
	if len(s.items.all) > 0 {
		defer m.mu.Unlock()
		return replyStart(s.items.all)
	}
	at := s.updatedAt
	if s.reply.at.Equal(at) {
		defer m.mu.Unlock()
		return s.reply.text
	}
	reader, _ := m.providers[s.provider].(agentapi.HistoryReader)
	convID, workdir := s.convID, s.workdir
	m.mu.Unlock()
	if reader == nil || convID == "" {
		return ""
	}
	h, err := m.readHistory(ctx, reader, convID, workdir)
	if err != nil {
		return ""
	}
	reply := shownReply{at: at, text: replyStart(h.Items)}
	m.mu.Lock()
	defer m.mu.Unlock()
	s.reply = reply
	return reply.text
}

func replyStart(items []agentapi.Item) string {
	return clipRunes(strings.TrimSpace(lastReplyText(items)), maxLastReplyRunes)
}

// handleLastReplies is GET /api/last-replies?thread=ID, once for each Thread.
func (s *Server) handleLastReplies(w http.ResponseWriter, r *http.Request) {
	ids := r.URL.Query()["thread"]
	if len(ids) == 0 || len(ids) > maxLastReplies {
		writeError(w, http.StatusBadRequest, "name 1 to 20 threads")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"replies": s.m.LastReplies(r.Context(), ids)})
}
