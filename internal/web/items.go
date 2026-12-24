package web

import (
	"bytes"
	"cmp"
	"net/http"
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

const truncatedMarker = "\n[truncated by uam]"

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

// clampText cuts s to at most limit bytes on a rune boundary and marks the
// cut.
func clampText(s string, limit int) string {
	if len(s) <= limit {
		return s
	}
	cut := limit
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut] + truncatedMarker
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
		defer m.publishItemsTrimmedLocked(s, removed)
		if m.paceToolOutputLocked(s, previous, it) {
			return
		}
		// The browser's row is the previous item's projection.
		sameRow := previous.ID != "" && !moveIdleSteer && sameCompactRow(previous, it)
		m.publishItemLocked(s, it, previous.ID == "" || moveIdleSteer, !sameRow)
	}
}

// sameItem is reflect.DeepEqual for items without reflection, times
// compared as they encode, the fields that differ while a reply or a tool's
// output streams first. TestSameItemComparesEveryField fails when a field
// is left out.
func sameItem(a, b agentapi.Item) bool {
	return a.ID == b.ID && a.Kind == b.Kind && a.Partial == b.Partial && sameText(a.Text, b.Text) &&
		samePtrFunc(a.Tool, b.Tool, sameTool) && samePtrFunc(a.Completion, b.Completion, sameCompletion) &&
		samePtrFunc(a.Plan, b.Plan, samePlan) && samePtr(a.SubagentEnd, b.SubagentEnd) && sameTime(a.Time, b.Time) && sameTime(a.EndedAt, b.EndedAt) && a.AgentID == b.AgentID &&
		a.Delivery == b.Delivery && a.SteerStatus == b.SteerStatus && sameSlice(a.Attachments, b.Attachments) &&
		sameSliceFunc(a.Images, b.Images, sameImage) && a.ImagesNote == b.ImagesNote && a.Clipped == b.Clipped
}

func sameTool(a, b *agentapi.ToolCall) bool {
	return a.Status == b.Status && sameText(a.Output, b.Output) && sameSlice(a.Tail, b.Tail) && a.Name == b.Name &&
		a.Title == b.Title && a.Input == b.Input && a.EditEventID == b.EditEventID && sameSlice(a.FileEdits, b.FileEdits) &&
		a.FileEditsTruncated == b.FileEditsTruncated && a.Progress == b.Progress && samePtr(a.ExitCode, b.ExitCode) &&
		samePtr(a.Declaration, b.Declaration) && a.Unasked == b.Unasked && a.SavedOutput == b.SavedOutput
}

func sameCompletion(a, b *agentapi.TaskCompletion) bool {
	return a.Decision == b.Decision && a.UserItemID == b.UserItemID && a.Summary == b.Summary && a.Reason == b.Reason && samePtr(a.Blocker, b.Blocker)
}

func samePlan(a, b *agentapi.PlanReview) bool {
	return a.RequestID == b.RequestID && a.Summary == b.Summary && a.Revision == b.Revision && sameSlice(a.Actions, b.Actions) &&
		a.Recommended == b.Recommended && a.Content == b.Content && a.Previous == b.Previous && a.Truncated == b.Truncated &&
		a.PreviousTruncated == b.PreviousTruncated && a.PreviousUnavailable == b.PreviousUnavailable
}

func sameImage(a, b agentapi.Image) bool {
	return a.ID == b.ID && a.MIME == b.MIME && a.Size == b.Size && a.Name == b.Name && a.SHA256 == b.SHA256 &&
		(a.Data == nil) == (b.Data == nil) && bytes.Equal(a.Data, b.Data)
}

// sameTime reports whether a and b encode alike.
func sameTime(a, b time.Time) bool { return a.Equal(b) && a.Location() == b.Location() }

// sameText is a == b, comparing a long string's end first.
func sameText(a, b string) bool {
	n := len(a)
	return n == len(b) && (n < 64 || a[n-64:] == b[n-64:]) && a == b
}

// hasPrefixText is strings.HasPrefix, comparing the prefix's end first.
func hasPrefixText(s, prefix string) bool {
	return len(s) >= len(prefix) && sameText(s[:len(prefix)], prefix)
}

func samePtr[T comparable](a, b *T) bool { return a == b || a != nil && b != nil && *a == *b }

func samePtrFunc[T any](a, b *T, eq func(a, b *T) bool) bool {
	return a == b || a != nil && b != nil && eq(a, b)
}

