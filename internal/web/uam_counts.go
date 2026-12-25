package web

import (
	"cmp"
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// uamCountsFile keeps counts of uam's own actions beside the store, for
// Settings → Session stats. Names only: never a Thread, path or text.
const uamCountsFile = "uam-counts.json"

// countsDelay is how long a count waits in memory before it is written; a
// crash loses at most that much, which the stats can afford.
var countsDelay = 10 * time.Second

type uamCounts struct {
	// writeMu orders the writes, so an older snapshot never lands last.
	writeMu sync.Mutex
	mu      sync.Mutex
	path    string
	n       map[string]int
	// timer is the pending write; closed, set at shutdown, arms no more.
	timer  *time.Timer
	closed bool
}

// count adds one to name. It takes no Manager lock, so any caller may.
func (m *Manager) count(name string) { m.countN(name, 1) }

func (m *Manager) countN(name string, n int) {
	if n <= 0 {
		return
	}
	c := &m.counts
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.n == nil {
		c.n = map[string]int{}
	}
	c.n[name] += n
	if c.timer == nil && !c.closed && c.path != "" {
		c.timer = time.AfterFunc(countsDelay, c.save)
	}
}

// counted is the count of name.
func (m *Manager) counted(name string) int {
	c := &m.counts
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.n[name]
}

// load reads the counts file beside st, before anything counts: what counts
// can hold the Manager's lock. A missing or unreadable file starts from zero.
// Without a store the counts stay in memory.
func (c *uamCounts) load(st *store.Store) {
	c.n = map[string]int{}
	if st == nil {
		return
	}
	c.path = filepath.Join(filepath.Dir(st.Path()), uamCountsFile)
	data, err := os.ReadFile(c.path)
	if err == nil && json.Unmarshal(data, &c.n) != nil {
		c.n = map[string]int{}
	}
	// The counts of the removed diagram editor, of the removed refusals after a
	// denied permission or web fetch, and of the steps in a browser that
	// playwright-cli does now.
	maps.DeleteFunc(c.n, func(name string, _ int) bool {
		browser, isBrowser := strings.CutPrefix(strings.TrimPrefix(name, "server_"), "browser_")
		return strings.HasPrefix(name, "drawing.") || strings.HasPrefix(name, "fuse_") || isBrowser && browser != "calls"
	})
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Warn("read the uam counts failed", "error", err)
	}
}

// save writes the counts when any were taken since the file was read.
func (c *uamCounts) save() {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	c.mu.Lock()
	c.timer = nil
	data, err := json.Marshal(c.n)
	path := c.path
	c.mu.Unlock()
	if path == "" || err != nil {
		return
	}
	// A folder gone with its store leaves nothing to keep.
	if err := atomicfile.Write(path, ".uam-counts-*", data); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Warn("write the uam counts failed", "error", err)
	}
}

// close writes the counts now and arms no later write; Shutdown calls it.
func (c *uamCounts) close() {
	c.mu.Lock()
	c.closed = true
	if c.timer != nil {
		c.timer.Stop()
	}
	c.mu.Unlock()
	c.save()
}

// actionsGroup starts the counts of the owner's actions in the web UI, which are
// a group of their own.
const actionsGroup = "actions."

// automaticRoutes are the requests that change something and that a page sends on
// its own: they say nothing about what the owner uses.
var automaticRoutes = map[string]bool{
	"POST /api/events/watch":                 true,
	"POST /api/push/subscribe":               true,
	"POST /api/read":                         true,
	"POST /api/sessions/{id}/files/resolve":  true,
	"POST /api/sessions/{id}/gitlab/refresh": true,
	"POST /api/sessions/{id}/suggestions":    true,
	"POST /api/viewing":                      true,
}

// openedViews are the requests that only read, and that a page sends only when
// the owner opens that view.
var openedViews = map[string]bool{
	"GET /api/projects/{id}/previous":                   true,
	"GET /api/search":                                   true,
	"GET /api/sessions/{id}/changes/file":               true,
	"GET /api/sessions/{id}/context/heaviest":           true,
	"GET /api/sessions/{id}/export":                     true,
	"GET /api/sessions/{id}/files/tree":                 true,
	"GET /api/sessions/{id}/gitlab/jobs/{job_id}/trace": true,
	"GET /api/sessions/{id}/turns/{timing_id}/changes":  true,
	"GET /api/sessions/{id}/turns/{timing_id}/todos":    true,
	"GET /api/usage/tokens":                             true,
}

