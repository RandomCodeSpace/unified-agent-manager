package web

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

var titleCaps = func() agentapi.Capabilities { c := allCaps; c.Titles = true; return c }()

// titleManager starts a manager whose provider "fake" titles Tasks with
// model "a", and returns it with a project to create Tasks in.
func titleManager(t *testing.T) (*Manager, *agenttest.Provider, *store.Store, string) {
	t.Helper()
	prov := agenttest.NewProvider("fake", titleCaps)
	prov.SetModels(selectionModels(), nil)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "a"}}); err != nil {
		t.Fatal(err)
	}
	return m, prov, st, addProject(t, m, t.TempDir())
}

func summaryOf(t *testing.T, m *Manager, id string) SessionSummary {
	t.Helper()
	sum, err := m.Summary(id)
	noErr(t, err)
	return sum
}

func TestFirstMessageTitlesTheTask(t *testing.T) {
	t.Parallel()
	m, prov, st, project := titleManager(t)
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) {
		return `"Add dark mode toggle."`, nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
	noErr(t, err)
	conv := prov.Last()
	// The provider's own title comes as the prompt is taken, before the job
	// has one.
	conv.SetSendHook(func(_ context.Context, prompt string) error {
		conv.EmitTitle(prompt)
		return nil
	})
	mustSubmit(t, m, sum.ID, "Please add a dark\nmode toggle\x1b[31m", mustUUID(t), ModeSend, SubmissionAccepted)
	waitUntil(t, "the generated title", func() bool { return summaryOf(t, m, sum.ID).Title == "Add dark mode toggle" })
	waitUntil(t, "the provider rename", func() bool { return slices.Equal(conv.Titles(), []string{"Add dark mode toggle"}) })
	reqs := prov.TitleRequests()
	if len(reqs) != 1 || reqs[0].Model != "a" || reqs[0].Workdir != sum.Workdir || reqs[0].Text != "Please add a dark mode toggle" {
		t.Fatalf("title requests = %+v", reqs)
	}
	// The provider echoes the name; later messages never title again.
	conv.SetSendHook(nil)
	conv.EmitTitle("Add dark mode toggle")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	mustSubmit(t, m, sum.ID, "and a light one", mustUUID(t), ModeSend, SubmissionAccepted)
	noErr(t, m.Shutdown(context.Background()))
	if n := len(prov.TitleRequests()); n != 1 {
		t.Fatalf("title requests after a second message = %d", n)
	}
	cfg, err := st.Load()
	noErr(t, err)
	if rec := cfg.Sessions[store.Key("fake", sum.ID)]; rec.Web == nil || rec.Web.Title != "Add dark mode toggle" || rec.Name != "" {
		t.Fatalf("stored record = %+v", rec)
	}
}

func TestTitleTriggerRules(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) { return "Generated", nil })
	prov.SetCommands([]agentapi.Command{{Name: "review", Kind: agentapi.CommandPrompt}}, nil)
	create := func(name string) (SessionSummary, *agenttest.Conversation) {
		t.Helper()
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: name})
		noErr(t, err)
		return sum, prov.Last()
	}

	named, _ := create("mine")
	mustSubmit(t, m, named.ID, "a prompt", mustUUID(t), ModeSend, SubmissionAccepted)

	command, _ := create("")
	if sub, err := m.Command(command.ID, CommandRequest{Name: "review", Arguments: "the diff", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("command = %+v, %v", sub, err)
	}

	// A rejected first message is not the first accepted one.
	rejected, conv := create("")
	conv.SetSendHook(func(context.Context, string) error { return errors.New("refused") })
	mustSubmit(t, m, rejected.ID, "first try", mustUUID(t), ModeSend, SubmissionRejected)
	conv.SetSendHook(nil)
	mustSubmit(t, m, rejected.ID, "second try", mustUUID(t), ModeSend, SubmissionAccepted)
	waitUntil(t, "the title after a rejected first message", func() bool { return summaryOf(t, m, rejected.ID).Title == "Generated" })

	// An uncertain first message may have started the conversation.
	uncertain, conv := create("")
	conv.SetSendHook(func(context.Context, string) error { return agentapi.ErrSubmissionUncertain })
	mustSubmit(t, m, uncertain.ID, "maybe", mustUUID(t), ModeSend, SubmissionUncertain)
	conv.SetSendHook(nil)
	mustSubmit(t, m, uncertain.ID, "again", mustUUID(t), ModeSend, SubmissionAccepted)

	// A first message of only a file has no text to title from: its title
	// waits for the agent's reply, which never comes here.
	fileOnly, _ := create("")
	noErr(t, os.WriteFile(filepath.Join(fileOnly.Workdir, "notes.txt"), []byte("notes\n"), 0o600))
	if sub, err := m.Submit(fileOnly.ID, PromptRequest{RequestID: mustUUID(t), Files: []string{"notes.txt"}}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("file-only first message = %+v, %v", sub, err)
	}

	// Opted out, a first message keeps the provider's title.
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": store.WebTitleModelNone}}); err != nil {
		t.Fatal(err)
	}
	unset, _ := create("")
	mustSubmit(t, m, unset.ID, "no model", mustUUID(t), ModeSend, SubmissionAccepted)

	noErr(t, m.Shutdown(context.Background()))
	var texts []string
	for _, req := range prov.TitleRequests() {
		texts = append(texts, req.Text)
	}
	if !slices.Equal(texts, []string{"second try"}) {
		t.Fatalf("titled messages = %q, want only the rejected Task's second try", texts)
	}
}

// A reopened Task whose conversation already has messages is never titled.
func TestReopenedTaskIsNotTitled(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	id := mustUUID(t)
	seedWebRecord(t, st, id, "conv_known", StateCompleted)
	prov := agenttest.NewProvider("fake", titleCaps)
	prov.SetModels(selectionModels(), nil)
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) { return "Generated", nil })
	prov.AddConversation("conv_known", []agentapi.Item{{ID: "u1", Kind: agentapi.ItemUser, Text: "earlier prompt"}})
	m := startManager(t, st, prov)
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "a"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Rename(id, ""); err != nil {
		t.Fatal(err)
	}
	mustSubmit(t, m, id, "a later prompt", mustUUID(t), ModeSend, SubmissionAccepted)
	noErr(t, m.Shutdown(context.Background()))
	if n := len(prov.TitleRequests()); n != 0 {
		t.Fatalf("a reopened Task was titled %d times", n)
	}
}

