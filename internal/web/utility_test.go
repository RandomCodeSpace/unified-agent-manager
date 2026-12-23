package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func setUtilityLimit(t *testing.T, m *Manager, limit *int) {
	t.Helper()
	if _, err := m.UpdateSettings(SettingsPatch{UtilityLimit: &limit}); err != nil {
		t.Fatal(err)
	}
}

// Every title goes through the Utility log: real usage when the provider
// reports it, estimates when not; past the day's limit the call is skipped
// and logged, the provider's title stays, and a raised limit lets calls run
// again. The log and today's count survive a restart.
func TestUtilityCallsAreLoggedAndCapped(t *testing.T) {
	t.Parallel()
	m, prov, st, project := titleManager(t)
	reported := true
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		if reported && req.OnUsage != nil {
			req.OnUsage(agentapi.UtilityUsage{InputTokens: 90, OutputTokens: 5, Credits: 0.002})
		}
		return "Generated title", nil
	})
	setUtilityLimit(t, m, new(1))
	titled := func(text string) SessionSummary {
		t.Helper()
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
		noErr(t, err)
		mustSubmit(t, m, sum.ID, text, mustUUID(t), ModeSend, SubmissionAccepted)
		return sum
	}
	logged := func(n int) UtilityLog {
		t.Helper()
		waitUntil(t, "the logged calls", func() bool { return len(m.UtilityLog(0, utilityPage).Calls) == n })
		return m.UtilityLog(0, utilityPage)
	}

	first := titled("Add a dark mode toggle")
	waitUntil(t, "the title", func() bool { return summaryOf(t, m, first.ID).Title == "Generated title" })
	l := logged(1)
	c := l.Calls[0]
	if c.Purpose != purposeTitle || c.Provider != "fake" || c.Model != "a" || c.TaskID != first.ID || c.ProjectID != project || c.Outcome != utilityOK ||
		c.PromptChars != len("Add a dark mode toggle") || c.ReplyChars != len("Generated title") || c.InputTokens != 90 || c.OutputTokens != 5 || c.Estimated || c.Credits != 0.002 || c.Day != dayOf(time.Now()) {
		t.Fatalf("logged call = %+v", c)
	}
	if today := l.Today; today.Calls != 1 || today.Limit != 1 || !today.Paused || !today.ResetsAt.Equal(midnightAfter(time.Now())) {
		t.Fatalf("today = %+v", today)
	}

	second := titled("Fix the login form")
	l = logged(2)
	if c := l.Calls[0]; c.Outcome != utilitySkipped || c.Reason != skippedLimit || c.TaskID != second.ID || c.PromptChars != 0 || c.InputTokens != 0 {
		t.Fatalf("skipped call = %+v", c)
	}
	// The Thread keeps its first message as the title, and waits for none.
	waitUntil(t, "the title job to end", func() bool { return !summaryOf(t, m, second.ID).TitlePending })
	if n := len(prov.TitleRequests()); n != 1 || summaryOf(t, m, second.ID).Title != "Fix the login form" {
		t.Fatalf("a call past the limit ran: %d requests, title %q", n, summaryOf(t, m, second.ID).Title)
	}

	setUtilityLimit(t, m, new(5))
	reported = false
	third := titled("Write the release notes")
	waitUntil(t, "the title after the limit was raised", func() bool { return summaryOf(t, m, third.ID).Title == "Generated title" })
	l = logged(3)
	if c := l.Calls[0]; c.Outcome != utilityOK || !c.Estimated || c.InputTokens != 6 || c.OutputTokens != 4 || c.Credits != 0 {
		t.Fatalf("estimated call = %+v", c)
	}
	if today := l.Today; today.Calls != 2 || today.Paused {
		t.Fatalf("today after raising the limit = %+v", today)
	}
	if d := l.Days; len(d) != 1 || d[0].Calls != 2 || d[0].Skipped != 1 || d[0].InputTokens != 96 || !d[0].Estimated || d[0].Credits != 0.002 {
		t.Fatalf("days = %+v", d)
	}

	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st, prov)
	if l := again.UtilityLog(0, utilityPage); len(l.Calls) != 3 || l.Calls[0].ID != 3 || l.Today.Calls != 2 || l.Today.Limit != 5 {
		t.Fatalf("log after a restart = %+v", l)
	}
	setUtilityLimit(t, again, new(0))
	if l := again.UtilityLog(0, 1); !l.Today.Paused || l.Today.Limit != 0 {
		t.Fatalf("today with the limit at 0 = %+v", l.Today)
	}
	_, err := again.runUtilityChecked(context.Background(), UtilityCall{Purpose: purposeSuggestReplies}, "p", nil, nil)
	if e, ok := errors.AsType[*Error](err); !ok || e.Code != codeUtilityPaused || !strings.Contains(e.Message, "Background AI is off") || utilityFailed("the triage", err) != e {
		t.Fatalf("call with the limit at 0 = %v", err)
	}
	if c := again.UtilityLog(0, 1).Calls[0]; c.Outcome != utilitySkipped || c.Reason != skippedOff {
		t.Fatalf("call with the limit at 0 logged as %+v", c)
	}
}