// countAction counts what the owner did in the web UI by the route of the
// request, so each action has a count without its own code. A route has names
// only: never an ID, a path or text.
func (m *Manager) countAction(route string) {
	if name := actionName(route); name != "" {
		m.count(actionsGroup + name)
	}
}

// actionName is the name that route counts under: "POST /api/sessions/{id}/pin"
// is sessions_pin. It is "" for a route that is no action of the owner.
func actionName(route string) string {
	method, path, _ := strings.Cut(route, " ")
	var name []string
	switch {
	case automaticRoutes[route]:
		return ""
	case openedViews[route]:
		name = append(name, "open")
	case method != "POST" && method != "PUT" && method != "PATCH" && method != "DELETE":
		return ""
	}
	for part := range strings.SplitSeq(strings.TrimPrefix(path, "/api/"), "/") {
		if !strings.HasPrefix(part, "{") {
			name = append(name, strings.ReplaceAll(part, "-", "_"))
		}
	}
	if method != "GET" && method != "POST" {
		name = append(name, strings.ToLower(method))
	}
	return strings.Join(name, "_")
}

// countTurn counts what the provider reported of an ended turn.
func (m *Manager) countTurn(t agentapi.Turn) {
	if t.StallGaveUp {
		m.count("stall_gave_up")
	}
	// The reason is the provider's text; the stats file is key=value lines.
	safe := strings.NewReplacer("=", "_", "\n", "_")
	for reason, n := range t.CacheBreaks {
		m.countN("cache_breaks_"+safe.Replace(reason), n)
	}
	m.countN("cache_break_frontier_tokens", t.CacheBreakTokens)
	// Reconnects in the turns that stalled tell a drop the provider saw
	// and repaired from one it never noticed.
	m.countN("transport_reconnects", t.Reconnects)
	if t.Stalled {
		m.countN("stall_turn_reconnects", t.Reconnects)
	}
	// A reconnect is rarely reported: the provider answers a dropped
	// connection by retrying the model call, which is counted here.
	for reason, n := range t.ModelRetries {
		m.countN("model_retries_"+safe.Replace(reason), n)
		if t.Stalled {
			m.countN("stall_turn_model_retries", n)
		}
	}
}

// autoFallbackTitle is the title of the Copilot adapter's question before a
// rate-limited request switches to Auto.
const autoFallbackTitle = "Fusion fallback"

// countAsked counts a new interaction: the Auto fallback question, and an
// assisted review's outcome.
func (m *Manager) countAsked(ix agentapi.Interaction) {
	switch {
	case ix.Title == autoFallbackTitle && ix.Kind == agentapi.InteractionQuestion:
		m.count("auto_switch_asked")
	case ix.Assisted.Recommendation == "approve":
		m.count("assisted_approved")
	case ix.Assisted.Recommendation != "":
		m.count("assisted_escalated")
	}
}

// countAnswer counts an owner's answer: a permission request's by decision,
// the Auto fallback question's yes or no.
func (m *Manager) countAnswer(ix agentapi.Interaction, a agentapi.Answer) {
	switch {
	case a.Auto:
	case ix.Kind == agentapi.InteractionPermission:
		m.count("permission_answer_" + cmp.Or(a.Decision, "other"))
	case ix.Title == autoFallbackTitle && ix.Kind == agentapi.InteractionQuestion:
		if len(a.Answers) > 0 && slices.Equal(a.Answers[0], []string{"Yes"}) {
			m.count("auto_switch_yes")
		} else {
			m.count("auto_switch_no")
		}
	}
}