// A typed name reaches the provider's open conversation, clearing it sends
// the title back, and a provider that refuses the name leaves it in UAM.
func TestRenameNamesTheProviderConversation(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitTitle("Fix the build")
	waitUntil(t, "the provider's title", func() bool { return summaryOf(t, m, sum.ID).Title == "Fix the build" })
	for _, name := range []string{"mine", ""} {
		if _, err := m.Rename(sum.ID, name); err != nil {
			t.Fatal(err)
		}
	}
	conv.SetTitleError(errors.New("refused"))
	if named, err := m.Rename(sum.ID, "kept"); err != nil || named.Name != "kept" {
		t.Fatalf("Rename with the provider refusing = %+v, %v", named, err)
	}
	if got := conv.Titles(); !slices.Equal(got, []string{"mine", "Fix the build", "kept"}) {
		t.Fatalf("provider names = %q", got)
	}
}

func TestRenameDuringTitleWins(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	started, release := make(chan struct{}), make(chan struct{})
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) {
		close(started)
		<-release
		return "Generated", nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "do it"})
	noErr(t, err)
	conv := prov.Last()
	conv.EmitTitle("do it")
	<-started
	// Renaming and clearing the name again still counts as the user's choice.
	for _, name := range []string{"mine", ""} {
		if _, err := m.Rename(sum.ID, name); err != nil {
			t.Fatal(err)
		}
	}
	close(release)
	noErr(t, m.Shutdown(context.Background()))
	// The provider takes each name the Task showed, never the job's title.
	if got := summaryOf(t, m, sum.ID); got.Title != "do it" || !slices.Equal(conv.Titles(), []string{"mine", "do it"}) {
		t.Fatalf("title %q, provider renames %v after a rename during the job", got.Title, conv.Titles())
	}
	// The rename won, so the job kept the title the Thread had.
	if got := summaryOf(t, m, sum.ID); got.TitleJob != 1 || !got.TitleKept {
		t.Fatalf("title job %d, kept %v after a rename during the job", got.TitleJob, got.TitleKept)
	}
}

// A failure, the timeout or an unusable reply leaves the provider's title.
func TestTitleFailureKeepsTheProviderTitle(t *testing.T) {
	t.Parallel()
	for name, hook := range map[string]func(context.Context, agentapi.TitleRequest) (string, error){
		"error": func(context.Context, agentapi.TitleRequest) (string, error) {
			return "", errors.New("model unavailable")
		},
		"timeout": func(ctx context.Context, _ agentapi.TitleRequest) (string, error) {
			deadline, ok := ctx.Deadline()
			if left := time.Until(deadline); !ok || left > titleTimeout || left < titleTimeout-5*time.Second {
				return "", errors.New("the job has no 20 s bound")
			}
			return "", context.DeadlineExceeded
		},
		"empty": func(context.Context, agentapi.TitleRequest) (string, error) {
			return " \n <think>hm</think> \"...\" ", nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			m, prov, _, project := titleManager(t)
			prov.SetTitleHook(hook)
			sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "fix the build"})
			noErr(t, err)
			conv := prov.Last()
			conv.EmitTitle("fix the build")
			// A reply that holds no title is asked once more; a failure is not.
			want := 1
			if name == "empty" {
				want = 2
			}
			waitUntil(t, "the title job", func() bool { return len(prov.TitleRequests()) == want })
			noErr(t, m.Shutdown(context.Background()))
			if got := summaryOf(t, m, sum.ID); got.Title != "fix the build" || len(conv.Titles()) != 0 || len(prov.TitleRequests()) != want {
				t.Fatalf("title %q, provider renames %v, %d requests", got.Title, conv.Titles(), len(prov.TitleRequests()))
			}
			if got := summaryOf(t, m, sum.ID); got.TitleJob != 1 || !got.TitleKept {
				t.Fatalf("title job %d, kept %v after a job without a title", got.TitleJob, got.TitleKept)
			}
		})
	}
}

// A failed provider rename keeps the generated title in the web.
func TestTitleKeptWhenTheProviderRenameFails(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) { return "Generated", nil })
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
	noErr(t, err)
	prov.Last().SetTitleError(errors.New("rename refused"))
	mustSubmit(t, m, sum.ID, "go", mustUUID(t), ModeSend, SubmissionAccepted)
	waitUntil(t, "the generated title", func() bool { return summaryOf(t, m, sum.ID).Title == "Generated" })
}

func TestAtMostTwoTitleJobsRunAtOnce(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	var mu sync.Mutex
	running, most := 0, 0
	release := make(chan struct{})
	var once sync.Once
	free := func() { once.Do(func() { close(release) }) }
	// Runs before the manager's shutdown, so a failure never leaves jobs
	// blocked.
	t.Cleanup(free)
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		mu.Lock()
		running++
		most = max(most, running)
		mu.Unlock()
		<-release
		mu.Lock()
		running--
		mu.Unlock()
		return "Title " + req.Text, nil
	})
	var ids []string
	for _, text := range []string{"one", "two", "three"} {
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: text})
		noErr(t, err)
		ids = append(ids, sum.ID)
	}
	waitUntil(t, "two running jobs", func() bool { mu.Lock(); defer mu.Unlock(); return running >= 2 })
	time.Sleep(50 * time.Millisecond)
	free()
	for i, text := range []string{"one", "two", "three"} {
		waitUntil(t, "title "+text, func() bool { return summaryOf(t, m, ids[i]).Title == "Title "+text })
	}
	mu.Lock()
	defer mu.Unlock()
	if most != 2 {
		t.Fatalf("at most %d jobs ran at once, want 2", most)
	}
}

// Shutdown ends running title jobs before it stops the providers, so a job
// can still delete its throwaway conversation.
func TestShutdownWaitsForTitleJobsBeforeProviders(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	stoppedFirst := make(chan bool, 1)
	prov.SetTitleHook(func(ctx context.Context, _ agentapi.TitleRequest) (string, error) {
		<-ctx.Done()
		time.Sleep(20 * time.Millisecond)
		stoppedFirst <- prov.ShutdownCalls() > 0
		return "", ctx.Err()
	})
	if _, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "go"}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the title job", func() bool { return len(prov.TitleRequests()) == 1 })
	noErr(t, m.Shutdown(context.Background()))
	if <-stoppedFirst {
		t.Fatal("the provider stopped while a title job ran")
	}
}

