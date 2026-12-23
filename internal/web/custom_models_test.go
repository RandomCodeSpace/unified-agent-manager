package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// customProvider lists its custom models after its own, as the Copilot
// adapter does.
type customProvider struct {
	*agenttest.Provider
	mu  sync.Mutex
	got [][]agentapi.CustomModel
}

func (p *customProvider) Configure(s agentapi.ProviderSettings) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.got = append(p.got, s.CustomModels)
	list := []agentapi.Model{{ID: "own"}}
	for _, m := range s.CustomModels {
		list = append(list, agentapi.Model{ID: m.SelectionID(), Name: m.DisplayName, Efforts: m.Efforts, Media: &agentapi.Media{Images: m.Vision}})
	}
	p.SetModels(list, nil)
}

func (p *customProvider) last() []agentapi.CustomModel {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.got) == 0 {
		return nil
	}
	return p.got[len(p.got)-1]
}

var acme = store.WebCustomModel{Name: "acme", DisplayName: "Acme Coder", BaseURL: "https://llm.example/v1", ModelID: "coder", APIKeyEnv: "UAM_BYOM_TEST_ACME"}

func customModels(list ...store.WebCustomModel) *[]store.WebCustomModel { return &list }

func modelIDs(m *Manager, provider string) []string {
	var ids []string
	for _, info := range m.Providers() {
		if info.Name == provider {
			for _, mo := range info.Models {
				ids = append(ids, mo.ID)
			}
		}
	}
	return ids
}

// Custom models are validated, stored, handed to the provider, listed at
// once, and shown with whether the key variable is set, never its value.
func TestCustomModelsStoredListedAndRedacted(t *testing.T) {
	t.Setenv("UAM_BYOM_TEST_ACME", "acme-secret")
	st := openTestStore(t)
	prov := &customProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	m := startManager(t, st, prov)
	if got := modelIDs(m, "fake"); !slices.Equal(got, []string{"own"}) {
		t.Fatalf("models before = %v", got)
	}
	started, err := os.ReadFile(st.Path())
	noErr(t, err)
	for name, bad := range map[string]store.WebCustomModel{
		"slash name": {Name: "a/b", BaseURL: acme.BaseURL, ModelID: "m", APIKeyEnv: "UAM_BYOM_K"},
		"file url":   {Name: "a", BaseURL: "file:///etc/passwd", ModelID: "m", APIKeyEnv: "UAM_BYOM_K"},
		"env syntax": {Name: "a", BaseURL: acme.BaseURL, ModelID: "m", APIKeyEnv: "$HOME"},
		"env prefix": {Name: "a", BaseURL: acme.BaseURL, ModelID: "m", APIKeyEnv: "GITHUB_TOKEN"},
	} {
		if _, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(bad)}); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("%s: %v, want 400", name, err)
		}
	}
	if now, err := os.ReadFile(st.Path()); err != nil || string(now) != string(started) {
		t.Fatalf("a refused change wrote the store: %v", err)
	}
	unset := store.WebCustomModel{Name: "local", BaseURL: "http://127.0.0.1:9/v1", ModelID: "m", WireAPI: "responses", APIKeyEnv: "UAM_BYOM_TEST_UNSET"}
	got, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(acme, unset)})
	noErr(t, err)
	if len(got.CustomModels) != 2 || !got.CustomModels[0].KeyPresent || got.CustomModels[1].KeyPresent || got.CustomModels[0].APIKeyEnv != "UAM_BYOM_TEST_ACME" {
		t.Fatalf("settings = %+v", got.CustomModels)
	}
	if ids := modelIDs(m, "fake"); !slices.Equal(ids, []string{"own", "acme/coder", "local/m"}) {
		t.Fatalf("models after add = %v", ids)
	}
	if last := prov.last(); len(last) != 2 || last[0].APIKeyEnv != "UAM_BYOM_TEST_ACME" || last[1].WireAPI != "responses" {
		t.Fatalf("provider got %+v", last)
	}
	data, err := os.ReadFile(st.Path())
	noErr(t, err)
	if strings.Contains(string(data), "acme-secret") || !strings.Contains(string(data), `"UAM_BYOM_TEST_ACME"`) {
		t.Fatalf("stored = %s", data)
	}

	// A restart hands the stored models to the provider before its catalog loads.
	noErr(t, m.Shutdown(t.Context()))
	prov2 := &customProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	m2 := startManager(t, st, prov2)
	if ids := modelIDs(m2, "fake"); !slices.Equal(ids, []string{"own", "acme/coder", "local/m"}) {
		t.Fatalf("models after restart = %v", ids)
	}
	if got, err := m2.UpdateSettings(SettingsPatch{CustomModels: customModels()}); err != nil || got.CustomModels != nil || len(prov2.last()) != 0 {
		t.Fatalf("remove all = %+v, %v", got, err)
	}
	if ids := modelIDs(m2, "fake"); !slices.Equal(ids, []string{"own"}) {
		t.Fatalf("models after remove = %v", ids)
	}
}

