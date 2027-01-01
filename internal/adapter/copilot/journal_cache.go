package copilot

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The CLI serves a whole journal for every window, subagent, plan, Fusion,
// patch and branch boundary read. journalCache keeps what the last reads folded, at most
// journalCacheEntries folds holding journalCacheBytes together, so a read of
// an unchanged journal, such as a transcript paging back, is answered from
// memory.
const (
	journalCacheEntries = 8
	journalCacheBytes   = 32 << 20
	// itemOverhead is what an item holds besides the texts itemBytes counts.
	itemOverhead = 256
)

type journalKey struct{ conv, scope string }

// journalStamp identifies a journal's content: the size and modification
// time of the CLI's events.jsonl, which every event it records changes, and
// the last event a conversation open here reported, which the file may not
// show yet.
type journalStamp struct {
	size, mod int64
	live      uint64
}

type journalEntry struct {
	key   journalKey
	stamp journalStamp
	fold  any
	bytes int
}

type journalCache struct {
	// stamp is journalFileStamp; nil caches nothing.
	stamp func(conv string) (journalStamp, bool)

	mu      sync.Mutex
	entries []journalEntry // least recently used first
	bytes   int
	// live numbers, from seq, the last recorded event each conversation
	// open here reported.
	live map[string]uint64
	seq  uint64
}

// changed notes an event the CLI records for conv, a conversation open
// here: what is kept of its journal is old from now on.
func (c *journalCache) changed(conv string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.live == nil {
		c.live = map[string]uint64{}
	}
	c.seq++
	c.live[conv] = c.seq
}

// closed forgets conv, a conversation that is no longer open here.
func (c *journalCache) closed(conv string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.live, conv)
}

// stampOf is the stamp of conv's journal now; false when it has no file.
func (c *journalCache) stampOf(conv string) (journalStamp, bool) {
	if c.stamp == nil {
		return journalStamp{}, false
	}
	stamp, ok := c.stamp(conv)
	c.mu.Lock()
	defer c.mu.Unlock()
	stamp.live = c.live[conv]
	return stamp, ok
}

// journalFileStamp stamps the journal the CLI keeps for conv under its home.
// A conversation without one there is not cached.
func journalFileStamp(conv string) (journalStamp, bool) {
	settings, err := copilotSettings()
	if err != nil || !filepath.IsLocal(conv) || conv != filepath.Base(conv) {
		return journalStamp{}, false
	}
	info, err := os.Stat(filepath.Join(filepath.Dir(settings), "session-state", conv, "events.jsonl"))
	if err != nil {
		return journalStamp{}, false
	}
	return journalStamp{size: info.Size(), mod: info.ModTime().UnixNano()}, true
}