func TestCleanGeneratedTitle(t *testing.T) {
	t.Parallel()
	long := "Replace Go 1.23 slices.Concat usage for Go 1.21 compatibility now"
	for reply, want := range map[string]string{
		"Add dark mode toggle":                               "Add dark mode toggle",
		"  \n\nFix Go build\nSecond line":                    "Fix Go build",
		`"Add persistent dark mode toggle."`:                 "Add persistent dark mode toggle",
		"Title: `Fix the build`;":                            "Fix the build",
		"TITLE:  **Fix   the\tbuild**":                       "Fix the build",
		"“Smart quotes”":                                     "Smart quotes",
		"<think>a title?\nno</think>\nPlain title":           "Plain title",
		"Sure.\n<session-title>Tagged title</session-title>": "Tagged title",
		"<title>\n  Other tag \n</title>":                    "Other tag",
		"Red\x1b[31m title\x07":                              "Red title",
		"## Usage report **Window:** 10 days":                "Usage report Window: 10 days",
		"**Window and method:** read `usage.db` per day":     "Window and method: read usage.db per day",
		"See [the report](https://example.com/r) now":        "See the report now",
		"Keep total_nano_aiu and __init__ as written":        "Keep total_nano_aiu and __init__ as written",
		"Is it a question?":                                  "Is it a question?",
		long:                                                 "Replace Go 1.23 slices.Concat usage for Go 1.21",
		strings.Repeat("x", 70):                              strings.Repeat("x", 60),
		strings.Repeat("a", 59) + " b":                       strings.Repeat("a", 59),
		strings.Repeat("a", 60) + " b":                       strings.Repeat("a", 60),
		"Fix the build, test, " + strings.Repeat("y", 50):    "Fix the build, test",
		"":                    "",
		"...":                 "",
		`""`:                  "",
		"<think>only</think>": "",
	} {
		if got := cleanGeneratedTitle(reply); got != want {
			t.Errorf("cleanGeneratedTitle(%q) = %q, want %q", reply, got, want)
		}
	}
}

func TestTitleModelSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	fake := agenttest.NewProvider("fake", titleCaps)
	fake.SetModels(selectionModels(), nil)
	plain := agenttest.NewProvider("plain", allCaps)
	plain.SetModels(selectionModels(), nil)
	m := startManager(t, st, fake, plain)
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	set := func(change map[string]string) (Settings, error) {
		return m.UpdateSettings(SettingsPatch{TitleModel: change})
	}
	for name, change := range map[string]map[string]string{
		"unknown provider":   {"nobody": "a"},
		"no titles":          {"plain": "a"},
		"unlisted model":     {"fake": "gone"},
		"one bad of two":     {"fake": "a", "plain": "a"},
		"control characters": {"fake": "a\x07"},
	} {
		if _, err := set(change); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("%s = %v, want 400", name, err)
		}
	}
	if got := m.Settings(); got.TitleModel != nil {
		t.Fatalf("refused changes set %v", got.TitleModel)
	}
	// The opt-out needs no titles capability and is kept as such.
	if got, err := set(map[string]string{"plain": store.WebTitleModelNone}); err != nil || got.TitleModel["plain"] != store.WebTitleModelNone {
		t.Fatalf("opt out plain = %+v, %v", got, err)
	}
	if f := frameOf(t, sub, "settings"); string(f.data["settings"]) != `{"send_default":"steer","terminal":false,"title_model":{"plain":"none"},"utility_daily_limit":400,"allow_all_launch":true,"spec_tools":true`+sddFirstDefaults+`}` {
		t.Fatalf("opt-out settings frame = %s", f.data["settings"])
	}
	got, err := set(map[string]string{"fake": "auto"})
	if err != nil || got.TitleModel["fake"] != "auto" || len(got.TitleModel) != 2 {
		t.Fatalf("set auto = %+v, %v", got, err)
	}
	if f := frameOf(t, sub, "settings"); string(f.data["settings"]) != `{"send_default":"steer","terminal":false,"title_model":{"fake":"auto","plain":"none"},"utility_daily_limit":400,"allow_all_launch":true,"spec_tools":true`+sddFirstDefaults+`}` {
		t.Fatalf("settings frame = %s", f.data["settings"])
	}
	// A clear needs no titles capability; it clears only what it names.
	if got, err := set(map[string]string{"plain": ""}); err != nil || got.TitleModel["fake"] != "auto" {
		t.Fatalf("clear plain = %+v, %v", got, err)
	}
	noErr(t, m.Shutdown(context.Background()))
	if cfg, err := st.Load(); err != nil || cfg.WebSettings.TitleModel["fake"] != "auto" {
		t.Fatalf("stored title model = %v, %v", cfg.WebSettings.TitleModel, err)
	}
	m = startManager(t, st, fake, plain)
	if got := m.Settings(); got.TitleModel["fake"] != "auto" {
		t.Fatalf("title model after restart = %v", got.TitleModel)
	}
	if _, snap, err := m.Subscribe(""); err != nil || !strings.Contains(string(parseFrame(t, snap).data["settings"]), `"title_model":{"fake":"auto"}`) {
		t.Fatalf("snapshot settings: %v", err)
	}
	if got, err := set(map[string]string{"fake": ""}); err != nil || got.TitleModel != nil {
		t.Fatalf("clear fake = %+v, %v", got, err)
	}
}

func TestTitleModelRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.prov.SetModels(selectionModels(), nil)
	setNow(ts.m, time.Now().Add(time.Hour))
	ts.m.RefreshModels()
	auth := withCookie(ts)
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, auth)
		if w.Code != want {
			t.Fatalf("PATCH /api/settings %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	for _, body := range []string{
		`{"title_model":null}`, `{"title_model":"a"}`, `{"title_model":["a"]}`, `{"title_model":{"fake":1}}`,
		`{"title_model":{"nobody":"a"}}`, `{"title_model":{"fake":"a"}}`,
	} {
		if got := patch(body, http.StatusBadRequest); !strings.Contains(got, `"error"`) {
			t.Fatalf("PATCH %s = %s", body, got)
		}
	}
	if w := ts.do(http.MethodGet, "/api/settings", "", auth); strings.TrimSpace(w.Body.String()) != `{"send_default":"steer","terminal":false,"utility_daily_limit":400,"allow_all_launch":true,"spec_tools":true`+sddFirstDefaults+`}` {
		t.Fatalf("GET after refused PATCHes = %s", w.Body)
	}
	if got := patch(`{"title_model":{"fake":"none"}}`, http.StatusOK); got != `{"send_default":"steer","terminal":false,"title_model":{"fake":"none"},"utility_daily_limit":400,"allow_all_launch":true,"spec_tools":true`+sddFirstDefaults+`}` {
		t.Fatalf("PATCH opt-out = %s", got)
	}
	if got := patch(`{"title_model":{"fake":""}}`, http.StatusOK); got != `{"send_default":"steer","terminal":false,"utility_daily_limit":400,"allow_all_launch":true,"spec_tools":true`+sddFirstDefaults+`}` {
		t.Fatalf("PATCH unset = %s", got)
	}
	ts.prov.SetModels([]agentapi.Model{pricedModel("dear", 100, 500, 1e6), pricedModel("cheap", 10, 50, 1e6)}, nil)
	setNow(ts.m, time.Now().Add(2*time.Hour))
	<-ts.m.RefreshModels()
	if w := ts.do(http.MethodGet, "/api/meta", "", auth); !strings.Contains(w.Body.String(), `"cheapest_model":"cheap"`) {
		t.Fatalf("GET /api/meta = %s", w.Body)
	}
}

