package web

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

const historyPageItems = 50
const historyPageBytes = 64 << 10

// The first page a Thread opens with is smaller, so the browser lays out
// less before the newest turns show; older pages load on scroll-up.
const firstPageItems = 24
const firstPageBytes = 24 << 10

// HistoryPage is a backwards page of complete items, oldest first. Before is
// opaque and empty at the beginning of retained history. One oversized item
// is returned alone, rather than silently truncating it or preventing progress.
type HistoryPage struct {
	Seq    uint64          `json:"seq"`
	Items  []agentapi.Item `json:"items"`
	Before string          `json:"before"`
}

func historyPage(items []agentapi.Item, end int) HistoryPage {
	start, size := end, 0
	for start > 0 && end-start < historyPageItems {
		encoded, _ := json.Marshal(items[start-1])
		if start < end && size+len(encoded)+1 > historyPageBytes {
			break
		}
		size += len(encoded) + 1
		start--
	}
	page := HistoryPage{Items: slices.Clone(items[start:end])}
	if page.Items == nil {
		page.Items = []agentapi.Item{}
	}
	if start > 0 {
		page.Before = base64.RawURLEncoding.EncodeToString([]byte(items[start].ID))
	}
	return page
}

func recentDetail(d SessionDetail) SessionDetail {
	page := historyPage(d.Items, len(d.Items))
	d.Items, d.HistoryBefore = page.Items, &page.Before
	return d
}

// OlderHistory uses an item boundary, so concurrent appends cannot move the
// page. Eviction or replacement of the boundary requires a fresh snapshot.
func (m *Manager) OlderHistory(ctx context.Context, id, before string) (HistoryPage, error) {
	boundary, err := base64.RawURLEncoding.DecodeString(before)
	if err != nil || len(boundary) == 0 || len(boundary) > 4096 {
		return HistoryPage{}, newError(http.StatusBadRequest, "invalid history cursor")
	}
	s, err := m.lookup(id)
	if err != nil {
		return HistoryPage{}, err
	}
	if err := m.waitReleasedHistory(ctx, s); err != nil {
		return HistoryPage{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.removed {
		return HistoryPage{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	s.history.usedAt = m.now()
	items := s.items.ofAgent("")
	end := slices.IndexFunc(items, func(it agentapi.Item) bool { return it.ID == string(boundary) })
	if end < 0 {
		return HistoryPage{}, newError(http.StatusConflict, msgHistoryChanged)
	}
	page := historyPage(items, end)
	page.Seq = m.seq
	return page, nil
}

func (s *Server) handleHistoryPage(w http.ResponseWriter, r *http.Request) {
	if r.URL.Query().Get("view") == compactRepresentation || r.PathValue("agent_id") != "" {
		q := r.URL.Query()
		if len(q["before"])+len(q["after"]) != 1 {
			writeFailure(w, newError(400, "provide exactly one history cursor"))
			return
		}
		respond(w, http.StatusOK)(s.m.CompactHistoryPage(r.PathValue("id"), r.PathValue("agent_id"), q.Get("before"), q.Get("after")))
		return
	}
	respond(w, http.StatusOK)(s.m.OlderHistory(r.Context(), r.PathValue("id"), r.URL.Query().Get("before")))
}