// sameSlice is slices.Equal telling nil from empty, as reflect.DeepEqual does.
func sameSlice[T comparable](a, b []T) bool { return (a == nil) == (b == nil) && slices.Equal(a, b) }

func sameSliceFunc[T any](a, b []T, eq func(a, b T) bool) bool {
	return (a == nil) == (b == nil) && slices.EqualFunc(a, b, eq)
}

// toolOutputOnly reports whether next is previous, still running, with only
// its live output changed: its output and tail.
func toolOutputOnly(previous, next agentapi.Item) bool {
	if previous.Tool == nil || next.Tool == nil || next.Kind != agentapi.ItemTool || next.Tool.Status != agentapi.ToolRunning {
		return false
	}
	tool := *previous.Tool
	tool.Output, tool.Tail = next.Tool.Output, next.Tool.Tail
	previous.Tool = &tool
	return sameItem(previous, next)
}

// toolOutputState paces the publications of one running tool: at is the
// last whole one, rowAt the last of its row. A pending timer publishes the
// latest item, whole when the browser's copy can no longer follow it by
// deltas, its row when that changed.
type toolOutputState struct {
	at, rowAt  time.Time
	timer      *time.Timer
	whole, row bool
	// base is the tool when its pending whole publication was held back
	// with the row unchanged; that publication compares the row with it.
	base *agentapi.ToolCall
	// shellOut is the output shellLoc last located shellIDText in.
	shellOut string
	shellLoc []int
	// A running command's evidence is independent of its output and tail.
	name, input string
	running     activity
}

// paceToolOutputLocked publishes a change to a running tool's live output
// and reports whether it took the change; any other change it leaves to the
// caller to publish at once, ending the pacing. Growing output goes out at
// once as deltas. Output that replaces rather than extends the previous one,
// as a CLI's sliding tail window does, is published whole, and the row,
// which shows the tail, as it changes; each at most once per
// previewInterval, the latest on a trailing timer.
func (m *Manager) paceToolOutputLocked(s *webSession, previous, it agentapi.Item) bool {
	key := itemKey(it.AgentID, it.ID)
	state := s.items.outputs[key]
	if !toolOutputOnly(previous, it) {
		if state != nil {
			if state.timer != nil {
				state.timer.Stop()
			}
			delete(s.items.outputs, key)
		}
		return false
	}
	if state == nil {
		if s.items.outputs == nil {
			s.items.outputs = map[string]*toolOutputState{}
		}
		state = &toolOutputState{}
		s.items.outputs[key] = state
	}
	// While a whole publication is pending the browser's copy is older than
	// previous, so no delta applies to it.
	if state.whole {
		return true
	}
	now := m.now()
	grown := hasPrefixText(it.Tool.Output, previous.Tool.Output)
	state.row = state.row || !state.sameRow(previous.Tool, it.Tool, grown)
	if !grown {
		if state.timer != nil {
			state.timer.Stop()
		}
		if wait := previewInterval - now.Sub(state.at); !state.at.IsZero() && wait > 0 {
			state.whole = true
			if !state.row {
				base := *it.Tool
				state.base = &base
			}
			m.toolOutputTimerLocked(s, key, state, wait)
			return true
		}
		m.publishToolOutputLocked(s, state, it)
		return true
	}
	suffix := it.Tool.Output[len(previous.Tool.Output):]
	if suffix != "" {
		m.broadcastFilteredLocked("tool_output", s.id, func(sub *Subscriber) bool { return legacySubscriber(sub) && sub.toolDeltas }, func(seq uint64) any {
			return toolOutputEvent{Seq: seq, SessionID: s.id, AgentID: it.AgentID, ItemID: it.ID, Text: suffix}
		})
		m.broadcastFilteredLocked("item", s.id, func(sub *Subscriber) bool { return legacySubscriber(sub) && !sub.toolDeltas }, func(seq uint64) any {
			return itemEvent{Seq: seq, SessionID: s.id, AgentID: it.AgentID, Item: it}
		})
	}
	// The row goes first: the browser holds a body current once a frame
	// reaches the row's sequence.
	if state.row && state.timer == nil {
		if wait := previewInterval - now.Sub(state.rowAt); !state.rowAt.IsZero() && wait > 0 {
			m.toolOutputTimerLocked(s, key, state, wait)
		} else {
			state.rowAt, state.row = now, false
			m.publishCompactItemLocked(s, it, false)
			if suffix == "" {
				// No delta follows to keep the browser's body current, as
				// when the output reached its cap and only the tail moves.
				m.publishBodyCurrentLocked(s, it)
			}
		}
	}
	if suffix != "" {
		m.publishBodyDeltaLocked(s, it, suffix, true)
		m.itemPreviewLocked(s, it)
	}
	return true
}