// pricedModel is a model with input and output prices per batch tokens; a
// zero batch reports none.
func pricedModel(id string, input, output float64, batch int64) agentapi.Model {
	return agentapi.Model{ID: id, Prices: &agentapi.Prices{BatchSize: batch, TierPrices: agentapi.TierPrices{Input: &input, Output: &output}}}
}

func TestCheapestModel(t *testing.T) {
	t.Parallel()
	onlyInput := 1.0
	for name, tc := range map[string]struct {
		models []agentapi.Model
		hidden []string
		want   string
	}{
		"lowest input+output":      {[]agentapi.Model{pricedModel("mini", 25, 200, 1e6), pricedModel("luna", 10, 50, 1e6), pricedModel("haiku", 100, 500, 1e6)}, nil, "luna"},
		"unpriced skipped":         {[]agentapi.Model{{ID: "free"}, {ID: "half", Prices: &agentapi.Prices{TierPrices: agentapi.TierPrices{Input: &onlyInput}}}, pricedModel("paid", 5, 5, 1e6)}, nil, "paid"},
		"auto skipped":             {[]agentapi.Model{pricedModel("auto", 1, 1, 1e6), pricedModel("b", 5, 5, 1e6)}, nil, "b"},
		"hidden skipped":           {[]agentapi.Model{pricedModel("a", 1, 1, 1e6), pricedModel("b", 5, 5, 1e6)}, []string{"a"}, "b"},
		"tie takes lower input":    {[]agentapi.Model{pricedModel("a", 6, 4, 1e6), pricedModel("b", 4, 6, 1e6)}, nil, "b"},
		"tie takes lower ID":       {[]agentapi.Model{pricedModel("b", 5, 5, 1e6), pricedModel("a", 5, 5, 1e6)}, nil, "a"},
		"per token, not per batch": {[]agentapi.Model{pricedModel("a", 10, 10, 1e6), pricedModel("b", 15, 15, 2e6)}, nil, "b"},
		"no batch means a million": {[]agentapi.Model{pricedModel("a", 10, 10, 0), pricedModel("b", 15, 15, 2e6)}, nil, "b"},
		"none priced":              {[]agentapi.Model{{ID: "a"}, pricedModel("auto", 1, 1, 1e6)}, nil, ""},
	} {
		t.Run(name, func(t *testing.T) {
			prov := agenttest.NewProvider("fake", titleCaps)
			prov.SetModels(append(tc.models, agentapi.Model{ID: "visible"}), nil)
			m := startManager(t, openTestStore(t), prov)
			if tc.hidden != nil {
				if _, err := m.UpdateSettings(SettingsPatch{HiddenModels: map[string][]string{"fake": tc.hidden}}); err != nil {
					t.Fatal(err)
				}
			}
			if got := m.Providers()[0].CheapestModel; got != tc.want {
				t.Fatalf("cheapest = %q, want %q", got, tc.want)
			}
		})
	}
}

// Background AI moving off the model the owner would expect is said in
// Settings: the cheapest model hidden, or a chosen one that can no longer be
// used. A choice in use, or the cheapest of all, says nothing.
func TestUtilityNoteSaysWhyBackgroundAIMoved(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", titleCaps)
	luna, haiku := pricedModel("luna", 1, 1, 1e6), pricedModel("haiku", 5, 5, 1e6)
	luna.Name, haiku.Name = "Luna", "Haiku"
	visible := agentapi.Model{ID: "visible"}
	prov.SetModels([]agentapi.Model{luna, haiku, visible}, nil)
	m := startManager(t, openTestStore(t), prov)
	note := func() string { return m.Providers()[0].UtilityNote }
	if got := note(); got != "" {
		t.Fatalf("nothing hidden: %q", got)
	}
	if _, err := m.UpdateSettings(SettingsPatch{HiddenModels: map[string][]string{"fake": {"luna"}}}); err != nil {
		t.Fatal(err)
	}
	if got, want := note(), "Luna, the cheapest model, is hidden in Settings, so Background AI uses Haiku."; got != want {
		t.Fatalf("cheapest hidden: %q", got)
	}
	m.mu.Lock()
	if got := m.utilityModelLocked("fake"); got != "haiku" || m.utilityWhy["fake"] == "" {
		t.Fatalf("utility model = %q, logged %q", got, m.utilityWhy["fake"])
	}
	m.mu.Unlock()
	if _, err := m.UpdateSettings(SettingsPatch{HiddenModels: map[string][]string{"fake": {"luna", "haiku"}}}); err != nil {
		t.Fatal(err)
	}
	if got, want := note(), "Luna, the cheapest model, is hidden in Settings, and no other priced model is shown, so Background AI runs a thread's jobs on that thread's own model and skips the others."; got != want {
		t.Fatalf("all hidden: %q", got)
	}
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "luna"}}); err != nil {
		t.Fatal(err)
	}
	if got := note(); got != "" {
		t.Fatalf("a chosen hidden model is used, yet: %q", got)
	}
	m.mu.Lock()
	m.infos["fake"] = func() ProviderInfo { i := m.infos["fake"]; i.Models = []agentapi.Model{haiku, visible}; return i }()
	m.mu.Unlock()
	if got, want := note(), "luna can no longer be used, and no other priced model is shown, so Background AI runs a thread's jobs on that thread's own model and skips the others."; got != want {
		t.Fatalf("chosen gone: %q", got)
	}
	// Pinning another model, or None, clears it on the next read.
	for _, pin := range []string{"haiku", store.WebTitleModelNone} {
		if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": pin}}); err != nil {
			t.Fatal(err)
		}
		if got := note(); got != "" {
			t.Fatalf("pinned %s: %q", pin, got)
		}
	}
}

