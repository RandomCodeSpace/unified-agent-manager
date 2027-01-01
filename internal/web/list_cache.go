package web

import (
	"cmp"
	"context"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// threadListCache is the last report for an active Thread's row. Keep it
// apart from live data: budgets, permissions and the Settle guard must
// never act on it. A fresh report always wins.
type threadListCache struct {
	usage      *agentapi.Usage
	models     *[]agentapi.ModelUsage
	lastModel  string
	eventAt    time.Time
	diff       *DiffStat
	committed  bool
	deniedTurn string
}

func (s *webSession) loadListMetadata(web *store.WebState) {
	if web.ThreadGroup.ID != "" {
		s.group = store.WebThreadGroup{ID: web.ThreadGroup.ID, Name: cleanTitle(web.ThreadGroup.Name)}
	} else {
		s.group.Left = web.ThreadGroup.Left
	}
	if s.stage != StageActive {
		return
	}
	s.listCache = loadedListCache(web.ListCache, s.turn.timings)
	if saved := web.ListCache; saved != nil {
		mr := saved.MergeRequest
		if mr.IID > 0 && (mr.State == "opened" || mr.State == "closed" || mr.State == "locked" || mr.State == "merged") {
			s.folder.mergeRequest = mr
		}
	}
}

func listMetadataChanged(before, after SessionSummary) bool {
	return before.Usage != after.Usage || before.ModelsUsed != after.ModelsUsed || before.LastModel != after.LastModel ||
		!before.EventAt.Equal(after.EventAt) || before.Diff != after.Diff || before.Denied != after.Denied ||
		before.MergeRequest != after.MergeRequest
}

func (s *webSession) listMetadata() threadListCache {
	var c threadListCache
	if s.stage == StageActive {
		c = s.listCache
	}
	c.usage = cmp.Or(s.usage.total, c.usage)
	c.models = cmp.Or(s.usage.models, c.models)
	c.lastModel = cmp.Or(s.turn.model, c.lastModel)
	c.eventAt = cmp.Or(s.eventAt, c.eventAt)
	if s.files.diff != nil {
		c.diff, c.committed = s.files.diff, s.files.diffUnsaved == 0
	}
	return c
}

// savedListCache holds display metadata only. Never save message or
// permission contents, commands or a working tree listing.
func (s *webSession) savedListCache() *store.WebListCache {
	if s.stage != StageActive {
		return nil
	}
	c := s.listMetadata()
	denied := s.deniedLast() != ""
	if c == (threadListCache{}) && s.folder.mergeRequest.IID == 0 && !denied {
		return nil
	}
	out := &store.WebListCache{LastModel: c.lastModel, EventAt: c.eventAt, Denied: denied, MergeRequest: s.folder.mergeRequest}
	if c.usage != nil {
		out.Usage = new(store.WebListUsage(*c.usage))
	}
	if c.models != nil {
		for _, model := range *c.models {
			out.ModelsUsed = append(out.ModelsUsed, store.WebListModel(model))
		}
	}
	if c.diff != nil {
		out.Diff, out.Committed = new(store.WebListDiff(*c.diff)), c.committed
	}
	return out
}

func loadedListCache(saved *store.WebListCache, turns []TurnTiming) (c threadListCache) {
	if saved != nil {
		c.lastModel, c.eventAt = cleanTitle(saved.LastModel), saved.EventAt.Truncate(time.Minute)
		if u := (*agentapi.Usage)(saved.Usage); validUsage(u) {
			c.usage = snapshotValue(u)
		}
		var models []agentapi.ModelUsage
		for _, model := range saved.ModelsUsed[:min(len(saved.ModelsUsed), maxSummaryModels)] {
			models = append(models, agentapi.ModelUsage(model))
		}
		if used := summaryModels(models); used != nil {
			c.models = &used
		}
		if d := saved.Diff; d != nil && d.Files > 0 && d.Additions >= 0 && d.Deletions >= 0 {
			c.diff, c.committed = new(DiffStat(*d)), saved.Committed
		}
		if saved.Denied && len(turns) > 0 {
			c.deniedTurn = turns[len(turns)-1].ID
		}
	}
	// Older records have the last turn's model and time even when they
	// have no cache. A turn's totals include subagents, so they cannot
	// tell us how many calls that model made.
	for i := len(turns) - 1; i >= 0 && (c.lastModel == "" || c.eventAt.IsZero()); i-- {
		t := turns[i]
		if c.lastModel == "" {
			c.lastModel = cleanTitle(t.Model)
		}
		if c.eventAt.IsZero() {
			c.eventAt = cmp.Or(t.EndedAt, t.StartedAt).Truncate(time.Minute)
		}
	}
	return c
}

// startListDiffs fills gaps in old rows one at a time, off the startup path.
// Only the paths already saved for the Thread count. Opening a conversation,
// or attributing a whole Project's uncommitted files to it, would be wrong.
func (m *Manager) startListDiffs(loaded []*webSession) {
	m.wg.Go(func() {
		defer log.Recover("read thread list changes")
		for _, s := range loaded {
			if m.ctx.Err() != nil {
				return
			}
			m.fillListDiff(s)
		}
	})
}

func (m *Manager) fillListDiff(s *webSession) {
	m.mu.Lock()
	gen, changed, previous := s.gen, s.files.changedAt, s.listCache.diff
	wants := func() bool {
		return !m.closed && !s.removed && m.sessions[s.id] == s && s.stage == StageActive && s.conv == nil &&
			s.gen == gen && s.files.changedAt.Equal(changed) && !s.files.diffRunning && s.files.diff == nil &&
			s.listCache.diff == previous && (previous == nil || !s.listCache.committed)
	}
	if !wants() || len(s.files.nativePaths) == 0 {
		m.mu.Unlock()
		return
	}
	tracked := slices.Clone(s.files.nativePaths)
	dir, since := s.workdir, s.changesSince()
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	defer cancel()
	listing, err := listTaskChanges(ctx, dir, nil, tracked, time.Time{}, since)
	if err != nil {
		return
	}
	d := listing.stat()
	m.mu.Lock()
	defer m.mu.Unlock()
	if d == nil || !wants() || !slices.Equal(tracked, s.files.nativePaths) {
		return
	}
	committed := listing.unsaved() == 0
	if previous != nil && *previous == *d && committed == s.listCache.committed {
		return
	}
	before := m.summaryLocked(s)
	s.listCache.diff, s.listCache.committed = d, committed
	m.changedLocked(s, before)
}
