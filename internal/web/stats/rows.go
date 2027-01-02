package stats

import (
	"cmp"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Rows kept from the per-tool failure and per-model tallies; the rest are
// left out of the summary. Tool calls list every tool.
const (
	topFailures = 5
	topModels   = 5
)

// largePrompt is the owner prompt size, in bytes, the work.prompts_over_8kb
// count starts above: the Copilot adapter's tool output cap.
const largePrompt = 8 << 10

// rows collects the lines of a summary in their order.
type rows []Stat

func (r *rows) addText(key, value string) { *r = append(*r, Stat{key, value}) }

func (r *rows) add(key string, n int) { r.addText(key, strconv.Itoa(n)) }

func (r *rows) addF(key string, v float64, prec int) {
	r.addText(key, strconv.FormatFloat(v, 'f', prec, 64))
}

// stats is the summary of t, as of now.
func (t *tally) stats(now time.Time) []Stat {
	var out rows
	t.sessionRows(&out, now)
	t.frictionRows(&out)
	t.approvalRows(&out)
	t.turnRows(&out)
	t.modelRows(&out)
	t.mainRows(&out)
	t.activityRows(&out)
	t.prefixRows(&out)
	t.stepRows(&out)
	t.networkRows(&out)
	return out
}

// sessionRows adds what was read, the sessions and their work.
func (t *tally) sessionRows(out *rows, now time.Time) {
	day := func(ts string) string { return ts[:min(len(ts), 10)] }
	out.addText("scan.at", now.UTC().Format(time.RFC3339))
	out.add("scan.skipped", t.Skipped)
	out.add("sessions.total", t.Sessions)
	out.add("sessions.with_prompts", t.WithPrompts)
	out.addText("sessions.first", day(t.First))
	out.addText("sessions.last", day(t.Last))

	out.add("sessions.resumes", t.Events["session.resume"])
	out.add("work.prompts", t.Events["user.message"])
	over := 0
	for _, n := range t.PromptBytes {
		over += b2i(n > largePrompt)
	}
	out.add("work.prompts_over_8kb", over)
	out.addF("work.prompt_bytes_p90", quantile(t.PromptBytes, 0.9), 0)
	out.add("work.turns", t.Events["assistant.turn_start"])
	out.add("work.tool_calls", t.Events["tool.execution_start"])
	out.add("work.subagents", t.Events["subagent.started"])
	out.add("work.skills", t.Events["skill.invoked"])
	out.add("work.compactions", t.Events["session.compaction_complete"])
	out.add("work.model_changes", t.Events["session.model_change"])
	out.add("work.mode_changes", t.Events["session.mode_changed"])
}

// frictionRows adds what went wrong, was refused or stopped, and the tools.
func (t *tally) frictionRows(out *rows) {
	out.add("friction.turns_unfinished", max(0, t.Events["assistant.turn_start"]-t.Events["assistant.turn_end"]))
	out.add("friction.tool_failures", sum(t.Failures))
	out.add("friction.tool_failure_pct", pct(sum(t.Failures), t.Events["tool.execution_start"]))
	out.add("friction.permission_prompts", t.Events["permission.requested"])
	out.add("friction.session_errors", sum(t.Errors))
	// The same errors by kind: a fixed list, so no journal text names a row.
	kinds := map[agentapi.ErrorKind]int{}
	for category, n := range t.Errors {
		kinds[agentapi.ErrorKindOf(category)] += n
	}
	for _, kind := range agentapi.ErrorKinds {
		out.add("friction.session_errors_"+string(kind), kinds[kind])
	}
	for _, kv := range ranked(t.Aborts, 0) {
		out.add("aborts."+kv.k, kv.n)
	}
	for _, kv := range ranked(t.Errors, 0) {
		out.add("errors."+kv.k, kv.n)
	}
	for _, kv := range ranked(t.Permissions, 0) {
		out.add("permissions."+kv.k, kv.n)
	}
	tools := maps.Clone(t.Tools)
	for name := range t.UamListed {
		if _, called := tools[name]; !called {
			tools[name] = 0
		}
	}
	for _, kv := range ranked(tools, 0) {
		out.add("tools."+kv.k, kv.n)
	}
	for _, kv := range ranked(t.Failures, topFailures) {
		out.add("tool_failures."+kv.k, kv.n)
	}
}

// approvalRows adds how long and how often a permission was asked for.
func (t *tally) approvalRows(out *rows) {
	requests := t.Events["permission.requested"]
	out.addF("approvals.wait_median_s", quantile(t.Waits, 0.5), 1)
	out.addF("approvals.wait_p90_s", quantile(t.Waits, 0.9), 1)
	out.addF("approvals.wait_total_s", fsum(t.Waits), 0)
	out.add("approvals.session_offer_pct", pct(t.Offers, requests))
	out.add("approvals.with_intention_pct", pct(t.Intentions, requests))
	out.add("approvals.repeats", t.Repeats)
	out.add("approvals.repeat_pct", pct(t.Repeats, requests))
	asked3 := 0
	for _, n := range t.Commands {
		asked3 += b2i(n >= 3)
	}
	out.add("approvals.commands_asked_3x", asked3)
}

// turnRows adds shell calls that wait or repeat, and the turns.
func (t *tally) turnRows(out *rows) {
	out.add("polling.shell_calls", t.Shells)
	out.add("polling.sleep_or_loop", t.Polls)
	out.add("polling.sleep_or_loop_pct", pct(t.Polls, t.Shells))
	out.add("polling.same_command_in_prompt", t.SameInTurn)
	out.add("polling.background_shells", t.BackgroundShells)

	out.add("turns.completed", len(t.TurnSecs))
	out.addF("turns.median_s", quantile(t.TurnSecs, 0.5), 1)
	out.addF("turns.p90_s", quantile(t.TurnSecs, 0.9), 1)
	out.addF("turns.tool_calls_median", quantile(t.TurnTools, 0.5), 0)
	out.add("turns.no_tools_pct", pct(t.NoTools, len(t.TurnTools)))
	out.addF("turns.per_prompt_median", quantile(t.PromptTurns, 0.5), 0)
}

// modelRows adds tokens and cost by who asked, and by model.
func (t *tally) modelRows(out *rows) {
	for _, g := range []string{"total", "user", "subagent", "other"} {
		u := t.Usage[g]
		if u == nil {
			u = &usageSum{}
		}
		out.add("tokens."+g+"_calls", u.Calls)
		out.addF("tokens."+g+"_input", u.Input, 0)
		out.addF("tokens."+g+"_output", u.Output, 0)
		out.addF("tokens."+g+"_cache_read", u.CacheRead, 0)
		out.addF("tokens."+g+"_cache_write", u.CacheWrite, 0)
		out.addF("tokens."+g+"_reasoning", u.Reasoning, 0)
		out.addF("tokens."+g+"_ai_units", u.Aiu, 2)
	}

	out.addF("models.ttfb_median_ms", quantile(t.Ttfb, 0.5), 0)
	out.addF("models.ttfb_p90_ms", quantile(t.Ttfb, 0.9), 0)
	out.add("models.rate_limit_switches", t.RateSwitches)
	out.spendRows("model", t.Models, t.Spend)
	for _, kv := range ranked(t.SubKinds, 0) {
		out.add("subagent_kinds."+kv.k, kv.n)
	}
	out.spendRows("subagent_model", t.SubModels, t.SubSpend)
	for _, name := range pauses {
		p := t.Pauses[name]
		if p == nil {
			p = &pauseSum{}
		}
		out.add("pauses."+name+"_calls", len(p.Minutes))
		out.addF("pauses."+name+"_minutes_median", quantile(p.Minutes, 0.5), 0)
		out.add("pauses."+name+"_cold_calls", p.Cold)
		out.addF("pauses."+name+"_cold_input", p.ColdInput, 0)
		out.addF("pauses."+name+"_cold_ai_units", p.ColdAiu, 2)
	}
}

// spendRows adds the calls and the AI units of the models used most.
func (r *rows) spendRows(group string, calls map[string]int, spend map[string]*modelSpend) {
	models := ranked(calls, topModels)
	for _, kv := range models {
		r.add(group+"_calls."+kv.k, kv.n)
	}
	for _, kv := range models {
		var aiu float64
		if s := spend[kv.k]; s != nil {
			aiu = s.Aiu
		}
		r.addF(group+"_ai_units."+kv.k, aiu, 2)
	}
}

// mainRows adds the model and tool calls of the main agent.
func (t *tally) mainRows(out *rows) {
	mainCalls := t.Usage["user"].callsOrZero() + t.Usage["other"].callsOrZero()
	out.add("main.model_calls", mainCalls)
	out.addF("main.model_calls_per_prompt_median", quantile(t.MainPerPrompt, 0.5), 0)
	out.addF("main.model_calls_per_prompt_p90", quantile(t.MainPerPrompt, 0.9), 0)
	out.add("main.calls_with_tools", t.MainWithTools)
	out.add("main.multi_tool_calls_pct", pct(t.MainMulti, t.MainWithTools))
	out.add("main.calls_only_todos", t.MainOnlyTodos)
	out.add("main.calls_only_read_agent", t.MainOnlyReads)
	out.add("main.tool_calls", sum(t.MainTools))
	out.add("main.tool_calls_pct", pct(sum(t.MainTools), t.Events["tool.execution_start"]))
	for _, kv := range ranked(t.MainTools, 0) {
		out.add("main_tools."+kv.k, kv.n)
	}
}

// activityRows adds fetches from the web, changes of the model, and the use in a day.
func (t *tally) activityRows(out *rows) {
	out.add("web_fetch.calls", t.Fetches)
	out.add("web_fetch.failed", sum(t.FetchFailures))
	out.add("web_fetch.failed_pct", pct(sum(t.FetchFailures), t.Fetches))
	out.add("web_fetch.retries_of_blocked_host", t.FetchRetries)
	out.add("web_fetch.blocked_hosts", len(t.FetchFailedHosts))
	multi := 0
	for _, n := range t.FetchFailedHosts {
		multi += b2i(n >= 2)
	}
	out.add("web_fetch.blocked_hosts_in_2plus_sessions", multi)
	for _, kv := range ranked(t.FetchFailures, 0) {
		out.add("web_fetch.failure_"+kv.k, kv.n)
	}

	for _, kv := range ranked(t.ModelChanges, 0) {
		out.add("model_changes."+kv.k, kv.n)
	}

	out.add("activity.owner_prompts", t.Prompts)
	out.add("activity.active_days", len(t.Days))
	out.addF("activity.sessions_per_day", ratio(t.WithPrompts, len(t.Days)), 1)
	out.addF("activity.prompts_per_day", ratio(t.Prompts, len(t.Days)), 1)
	out.add("activity.subagents_started", t.Events["subagent.started"])
	out.add("activity.subagents_completed", t.Events["subagent.completed"])
	out.add("activity.subagents_failed", t.Events["subagent.failed"])
	out.addF("activity.compactions_per_session", ratio(t.Events["session.compaction_complete"], t.WithPrompts), 2)
	out.add("activity.stall_retries", t.Stalls)
}

// prefixRows adds the fixed part of a model call, and the skills.
func (t *tally) prefixRows(out *rows) {
	for _, who := range []struct {
		name                 string
		tokens, count, first []float64
	}{{"main", t.MainToolTokens, t.MainToolCount, t.MainFirstInput}, {"subagent", t.SubToolTokens, t.SubToolCount, t.SubFirstInput}} {
		out.addF("prefix."+who.name+"_tool_tokens_median", quantile(who.tokens, 0.5), 0)
		out.addF("prefix."+who.name+"_tools_median", quantile(who.count, 0.5), 0)
		out.addF("prefix."+who.name+"_first_call_input_median", quantile(who.first, 0.5), 0)
	}
	out.addF("prefix.system_message_chars_median", quantile(t.SystemChars, 0.5), 0)
	out.addF("prefix.skills_list_chars_median", quantile(t.SkillsListChars, 0.5), 0)
	out.addF("prefix.skills_described_median", quantile(t.SkillsDescribed, 0.5), 0)
	out.add("prefix.tool_baselines", t.Baselines)
	out.add("prefix.tool_search_baselines", t.SearchBaselines)
	out.addF("prefix.tools_listed_median", quantile(t.BaselineTools, 0.5), 0)
	out.addF("prefix.tools_deferred_median", quantile(t.BaselineDefers, 0.5), 0)
	out.add("skills.loads", sum(t.SkillLoads))
	out.add("skills.loaded_distinct", len(t.SkillLoads))
	for _, kv := range ranked(t.ViewFailures, 0) {
		out.add("view_failures."+kv.k, kv.n)
	}
}

func (u *usageSum) callsOrZero() int {
	if u == nil {
		return 0
	}
	return u.Calls
}

// pct is n of total in whole percent, 0 for no total.
func pct(n, total int) int {
	if total == 0 {
		return 0
	}
	return n * 100 / total
}

func ratio(n, d int) float64 {
	if d == 0 {
		return 0
	}
	return float64(n) / float64(d)
}

// quantile is the nearest-rank q quantile of xs, 0 for none.
func quantile(xs []float64, q float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	s := slices.Sorted(slices.Values(xs))
	return s[max(int(math.Ceil(q*float64(len(s))))-1, 0)]
}

func fsum(xs []float64) float64 {
	n := 0.0
	for _, x := range xs {
		n += x
	}
	return n
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

type tallyRow struct {
	k string
	n int
}

// ranked is counts biggest first (name breaks ties), at most limit of them (0: all).
func ranked(counts map[string]int, limit int) []tallyRow {
	rows := make([]tallyRow, 0, len(counts))
	for k, n := range counts {
		rows = append(rows, tallyRow{strings.NewReplacer("=", "_", "\n", "_").Replace(k), n})
	}
	slices.SortFunc(rows, func(a, b tallyRow) int { return cmp.Or(b.n-a.n, strings.Compare(a.k, b.k)) })
	if limit > 0 && len(rows) > limit {
		rows = rows[:limit]
	}
	return rows
}

func sum[K comparable](counts map[K]int) int {
	n := 0
	for _, v := range counts {
		n += v
	}
	return n
}