// A chosen custom model runs Background AI only while its key is present.
func TestUtilityChoiceSkipsCustomModelWithoutKey(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", titleCaps)
	prov.SetModels([]agentapi.Model{pricedModel("luna", 1, 1, 1e6), {ID: "acme/coder"}}, nil)
	m := startManager(t, openTestStore(t), prov)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.settings.TitleModel = map[string]string{"fake": "acme/coder"}
	m.settings.CustomModels = []CustomModel{{Name: "acme", ModelID: "coder", KeyPresent: true}}
	if model, why := m.utilityChoiceLocked("fake"); model != "acme/coder" || why != "" {
		t.Fatalf("key present = %q, %q", model, why)
	}
	m.settings.CustomModels[0].KeyPresent = false
	if model, why := m.utilityChoiceLocked("fake"); model != "luna" || why != "acme/coder can no longer be used, so Background AI uses luna." {
		t.Fatalf("key missing = %q, %q", model, why)
	}
}

// Unset, the Utility model is the cheapest priced model; a chosen model
// replaces it, and the opt-out makes no title call and survives a restart.
func TestUtilityModelDefaultsToCheapest(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", titleCaps)
	prov.SetModels([]agentapi.Model{pricedModel("dear", 100, 500, 1e6), pricedModel("cheap", 10, 50, 1e6), {ID: "auto"}}, nil)
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) { return "Generated", nil })
	st := openTestStore(t)
	m := startManager(t, st, prov)
	project := addProject(t, m, t.TempDir())
	titled := func(prompt string) {
		t.Helper()
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
		noErr(t, err)
		mustSubmit(t, m, sum.ID, prompt, mustUUID(t), ModeSend, SubmissionAccepted)
	}
	set := func(model string) {
		t.Helper()
		if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": model}}); err != nil {
			t.Fatal(err)
		}
	}
	titled("unset")
	waitUntil(t, "unset title request", func() bool { return len(prov.TitleRequests()) == 1 })
	set("dear")
	titled("chosen")
	waitUntil(t, "chosen title request", func() bool { return len(prov.TitleRequests()) == 2 })
	set(store.WebTitleModelNone)
	titled("opted out")
	noErr(t, m.Shutdown(context.Background()))
	if cfg, err := st.Load(); err != nil || cfg.WebSettings.TitleModel["fake"] != store.WebTitleModelNone {
		t.Fatalf("stored opt-out = %v, %v", cfg.WebSettings.TitleModel, err)
	}
	m = startManager(t, st, prov)
	if got := m.Settings().TitleModel["fake"]; got != store.WebTitleModelNone {
		t.Fatalf("opt-out after restart = %q", got)
	}
	titled("opted out after restart")
	set("")
	if got := m.Settings().TitleModel; got != nil {
		t.Fatalf("unset left %v", got)
	}
	titled("unset again")
	waitUntil(t, "unset again title request", func() bool { return len(prov.TitleRequests()) == 3 })
	noErr(t, m.Shutdown(context.Background()))
	var got []string
	for _, req := range prov.TitleRequests() {
		got = append(got, req.Text+"="+req.Model)
	}
	if want := []string{"unset=cheap", "chosen=dear", "unset again=cheap"}; !slices.Equal(got, want) {
		t.Fatalf("title requests = %q, want %q", got, want)
	}
}

// mediaTitleManager starts a manager whose provider "fake" titles Tasks and
// offers models, with no Utility model set, and a project.
func mediaTitleManager(t *testing.T, models []agentapi.Model) (*Manager, *agenttest.Provider, string) {
	t.Helper()
	prov := agenttest.NewProvider("fake", titleCaps)
	prov.SetModels(models, nil)
	m := startManager(t, openTestStore(t), prov)
	return m, prov, addProject(t, m, t.TempDir())
}

// submitUploads sends a prompt of only uploads.
func submitUploads(t *testing.T, m *Manager, id string, ids ...string) {
	t.Helper()
	if sub, err := m.Submit(id, PromptRequest{RequestID: mustUUID(t), Attachments: ids}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("uploads-only prompt = %+v, %v", sub, err)
	}
}

// A first message of only an image goes, image included, to a title model
// that sees images. An image-only follow-up never titles again.
func TestImageOnlyFirstMessageIsTitledFromTheImage(t *testing.T) {
	t.Parallel()
	m, prov, project := mediaTitleManager(t, mediaModels)
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "vision"}}); err != nil {
		t.Fatal(err)
	}
	placeholder := make(chan struct{})
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) {
		<-placeholder
		return "Login error screenshot", nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Model: "vision"})
	noErr(t, err)
	conv := prov.Last()
	img := mustUpload(t, m, sum.ID, "shot.png", pngBytes(t))
	submitUploads(t, m, sum.ID, img.ID)
	// The provider's own title of an image comes first.
	conv.EmitTitle("New text")
	close(placeholder)
	waitUntil(t, "the image title", func() bool { return summaryOf(t, m, sum.ID).Title == "Login error screenshot" })
	reqs := prov.TitleRequests()
	if len(reqs) != 1 || reqs[0].Model != "vision" || reqs[0].Text != "" || reqs[0].Reply != "" || len(reqs[0].Images) != 1 ||
		reqs[0].Images[0].MIME != "image/png" || len(reqs[0].Images[0].Data) == 0 || reqs[0].Images[0].Path != "" {
		t.Fatalf("title requests = %+v", reqs)
	}
	waitUntil(t, "the logged call", func() bool { return len(m.UtilityLog(0, utilityPage).Calls) == 1 })
	if c := m.UtilityLog(0, utilityPage).Calls[0]; c.Model != "vision" || c.SessionModel || c.Outcome != utilityOK {
		t.Fatalf("logged call = %+v", c)
	}

	conv.EmitItem(agentapi.Item{ID: "r1", Kind: agentapi.ItemAssistant, Text: "Fixed."})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	more := mustUpload(t, m, sum.ID, "more.png", append(pngBytes(t), 0))
	submitUploads(t, m, sum.ID, more.ID)
	conv.EmitItem(agentapi.Item{ID: "r2", Kind: agentapi.ItemAssistant, Text: "Also fixed."})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, m.Shutdown(context.Background()))
	if n := len(prov.TitleRequests()); n != 1 {
		t.Fatalf("an image-only follow-up titled again: %d requests", n)
	}
}