// sameRow is sameCompactRow for a running tool whose output and tail alone
// changed from a to b (toolOutputOnly): the only fields of the row they
// reach. grown is set when b's output extends a's.
func (st *toolOutputState) sameRow(a, b *agentapi.ToolCall, grown bool) bool {
	if !sameSlice(a.Tail, b.Tail) || (a.Output == "") != (b.Output == "") || a.Name == "ask_user" && a.Output != b.Output {
		return false
	}
	// A shell ID from the input is the same in both.
	if !commandTools[strings.ToLower(a.Name)] || inputShellID(a) != "" {
		return true
	}
	return st.outputShellID(a.Output, "", false) == st.outputShellID(b.Output, a.Output, grown)
}

// outputShellID is the shell ID shellIDText first finds in out. It reuses
// the last search, of prev when out extends it (grown): only a match at
// prev's end can grow, and a new one begin there.
func (st *toolOutputState) outputShellID(out, prev string, grown bool) string {
	if !sameText(st.shellOut, out) {
		from := 0
		if grown && sameText(st.shellOut, prev) {
			switch loc := st.shellLoc; {
			case loc == nil:
				from = max(0, len(prev)-len(shellIDLead))
			case loc[1] < len(prev):
				from = -1
			default:
				from = loc[0]
			}
		}
		if from >= 0 {
			st.shellLoc = shellIDText.FindStringSubmatchIndex(out[from:])
			for i := range st.shellLoc {
				st.shellLoc[i] += from
			}
		}
		st.shellOut = out
	}
	if st.shellLoc == nil {
		return ""
	}
	return out[st.shellLoc[2]:st.shellLoc[3]]
}

// toolOutputTimerLocked publishes what state holds back after wait.
func (m *Manager) toolOutputTimerLocked(s *webSession, key string, state *toolOutputState, wait time.Duration) {
	var timer *time.Timer
	timer = time.AfterFunc(wait, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.closed || m.sessions[s.id] != s || s.items.outputs[key] != state || state.timer != timer {
			return
		}
		state.timer = nil
		i, ok := s.items.index[key]
		if !ok {
			delete(s.items.outputs, key)
			return
		}
		if state.whole {
			m.publishToolOutputLocked(s, state, s.items.all[i])
			return
		}
		// The deltas kept the browser's body current; the row alone would
		// raise the sequence it waits for.
		state.rowAt, state.row = m.now(), false
		m.publishCompactItemLocked(s, s.items.all[i], false)
		m.publishBodyCurrentLocked(s, s.items.all[i])
	})
	state.timer = timer
}

// publishToolOutputLocked publishes a running tool whole, with its row when
// that changed.
func (m *Manager) publishToolOutputLocked(s *webSession, state *toolOutputState, it agentapi.Item) {
	row := state.row || state.base != nil && !state.sameRow(state.base, it.Tool, false)
	state.at, state.timer, state.whole, state.row, state.base = m.now(), nil, false, false, nil
	if row {
		state.rowAt = state.at
	}
	m.publishItemLocked(s, it, false, row)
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

func clampInteraction(ix agentapi.Interaction, now time.Time) agentapi.Interaction {
	ix.Plan = clampPlanReview(ix.Plan, ix.State == agentapi.InteractionPending || ix.State == "")
	ix.Title = clampText(ix.Title, maxLabelText)
	ix.Detail = clampText(ix.Detail, maxInteractionText)
	ix.Resolution = clampText(ix.Resolution, maxLabelText)
	ix.Assisted.Recommendation = clampText(ix.Assisted.Recommendation, maxLabelText)
	ix.Assisted.Model = clampText(ix.Assisted.Model, maxLabelText)
	ix.Assisted.Reason = clampText(ix.Assisted.Reason, maxInteractionText)
	if !validToolCallID(ix.ToolCallID) {
		ix.ToolCallID = ""
	}
	cloneInteraction(&ix)
	if ix.Elicitation != nil {
		ix.Elicitation.Source = clampText(ix.Elicitation.Source, maxLabelText)
	}
	if ix.Secret != nil {
		ix.Secret.Command = clampText(ix.Secret.Command, maxInteractionText)
		ix.Secret.Cwd = clampText(ix.Secret.Cwd, maxLabelText)
	}
	if ix.State == "" {
		ix.State = agentapi.InteractionPending
	}
	if ix.Time.IsZero() {
		ix.Time = now
	}
	return ix
}

// cloneInteraction gives ix its own copy of every list and nested value.
func cloneInteraction(ix *agentapi.Interaction) {
	ix.Options = slices.Clone(ix.Options)
	ix.Questions = slices.Clone(ix.Questions)
	for i := range ix.Questions {
		ix.Questions[i].Choices = slices.Clone(ix.Questions[i].Choices)
		ix.Questions[i].Field = ix.Questions[i].Field.Clone()
	}
	ix.Elicitation = ix.Elicitation.Clone()
	if ix.Secret != nil {
		secret := *ix.Secret
		ix.Secret = &secret
	}
}

// validToolCallID reports whether a provider's tool call ID may reach a
// browser. The browser matches it to a tool item's ID, so an unfit one is
// dropped, not cleaned: a changed ID would name no tool call.
func validToolCallID(id string) bool {
	return len(id) <= maxToolCallID && utf8.ValidString(id) &&
		!strings.ContainsFunc(id, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) })
}