// The log pages newest first, totals every day kept, and drops lines past
// retention or unreadable when it loads.
// A Utility request's logged prompt size is what it sent the model: its
// system message and its prompt, for every purpose alike.
func TestUtilityPromptSizeIsSystemAndPrompt(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, _ := assistManager(t, openTestStore(t), prov)
	var req agentapi.UtilityRequest
	prov.SetUtilityHook(func(_ context.Context, sent agentapi.UtilityRequest) (string, error) {
		req = sent
		return `{"reply":"Oui."}`, nil
	})
	if _, err := m.suggestReply(t.Context(), prov, UtilityCall{Purpose: purposeSuggestReplies, Provider: "fake", Model: "a"}, "état"); err != nil {
		t.Fatal(err)
	}
	if c := m.UtilityLog(0, utilityPage).Calls[0]; c.Purpose != purposeSuggestReplies || req.System == "" || req.Prompt != "état" || c.PromptChars != utf8.RuneCountInString(req.System+req.Prompt) {
		t.Fatalf("logged call = %+v", c)
	}
}

// Rewriting the log never writes through a file planted where a fixed
// temporary name would be: each write uses a new temporary file.
func TestUtilityLogRewriteUsesAFreshTemporaryFile(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	dir := filepath.Dir(st.Path())
	victim := filepath.Join(t.TempDir(), "victim")
	noErr(t, os.WriteFile(victim, []byte("keep"), 0o600))
	noErr(t, os.Symlink(victim, filepath.Join(dir, utilityLogFile+".tmp")))
	m := startManager(t, st)
	m.utility.mu.Lock()
	m.utility.calls = []UtilityCall{{ID: 1, At: time.Now(), Purpose: purposeTitle, Outcome: utilityOK}}
	m.utility.rewriteLocked()
	m.utility.mu.Unlock()
	if data, err := os.ReadFile(victim); err != nil || string(data) != "keep" {
		t.Fatalf("victim = %q, %v", data, err)
	}
	if data, err := os.ReadFile(filepath.Join(dir, utilityLogFile)); err != nil || !strings.Contains(string(data), `"id":1`) {
		t.Fatalf("log = %q, %v", data, err)
	}
}