// When the title model does not see images, an image-only first message is
// titled once its turn ends, from the agent's reply, over the provider's
// placeholder title. A turn end without a reply keeps waiting.
func TestImageOnlyFirstMessageIsTitledFromTheReply(t *testing.T) {
	t.Parallel()
	m, prov, project := mediaTitleManager(t, mediaModels)
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "blind"}}); err != nil {
		t.Fatal(err)
	}
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) { return "Fix the login 500 error", nil })
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Model: "vision"})
	noErr(t, err)
	conv := prov.Last()
	img := mustUpload(t, m, sum.ID, "shot.png", pngBytes(t))
	submitUploads(t, m, sum.ID, img.ID)
	conv.EmitTitle("New text")
	conv.EmitTurn(agentapi.TurnCompleted, "") // no reply yet
	conv.EmitItem(agentapi.Item{ID: "r1", Kind: agentapi.ItemAssistant, Text: "The screenshot shows a 500 error on login.\x1b[31m I fixed the handler."})
	if n := len(prov.TitleRequests()); n != 0 {
		t.Fatalf("titled before a turn ended with a reply: %d requests", n)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the reply title", func() bool { return summaryOf(t, m, sum.ID).Title == "Fix the login 500 error" })
	reqs := prov.TitleRequests()
	if len(reqs) != 1 || reqs[0].Model != "blind" || reqs[0].Text != "" || len(reqs[0].Images) != 0 ||
		reqs[0].Reply != "The screenshot shows a 500 error on login. I fixed the handler." {
		t.Fatalf("title requests = %+v", reqs)
	}
	waitUntil(t, "the provider rename", func() bool { return slices.Equal(conv.Titles(), []string{"Fix the login 500 error"}) })
	if c := m.UtilityLog(0, utilityPage).Calls[0]; c.Model != "blind" || c.SessionModel {
		t.Fatalf("logged call = %+v", c)
	}

	more := mustUpload(t, m, sum.ID, "more.png", append(pngBytes(t), 0))
	submitUploads(t, m, sum.ID, more.ID)
	conv.EmitItem(agentapi.Item{ID: "r2", Kind: agentapi.ItemAssistant, Text: "Done."})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, m.Shutdown(context.Background()))
	if n := len(prov.TitleRequests()); n != 1 {
		t.Fatalf("an image-only follow-up titled again: %d requests", n)
	}
}

// Without a Utility model, the cheapest priced model titles a Task, on auto
// too; when it fails the Task keeps its first message as the title and its
// own model is never asked; past the daily limit nothing more is asked.
func TestCheapestModelTitlesWithoutAUtilityModel(t *testing.T) {
	t.Parallel()
	m, prov, project := mediaTitleManager(t, []agentapi.Model{pricedModel("dear", 100, 500, 1e6), pricedModel("cheap", 10, 50, 1e6), {ID: "auto"}})
	var mu sync.Mutex
	failing := ""
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		if req.Model == failing {
			return "", errors.New("model unavailable")
		}
		return "Title by " + req.Model, nil
	})
	titled := func(model, text string) SessionSummary {
		t.Helper()
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Model: model})
		noErr(t, err)
		mustSubmit(t, m, sum.ID, text, mustUUID(t), ModeSend, SubmissionAccepted)
		return sum
	}
	calls := func(n int) []UtilityCall {
		t.Helper()
		waitUntil(t, "the logged calls", func() bool { return len(m.UtilityLog(0, utilityPage).Calls) == n })
		return m.UtilityLog(0, utilityPage).Calls
	}

	own := titled("dear", "Fix the login form")
	waitUntil(t, "the cheapest model's title", func() bool { return summaryOf(t, m, own.ID).Title == "Title by cheap" })
	if c := calls(1)[0]; c.Model != "cheap" || c.SessionModel || c.Outcome != utilityOK || c.TaskID != own.ID {
		t.Fatalf("logged call = %+v", c)
	}

	mu.Lock()
	failing = "cheap"
	mu.Unlock()
	failed := titled("dear", "Write the release notes")
	if c := calls(2)[0]; c.Model != "cheap" || c.SessionModel || c.Outcome != utilityError || c.TaskID != failed.ID {
		t.Fatalf("failed cheapest-model call = %+v", c)
	}
	waitUntil(t, "the failed title job", func() bool { return !summaryOf(t, m, failed.ID).TitlePending })
	if got := summaryOf(t, m, failed.ID).Title; got != "Write the release notes" {
		t.Fatalf("title after the cheapest model failed = %q", got)
	}
	for _, req := range prov.TitleRequests() {
		if req.Model == "dear" {
			t.Fatalf("the Task's own model was asked: %+v", req)
		}
	}
	mu.Lock()
	failing = ""
	mu.Unlock()

	auto := titled("auto", "Tidy the README")
	waitUntil(t, "the auto Task's title", func() bool { return summaryOf(t, m, auto.ID).Title == "Title by cheap" })
	if c := calls(3)[0]; c.Model != "cheap" || c.SessionModel {
		t.Fatalf("auto Task's call = %+v", c)
	}

	setUtilityLimit(t, m, new(3))
	before := len(prov.TitleRequests())
	capped := titled("dear", "Add a dark mode toggle")
	if c := calls(4)[0]; c.Outcome != utilitySkipped || c.Reason != skippedLimit || c.Model != "cheap" || c.SessionModel {
		t.Fatalf("capped call = %+v", c)
	}
	noErr(t, m.Shutdown(context.Background()))
	if n := len(prov.TitleRequests()); n != before || len(m.UtilityLog(0, utilityPage).Calls) != 4 || summaryOf(t, m, capped.ID).Title != "Add a dark mode toggle" || summaryOf(t, m, capped.ID).TitlePending {
		t.Fatalf("past the limit: %d new requests, %d calls", n-before, len(m.UtilityLog(0, utilityPage).Calls))
	}
}

// With no Utility model and no priced model, the Thread's own model titles
// it.
func TestThreadModelTitlesWithoutAPricedModel(t *testing.T) {
	t.Parallel()
	m, prov, project := mediaTitleManager(t, []agentapi.Model{{ID: "a"}, {ID: "b"}})
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		return "Title by " + req.Model, nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Model: "b"})
	noErr(t, err)
	mustSubmit(t, m, sum.ID, "Fix the login form", mustUUID(t), ModeSend, SubmissionAccepted)
	waitUntil(t, "the Thread model's title", func() bool { return summaryOf(t, m, sum.ID).Title == "Title by b" })
	if c := m.UtilityLog(0, utilityPage).Calls[0]; c.Model != "b" || c.TaskID != sum.ID {
		t.Fatalf("logged call = %+v", c)
	}
}