func TestCustomModelsRoute(t *testing.T) {
	t.Setenv("UAM_BYOM_TEST_ACME", "acme-secret")
	ts := newTestServer(t, ServerConfig{Assets: frameAssets()})
	auth := withCookie(ts)
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, auth)
		if w.Code != want {
			t.Fatalf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	for _, body := range []string{`{"custom_models":null}`, `{"custom_models":{}}`, `{"custom_models":[{"name":"a","base_url":"https://x/v1?k=1","model_id":"m","api_key_env":"UAM_BYOM_K"}]}`} {
		patch(body, http.StatusBadRequest)
	}
	if got := patch(`{"custom_models":[{"name":"a","base_url":"https://x/v1","model_id":"m","api_key_env":"HOME"}]}`, http.StatusBadRequest); !strings.Contains(got, "UAM_BYOM_") {
		t.Fatalf("unprefixed key variable = %s", got)
	}
	// key_present is output only: a browser sending it back changes nothing.
	body := `{"custom_models":[{"name":"acme","display_name":"Acme Coder","base_url":"https://llm.example/v1","model_id":"coder","api_key_env":"UAM_BYOM_TEST_ACME","key_present":false}]}`
	want := `{"send_default":"steer","terminal":false,"custom_models":[{"name":"acme","display_name":"Acme Coder","base_url":"https://llm.example/v1","model_id":"coder","api_key_env":"UAM_BYOM_TEST_ACME","key_present":true}],"utility_daily_limit":400,"allow_all_launch":true,"spec_tools":true` + sddFirstDefaults + `}`
	if got := patch(body, http.StatusOK); got != want {
		t.Fatalf("PATCH = %s", got)
	}
	w := ts.do(http.MethodGet, "/api/settings", "", auth)
	if got := strings.TrimSpace(w.Body.String()); got != want || strings.Contains(got, "acme-secret") {
		t.Fatalf("GET = %s", got)
	}
	visionBody := strings.Replace(body, `"model_id":"coder"`, `"model_id":"coder","vision":true`, 1)
	visionWant := strings.Replace(want, `"model_id":"coder"`, `"model_id":"coder","vision":true`, 1)
	if got := patch(visionBody, http.StatusOK); got != visionWant {
		t.Fatalf("enable vision = %s", got)
	}
	if got := patch(body, http.StatusOK); got != want {
		t.Fatalf("disable vision = %s", got)
	}
	if got := patch(`{"custom_models":[]}`, http.StatusOK); got != `{"send_default":"steer","terminal":false,"utility_daily_limit":400,"allow_all_launch":true,"spec_tools":true`+sddFirstDefaults+`}` {
		t.Fatalf("remove = %s", got)
	}
}

func TestCustomModelEfforts(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := &customProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	m := startManager(t, st, prov)
	model, plain := acme, acme
	model.WireAPI, plain.WireAPI, plain.ModelID = "responses", "responses", "plain"
	model.Efforts = []string{"low", "xhigh"}
	settings, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(model, plain)})
	noErr(t, err)
	model.Efforts[0] = "high"
	snapshot := snapshotSettings(settings)
	snapshot.CustomModels[0].Efforts[0] = "high"
	if !slices.Equal(settings.CustomModels[0].Efforts, []string{"low", "xhigh"}) {
		t.Fatal("custom model settings share mutable efforts")
	}
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir()), Model: "acme/coder", Effort: "low"})
	noErr(t, err)
	if _, err := m.SetModel(sum.ID, nil, new("high"), nil); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("unlisted effort: %v", err)
	}
	sum, err = m.SetModel(sum.ID, nil, new("xhigh"), nil)
	noErr(t, err)
	if sum.Effort != "xhigh" {
		t.Fatalf("selected effort = %q", sum.Effort)
	}
	sum, err = m.SetModel(sum.ID, new("acme/plain"), nil, nil)
	noErr(t, err)
	if sum.Effort != "" {
		t.Fatalf("model with no levels inherited %q", sum.Effort)
	}
}

