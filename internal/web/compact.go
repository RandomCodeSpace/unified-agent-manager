package web

import (
	"cmp"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/toolargs"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const compactRepresentation = "compact-v1"

// Compact projections are web-only. Retained/provider records stay authoritative.
type compactBody struct {
	HasReasoning bool `json:"has_reasoning"`
	HasText      bool `json:"has_text"`
}
type compactItem struct {
	agentapi.Item
	Compact *compactBody `json:"compact,omitempty"`
	Tool    *compactTool `json:"tool,omitempty"`
	// Clipped marks an item whose texts were shortened here; its body is
	// whole.
	Clipped bool `json:"clipped,omitempty"`
}
type compactTool struct {
	agentapi.ToolCall
	DisplayArg string             `json:"display_arg,omitempty"`
	Path       string             `json:"path,omitempty"`
	FilePaths  []string           `json:"file_paths,omitempty"`
	HasInput   bool               `json:"has_input"`
	HasOutput  bool               `json:"has_output"`
	Tests      *compactTestCounts `json:"tests,omitempty"`
	// TestTool names what a command runs its tests with: "go test".
	TestTool string `json:"test_tool,omitempty"`
	// ShellID is the shell a command started or a follow-up (read_bash,
	// stop_bash, ...) names, so a cut follow-up can name its command.
	ShellID string `json:"shell_id,omitempty"`
	// BudgetStopped marks a call the Thread's budget denied: it never ran.
	BudgetStopped bool `json:"budget_stopped,omitempty"`
}
type compactTestCounts struct {
	Passed int `json:"passed"`
	Failed int `json:"failed"`
}
type compactSubagent struct {
	agentapi.Subagent
	// Label is a short name for it from its description; Name stays the agent's.
	Label string `json:"label,omitempty"`
	// Mode is the Thread's permission while it last worked; "" when that was
	// not recorded.
	Mode          store.Mode `json:"mode,omitempty"`
	Preview       string     `json:"preview"`
	ResultSummary string     `json:"result_summary"`
}
type compactSessionDetail struct {
	SessionDetail
	Representation string            `json:"representation"`
	Epoch          string            `json:"epoch"`
	DetailStream   bool              `json:"detail_stream"`
	Items          []compactItem     `json:"items"`
	Subagents      []compactSubagent `json:"subagents"`
	// SubagentsBefore is the cursor of the subagents recorded before those
	// listed and not listed, empty when there are none or they cannot be
	// read.
	SubagentsBefore string `json:"subagents_before,omitempty"`
	// Outline is every user message and subagent call of the transcript
	// held, in order, so the client can tell which reply spawned which
	// subagent before those history pages are loaded.
	Outline []outlineItem `json:"outline,omitempty"`
}

// outlineItem is an outline entry: a user message, its first line clipped,
// or a subagent's tool call, by name only.
type outlineItem struct {
	ID       string            `json:"id"`
	Kind     agentapi.ItemKind `json:"kind"`
	Time     time.Time         `json:"time"`
	Text     string            `json:"text,omitempty"`
	Delivery string            `json:"delivery,omitempty"`
	Tool     *outlineTool      `json:"tool,omitempty"`
}
type outlineTool struct {
	Name string `json:"name"`
}

// Bounds of the outline: the newest entries, and a message's first line.
const (
	maxOutlineItems = 2000
	maxOutlineText  = 160
)

// subagentTool is the name of the tool call that spawns a subagent.
const subagentTool = "task"

// compactOutline is the outline of items, the newest maxOutlineItems.
func (s *webSession) compactOutline(items []agentapi.Item) []outlineItem {
	spawned := make(map[string]bool, len(s.subagents.all))
	for _, sa := range s.subagents.all {
		spawned[sa.ParentToolCallID] = true
	}
	var out []outlineItem
	for _, it := range items {
		switch {
		case it.Kind == agentapi.ItemUser:
			first, _, _ := strings.Cut(strings.TrimSpace(it.Text), "\n")
			out = append(out, outlineItem{ID: it.ID, Kind: it.Kind, Time: it.Time, Text: clipRunes(strings.TrimSpace(first), maxOutlineText), Delivery: it.Delivery})
		// A task call that failed before a subagent started (its arguments
		// refused) spawned nothing and is no subagent of the outline.
		case it.Kind == agentapi.ItemTool && it.Tool != nil && (spawned[it.ID] || it.Tool.Name == subagentTool && it.Tool.Status != agentapi.ToolFailed):
			out = append(out, outlineItem{ID: it.ID, Kind: it.Kind, Time: it.Time, Tool: &outlineTool{Name: it.Tool.Name}})
		}
	}
	if len(out) > maxOutlineItems {
		out = out[len(out)-maxOutlineItems:]
	}
	return out
}

type compactHistoryPage struct {
	Seq            uint64        `json:"seq"`
	Epoch          string        `json:"epoch"`
	Representation string        `json:"representation"`
	Items          []compactItem `json:"items"`
	Before         string        `json:"before"`
	After          string        `json:"after"`
	// Archive marks items read from the provider's record, not retained.
	Archive bool `json:"archive,omitempty"`
}
type compactSubagentDetail struct {
	Seq            uint64          `json:"seq"`
	Epoch          string          `json:"epoch"`
	Representation string          `json:"representation"`
	Subagent       compactSubagent `json:"subagent"`
	Items          []compactItem   `json:"items"`
	Before         string          `json:"before"`
	Archive        bool            `json:"archive,omitempty"`
}

// Keep line boundaries for the browser's existing Markdown first-line formatter.
func boundedResultSummary(s string) string {
	const limit = 512
	if len(s) <= limit {
		return s
	}
	end := limit
	for !utf8.RuneStart(s[end]) {
		end--
	}
	return s[:end]
}

// heldMessageText bounds the text of a shortened message sent to the web. It
// shows at most 64 Ki UTF-16 units of one (Details.tsx HELD_PREVIEW), at
// most 3 bytes each, and reads the whole text from the item route on request.
const heldMessageText = 192 << 10

func projectItem(it agentapi.Item) compactItem {
	out := compactItem{Item: cloneBody(it), Clipped: it.Clipped}
	if it.Clipped && len(out.Text) > heldMessageText {
		out.Text = clampText(out.Text, heldMessageText)
	}
	if it.Kind == agentapi.ItemTool {
		out.Compact = &compactBody{HasText: it.Text != ""}
		out.Text = ""
	}
	if it.Kind == agentapi.ItemReasoning {
		out.Compact = &compactBody{HasReasoning: it.Text != ""}
		out.Text = ""
	}
	if it.Tool != nil {
		tool := *it.Tool
		arg, path := compactArgument(&tool)
		out.Compact = &compactBody{HasText: it.Text != ""}
		out.Text = ""
		paths := localToolFilePaths(&tool)
		if tool.Name == "uam_show_file" {
			paths = nil
			if tool.Declaration != nil {
				paths = []string{tool.Declaration.Path}
			}
		}
		projected := compactTool{ToolCall: tool, HasInput: tool.Input != "", HasOutput: tool.Output != "", DisplayArg: arg, Path: path, FilePaths: paths, ShellID: shellID(&tool), BudgetStopped: budgetStopped(&tool)}
		if commandTools[strings.ToLower(tool.Name)] {
			var checks []checkRun
			checks, projected.TestTool = readCommand(toolCommand(&tool))
			if (tool.Status == agentapi.ToolCompleted || tool.Status == agentapi.ToolFailed) && !it.Clipped && !strings.Contains(tool.Output, feature.Truncated) && len(checks) > 0 {
				if counts := feature.CountTests(tool.Output); counts != nil {
					projected.Tests = &compactTestCounts{Passed: counts.Passed, Failed: counts.Failed}
				}
			}
		}
		// Question text and its recorded answer are semantic UI, including after reload:
		// a form's answered row names the values the owner submitted. uam_form is
		// gone, but Threads from before keep their form rows.
		if tool.Name != "ask_user" && tool.Name != "uam_form" {
			tool.Input, tool.Output = "", ""
		}
		projected.ToolCall = tool
		out.Tool = &projected
	}
	return out
}

// sameCompactRow reports whether a and b project to the same row. The
// projected tool shadows the embedded one, which is never sent.
func sameCompactRow(a, b agentapi.Item) bool {
	ra, rb := projectItem(a), projectItem(b)
	ra.Item.Tool, rb.Item.Tool = nil, nil
	return reflect.DeepEqual(ra, rb)
}
func compactPage(items []agentapi.Item, end int) compactHistoryPage {
	return compactPageWithin(items, end, historyPageItems, historyPageBytes)
}

// compactPageWithin is the page of at most maxItems items and maxBytes
// bytes that ends before end; one oversized item still makes a page.
func compactPageWithin(items []agentapi.Item, end, maxItems, maxBytes int) compactHistoryPage {
	start, size := end, 0
	projected := make([]compactItem, 0, maxItems)
	for start > 0 && end-start < maxItems {
		it := projectItem(items[start-1])
		raw, _ := json.Marshal(it)
		if start < end && size+len(raw)+1 > maxBytes {
			break
		}
		size += len(raw) + 1
		start--
		projected = append(projected, it)
	}
	slices.Reverse(projected)
	page := compactHistoryPage{Representation: compactRepresentation, Items: projected}
	if start > 0 {
		page.Before = base64.RawURLEncoding.EncodeToString([]byte(items[start].ID))
	}

	if start < end && end < len(items) {
		page.After = base64.RawURLEncoding.EncodeToString([]byte(items[end-1].ID))
	}
	return page
}

func compactForwardPage(items []agentapi.Item, start int) compactHistoryPage {
	end, size := start, 0
	projected := make([]compactItem, 0, historyPageItems)
	for end < len(items) && end-start < historyPageItems {
		it := projectItem(items[end])
		raw, _ := json.Marshal(it)
		if end > start && size+len(raw)+1 > historyPageBytes {
			break
		}
		size += len(raw) + 1
		end++
		projected = append(projected, it)
	}
	page := compactHistoryPage{Representation: compactRepresentation, Items: projected}
	if start < end && start > 0 {
		page.Before = base64.RawURLEncoding.EncodeToString([]byte(items[start].ID))
	}
	if start < end && end < len(items) {
		page.After = base64.RawURLEncoding.EncodeToString([]byte(items[end-1].ID))
	}
	return page
}

func (s *webSession) compactSubagent(sa agentapi.Subagent) compactSubagent {
	return s.projectSubagent(sa, nil)
}

func (s *webSession) projectSubagent(sa agentapi.Subagent, grouped map[string][]*agentapi.Item) compactSubagent {
	// Visit the child's items newest first, with or without a list index.
	items := func(yield func(*agentapi.Item) bool) {
		if grouped != nil {
			for _, it := range grouped[sa.ID] {
				if !yield(it) {
					break
				}
			}
			return
		}
		for i := len(s.items.all) - 1; i >= 0; i-- {
			if it := &s.items.all[i]; it.AgentID == sa.ID && !yield(it) {
				return
			}
		}
	}
	report := sa.Result
	if i, ok := s.items.index[itemKey("", sa.ParentToolCallID)]; ok && s.items.all[i].Tool != nil {
		report = cmp.Or(s.items.all[i].Tool.Output, report)
	}
	// A background launch's call only acknowledges the launch: the result is
	// the subagent's own last message, once it has stopped.
	if sa.Background {
		report = ""
		if sa.Status != agentapi.SubagentRunning {
			last := s.subagents.tails[sa.ID].lastAssistant.ID
			for it := range items {
				if it.Kind == agentapi.ItemAssistant {
					last = it.ID
					break
				}
			}
			report = s.subagentResult(last, sa.ID)
		}
	}
	result := cmp.Or(sa.Error, report)
	preview := sa.Error
	if preview == "" && sa.Status != agentapi.SubagentRunning {
		preview = report
	}
	if preview == "" {
		for it := range items {
			if preview = itemPreview(*it); preview != "" {
				break
			}
		}
	}
	if preview == "" {
		preview = s.subagents.tails[sa.ID].preview
	}
	return compactSubagent{Subagent: sa, Label: cmp.Or(s.subagents.labels[sa.ID], subagentLabel(sa.Description)), Mode: s.subagents.modes[sa.ID], Preview: boundedPreview(preview, 512), ResultSummary: boundedResultSummary(result)}
}

// subagentResult is the result text of one item: a subagent's own assistant
// message (agentID set), or the parent's completed task call output.
func (s *webSession) subagentResult(itemID, agentID string) string {
	index, ok := s.items.index[itemKey(agentID, itemID)]
	if !ok {
		if last := s.subagents.tails[agentID].lastAssistant; agentID != "" && last.ID == itemID {
			return last.Text
		}
		return ""
	}
	it := s.items.all[index]
	if agentID != "" && it.Kind == agentapi.ItemAssistant {
		return it.Text
	}
	if agentID == "" && it.Tool != nil && it.Tool.Status == agentapi.ToolCompleted {
		return it.Tool.Output
	}
	return ""
}

// itemPreview is what a subagent's list entry shows for its latest item, or
// "" when that item shows nothing.
func itemPreview(it agentapi.Item) string {
	switch it.Kind {
	case agentapi.ItemNotice:
		if e := it.SubagentEnd; e != nil {
			return e.Name + " ended"
		}
		// A completion receipt's summary is folded under its line; the
		// preview names its first line.
		if c := it.Completion; c != nil {
			for line := range strings.Lines(c.Summary) {
				if line = strings.TrimSpace(line); line != "" {
					return it.Text + " · " + line
				}
			}
		}
		return it.Text
	case agentapi.ItemAssistant:
		return it.Text
	case agentapi.ItemReasoning:
		return "Thinking…"
	case agentapi.ItemTool:
		if it.Tool != nil {
			arg, _ := compactArgument(it.Tool)
			preview := "Running: " + it.Tool.Name
			if arg != "" {
				preview += " " + arg
			}
			return preview
		}
	}
	return ""
}

// bySubagent groups the retained items of the subagents by their agent ID, the
// newest first; the main agent's are not in it. A list groups them once
// instead of scanning the entire transcript for each row. Single live updates
// can still stop at the first match.
func (items *threadItems) bySubagent() map[string][]*agentapi.Item {
	grouped := make(map[string][]*agentapi.Item)
	for i := len(items.all) - 1; i >= 0; i-- {
		if it := &items.all[i]; it.AgentID != "" {
			grouped[it.AgentID] = append(grouped[it.AgentID], it)
		}
	}
	return grouped
}

func (s *webSession) compactSubagents() []compactSubagent {
	out := make([]compactSubagent, 0, len(s.subagents.all))
	if len(s.subagents.all) == 0 {
		return out
	}
	grouped := s.items.bySubagent()
	for _, sa := range s.subagents.all {
		out = append(out, s.projectSubagent(*sa, grouped))
	}
	return out
}
func (m *Manager) compactDetailLocked(s *webSession, d SessionDetail) compactSessionDetail {
	v := m.viewLocked(s, "", nil)
	page := v.first()
	d.HistoryBefore, d.HistoryTruncated = &page.Before, v.truncated(s)
	return compactSessionDetail{SessionDetail: d, Representation: compactRepresentation, Epoch: m.epoch, DetailStream: true, Items: page.Items, Subagents: s.compactSubagents(), SubagentsBefore: m.subagentsBeforeLocked(s), Outline: s.compactOutline(v.items)}
}
func (m *Manager) CompactDetail(id string) (compactSessionDetail, error) {
	s, err := m.lookup(id)
	if err != nil {
		return compactSessionDetail{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.removed {
		return compactSessionDetail{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	m.viewHistoryLocked(s)
	return m.compactDetailLocked(s, m.detailControlsLocked(s)), nil
}

// CompactSubagent returns a subagent with its newest page, read from the
// record when its transcript is not retained, and its record when it is not
// held.
func (m *Manager) CompactSubagent(id, agent string) (compactSubagentDetail, error) {
	var fresh, record *archiveWindow
	for {
		m.mu.Lock()
		s := m.sessions[id]
		if s == nil {
			m.mu.Unlock()
			return compactSubagentDetail{}, newError(404, msgSessionNotFound)
		}
		sa, read, ok := m.subagentLocked(s, agent, record)
		if !ok {
			m.mu.Unlock()
			if read == nil || record != nil {
				return compactSubagentDetail{}, newError(404, msgSubagentNotFound)
			}
			var err error
			if record, err = m.readSubagents(read); err != nil {
				return compactSubagentDetail{}, err
			}
			continue
		}
		s.history.usedAt = m.now()
		v := m.viewLocked(s, agent, fresh)
		if v.missing && fresh == nil {
			read := m.windowReadLocked(s, agent, "", archiveWindowItems, 0)
			m.mu.Unlock()
			var err error
			if fresh, err = m.readArchive(read); err != nil {
				return compactSubagentDetail{}, err
			}
			continue
		}
		page := v.page(len(v.items))
		d := compactSubagentDetail{Seq: m.seq, Epoch: m.epoch, Representation: compactRepresentation, Subagent: s.compactSubagent(sa), Items: page.Items, Before: page.Before, Archive: v.archived}
		m.mu.Unlock()
		return d, nil
	}
}

// CompactHistoryPage returns the page before (or after) the item a cursor
// names. Past the retained items it reads the provider's record without
// Manager.mu; a page never needs more than two reads.
func (m *Manager) CompactHistoryPage(id, agent, before, after string) (compactHistoryPage, error) {
	if (before == "") == (after == "") {
		return compactHistoryPage{}, newError(400, "provide exactly one history cursor")
	}
	cursor := cmp.Or(before, after)
	boundary, err := decodeHistoryCursor(cursor)
	if err != nil {
		return compactHistoryPage{}, err
	}
	var fresh *archiveWindow
	for reads := 0; ; reads++ {
		m.mu.Lock()
		s := m.sessions[id]
		if s == nil {
			m.mu.Unlock()
			return compactHistoryPage{}, newError(404, msgSessionNotFound)
		}
		// A subagent only the record lists is paged from it, which checks
		// the boundary.
		if agent != "" && s.subagents.index[agent] == nil && m.pagerLocked(s) == nil {
			m.mu.Unlock()
			return compactHistoryPage{}, newError(404, msgSubagentNotFound)
		}
		s.history.usedAt = m.now()
		page, read, err := m.historyPageLocked(s, agent, boundary, after != "", fresh)
		if read == nil || err != nil {
			page.Seq, page.Epoch, page.Representation = m.seq, m.epoch, compactRepresentation
			m.mu.Unlock()
			if err != nil {
				return compactHistoryPage{}, err
			}
			if len(page.Items) == 0 && after != "" {
				page.Before = cursor
			} else if len(page.Items) == 0 {
				page.After = cursor
			}
			if page.Items == nil {
				page.Items = []compactItem{}
			}
			return page, nil
		}
		m.mu.Unlock()
		if reads == 2 {
			return compactHistoryPage{}, newError(http.StatusServiceUnavailable, "the recorded transcript changed while it was read; try again")
		}
		if fresh, err = m.readArchive(read); err != nil {
			return compactHistoryPage{}, err
		}
	}
}

// compactArgument is the argument tool is shown by and the path it names (toolargs.Compact).
// shellIDText finds the shell a command tool's result names, e.g.
// "<command started in background with shellId: 3>".
var shellIDText = regexp.MustCompile(shellIDLead + `([^\s>]{1,64})`)

const shellIDLead = "shellId: "

// shellID is the shellId a tool's input names, else the one a command tool's
// output reports; "" when neither does.
func shellID(tool *agentapi.ToolCall) string {
	if id := inputShellID(tool); id != "" {
		return id
	}
	if commandTools[strings.ToLower(tool.Name)] {
		if m := shellIDText.FindStringSubmatch(tool.Output); m != nil {
			return m[1]
		}
	}
	return ""
}

// inputShellID is the shellId a tool's input names; "" when it names none.
func inputShellID(tool *agentapi.ToolCall) string {
	if strings.Contains(tool.Input, `"shellId"`) {
		var in struct {
			ShellID string `json:"shellId"`
		}
		if json.Unmarshal([]byte(tool.Input), &in) == nil && in.ShellID != "" && len(in.ShellID) <= 64 {
			return in.ShellID
		}
	}
	return ""
}

func compactArgument(tool *agentapi.ToolCall) (arg, path string) {
	return toolargs.Compact(tool.Name, tool.Input)
}

func boundedPreview(s string, limit int) string { return toolargs.BoundedPreview(s, limit) }