// Regenerate title asks again from the first message and the last reply
// and replaces a typed name; a second request while one runs is refused,
// and an unknown Thread is not found.
func TestRegenerateTitleRoute(t *testing.T) {
	t.Parallel()
	m, prov, st, project := titleManager(t)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m, prov: prov}
	started, release := make(chan struct{}, 1), make(chan struct{})
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		if req.Summary == "" {
			return "First title", nil
		}
		started <- struct{}{}
		<-release
		return "Regenerated title", nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "make the widget spin"})
	noErr(t, err)
	conv := prov.Last()
	waitUntil(t, "the first title", func() bool { s := summaryOf(t, m, sum.ID); return s.Title == "First title" && !s.TitlePending })
	if s := summaryOf(t, m, sum.ID); s.TitleJob != 1 || s.TitleKept {
		t.Fatalf("after the first title: title job %d, kept %v", s.TitleJob, s.TitleKept)
	}
	conv.EmitItem(agentapi.Item{ID: "u1", Kind: agentapi.ItemUser, Text: "make the widget spin"})
	conv.EmitItem(agentapi.Item{ID: "r1", Kind: agentapi.ItemAssistant, Text: "The widget now spins."})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := m.Rename(sum.ID, "Hand name"); err != nil {
		t.Fatal(err)
	}
	post := func(id string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPost, "/api/sessions/"+id+"/title", "", withCookie(ts))
		if w.Code != want {
			t.Fatalf("POST title for %s = %d %s, want %d", id, w.Code, w.Body, want)
		}
		return w.Body.String()
	}
	post("no-such-thread", http.StatusNotFound)
	if body := post(sum.ID, http.StatusOK); !strings.Contains(body, `"title_pending":true`) || !strings.Contains(body, `"title_job":2`) {
		t.Fatalf("POST title = %s", body)
	}
	<-started
	post(sum.ID, http.StatusConflict)
	close(release)
	waitUntil(t, "the regenerated title", func() bool {
		s := summaryOf(t, m, sum.ID)
		return s.Name == "" && s.Title == "Regenerated title" && !s.TitlePending
	})
	if s := summaryOf(t, m, sum.ID); s.TitleJob != 2 || s.TitleKept {
		t.Fatalf("after Regenerate title: title job %d, kept %v", s.TitleJob, s.TitleKept)
	}
	if reqs := prov.TitleRequests(); len(reqs) != 2 || reqs[1].Model != "a" || reqs[1].Current != "Hand name" ||
		reqs[1].Summary != "<first_message>\nmake the widget spin\n</first_message>\n<last_reply>\nThe widget now spins.\n</last_reply>" {
		t.Fatalf("title requests = %+v", reqs)
	}
	noErr(t, m.Shutdown(context.Background()))
	cfg, err := st.Load()
	noErr(t, err)
	if rec := cfg.Sessions[store.Key("fake", sum.ID)]; rec.Web == nil || rec.Web.Title != "Regenerated title" || rec.Name != "" {
		t.Fatalf("stored record = %+v", rec)
	}
}

// With Background AI off, Regenerate title is refused with the reason and
// leaves no title pending; once the limit is raised it runs again.
func TestRegenerateTitleRefusedWhileBackgroundAIIsOff(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m, prov: prov}
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		if req.Summary == "" {
			return "First title", nil
		}
		return "Regenerated title", nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "make the widget spin"})
	noErr(t, err)
	conv := prov.Last()
	waitUntil(t, "the first title", func() bool { s := summaryOf(t, m, sum.ID); return s.Title == "First title" && !s.TitlePending })
	conv.EmitItem(agentapi.Item{ID: "u1", Kind: agentapi.ItemUser, Text: "make the widget spin"})
	conv.EmitItem(agentapi.Item{ID: "r1", Kind: agentapi.ItemAssistant, Text: "The widget now spins."})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	setUtilityLimit(t, m, new(0))
	w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/title", "", withCookie(ts))
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "Background AI is off") {
		t.Fatalf("POST title with Background AI off = %d %s", w.Code, w.Body)
	}
	if s := summaryOf(t, m, sum.ID); s.TitlePending || s.Title != "First title" {
		t.Fatalf("summary after the refusal = %+v", s)
	}
	if reqs := prov.TitleRequests(); len(reqs) != 1 {
		t.Fatalf("title requests = %+v", reqs)
	}
	setUtilityLimit(t, m, new(5))
	if w := ts.do(http.MethodPost, "/api/sessions/"+sum.ID+"/title", "", withCookie(ts)); w.Code != http.StatusOK {
		t.Fatalf("POST title after raising the limit = %d %s", w.Code, w.Body)
	}
	waitUntil(t, "the regenerated title", func() bool { s := summaryOf(t, m, sum.ID); return s.Title == "Regenerated title" && !s.TitlePending })
}

// A Thread whose transcript is not in memory is titled from its record,
// read without opening its conversation, and one whose worktree is gone in
// its Project's folder.
func TestRegenerateTitleReadsTheRecordOfAThreadNotViewed(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		return "From the record", nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project})
	noErr(t, err)
	prov.SetHistory(sum.ConversationID, agentapi.History{Items: []agentapi.Item{
		{ID: "u1", Kind: agentapi.ItemUser, Text: "make the widget spin"},
		{ID: "r1", Kind: agentapi.ItemAssistant, Text: "The widget now spins."},
	}})
	if _, err := m.Settle(sum.ID); err != nil {
		t.Fatal(err)
	}
	if d := detail(t, m, sum.ID); len(d.Items) != 0 || d.Open {
		t.Fatalf("settled thread = open %v, %d items", d.Open, len(d.Items))
	}
	m.mu.Lock()
	removed := filepath.Join(t.TempDir(), "removed-worktree")
	m.sessions[sum.ID].workdir, m.sessions[sum.ID].place = removed, &store.WebPlace{Worktree: removed}
	projectDir := m.projects[project].Dir
	m.mu.Unlock()
	opens := len(prov.Opens())
	if _, err := m.RegenerateTitle(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the title from the record", func() bool { return summaryOf(t, m, sum.ID).Title == "From the record" })
	if reqs := prov.TitleRequests(); len(reqs) != 1 || reqs[0].Workdir != projectDir ||
		reqs[0].Summary != "<first_message>\nmake the widget spin\n</first_message>\n<last_reply>\nThe widget now spins.\n</last_reply>" {
		t.Fatalf("title requests = %+v", reqs)
	}
	if len(prov.Opens()) != opens {
		t.Fatal("regenerating the title opened the conversation")
	}
}