// uamStats are uam's counts, its Utility log's calls by purpose and outcome
// over the days it keeps, and its routines' kept runs by outcome.
func (m *Manager) uamStats() []SessionStat {
	c := &m.counts
	c.mu.Lock()
	counts := maps.Clone(c.n)
	c.mu.Unlock()
	l := &m.utility
	days := map[string]bool{}
	l.mu.Lock()
	for _, call := range l.calls {
		days[dayOf(call.At)] = true
		counts["utility_"+call.Purpose+"_"+call.Outcome]++
		if call.Answer == "[abstain]" {
			counts["utility_"+call.Purpose+"_abstained"]++
		}
		if call.Valid != nil && !*call.Valid {
			counts["utility_"+call.Purpose+"_invalid"]++
		}
	}
	l.mu.Unlock()
	counts["utility_days_kept"] = len(days)
	m.health.stats(m.now(), counts)
	routines := m.features.routines.List("")
	counts["routines"] = len(routines)
	for _, r := range routines {
		for _, run := range r.Runs {
			counts["routine_runs_"+run.Outcome]++
		}
	}
	out := make([]SessionStat, 0, len(counts))
	for _, k := range slices.Sorted(maps.Keys(counts)) {
		key := k
		if !strings.HasPrefix(k, actionsGroup) {
			key = "uam." + k
		}
		out = append(out, SessionStat{key, strconv.Itoa(counts[k])})
	}
	return out
}

// configStats is a snapshot of uam's configuration: counts and switches only.
func (m *Manager) configStats() []SessionStat {
	modes := map[store.Mode]int{}
	total, worktrees, active, pinned, styled, agents := 0, 0, 0, 0, 0, 0
	m.mu.Lock()
	for _, s := range m.sessions {
		if s.removed {
			continue
		}
		total++
		modes[s.mode]++
		worktrees += b2i(s.folder.place != nil && s.folder.place.Worktree != "")
		active += b2i(s.stage == StageActive)
		pinned += b2i(s.pinned)
		styled += b2i(s.style != "" && s.style != providerOutputStyle)
		agents += b2i(s.agent != "")
	}
	projects := len(m.projects)
	st := m.settings
	daily, unlimited := m.utilityLimitLocked()
	providers := m.cliProvidersLocked()
	m.mu.Unlock()
	limit := strconv.Itoa(daily)
	if unlimited {
		limit = "unlimited"
	}
	onOff := func(on bool) string { return map[bool]string{true: "on", false: "off"}[on] }
	out := []SessionStat{
		{"config.threads", strconv.Itoa(total)},
		{"config.threads_safe", strconv.Itoa(modes[store.ModeSafe])},
		{"config.threads_assisted", strconv.Itoa(modes[store.ModeAssisted])},
		{"config.threads_yolo", strconv.Itoa(modes[store.ModeYolo])},
		{"config.threads_in_worktrees", strconv.Itoa(worktrees)},
		{"config.threads_active", strconv.Itoa(active)},
		{"config.threads_pinned", strconv.Itoa(pinned)},
		{"config.threads_with_output_style", strconv.Itoa(styled)},
		{"config.threads_with_custom_agent", strconv.Itoa(agents)},
		{"config.projects", strconv.Itoa(projects)},
		{"config.custom_models", strconv.Itoa(len(st.CustomModels))},
		{"config.utility_daily_limit", limit},
		{"config.compaction_threshold", strconv.Itoa(st.compactionThreshold())},
		{"config.suggest_replies", onOff(st.SuggestReplies == nil || *st.SuggestReplies)},
		{"config.suggest_settle", onOff(st.suggestSettle())},
		{"config.failure_retry", onOff(st.retriesFailures())},
		{"config.resume_turns", cmp.Or(st.ResumeTurns, resumeAllowAll)},
		{"config.allow_all_launch", onOff(st.AllowAllLaunch)},
	}
	// Every switch, so a new one is never forgotten here.
	switches := st.All()
	for _, key := range slices.Sorted(maps.Keys(switches)) {
		name := key
		if key == "secret_input" {
			name = "hidden_input" // the tests prove with that word that no private text is in the file
		}
		out = append(out, SessionStat{"config." + name, onOff(switches[key])})
	}
	m.cli.mu.Lock()
	for _, name := range providers {
		v := "unknown"
		if cli := m.cli.by[name]; cli != nil {
			v = cmp.Or(cli.Running, cli.Installed, v)
		}
		out = append(out, SessionStat{"config.cli_" + name + "_version", v})
	}
	m.cli.mu.Unlock()
	return out
}