// upsertInteractionLocked records a provider interaction. A resolved
// interaction never returns to pending.
func (m *Manager) upsertInteractionLocked(s *webSession, in agentapi.Interaction) {
	ix := clampInteraction(in, m.now())
	if sa := s.subagents.index[ix.AgentID]; ix.AgentID != "" && ix.State == agentapi.InteractionPending &&
		(s.subagents.stopped[ix.AgentID] || sa != nil && sa.Status == agentapi.SubagentCancelled) {
		ix.State, ix.Resolution = agentapi.InteractionExpired, "the subagent was stopped"
	}
	cur := s.asks.index[ix.ID]
	asked := cur == nil && ix.State == agentapi.InteractionPending
	elsewhere := cur != nil && cur.State == agentapi.InteractionPending && !cur.answering
	if cur != nil {
		if cur.State != agentapi.InteractionPending && ix.State == agentapi.InteractionPending {
			return
		}
		ix.DecidedAt = cur.DecidedAt
		if cur.State == agentapi.InteractionPending && ix.State != agentapi.InteractionPending && ix.DecidedAt.IsZero() {
			ix.DecidedAt = m.now()
		}
		if cur.yolo && ix.State == agentapi.InteractionAnswered {
			ix.Resolution = autoResolution(cur)
		}
		cur.Interaction = ix
		if ix.State == agentapi.InteractionExpired {
			m.childAskExpiredLocked(s, ix.ID)
			if elsewhere {
				m.logWithdrawnLocked(s, cur, "the provider withdrew it")
			}
		} else if elsewhere && ix.State != agentapi.InteractionPending {
			m.logAnsweredLocked(s, cur, "the provider")
		}
	} else {
		cur = &interaction{Interaction: ix}
		m.countAsked(ix)
		s.asks.all = append(s.asks.all, cur)
		s.asks.index[ix.ID] = cur
		s.asks.trim()
		m.keepPlanReviewLocked(s, ix)
	}
	// Claimed first, so the browser never sees a yolo request wait for the user.
	asked = asked || cur.judged()
	m.autoAllowLocked(s, cur)
	if asked && !cur.claimed() {
		m.childAskLocked(s, cur)
	}
	m.publishInteractionLocked(s, cur)
}

// trim forgets the oldest resolved interactions beyond the cap.
// Pending ones are kept: forgetting them would hide a request the provider
// still waits on.
func (asks *threadAsks) trim() {
	excess := len(asks.all) - maxInteractions
	if excess <= 0 {
		return
	}
	kept := asks.all[:0]
	for _, ix := range asks.all {
		if excess > 0 && ix.State != agentapi.InteractionPending {
			delete(asks.index, ix.ID)
			excess--
			continue
		}
		kept = append(kept, ix)
	}
	asks.all = kept
}

func (m *Manager) publishInteractionLocked(s *webSession, ix *interaction) {
	snapshot := ix.public()
	m.broadcastLocked("interaction", s.id, func(seq uint64) any {
		return interactionEvent{Seq: seq, SessionID: s.id, Interaction: snapshot}
	})
}

func (m *Manager) expireLocked(s *webSession, ix *interaction, reason string) {
	ix.State = agentapi.InteractionExpired
	ix.Plan = clampPlanReview(ix.Plan, false)
	ix.Resolution = reason
	ix.answering = false
	if ix.reply != nil {
		close(ix.reply)
		ix.reply = nil
	}
	m.logWithdrawnLocked(s, ix, reason)
	m.childAskExpiredLocked(s, ix.ID)
	m.publishInteractionLocked(s, ix)
}

