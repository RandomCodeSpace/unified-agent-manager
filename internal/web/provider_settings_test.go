package web

import (
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// configuredProvider records each Configure.
type configuredProvider struct {
	*agenttest.Provider
	mu  sync.Mutex
	got []agentapi.ProviderSettings
}

func (p *configuredProvider) Configure(s agentapi.ProviderSettings) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.got = append(p.got, s)
}

func (p *configuredProvider) take() []agentapi.ProviderSettings {
	p.mu.Lock()
	defer p.mu.Unlock()
	got := p.got
	p.got = nil
	return got
}

// The provider gets the whole of the saved settings once at start and once
// per change: a change of one keeps the others, with the saved keys. A
// change that saves nothing gives nothing.
func TestProvidersGetTheSavedSettings(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	keyed := acme
	keyed.APIKeyEnv, keyed.APIKey, keyed.Efforts = "", "a-saved-key", []string{"low"}
	decides := store.WebCustomModel{Name: "judge", BaseURL: "https://judge.example/v1", ModelID: "d", Role: "decision", APIKeyEnv: "UAM_BYOM_TEST_JUDGE"}
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebSettings.CustomModels = []store.WebCustomModel{keyed, decides}
		cfg.WebSettings.AutoModeRecovery = true
		cfg.WebSettings.CommitPrompt = "One line."
		return nil
	}))
	check := func(when string, got []agentapi.ProviderSettings, recovery, coAuthor bool, rule string) {
		t.Helper()
		if len(got) != 1 {
			t.Fatalf("%s: configured %d times", when, len(got))
		}
		s := got[0]
		// A decision model is not for conversations.
		if len(s.CustomModels) != 1 || s.CustomModels[0].SelectionID() != "acme/coder" || s.CustomModels[0].APIKey != "a-saved-key" || !slices.Equal(s.CustomModels[0].Efforts, []string{"low"}) {
			t.Errorf("%s: custom models %d", when, len(s.CustomModels))
		}
		if s.AutoModeRecovery != recovery || s.ProviderCoAuthor != coAuthor || !strings.HasPrefix(s.GitRules, "Commit messages:\n"+rule+"\n") {
			t.Errorf("%s: recovery %t, co-author %t, rules %.60q", when, s.AutoModeRecovery, s.ProviderCoAuthor, s.GitRules)
		}
	}
	prov := &configuredProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	m := startManager(t, st, prov)
	check("start", prov.take(), true, false, "One line.")
	for _, step := range []struct {
		when               string
		patch              SettingsPatch
		recovery, coAuthor bool
		rule               string
	}{
		{"commit prompt", SettingsPatch{CommitPrompt: new("Two lines.")}, true, false, "Two lines."},
		{"co-author", SettingsPatch{CoAuthor: &store.WebCoAuthor{Enabled: true}}, true, true, "Two lines."},
		{"recovery off", SettingsPatch{Switches: map[string]bool{"auto_mode_recovery": false}}, false, true, "Two lines."},
		{"another setting", SettingsPatch{BranchPrefix: new("team/")}, false, true, "Two lines."},
	} {
		_, err := m.UpdateSettings(step.patch)
		noErr(t, err)
		check(step.when, prov.take(), step.recovery, step.coAuthor, step.rule)
	}
	_, err := m.UpdateSettings(SettingsPatch{BranchPrefix: new("team/")})
	noErr(t, err)
	if got := prov.take(); len(got) != 0 {
		t.Fatalf("no change configured %d times", len(got))
	}
	// The instructions for the main agent count only while their switch is on.
	for _, step := range []struct {
		patch SettingsPatch
		want  string
	}{
		{SettingsPatch{AgentPrompt: new("Work well.")}, ""},
		{SettingsPatch{Switches: map[string]bool{"own_prompt": true}}, "Work well."},
		{SettingsPatch{AgentPrompt: new("")}, defaultAgentPrompt},
		{SettingsPatch{Switches: map[string]bool{"own_prompt": false}}, ""},
	} {
		_, err := m.UpdateSettings(step.patch)
		noErr(t, err)
		if got := prov.take(); len(got) != 1 || got[0].AgentPrompt != step.want {
			t.Errorf("%+v: configured %d times, want the text %.40q", step.patch, len(got), step.want)
		}
	}
}