func TestCustomModelVisionControlsImageUploads(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := &customProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	m := startManager(t, st, prov)
	model := acme
	if _, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(model)}); err != nil {
		t.Fatal(err)
	}
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, t.TempDir()), Model: "acme/coder"})
	noErr(t, err)
	img := pngBytes(t)
	for _, vision := range []bool{false, true, false} {
		model.Vision = vision
		settings, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(model)})
		if err != nil || settings.CustomModels[0].Vision != vision || prov.last()[0].Vision != vision {
			t.Fatalf("vision %t: settings = %+v, error = %v", vision, settings, err)
		}
		cfg, err := st.Load()
		if err != nil || cfg.WebSettings.CustomModels[0].Vision != vision {
			t.Fatalf("stored vision %t: %+v, %v", vision, cfg.WebSettings, err)
		}
		_, err = m.Upload(sum.ID, "shot.png", img)
		if vision && err != nil || !vision && statusOf(err) != http.StatusBadRequest {
			t.Fatalf("upload with vision %t: %v", vision, err)
		}
		if _, err := m.Upload(sum.ID, "doc.pdf", pdfBytes); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("PDF with vision %t: %v", vision, err)
		}
	}
}

// Removing a custom model also stops hiding it and stops it titling Tasks,
// in the same change; other hidden models and title models stay.
func TestRemovedCustomModelLeavesHiddenAndTitle(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	caps := allCaps
	caps.Titles = true
	prov := &customProvider{Provider: agenttest.NewProvider("fake", caps)}
	m := startManager(t, st, prov)
	other := store.WebCustomModel{Name: "acme", BaseURL: acme.BaseURL, ModelID: "other", APIKeyEnv: acme.APIKeyEnv}
	if _, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(acme, other)}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.UpdateSettings(SettingsPatch{HiddenModels: map[string][]string{"fake": {"acme/coder", "acme/other"}}, TitleModel: map[string]string{"fake": "acme/coder"}}); err != nil {
		t.Fatal(err)
	}
	got, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(other)})
	noErr(t, err)
	if !slices.Equal(got.HiddenModels["fake"], []string{"acme/other"}) || got.TitleModel != nil {
		t.Fatalf("after removing acme/coder: hidden %v title %v", got.HiddenModels, got.TitleModel)
	}
	if _, err := m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "acme/other"}}); err != nil {
		t.Fatal(err)
	}
	got, err = m.UpdateSettings(SettingsPatch{CustomModels: customModels()})
	if err != nil || got.HiddenModels != nil || got.TitleModel != nil || got.CustomModels != nil {
		t.Fatalf("after removing all = %+v, %v", got, err)
	}
	cfg, err := st.Load()
	if err != nil || cfg.WebSettings.HiddenModels != nil || cfg.WebSettings.TitleModel != nil || cfg.WebSettings.CustomModels != nil {
		t.Fatalf("stored = %+v, %v", cfg.WebSettings, err)
	}
}

// keyedProvider refuses custom model selections while its key is missing,
// as the Copilot adapter does; nothing reaches a model.
type keyedProvider struct {
	*customProvider
	missing atomic.Bool
}

func (p *keyedProvider) Open(ctx context.Context, req agentapi.OpenRequest) (agentapi.Conversation, error) {
	c, err := p.customProvider.Open(ctx, req)
	if err != nil {
		return nil, err
	}
	return keyedConv{Conversation: c, p: p}, nil
}

type keyedConv struct {
	agentapi.Conversation
	p *keyedProvider
}