// open returns the fold kept for key when the journal is as it was folded,
// and keep, which stores a fold of the journal read after this call. keep
// stores nothing when the journal changed meanwhile or the fold is too
// large. It is nil when the journal has no stamp: then nothing can be kept.
func (c *journalCache) open(key journalKey) (fold any, keep func(fold any, bytes int)) {
	stamp, ok := c.stampOf(key.conv)
	if !ok {
		return nil, nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.take(key); ok && e.stamp == stamp {
		c.entries, c.bytes = append(c.entries, e), c.bytes+e.bytes
		return e.fold, nil
	}
	return nil, func(fold any, bytes int) {
		if after, ok := c.stampOf(key.conv); !ok || after != stamp || bytes > journalCacheBytes {
			return
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		c.take(key)
		c.entries, c.bytes = append(c.entries, journalEntry{key, stamp, fold, bytes}), c.bytes+bytes
		for len(c.entries) > journalCacheEntries || c.bytes > journalCacheBytes {
			c.bytes -= c.entries[0].bytes
			c.entries = slices.Delete(c.entries, 0, 1)
		}
	}
}

// take removes the entry of key. c.mu is held.
func (c *journalCache) take(key journalKey) (journalEntry, bool) {
	i := slices.IndexFunc(c.entries, func(e journalEntry) bool { return e.key == key })
	if i < 0 {
		return journalEntry{}, false
	}
	e := c.entries[i]
	c.entries, c.bytes = slices.Delete(c.entries, i, i+1), c.bytes-e.bytes
	return e, true
}

// eventFold is the events of a journal that one kind of read folds, in
// order. It stops growing once it is too large to keep.
type eventFold struct {
	evs   []copilot.SessionEvent
	bytes int
}

// foldEvents folds conv's journal into fold, oldest first: its events that
// wanted reports from the journal cache while the journal is unchanged,
// otherwise the whole journal from the CLI, keeping the wanted ones for the
// next read. fold must ignore every event wanted does not report.
func (p *webProvider) foldEvents(ctx context.Context, client sdkClient, key journalKey, wanted func(copilot.SessionEvent) bool, fold func(copilot.SessionEvent)) error {
	cached, keep := p.journals.open(key)
	if kept, ok := cached.(*eventFold); ok {
		for _, ev := range kept.evs {
			fold(ev)
		}
		return nil
	}
	rec := &eventFold{}
	err := p.readForward(ctx, client, key.conv, func(ev copilot.SessionEvent) {
		if keep != nil && rec.bytes <= journalCacheBytes && wanted(ev) {
			rec.evs, rec.bytes = append(rec.evs, ev), rec.bytes+heldBytes(reflect.ValueOf(ev))
		}
		fold(ev)
	})
	if err == nil && keep != nil {
		keep(rec, rec.bytes)
	}
	return err
}

// boundaryFold is a journal's branch boundary steps, in order, with what
// every event of it decides: the last event's ID and whether one has no
// usable ID. It stops growing once it is too large to keep.
type boundaryFold struct {
	steps   []boundaryStep
	tail    string
	invalid bool
	bytes   int
}

// foldBoundary folds conv's journal into step, oldest first, as its branch
// boundary steps: from the journal cache while the journal is unchanged,
// otherwise from the CLI in a bounded read that keeps the steps for the next
// one. It returns the journal's last event ID and whether an event has no
// usable ID.
func (p *webProvider) foldBoundary(ctx context.Context, client sdkClient, conv string, step func(boundaryStep)) (tail string, invalid bool, err error) {
	cached, keep := p.journals.open(journalKey{conv, "boundary"})
	if kept, ok := cached.(*boundaryFold); ok {
		for _, st := range kept.steps {
			step(st)
		}
		return kept.tail, kept.invalid, nil
	}
	rec := &boundaryFold{}
	err = p.readForward(ctx, &forkJournalClient{sdkClient: client}, conv, func(ev copilot.SessionEvent) {
		if ev.ID == "" || len(ev.ID) > 256 {
			rec.invalid = true
			return
		}
		rec.tail = ev.ID
		st, ok := boundaryStepOf(ev)
		if !ok {
			return
		}
		if keep != nil && rec.bytes <= journalCacheBytes {
			rec.steps, rec.bytes = append(rec.steps, st), rec.bytes+len(st.event)+len(st.owner)+boundaryStepBytes
		}
		step(st)
	})
	// Only the last event's ID outlives the read, as a copy of its own.
	rec.tail = strings.Clone(rec.tail)
	if err == nil && keep != nil {
		keep(rec, rec.bytes+len(rec.tail))
	}
	return rec.tail, rec.invalid, err
}

// itemFold is one agent's transcript as its journal yields it: every item of
// every event, in order, each numbered by when its ID was first met. It
// stops growing once it is too large to keep.
type itemFold struct {
	emits []agentapi.Item
	ord   []int          // each emit's item number
	first []int          // each item's first emit
	byID  map[string]int // each item's number
	bytes int
}

func (r *itemFold) add(it agentapi.Item) {
	if r == nil || r.bytes > journalCacheBytes {
		return
	}
	n, met := r.byID[it.ID]
	if !met {
		n = len(r.first)
		r.byID[it.ID], r.first = n, append(r.first, len(r.emits))
	}
	r.emits, r.ord = append(r.emits, it), append(r.ord, n)
	r.bytes += itemBytes(it) + itemOverhead
}

// window reads req's window as windowFold reads it from the journal, without
// the emits that cannot change it. The fold keeps at most req.Before items
// before the requested one, so until that one is met, the items before from
// are ones it has dropped: it starts there, having dropped them. Once the
// window is closed at its end, an item first met later never enters it.
func (r *itemFold) window(req agentapi.WindowRequest) (agentapi.HistoryWindow, error) {
	at, ok := r.byID[req.ItemID]
	if !ok {
		at = len(r.first)
	}
	from := max(0, at-max(req.Before, 0))
	f := newWindowFold(req)
	f.dropped = from
	// What the fold can hold: the items from from to the requested one and
	// req.After more.
	size := min(len(r.first)-from, at-from+1+max(req.After, 0))
	f.items, f.index, f.seen = make([]agentapi.Item, 0, size), make(map[string]int, size), make(map[string]struct{}, size)
	start, newest := len(r.emits), from-1
	if from < len(r.first) {
		start = r.first[from]
	}
	for i := start; i < len(r.emits); i++ {
		n := r.ord[i]
		if f.at < 0 && n < from || f.next != "" && n > newest {
			continue
		}
		newest = max(newest, n)
		f.add(r.emits[i])
	}
	w, err := f.window()
	if len(r.emits) == 0 {
		w.Items = nil // as the journal fold leaves it having met no item
	}
	return w, err
}

// ownItems gives a window's items their own copy of what they share with a
// kept fold, so a caller may change them. Image bytes stay shared.
func ownItems(items []agentapi.Item) {
	for i := range items {
		it := &items[i]
		if it.SubagentMessage != nil {
			from := *it.SubagentMessage
			it.SubagentMessage = &from
		}
		if it.Tool != nil {
			it.Tool = cloneTool(it.Tool)
		}
		if it.Completion != nil {
			c := *it.Completion
			if c.Blocker != nil {
				b := *c.Blocker
				c.Blocker = &b
			}
			it.Completion = &c
		}
		if it.Plan != nil {
			plan := *it.Plan
			plan.Actions = slices.Clone(plan.Actions)
			it.Plan = &plan
		}
		it.Attachments, it.Images = slices.Clone(it.Attachments), slices.Clone(it.Images)
	}
}