// expirePendingLocked ends every pending interaction without an answer.
func (m *Manager) expirePendingLocked(s *webSession, reason string) {
	for _, ix := range s.asks.all {
		if ix.State == agentapi.InteractionPending {
			m.expireLocked(s, ix, reason)
		}
	}
}

// expireSubagentLocked ends only this subagent's pending interactions.
func (m *Manager) expireSubagentLocked(s *webSession, agentID string) {
	for _, ix := range s.asks.all {
		if ix.AgentID == agentID && ix.State == agentapi.InteractionPending {
			m.expireLocked(s, ix, "the subagent was stopped")
		}
	}
}

// upsertSubagentLocked records a subagent update and, with publish, sends it
// to viewers. A failed or cancelled subagent never changes again, and a
// completed one becomes idle when it takes follow-ups or running when the
// provider reports a new start after its previous end. Duplicate end events
// and stale starts only raise its totals (Copilot sends a cancelled end on
// disconnect).
func (m *Manager) upsertSubagentLocked(s *webSession, in agentapi.Subagent, publish bool) {
	if in.Status == "" {
		in.Status = agentapi.SubagentRunning
	}
	if in.Status != agentapi.SubagentRunning && in.Status != agentapi.SubagentIdle && !in.Status.Terminal() {
		return
	}
	in = clampSubagent(in)
	cur := s.subagents.index[in.ID]
	if cur == nil {
		cur = &agentapi.Subagent{}
		s.subagents.all = append(s.subagents.all, cur)
		s.subagents.index[in.ID] = cur
	} else if cur.Status.Terminal() && (cur.Status != agentapi.SubagentCompleted ||
		in.Status != agentapi.SubagentIdle && (in.Status != agentapi.SubagentRunning || !in.StartedAt.After(cur.EndedAt))) {
		// Its end stands. The provider can tell what it used only after that.
		tokens, calls := max(cur.Tokens, in.Tokens), max(cur.ToolCalls, in.ToolCalls)
		if tokens == cur.Tokens && calls == cur.ToolCalls {
			return
		}
		cur.Tokens, cur.ToolCalls = tokens, calls
		if publish {
			m.publishSubagentLocked(s, cur)
		}
		return
	} else {
		// An end event may omit what the start event said.
		in.ParentToolCallID = cmp.Or(in.ParentToolCallID, cur.ParentToolCallID)
		in.ParentAgentID = cmp.Or(in.ParentAgentID, cur.ParentAgentID)
		in.Name = cmp.Or(in.Name, cur.Name)
		in.Description = cmp.Or(in.Description, cur.Description)
		in.Model = cmp.Or(in.Model, cur.Model)
		in.Result = cmp.Or(in.Result, cur.Result)
		in.Background = in.Background || cur.Background
		// The provider's totals replace the live counts; a record rebuilt
		// from recorded events may not know them.
		in.Tokens, in.ToolCalls = cmp.Or(in.Tokens, cur.Tokens), cmp.Or(in.ToolCalls, cur.ToolCalls)
		if in.StartedAt.IsZero() {
			in.StartedAt = cur.StartedAt
		}
		if len(in.Runs) == 0 {
			in.Runs = cur.Runs
			in = in.Snapshot()
		} else {
			in.Runs = mergeRuns(cur.Runs, in.Runs)
		}
	}
	*cur = in
	if cur.Status == agentapi.SubagentCancelled {
		m.expireSubagentLocked(s, cur.ID)
	}
	s.trimSubagents()
	if publish {
		m.publishSubagentLocked(s, cur)
	}
}

// mergeRuns joins the known runs and an update's by start time. The update
// may know fewer, as a record rebuilt from recorded events does; its version
// of a run both know is the newer one.
func mergeRuns(known, in []agentapi.SubagentRun) []agentapi.SubagentRun {
	if len(known) == 0 {
		return in
	}
	out := make([]agentapi.SubagentRun, 0, len(known)+len(in))
	for i, j := 0, 0; i < len(known) || j < len(in); {
		switch {
		case j == len(in) || i < len(known) && known[i].StartedAt.Before(in[j].StartedAt):
			out = append(out, known[i])
			i++
		case i == len(known) || in[j].StartedAt.Before(known[i].StartedAt):
			out = append(out, in[j])
			j++
		default:
			out = append(out, in[j])
			i, j = i+1, j+1
		}
	}
	return agentapi.CapSubagentRuns(out)
}