func (c keyedConv) SetModel(ctx context.Context, model, effort, size string) error {
	if strings.Contains(model, "/") && c.p.missing.Load() {
		return errors.New("custom model " + model + " needs its API key in the environment variable UAM_BYOM_TEST_ACME, which is not set")
	}
	return c.Conversation.SetModel(ctx, model, effort, size)
}

// A Task whose custom model's key is missing fails to open and says why. It
// recovers on the next prompt, either after a switch to another model or
// once the key is set and the service restarted: that prompt reopens it
// explicitly, the failure clears, and the prompt is sent once.
func TestTaskRecoversFromMissingCustomModelKey(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	switched, restarted := mustUUID(t), mustUUID(t)
	now := time.Now().UTC()
	for _, id := range []string{switched, restarted} {
		seedLegacyWebRecord(t, st, id, t.TempDir(), &store.WebState{Turn: StateCompleted, UpdatedAt: now, Model: "acme/coder"})
	}
	newProv := func(missing bool) *keyedProvider {
		p := &keyedProvider{customProvider: &customProvider{Provider: agenttest.NewProvider("fake", allCaps)}}
		p.AddConversation("conv_"+switched[:8], nil)
		p.AddConversation("conv_"+restarted[:8], nil)
		p.missing.Store(missing)
		return p
	}
	prov := newProv(true)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	for _, id := range []string{switched, restarted} {
		if _, err := m.Submit(id, PromptRequest{Text: "hello", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
			t.Fatal(err)
		}
		if d := detail(t, m, id); d.State != StateFailed || !strings.Contains(d.StateDetail, "UAM_BYOM_TEST_ACME") {
			t.Fatalf("open without the key: %s %q", d.State, d.StateDetail)
		}
	}

	// Switching to an account model is stored while the Task is closed; the
	// old failure shows until the next prompt reopens it.
	if _, err := m.SetModel(switched, setting("own"), nil, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := m.Submit(switched, PromptRequest{Text: "again", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	conv := prov.Last()
	if d := detail(t, m, switched); d.State == StateFailed || d.StateDetail != "" || d.Model != "own" || len(conv.Sends()) != 1 || !slices.Equal(conv.ModelSets(), []string{"own"}) {
		t.Fatalf("after the switch: %s %q model %s sends %d sets %q", d.State, d.StateDetail, d.Model, len(conv.Sends()), conv.ModelSets())
	}
	noErr(t, m.Shutdown(context.Background()))

	// With the key set and the service restarted, the failed Task stays
	// failed until the next prompt, which reopens it on its custom model.
	prov = newProv(false)
	m = startManager(t, st, prov)
	noErr(t, m.View(context.Background(), restarted))
	if d := detail(t, m, restarted); d.State != StateFailed {
		t.Fatalf("a failed Task reopened for a viewer: %s", d.State)
	}
	if _, err := m.Submit(restarted, PromptRequest{Text: "again", RequestID: mustUUID(t), Mode: ModeSend}); err != nil {
		t.Fatal(err)
	}
	conv = prov.Last()
	if d := detail(t, m, restarted); d.State == StateFailed || d.StateDetail != "" || len(conv.Sends()) != 1 || !slices.Equal(conv.ModelSets(), []string{"acme/coder"}) {
		t.Fatalf("after restart with the key: %s %q sends %d sets %q", d.State, d.StateDetail, len(conv.Sends()), conv.ModelSets())
	}
}

// A saved key the service cannot decrypt reaches the provider as a key
// error, so a turn on that model says so instead of naming an unset
// environment variable.
func TestUnreadableCustomKeyReachesProvider(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	model := acme
	model.APIKeyEnv, model.APIKey = "", "fixture-direct-key"
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebSettings.CustomModels = []store.WebCustomModel{model}
		return nil
	}))
	key := filepath.Join(filepath.Dir(st.Path()), "byom.key")
	noErr(t, os.Rename(key, key+".aside"))
	prov := &customProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	startManager(t, st, prov)
	if got := prov.last(); len(got) != 1 || got[0].APIKey != "" || got[0].KeyError == "" {
		t.Fatalf("provider got %+v", got)
	}
}

func TestCustomModelsKeepUnreadableKey(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	model := acme
	model.APIKeyEnv, model.APIKey = "", "fixture-direct-key"
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebSettings.CustomModels = []store.WebCustomModel{model}
		return nil
	}))
	key := filepath.Join(filepath.Dir(st.Path()), "byom.key")
	noErr(t, os.Rename(key, key+".aside"))
	m := startManager(t, st)
	model.APIKey = ""
	other := acme
	other.Name = "other"
	view, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(model, other)})
	noErr(t, err)
	if len(view.CustomModels) != 2 || view.CustomModels[0].KeyPresent || view.CustomModels[0].KeyError == "" {
		t.Fatal("missing key was not reported after adding another provider")
	}
	noErr(t, os.Rename(key+".aside", key))
	cfg, err := st.Load()
	noErr(t, err)
	if got := cfg.WebSettings.CustomModels; len(got) != 2 || got[0].APIKey != "fixture-direct-key" {
		t.Fatal("saved key did not recover after restoring the key file")
	}
}