func TestUtilityLogPagesAndRetention(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	now := time.Now()
	old := UtilityCall{ID: 1, At: now.AddDate(0, 0, -utilityRetentionDays-1), Purpose: purposeTitle, Outcome: utilityOK}
	// A purpose this version no longer makes still loads and lists.
	yesterday := UtilityCall{ID: 2, At: now.AddDate(0, 0, -1), Purpose: "retired-job", Outcome: utilityError, Reason: "boom", PromptChars: 40, InputTokens: 10}
	var lines []string
	for _, c := range []UtilityCall{old, yesterday} {
		b, err := json.Marshal(c)
		noErr(t, err)
		lines = append(lines, string(b))
	}
	lines = append(lines, "not json")
	path := filepath.Join(filepath.Dir(st.Path()), utilityLogFile)
	noErr(t, os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	m := startManager(t, st)
	for i := range 5 {
		m.utility.add(UtilityCall{At: now, Purpose: purposeBranchName, Outcome: utilityOK, PromptChars: i})
	}
	l := m.UtilityLog(0, 2)
	if len(l.Calls) != 2 || l.Calls[0].ID != 7 || l.Calls[1].ID != 6 || l.Next != 6 {
		t.Fatalf("first page = %+v", l)
	}
	if len(l.Days) != 2 || l.Days[0].Day != dayOf(now) || l.Days[0].Calls != 5 || l.Days[1].Calls != 1 || l.Days[1].Errors != 1 || l.Days[1].PromptChars != 40 {
		t.Fatalf("days = %+v", l.Days)
	}
	l = m.UtilityLog(l.Next, 4)
	if len(l.Calls) != 4 || l.Calls[0].ID != 5 || l.Calls[3].ID != 2 || l.Calls[3].Purpose != "retired-job" || l.Next != 0 {
		t.Fatalf("last page = %+v", l.Calls)
	}
	data, err := os.ReadFile(path)
	noErr(t, err)
	if text := string(data); strings.Count(text, "\n") != 6 || strings.Contains(text, "not json") || strings.Contains(text, `"id":1,`) {
		t.Fatalf("log file after load =\n%s", text)
	}
	if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("log file mode = %v, %v", info, err)
	}
}

func TestUtilityLimitSettingAndRoutes(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, auth)
		if w.Code != want {
			t.Fatalf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	for _, body := range []string{`{"utility_daily_limit":-1}`, `{"utility_daily_limit":"5"}`, `{"utility_daily_limit":1.5}`} {
		patch(body, http.StatusBadRequest)
	}
	if got := patch(`{"utility_daily_limit":0}`, http.StatusOK); !strings.Contains(got, `"utility_daily_limit":0`) {
		t.Fatalf("limit 0 = %s", got)
	}
	cfg, err := ts.m.store.Load()
	noErr(t, err)
	if l := cfg.WebSettings.UtilityDailyLimit; l == nil || *l != 0 {
		t.Fatalf("stored limit = %v", l)
	}
	if got := patch(`{"utility_daily_limit":null}`, http.StatusOK); !strings.Contains(got, `"utility_daily_limit":null`) {
		t.Fatalf("limit lifted = %s", got)
	}
	if got := patch(`{"utility_daily_limit":250000}`, http.StatusOK); !strings.Contains(got, `"utility_daily_limit":250000`) {
		t.Fatalf("limit past the old cap = %s", got)
	}
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/utility", "")
	for _, q := range []string{"?before=x", "?before=0", "?limit=0", "?limit=201"} {
		if w := ts.do(http.MethodGet, "/api/utility"+q, "", auth); w.Code != http.StatusBadRequest {
			t.Fatalf("GET /api/utility%s = %d", q, w.Code)
		}
	}
	w := ts.do(http.MethodGet, "/api/utility?limit=10", "", auth)
	var l UtilityLog
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &l) != nil || l.Today.Limit != 250000 || l.Today.Unlimited || l.Today.Paused || l.Calls == nil || l.Days == nil {
		t.Fatalf("GET /api/utility = %d %s", w.Code, w.Body)
	}
}

