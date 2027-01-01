package web

import (
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Per-session memory bounds. Provider output is untrusted and unbounded; the
// service keeps a bounded tail and says so (history_truncated).
const (
	maxItems            = 2000
	maxItemText         = 4 << 20
	maxToolText         = 256 << 10
	maxLabelText        = 4 << 10
	maxInteractions     = 200
	maxInteractionText  = 256 << 10
	maxAnswerBytes      = 64 << 10
	maxSubagents        = 200
	maxItemAttachments  = 50
	maxToolCallID       = feature.MaxCallID
	maxDeclarationCards = 128
)

var (
	sessionItemLimit = maxItems
	maxSessionBytes  = 64 << 20
)

// threadItems is the part of a Thread's transcript that uam holds.
type threadItems struct {
	all   []agentapi.Item // oldest first
	index map[string]int  // in all, by itemKey
	bytes int
	// seq is the Manager.seq of each item's last change, by itemKey.
	seq map[string]uint64
	// gen changes with every change to the retained items.
	gen uint64
	// truncated is set while the record may hold older items than all does.
	truncated bool
	// text holds the text that grows by deltas in place; Item.Text remains an
	// immutable string for snapshots.
	text     map[string]*strings.Builder
	previews map[string]*subagentPreviewState
	outputs  map[string]*toolOutputState
	// references caches resolved replies' references (references.go); not
	// persisted.
	references     map[string]referencesCache
	referencesUsed uint64
}

// lastMain returns the index of the last main-agent item of kind, at or
// before end, or -1.
func (items *threadItems) lastMain(kind agentapi.ItemKind, end int) int {
	for i := min(end, len(items.all)-1); i >= 0; i-- {
		if it := items.all[i]; it.AgentID == "" && it.Kind == kind {
			return i
		}
	}
	return -1
}

// lastReplyID is the ID of the main agent's last reply with text; "" when
// it has none.
func (items *threadItems) lastReplyID() string {
	for i := len(items.all) - 1; i >= 0; i-- {
		if it := items.all[i]; it.AgentID == "" && it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "" {
			return it.ID
		}
	}
	return ""
}

// clampItem bounds an item's texts, marking it Clipped when it cuts one, and
// checks the rest as checkItem does.
func clampItem(it agentapi.Item, now time.Time) agentapi.Item {
	it = checkItem(it, now)
	clamp := func(s *string, limit int) {
		if len(*s) > limit {
			*s, it.Clipped = clampText(*s, limit), true
		}
	}
	clamp(&it.Text, maxItemText)
	if it.Tool != nil {
		clamp(&it.Tool.Name, maxLabelText)
		clamp(&it.Tool.Title, maxLabelText)
		clamp(&it.Tool.Input, maxToolText)
		clamp(&it.Tool.Output, maxToolText)
	}
	return it
}

// checkItem copies an item with its declaration, attachments and images
// checked, and its texts whole.
func checkItem(it agentapi.Item, now time.Time) agentapi.Item {
	if it.Kind == agentapi.ItemNotice {
		it.Completion = checkCompletion(it.Completion)
	} else {
		it.Completion = nil
	}
	it.Plan = clampPlanReview(it.Plan, false)
	if from := it.SubagentMessage; from != nil {
		report := it.Kind == agentapi.ItemNotice && it.AgentID == "" && !from.Thread && it.SubagentEnd == nil
		direct := it.Kind == agentapi.ItemUser && it.AgentID != ""
		if !validDetailID(from.ID, false) || !report && !direct {
			it.SubagentMessage = nil
		} else {
			sender := *from
			it.SubagentMessage = &sender
		}
	}
	if e := it.SubagentEnd; e != nil {
		if it.Kind != agentapi.ItemNotice || !validDetailID(e.ID, false) {
			it.SubagentEnd = nil
		} else {
			end := *e
			end.Name = clipRunes(displaytext.Sanitize(end.Name), maxNameRunes)
			it.SubagentEnd = &end
		}
	}
	if it.Tool != nil {
		tool := *it.Tool
		if !validDetailID(tool.EditEventID, false) || len(tool.EditEventID) > 256 {
			tool.EditEventID, tool.FileEdits, tool.FileEditsTruncated = "", nil, false
		} else {
			kept, bytes := make([]agentapi.FileEdit, 0, min(len(tool.FileEdits), agentapi.MaxFileEdits)), 0
			for _, edit := range tool.FileEdits {
				if len(kept) >= agentapi.MaxFileEdits || bytes+len(edit.Path) > agentapi.MaxFileEditPathsBytes ||
					!filepath.IsAbs(edit.Path) || !validDetailID(edit.Path, false) || len(edit.Path) > agentapi.MaxFileEditPathBytes ||
					!validDetailID(edit.Kind, false) || len(edit.Kind) > 32 || !validDetailID(edit.DiffStatus, false) || len(edit.DiffStatus) > 32 || edit.Additions < 0 || edit.Deletions < 0 {
					tool.FileEditsTruncated = true
					continue
				}
				if edit.DiffStatus != "available" {
					edit.Additions, edit.Deletions = 0, 0
				}
				kept = append(kept, edit)
				bytes += len(edit.Path)
			}
			tool.FileEdits = kept
		}
		tool.Progress = boundedResultSummary(strings.TrimSpace(displaytext.Sanitize(tool.Progress)))
		if tool.Status != agentapi.ToolRunning {
			tool.Progress = ""
		}
		if d := tool.Declaration; d != nil {
			if d.ArtifactID == "" || len(d.ArtifactID) > 64 || !utf8.ValidString(d.ArtifactID) || strings.ContainsFunc(d.ArtifactID, unicode.IsControl) ||
				!filepath.IsAbs(d.Path) || len(d.Path) > maxGrantPathBytes || !utf8.ValidString(d.Path) || strings.ContainsFunc(d.Path, unicode.IsControl) ||
				len(d.Title) > 128 || !utf8.ValidString(d.Title) || strings.ContainsFunc(d.Title, unicode.IsControl) ||
				len(d.TypeHint) > 32 || !utf8.ValidString(d.TypeHint) || strings.ContainsFunc(d.TypeHint, unicode.IsControl) {
				tool.Declaration = nil
			} else {
				declaration := *d
				tool.Declaration = &declaration
			}
		}
		it.Tool = &tool
	}
	if len(it.Attachments) > maxItemAttachments {
		it.Attachments = it.Attachments[:maxItemAttachments]
	}
	it.Attachments = slices.Clone(it.Attachments)
	for i := range it.Attachments {
		a := &it.Attachments[i]
		a.Name = clipRunes(displaytext.Sanitize(a.Name), maxNameRunes)
		a.MIME = clampText(displaytext.Sanitize(a.MIME), maxLabelText)
	}
	// Only a tool item carries images, only those keepImages stored, and
	// never their bytes.
	if it.Kind != agentapi.ItemTool {
		it.Images, it.ImagesNote = nil, ""
	}
	it.Images = slices.DeleteFunc(slices.Clone(it.Images), func(img agentapi.Image) bool { return img.ID == "" })
	for i := range it.Images {
		it.Images[i].Data = nil
	}
	if it.Time.IsZero() {
		it.Time = now
	}
	return it
}

func itemSize(it agentapi.Item) int {
	n := len(it.ID) + len(it.Text)
	if c := it.Completion; c != nil {
		n += len(c.Decision) + len(c.UserItemID) + len(c.Summary) + len(c.Reason)
		if c.Blocker != nil {
			n += len(c.Blocker.Kind) + len(c.Blocker.Reason)
		}
	}
	if e := it.SubagentEnd; e != nil {
		n += len(e.ID) + len(e.Name)
	}
	if from := it.SubagentMessage; from != nil {
		n += len(from.ID)
	}
	if it.Plan != nil {
		n += len(it.Plan.RequestID) + len(it.Plan.Summary) + len(it.Plan.Recommended)
		for _, action := range it.Plan.Actions {
			n += len(action)
		}
	}
	if it.Tool != nil {
		n += len(it.Tool.Name) + len(it.Tool.Title) + len(it.Tool.Input) + len(it.Tool.Output) + len(it.Tool.EditEventID) + len(it.Tool.Progress)
		for _, edit := range it.Tool.FileEdits {
			n += len(edit.Path) + len(edit.Kind) + len(edit.DiffStatus) + 16
		}
		if d := it.Tool.Declaration; d != nil {
			n += len(d.ArtifactID) + len(d.Path) + len(d.Title) + len(d.TypeHint)
		}
		for _, line := range it.Tool.Tail {
			n += len(line.Text)
		}
	}
	return n
}

func checkCompletion(in *agentapi.TaskCompletion) *agentapi.TaskCompletion {
	if in == nil {
		return nil
	}
	c := *in
	switch c.Decision {
	case agentapi.CompletionAccepted, agentapi.CompletionRejected, agentapi.CompletionBlocked, agentapi.CompletionUnknown:
	default:
		c.Decision = agentapi.CompletionUnknown
	}
	if len(c.UserItemID) > 256 || !utf8.ValidString(c.UserItemID) || strings.ContainsFunc(c.UserItemID, unicode.IsControl) {
		c.UserItemID = ""
	}
	text := func(s string, limit int) string {
		s = strings.TrimSpace(displaytext.Sanitize(s))
		if len(s) > limit {
			for limit > 0 && !utf8.RuneStart(s[limit]) {
				limit--
			}
			s = s[:limit]
		}
		return strings.Clone(s)
	}
	// The summary is Markdown the owner reads whole: it keeps its lines up
	// to a reply's limit, and a cut is marked.
	c.Summary = strings.Clone(clampText(displaytext.TrimBlock(displaytext.SanitizeText(c.Summary)), maxItemText))
	c.Reason = text(c.Reason, 256)
	if c.Blocker != nil {
		b := *c.Blocker
		b.Kind, b.Reason = text(b.Kind, 64), text(b.Reason, 64)
		c.Blocker = &b
	}
	return &c
}

// itemKey indexes an item: item IDs are unique per agent only. The main
// agent and every subagent share one retained list and its bounds.
func itemKey(agentID, id string) string {
	if agentID == "" {
		return id
	}
	return agentID + "\x00" + id
}

// row publishes the compact list row too; a caller omits it when the row
// shows nothing new.
func (m *Manager) publishItemLocked(s *webSession, it agentapi.Item, appendItem, row bool) {
	m.broadcastFilteredLocked("item", s.id, legacySubscriber, func(seq uint64) any {
		return itemEvent{Seq: seq, SessionID: s.id, AgentID: it.AgentID, Item: it, Append: appendItem}
	})
	if row {
		m.publishCompactItemLocked(s, it, appendItem)
	}
	m.publishBodyLocked(s, it)
	m.itemPreviewLocked(s, it)
}

// Send evictions after the item/delta that triggered them, including when an
// update to an old item evicts that very item. A browser must not recreate it.
func (m *Manager) publishItemsTrimmedLocked(s *webSession, removed []trimmedItem) {
	m.publishItemsRemovedLocked(s, removed, false)
}

func (m *Manager) publishItemsRemovedLocked(s *webSession, removed []trimmedItem, replaced bool) {
	if len(removed) == 0 {
		return
	}
	m.broadcastFilteredLocked("items_trimmed", s.id, nil, func(seq uint64) any {
		return itemsTrimmedEvent{Seq: seq, SessionID: s.id, Items: removed, Replaced: replaced}
	})
	for sub := range m.subs {
		if sub.detail && sub.session == s.id {
			for _, it := range removed {
				delete(sub.bodies, itemKey(it.AgentID, it.ID))
			}
		}
	}
}

// Item mutation barriers are bounded to retained IDs and precede every publication.
func (m *Manager) markItemMutationLocked(s *webSession, it agentapi.Item) {
	m.seq++
	s.items.gen++
	if s.items.seq == nil {
		s.items.seq = map[string]uint64{}
	}
	s.items.seq[itemKey(it.AgentID, it.ID)] = m.seq
}

func confirmedSteerReceipt(previous, next agentapi.Item) bool {
	return previous.Kind == agentapi.ItemUser && previous.Delivery == agentapi.DeliverySteer && previous.SteerStatus != "" && next.Kind == agentapi.ItemUser && next.SteerStatus == ""
}

// upsertItemLocked replaces the item with the same agent and ID or appends
// it. A replacement keeps the earliest start: a tool's completion event is
// stamped when it finished, not when it began.
func (m *Manager) upsertItemLocked(s *webSession, it agentapi.Item, publish bool) {
	var previous agentapi.Item
	delete(s.items.text, itemKey(it.AgentID, it.ID))
	// Keep only the newest declaration cards. The ordinary tool rows remain
	// available and the provider journal remains the replay source.
	if it.Tool != nil && it.Tool.Declaration != nil {
		oldIndex, count := -1, 0
		for i := range s.items.all {
			existing := &s.items.all[i] // items are large; never copy them to look
			if existing.Tool != nil && existing.Tool.Declaration != nil && (existing.AgentID != it.AgentID || existing.ID != it.ID) {
				count++
				if oldIndex < 0 {
					oldIndex = i
				}
			}
		}
		if count >= maxDeclarationCards && oldIndex >= 0 {
			old := s.items.all[oldIndex]
			stripped := *old.Tool
			stripped.Declaration = nil
			old.Tool = &stripped
			s.items.bytes -= itemSize(s.items.all[oldIndex])
			s.items.all[oldIndex] = old
			s.items.bytes += itemSize(old)
			m.markItemMutationLocked(s, old)
			if publish {
				m.publishItemLocked(s, old, false, true)
			}
		}
	}
	moveIdleSteer := false
	if i, ok := s.items.index[itemKey(it.AgentID, it.ID)]; ok {
		previous = s.items.all[i]
		confirmedSteer := confirmedSteerReceipt(previous, it)
		moveIdleSteer = confirmedSteer && it.Delivery == ""
		if confirmedSteer && len(it.Attachments) == 0 {
			it.Attachments = slices.Clone(previous.Attachments)
		}
		if prev := previous.Time; !moveIdleSteer && !prev.IsZero() && prev.Before(it.Time) {
			it.Time = prev
		}
		s.items.bytes -= itemSize(s.items.all[i])
		if moveIdleSteer {
			s.items.all = append(s.items.all[:i], s.items.all[i+1:]...)
			s.items.all = append(s.items.all, it)
			s.items.rebuildIndex()
		} else {
			s.items.all[i] = it
		}
	} else {
		s.items.index[itemKey(it.AgentID, it.ID)] = len(s.items.all)
		s.items.all = append(s.items.all, it)
	}
	if previous.ID == "" || !sameItem(previous, it) {
		m.markItemMutationLocked(s, it)
	}
	s.items.bytes += itemSize(it)
	removed := s.items.trim()
	if publish {
		m.refusedValueLocked(s, it.Tool, it.Time)
		defer m.publishItemsTrimmedLocked(s, removed)
		if m.paceToolOutputLocked(s, previous, it) {
			return
		}
		// The browser's row is the previous item's projection.
		sameRow := previous.ID != "" && !moveIdleSteer && sameCompactRow(previous, it)
		m.publishItemLocked(s, it, previous.ID == "" || moveIdleSteer, !sameRow)
	}
}

// ofAgent returns the retained items of one agent ("" for the main
// agent), oldest first.
func (items *threadItems) ofAgent(agentID string) []agentapi.Item {
	out := []agentapi.Item{}
	for _, it := range items.all {
		if it.AgentID == agentID {
			out = append(out, it)
		}
	}
	return out
}

// applyDeltaLocked appends streamed text, creating the item when absent.
func (m *Manager) applyDeltaLocked(s *webSession, d agentapi.Delta) {
	key := itemKey(d.AgentID, d.ItemID)
	i, ok := s.items.index[key]
	if !ok {
		m.upsertItemLocked(s, clampItem(agentapi.Item{ID: d.ItemID, Kind: d.Kind, Text: d.Text, AgentID: d.AgentID, Partial: true}, m.now()), true)
		return
	}
	it := s.items.all[i]
	room := maxItemText - len(it.Text)
	if room <= 0 || d.Text == "" {
		return
	}
	add := d.Text
	if len(add) > room {
		add = clampText(add, room)
	}
	buffer := s.items.text[key]
	if buffer == nil {
		buffer = &strings.Builder{}
		buffer.Grow(len(it.Text) + len(add))
		buffer.WriteString(it.Text)
		if s.items.text == nil {
			s.items.text = map[string]*strings.Builder{}
		}
		s.items.text[key] = buffer
	}
	buffer.WriteString(add)
	it.Text = buffer.String()
	if len(it.Text) >= maxItemText {
		// No more deltas fit. Keep the bounded string without spare builder capacity.
		it.Text = strings.Clone(it.Text)
		delete(s.items.text, key)
	}
	s.items.all[i] = it
	m.markItemMutationLocked(s, it)
	s.items.bytes += len(add)
	removed := s.items.trim()
	m.broadcastFilteredLocked("delta", s.id, func(sub *Subscriber) bool {
		return legacySubscriber(sub) || (it.Kind != agentapi.ItemReasoning && it.Kind != agentapi.ItemTool && compactAgent(it.AgentID)(sub))
	}, func(seq uint64) any {
		return deltaEvent{Seq: seq, SessionID: s.id, AgentID: it.AgentID, ItemID: d.ItemID, Kind: it.Kind, Text: add}
	})
	if it.Kind == agentapi.ItemReasoning || it.Kind == agentapi.ItemTool {
		if len(it.Text) == len(add) {
			m.publishCompactItemLocked(s, it, false)
		}
		m.publishBodyDeltaLocked(s, it, add, false)
	}
	m.itemPreviewLocked(s, it)
	m.publishItemsTrimmedLocked(s, removed)
}

// dropReplacedLocked removes the items refs names that are unfinished or
// reasoning: the provider's retry gives them again as other items. A finished
// message stays.
func (m *Manager) dropReplacedLocked(s *webSession, refs []agentapi.ItemRef) {
	var removed []trimmedItem
	for _, ref := range refs {
		if i, ok := s.items.index[itemKey(ref.AgentID, ref.ID)]; ok && (s.items.all[i].Partial || s.items.all[i].Kind == agentapi.ItemReasoning) {
			removed = append(removed, trimmedItem{ID: ref.ID, AgentID: ref.AgentID})
		}
	}
	if len(removed) == 0 {
		return
	}
	kept := make([]agentapi.Item, 0, len(s.items.all))
	for _, it := range s.items.all {
		if slices.Contains(removed, trimmedItem{ID: it.ID, AgentID: it.AgentID}) {
			s.items.bytes -= itemSize(it)
			continue
		}
		kept = append(kept, it)
	}
	s.items.all = kept
	s.items.rebuildIndex()
	m.publishItemsRemovedLocked(s, removed, true)
}

// applyHistoryLocked installs the provider's record of a conversation.
// History defines order; items already known but absent from it (for example
// streamed while it was read) are kept after it. publish sends each item and
// subagent to viewers; without it the caller publishes the result.
func (m *Manager) applyHistoryLocked(s *webSession, history agentapi.History, publish bool) {
	s.subagents.archived, s.subagents.tails = false, nil
	m.applyUsageLocked(s, history.Usage)
	m.applyModelsLocked(s, history.Models)
	m.noteSkillsLocked(s, history.Skills)
	for _, sa := range history.Subagents {
		if sa.ID != "" {
			m.upsertSubagentLocked(s, sa, publish)
		}
	}
	if len(history.Items) == 0 {
		return
	}
	now := m.now()
	items := make([]agentapi.Item, 0, len(history.Items)+len(s.items.all))
	seen := make(map[string]bool, len(history.Items))
	for _, it := range history.Items {
		key := itemKey(it.AgentID, it.ID)
		if it.ID == "" || seen[key] {
			continue
		}
		seen[key] = true
		delete(s.items.text, key)
		if i, ok := s.items.index[key]; ok && confirmedSteerReceipt(s.items.all[i], it) && len(it.Attachments) == 0 {
			it.Attachments = slices.Clone(s.items.all[i].Attachments)
		}
		it = clampItem(it, now)
		s.linkUploadsLocked(&it)
		items = append(items, it)
	}
	fromHistory := len(items)
	for _, it := range s.items.all {
		if !seen[itemKey(it.AgentID, it.ID)] {
			items = append(items, it)
		}
	}
	declarations := 0
	for i := len(items) - 1; i >= 0; i-- {
		if items[i].Tool == nil || items[i].Tool.Declaration == nil {
			continue
		}
		declarations++
		if declarations > maxDeclarationCards {
			stripped := *items[i].Tool
			stripped.Declaration = nil
			items[i].Tool = &stripped
		}
	}
	s.items.all = items
	for _, it := range items {
		m.markItemMutationLocked(s, it)
	}
	s.items.bytes = 0
	for _, it := range s.items.all {
		s.items.bytes += itemSize(it)
	}
	s.items.rebuildIndex()
	removed := s.items.trim()
	if !publish {
		return
	}
	for _, it := range items[:fromHistory] {
		if _, kept := s.items.index[itemKey(it.AgentID, it.ID)]; !kept {
			continue
		}
		m.publishItemLocked(s, it, false, true)
	}
	m.publishItemsTrimmedLocked(s, removed)
}

// rebuildIndex makes index anew after items left, and forgets what was kept
// for those.
func (items *threadItems) rebuildIndex() {
	items.gen++
	items.index = make(map[string]int, len(items.all))
	for i, it := range items.all {
		items.index[itemKey(it.AgentID, it.ID)] = i
	}
	for key := range items.seq {
		if _, ok := items.index[key]; !ok {
			delete(items.seq, key)
		}
	}
	for key := range items.text {
		if _, ok := items.index[key]; !ok {
			delete(items.text, key)
		}
	}
}

// trim drops the oldest items once the count or byte budget is
// exceeded. It trims with slack so steady streaming does not reindex on
// every event.
func (items *threadItems) trim() []trimmedItem {
	drop := 0
	if len(items.all) > sessionItemLimit {
		drop = len(items.all) - sessionItemLimit*9/10
	}
	if items.bytes > maxSessionBytes {
		remaining := items.bytes
		for i := range drop {
			remaining -= itemSize(items.all[i])
		}
		for drop < len(items.all)-1 && remaining > maxSessionBytes*9/10 {
			remaining -= itemSize(items.all[drop])
			drop++
		}
	}
	if drop == 0 {
		return nil
	}
	removed := make([]trimmedItem, drop)
	for i := range drop {
		removed[i] = trimmedItem{ID: items.all[i].ID, AgentID: items.all[i].AgentID}
		items.bytes -= itemSize(items.all[i])
	}
	items.all = append([]agentapi.Item(nil), items.all[drop:]...)
	items.rebuildIndex()
	items.truncated = true
	return removed
}