// The UI never receives saved key values, including when it saves an unrelated
// model change. A replacement key must still reach the adapter and disk.
func TestCustomModelsDirectKeyLifecycle(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := &customProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	m := startManager(t, st, prov)
	model := acme
	model.APIKeyEnv, model.APIKey = "", "fixture-direct-key"
	save := func(c store.WebCustomModel) Settings {
		t.Helper()
		view, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(c)})
		noErr(t, err)
		data, err := json.Marshal(view)
		noErr(t, err)
		if strings.Contains(string(data), "fixture-direct") || strings.Contains(string(data), `"api_key":`) {
			t.Fatal("settings exposed a direct key")
		}
		return view
	}
	if !save(model).CustomModels[0].KeyPresent {
		t.Fatal("saved key not reported available")
	}
	info, err := os.Stat(st.Path())
	noErr(t, err)
	if info.Mode().Perm() != 0600 {
		t.Fatalf("store permissions = %o", info.Mode().Perm())
	}
	if prov.last()[0].APIKey != model.APIKey {
		t.Fatal("adapter did not receive direct key")
	}
	model.APIKey = ""
	model.DisplayName = "Renamed display"
	save(model)
	if prov.last()[0].APIKey != "fixture-direct-key" {
		t.Fatal("editing discarded the saved key")
	}
	model.APIKey = "fixture-direct-replacement"
	save(model)
	if prov.last()[0].APIKey != model.APIKey {
		t.Fatal("key replacement did not reach adapter")
	}
	noErr(t, m.Shutdown(t.Context()))
	prov2 := &customProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	m = startManager(t, st, prov2)
	if prov2.last()[0].APIKey != model.APIKey {
		t.Fatal("restart lost the saved key")
	}
	// A saved credential cannot be silently forwarded to a changed endpoint.
	model.APIKey, model.BaseURL = "", "https://another.example/v1"
	if _, err := m.UpdateSettings(SettingsPatch{CustomModels: customModels(model)}); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("changed endpoint without key = %v", err)
	}
	model.BaseURL, model.APIKeyEnv = acme.BaseURL, acme.APIKeyEnv
	save(model)
	cfg, err := st.Load()
	noErr(t, err)
	if cfg.WebSettings.CustomModels[0].APIKey != "" || prov2.last()[0].APIKey != "" {
		t.Fatal("switching to environment retained direct key")
	}
}

func TestCustomModelsDirectKeyRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Assets: frameAssets()})
	auth := withCookie(ts)
	body := `{"custom_models":[{"name":"direct","base_url":"https://llm.example/v1","model_id":"m","api_key":"fixture-route-key"}]}`
	for _, method := range []string{http.MethodPatch, http.MethodGet} {
		request := body
		if method == http.MethodGet {
			request = ""
		}
		w := ts.do(method, "/api/settings", request, auth)
		if w.Code != http.StatusOK {
			t.Fatalf("%s status = %d", method, w.Code)
		}
		if strings.Contains(w.Body.String(), "fixture-route-key") || strings.Contains(w.Body.String(), `"api_key":`) {
			t.Fatal("route exposed key")
		}
		if !strings.Contains(w.Body.String(), `"key_present":true`) {
			t.Fatal("route did not report saved key")
		}
	}
}