// clampSubagent bounds and sanitizes a provider's subagent record.
func clampSubagent(in agentapi.Subagent) agentapi.Subagent {
	in.Name = clampText(displaytext.Sanitize(in.Name), maxLabelText)
	in.Description = clampText(displaytext.Sanitize(in.Description), maxLabelText)
	in.Model = clampText(displaytext.Sanitize(in.Model), maxLabelText)
	in.Effort = clampText(displaytext.Sanitize(in.Effort), maxLabelText)
	in.Error = clipRunes(displaytext.Sanitize(in.Error), maxDetailRunes)
	in.ParentToolCallID = clampText(in.ParentToolCallID, maxLabelText)
	in.ParentAgentID = clampText(in.ParentAgentID, maxLabelText)
	in.Result = boundedResultSummary(in.Result)
	in.Runs = agentapi.CapSubagentRuns(in.Runs)
	// A retry is news only while it runs.
	if in.Retry != nil && in.Status == agentapi.SubagentRunning {
		r := cleanRetry(*in.Retry)
		in.Retry = &r
	} else {
		in.Retry = nil
	}
	return in
}

// list returns a copy of the subagent records.
func (subagents *threadSubagents) list() []agentapi.Subagent {
	out := make([]agentapi.Subagent, 0, len(subagents.all))
	for _, sa := range subagents.all {
		out = append(out, *sa)
	}
	return out
}

func (m *Manager) publishSubagentLocked(s *webSession, sa *agentapi.Subagent) {
	snapshot := *sa
	m.broadcastFilteredLocked("subagent", s.id, legacySubscriber, func(seq uint64) any {
		return subagentEvent{Seq: seq, SessionID: s.id, Subagent: snapshot}
	})
	m.queueSubagentPreviewLocked(s, sa.ID, true)
}

// sessionEnded is the error of a subagent still running when its
// conversation closed.
const sessionEnded = "The session ended."

// endSubagentsLocked marks every running subagent cancelled and every idle
// one completed when its conversation ends: nothing of it runs once the
// conversation is closed, and only a live provider says one takes follow-ups.
func (m *Manager) endSubagentsLocked(s *webSession) {
	for _, sa := range s.subagents.all {
		switch sa.Status {
		case agentapi.SubagentRunning:
			sa.Status, sa.EndedAt, sa.Error = agentapi.SubagentCancelled, m.now(), sessionEnded
		case agentapi.SubagentIdle:
			sa.Status = agentapi.SubagentCompleted
		default:
			continue
		}
		*sa = sa.Snapshot()
		m.publishSubagentLocked(s, sa)
	}
}

// running counts the subagents that run.
func (subagents *threadSubagents) running() int {
	n := 0
	for _, sa := range subagents.all {
		if sa.Status == agentapi.SubagentRunning {
			n++
		}
	}
	return n
}

// runningBackgroundTasks counts the background shells of s's open
// conversation last reported as running. A closed conversation runs
// none, whatever its last snapshot said.
func (s *webSession) runningBackgroundTasks() int {
	if s.conv == nil || s.subagents.backgroundTasks == nil {
		return 0
	}
	n := 0
	for _, task := range s.subagents.backgroundTasks.Tasks {
		if task.Running() {
			n++
		}
	}
	return n
}

func (m *Manager) backgroundTasksLocked(s *webSession, snapshot agentapi.BackgroundTasks) {
	snapshot.Tasks = slices.Clone(snapshot.Tasks)
	for i := range snapshot.Tasks {
		task := &snapshot.Tasks[i]
		task.Command = clampText(displaytext.Sanitize(task.Command), maxToolText)
		task.Description = clampText(displaytext.Sanitize(task.Description), maxLabelText)
	}
	s.subagents.backgroundTasks = &snapshot
	m.broadcastLocked("background_tasks", s.id, func(seq uint64) any {
		return backgroundTasksEvent{Seq: seq, SessionID: s.id, BackgroundTasks: snapshot}
	})
}

// schedulesLocked replaces s's native schedule snapshot with a bounded,
// sanitized copy of snapshot, or releases it (nil), and publishes it.
func (m *Manager) schedulesLocked(s *webSession, snapshot *agentapi.ScheduleSnapshot) {
	if snapshot != nil {
		own := *snapshot
		own.Reason = clampText(displaytext.Sanitize(own.Reason), maxLabelText)
		if len(own.Entries) > agentapi.MaxSchedules {
			own.Known, own.Truncated = false, true
		}
		own.Entries = slices.Clone(own.Entries[:min(len(own.Entries), agentapi.MaxSchedules)])
		if own.Entries == nil {
			own.Entries = []agentapi.ScheduleEntry{}
		}
		for i := range own.Entries {
			entry := &own.Entries[i]
			entry.ID = clampText(displaytext.Sanitize(entry.ID), maxLabelText)
			entry.Cron = clampText(displaytext.Sanitize(entry.Cron), maxLabelText)
			entry.Timezone = clampText(displaytext.Sanitize(entry.Timezone), maxLabelText)
		}
		snapshot = &own
	}
	s.schedules = snapshot
	m.broadcastLocked("schedules", s.id, func(seq uint64) any {
		return schedulesEvent{Seq: seq, SessionID: s.id, Schedules: snapshot}
	})
}