func TestUtilityUnlimitedAndRebuild(t *testing.T) {
	t.Parallel()
	m, _, st, _ := titleManager(t)
	if today := m.UtilityLog(0, 10).Today; today.Limit != store.DefaultUtilityDailyLimit || today.Unlimited {
		t.Fatalf("no limit set: today=%+v", today)
	}
	// An older version kept a limit beside the switch that lifted it.
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebSettings.UtilityUnlimited, cfg.WebSettings.UtilityDailyLimit = true, new(1)
		return nil
	}))
	noErr(t, m.Shutdown(context.Background()))
	m = startManager(t, st)
	run := func(context.Context, func(agentapi.UtilityUsage)) (string, error) { return "A title", nil }
	for i := 0; i < 2; i++ {
		if _, err := m.runUtilityChecked(context.Background(), UtilityCall{Purpose: purposeTitle}, "prompt", run, nil); err != nil {
			t.Fatalf("call %d past the lifted limit: %v", i, err)
		}
	}
	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st)
	if today := again.UtilityLog(0, 10).Today; today.Calls != 2 || !today.Unlimited || today.Paused {
		t.Fatalf("today=%+v", today)
	}
	// Another setting saved leaves it as it is; a limit puts one back.
	if _, err := again.UpdateSettings(SettingsPatch{SuggestSettle: new(false)}); err != nil {
		t.Fatal(err)
	}
	cfg, err := st.Load()
	noErr(t, err)
	if w := cfg.WebSettings; !w.UtilityUnlimited || w.UtilityDailyLimit == nil || *w.UtilityDailyLimit != 1 {
		t.Fatalf("saved settings = %v, %v", w.UtilityUnlimited, w.UtilityDailyLimit)
	}
	if _, err := again.UpdateSettings(SettingsPatch{UtilityLimit: new(new(1))}); err != nil {
		t.Fatal(err)
	}
	if cfg, err = st.Load(); err != nil || cfg.WebSettings.UtilityUnlimited {
		t.Fatalf("limit back: saved %v, %v", cfg.WebSettings.UtilityUnlimited, err)
	}
	if today := again.UtilityLog(0, 10).Today; today.Unlimited || !today.Paused {
		t.Fatalf("limit back: today=%+v", today)
	}
}

func TestUtilityInvalidPauseRebuilt(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st)
	now := time.Now()
	for i := 0; i < 4; i++ {
		m.utility.reserve(now, purposeSuggestReplies, 400, false)
		m.utility.add(UtilityCall{At: now, Purpose: purposeSuggestReplies, Outcome: utilityOK, Valid: new(false), Fallback: true})
	}
	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st)
	if reason := again.utility.reserve(now, purposeSuggestReplies, 400, false); reason != skippedInvalid {
		t.Fatalf("reason=%q", reason)
	}
}

// A purpose paused after repeated invalid answers is named in today's use,
// and its skipped calls are logged once per pause, not once per ask, also
// after a restart.
func TestUtilityInvalidPauseShownAndLoggedOnce(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st)
	now := time.Now()
	for i := 0; i < 4; i++ {
		m.utility.reserve(now, purposeSuggestReplies, 400, false)
		m.utility.add(UtilityCall{At: now, Purpose: purposeSuggestReplies, Outcome: utilityOK, Valid: new(false), Fallback: true})
	}
	run := func(m *Manager) {
		t.Helper()
		_, err := m.runUtilityChecked(context.Background(), UtilityCall{Purpose: purposeSuggestReplies}, "p", func(context.Context, func(agentapi.UtilityUsage)) (string, error) {
			t.Fatal("a paused purpose ran")
			return "", nil
		}, nil)
		if e, ok := errors.AsType[*Error](err); !ok || e.Code != codeUtilityPaused {
			t.Fatalf("err=%v", err)
		}
	}
	skipped := func(m *Manager) int {
		n := 0
		for _, c := range m.UtilityLog(0, utilityPage).Calls {
			if c.Outcome == utilitySkipped {
				n++
			}
		}
		return n
	}
	for range 3 {
		run(m)
	}
	log := m.UtilityLog(0, utilityPage)
	if n := skipped(m); n != 1 {
		t.Fatalf("skipped entries = %d, want 1", n)
	}
	if got := log.Today.PausedPurposes; len(got) != 1 || got[0] != purposeSuggestReplies || log.Today.Paused {
		t.Fatalf("today=%+v", log.Today)
	}
	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st)
	run(again)
	if n := skipped(again); n != 1 {
		t.Fatalf("after a restart skipped entries = %d, want 1", n)
	}
	if got := again.UtilityLog(0, 1).Today.PausedPurposes; len(got) != 1 {
		t.Fatalf("after a restart paused=%v", got)
	}
}