// A reply that is no title is asked again once, told why; the title the
// second reply holds is used, and the second call is logged as a retry.
func TestRejectedTitleIsAskedAgainWithTheReason(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		if req.Rejected == "" {
			return "Start a conversation about developing a new language", nil
		}
		return "Develop a communication language", nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "start a thread on a new language"})
	noErr(t, err)
	waitUntil(t, "the title from the second reply", func() bool { return summaryOf(t, m, sum.ID).Title == "Develop a communication language" })
	reqs := prov.TitleRequests()
	if len(reqs) != 2 || reqs[0].Rejected != "" || reqs[1].Model != reqs[0].Model ||
		reqs[1].Rejected != `"Start a conversation about developing a new language" was not used: it was longer than a title (8 words, 52 characters).` {
		t.Fatalf("title requests = %+v", reqs)
	}
	calls := m.UtilityLog(0, utilityPage).Calls
	if len(calls) != 2 || calls[0].Retry == calls[1].Retry {
		t.Fatalf("logged calls = %+v", calls)
	}
}

// A title job whose every reply is unusable counts once toward the day's
// pause, and a usable retry counts as usable: after four such jobs no title
// is asked for that day, and the log says so.
func TestUnusableTitlesPauseTitling(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	reply := "Sure, here is a title: it is about the parser because you asked."
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		if req.Rejected != "" && strings.HasPrefix(req.Text, "good") {
			return "Fix the parser", nil
		}
		return reply, nil
	})
	start := func(text string) {
		t.Helper()
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: text})
		noErr(t, err)
		waitUntil(t, "the title job", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return !m.sessions[sum.ID].titling
		})
	}
	for _, text := range []string{"good one", "bad 1", "bad 2", "bad 3"} {
		start(text)
	}
	if got := m.UtilityLog(0, 1).Today.PausedPurposes; len(got) != 0 || len(prov.TitleRequests()) != 8 {
		t.Fatalf("paused=%v after three unusable jobs, %d requests", got, len(prov.TitleRequests()))
	}
	start("bad 4")
	start("bad 5")
	if n := len(prov.TitleRequests()); n != 10 {
		t.Fatalf("title requests = %d, want none after the fourth unusable job", n)
	}
	if got := m.UtilityLog(0, 1).Today.PausedPurposes; !slices.Equal(got, []string{purposeTitle}) {
		t.Fatalf("paused = %v", got)
	}
}

// A model told its first reply was too long that answers with a few words
// more, within the character limit, gives the title (R3-2): the Thread does
// not keep its cut first message.
func TestRetriedTitleOverTheWordCountIsKept(t *testing.T) {
	t.Parallel()
	m, prov, _, project := titleManager(t)
	prov.SetTitleHook(func(_ context.Context, req agentapi.TitleRequest) (string, error) {
		if req.Rejected == "" {
			return "Ask me which colour to use, then run echo r3-one", nil
		}
		return "Ask a colour question, then run echo r3-one", nil
	})
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "ask me which colour, then run echo r3-one"})
	noErr(t, err)
	waitUntil(t, "the retried title", func() bool { return summaryOf(t, m, sum.ID).Title == "Ask a colour question, then run echo r3-one" })
	calls := m.UtilityLog(0, utilityPage).Calls
	if len(calls) != 2 || calls[1].Reason != "invalid_answer" || calls[0].Reason != "" || !calls[0].Retry {
		t.Fatalf("logged calls = %+v", calls)
	}
}

// A draft launched in Autopilot turns it on with a command before its first
// message; that message is still the Thread's first and is titled (F-07).
func TestAutopilotLaunchTitlesItsFirstMessage(t *testing.T) {
	t.Parallel()
	prov := &commandProvider{Provider: agenttest.NewProvider("fake", titleCaps)}
	prov.SetModels(selectionModels(), nil)
	prov.SetCommands([]agentapi.Command{{Name: "autopilot", AllowDuringTurn: true}}, nil)
	m := startManager(t, openTestStore(t), prov)
	on := true
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"autopilot": on}, TitleModel: map[string]string{"fake": "a"}})
	noErr(t, err)
	project := addProject(t, m, t.TempDir())
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) { return "Probe the release checks", nil })
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Model: "a", Prompt: "check the release checks and report", Autopilot: true})
	noErr(t, err)
	if ran := prov.ran(); !slices.Equal(ran, []string{"autopilot on"}) {
		t.Fatalf("commands = %q", ran)
	}
	waitUntil(t, "the generated title", func() bool { return summaryOf(t, m, sum.ID).Title == "Probe the release checks" })
	if reqs := prov.TitleRequests(); len(reqs) != 1 || reqs[0].Text != "check the release checks and report" {
		t.Fatalf("title requests = %+v", reqs)
	}
}

// The draft's path: the Thread is created in Autopilot with a budget and no
// prompt, and the first message follows as an ordinary send. The launch's
// `/autopilot on` is no message, so that send is titled (F-07).
func TestAutopilotDraftTitlesItsFirstSend(t *testing.T) {
	t.Parallel()
	prov := &commandProvider{Provider: agenttest.NewProvider("fake", titleCaps)}
	prov.SetModels(selectionModels(), nil)
	prov.SetCommands([]agentapi.Command{{Name: "autopilot", AllowDuringTurn: true}}, nil)
	m := startManager(t, openTestStore(t), prov)
	on := true
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"autopilot": on}, TitleModel: map[string]string{"fake": "a"}})
	noErr(t, err)
	project := addProject(t, m, t.TempDir())
	prov.SetTitleHook(func(context.Context, agentapi.TitleRequest) (string, error) { return "Probe the release checks", nil })
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Model: "a", Autopilot: true, Budget: &LaunchBudget{Credits: 5}})
	noErr(t, err)
	if ran := prov.ran(); !slices.Equal(ran, []string{"autopilot on"}) {
		t.Fatalf("commands = %q", ran)
	}
	sub, err := m.Submit(sum.ID, PromptRequest{Text: "check the release checks and report", RequestID: "00000000-0000-4000-8000-000000000001", Mode: ModeSend})
	noErr(t, err)
	if sub.Status != SubmissionAccepted {
		t.Fatalf("submission = %+v", sub)
	}
	waitUntil(t, "the generated title", func() bool { return summaryOf(t, m, sum.ID).Title == "Probe the release checks" })
	if reqs := prov.TitleRequests(); len(reqs) != 1 || reqs[0].Text != "check the release checks and report" {
		t.Fatalf("title requests = %+v", reqs)
	}
}