func (m *Manager) forgetBackgroundTaskStateLocked(s *webSession) {
	m.forgetMCPStatusLocked(s)
	m.peerGoneLocked(s)
	m.forgetTurnTimingLocked(s)
	m.forgetTodosLocked(s)
	// No subagent or compaction outlives its conversation here.
	s.turn.phase = nil
	m.updatePhaseLocked(s)
	if s.schedules != nil {
		m.schedulesLocked(s, nil)
	}
	if s.execution.state != nil {
		state := *s.execution.state
		state.Known = false
		s.execution.state = &state
	}
	if s.subagents.backgroundTasks != nil && s.subagents.backgroundTasks.Known {
		snapshot := *s.subagents.backgroundTasks
		snapshot.Known = false
		m.backgroundTasksLocked(s, snapshot)
	}
}

// trimSubagents forgets the oldest finished subagents beyond the cap. The
// newest record stays, so every forgotten one is followed by a held one:
// the list head, before which the record is paged.
func (s *webSession) trimSubagents() {
	excess := len(s.subagents.all) - maxSubagents
	if excess <= 0 {
		return
	}
	head, dropped := s.subagents.head, 0
	kept := s.subagents.all[:0]
	for i, sa := range s.subagents.all {
		if excess > 0 && sa.Status.Terminal() && i < len(s.subagents.all)-1 {
			head, dropped = max(head, i+1), dropped+1
			delete(s.subagents.index, sa.ID)
			if state := s.items.previews[sa.ID]; state != nil {
				if state.timer != nil {
					state.timer.Stop()
				}
				delete(s.items.previews, sa.ID)
			}
			excess--
			continue
		}
		kept = append(kept, sa)
	}
	s.subagents.all = kept
	if dropped > 0 {
		// Every forgotten record came before head.
		s.subagents.head, s.subagents.older = head-dropped, true
	}
}

// validateAnswer checks an answer against what the provider offered, so an
// invalid answer never reaches the provider.
func validateAnswer(ix agentapi.Interaction, a agentapi.Answer) error {
	if len(a.Attachments) > 0 && (ix.Kind != agentapi.InteractionQuestion || len(ix.Questions) != 1 || ix.Questions[0].Images == nil || a.Reject || a.Cancel) {
		return newError(http.StatusBadRequest, "this request does not take images")
	}
	switch ix.Kind {
	case agentapi.InteractionPermission:
		if a.Reject || a.Cancel || len(a.Answers) > 0 || a.Plan != nil {
			return newError(http.StatusBadRequest, "a permission request takes a decision only")
		}
		for _, opt := range ix.Options {
			if opt.ID == a.Decision {
				return nil
			}
		}
		return newError(http.StatusBadRequest, "decision must be one of the offered options")
	case agentapi.InteractionQuestion:
		if a.Plan != nil || a.Decision != "" && !slices.ContainsFunc(ix.Options, func(o agentapi.Option) bool { return o.ID == a.Decision }) {
			return newError(http.StatusBadRequest, "a question takes answers, and a form's action must be one of its actions")
		}
		if (a.Cancel || a.Reject) && a.Decision != "" {
			return newError(http.StatusBadRequest, "a decline or cancel takes no action")
		}
		if a.Cancel {
			if ix.Elicitation == nil {
				return newError(http.StatusBadRequest, "only a form or a link can be cancelled")
			}
			if a.Reject || len(a.Answers) > 0 {
				return newError(http.StatusBadRequest, "a cancel takes no answers")
			}
			return nil
		}
		if a.Reject {
			if len(a.Answers) > 0 {
				return newError(http.StatusBadRequest, "a rejected question takes no answers")
			}
			return nil
		}
		if len(ix.Options) > 0 && a.Decision == "" {
			return newError(http.StatusBadRequest, "an answer to a form names one of its actions")
		}
		if len(a.Answers) != len(ix.Questions) {
			return newError(http.StatusBadRequest, "answers must have one entry per question (%d)", len(ix.Questions))
		}
		if ix.Secret != nil {
			return validateSecretAnswer(ix.Secret, a.Answers)
		}
		for i, q := range ix.Questions {
			if len(a.Attachments) > 0 && len(a.Answers[i]) == 0 {
				continue // images alone answer it
			}
			if q.Field != nil {
				// Required fields bind the form's first action; another (the agent's own Cancel) may leave them empty.
				if len(a.Answers[i]) == 0 && !primaryAction(ix, a.Decision) {
					continue
				}
				if err := validateFieldAnswer(i, q, a.Answers[i]); err != nil {
					return err
				}
				continue
			}
			if err := validateQuestionAnswer(i, q, a.Answers[i]); err != nil {
				return err
			}
		}
		return nil
	case agentapi.InteractionPlanReview:
		if a.Plan == nil || ix.Plan == nil || a.Decision != "" || len(a.Answers) > 0 || a.Reject || a.Cancel || a.Auto {
			return newError(http.StatusBadRequest, "a plan review takes an explicit plan answer only")
		}
		plan := a.Plan
		if plan.Action != "" && plan.Feedback != "" || plan.Action == "" && strings.TrimSpace(plan.Feedback) == "" || len(plan.Feedback) > agentapi.MaxPlanFeedbackBytes {
			return newError(http.StatusBadRequest, "a plan review takes one action or bounded feedback")
		}
		if plan.Action != "" && (!slices.Contains(ix.Plan.Actions, plan.Action) || ix.Plan.Truncated) {
			return newError(http.StatusBadRequest, "plan action must be offered and the reviewed snapshot complete")
		}
		return nil
	default:
		return newError(http.StatusBadRequest, "unknown interaction kind")
	}
}

func validateQuestionAnswer(i int, q agentapi.Question, values []string) error {
	if len(values) == 0 {
		return newError(http.StatusBadRequest, "question %d needs an answer", i+1)
	}
	if !q.Multiple && len(values) > 1 {
		return newError(http.StatusBadRequest, "question %d accepts one answer", i+1)
	}
	for _, v := range values {
		if strings.TrimSpace(v) == "" {
			return newError(http.StatusBadRequest, "question %d has an empty answer", i+1)
		}
		if len(v) > maxAnswerBytes {
			return newError(http.StatusBadRequest, "question %d answer is too long", i+1)
		}
		if !q.Custom && !slices.Contains(q.Choices, v) {
			return newError(http.StatusBadRequest, "question %d only accepts the listed choices", i+1)
		}
	}
	return nil
}

// primaryAction reports whether decision is the form's first action, the one its required fields are for.
func primaryAction(ix agentapi.Interaction, decision string) bool {
	return len(ix.Options) == 0 || decision == ix.Options[0].ID
}

// validateFieldAnswer checks a form field's answer against the field's type
// and bounds; an optional field may be left empty.
func validateFieldAnswer(i int, q agentapi.Question, values []string) error {
	for _, v := range values {
		if len(v) > maxAnswerBytes {
			return newError(http.StatusBadRequest, "question %d answer is too long", i+1)
		}
	}
	if _, _, err := q.FieldValue(values); err != nil {
		return newError(http.StatusBadRequest, "question %d %v", i+1, err)
	}
	return nil
}

func resolution(ix agentapi.Interaction, a agentapi.Answer) (agentapi.InteractionState, string) {
	if ix.Kind == agentapi.InteractionPlanReview && a.Plan != nil {
		if a.Plan.Action != "" {
			return agentapi.InteractionAnswered, string(a.Plan.Action)
		}
		return agentapi.InteractionAnswered, "feedback sent"
	}
	if ix.Kind == agentapi.InteractionPermission {
		for _, opt := range ix.Options {
			if opt.ID == a.Decision {
				if opt.Reject {
					return agentapi.InteractionRejected, opt.Label
				}
				return agentapi.InteractionAnswered, opt.Label
			}
		}
	}
	if a.Cancel {
		return agentapi.InteractionRejected, "cancelled"
	}
	if a.Reject {
		return agentapi.InteractionRejected, "declined"
	}
	if ix.Elicitation != nil && ix.Elicitation.Mode == agentapi.ElicitationURL {
		return agentapi.InteractionAnswered, "accepted"
	}
	for _, opt := range ix.Options {
		if opt.ID == a.Decision {
			return agentapi.InteractionAnswered, opt.Label
		}
	}
	return agentapi.InteractionAnswered, "answered"
}
