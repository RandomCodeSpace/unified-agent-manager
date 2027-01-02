package copilot

import (
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Configure replaces every setting: one left out goes back to its default.
func TestConfigure(t *testing.T) {
	p := &webProvider{}
	settings := agentapi.ProviderSettings{CustomModels: testCustom, AutoModeRecovery: true, AgentPrompt: "Work well.", GitRules: "Be brief.", ProviderCoAuthor: true, HiddenModels: map[string][]string{agentapi.ProviderCopilot: {"luna"}}}
	for range 2 { // a repeated one changes nothing
		p.Configure(settings)
		if rules, coauthor := p.git(); len(p.customModels()) != len(testCustom) || !p.autoRecovery.Load() || rules != "Be brief." || !coauthor || len(p.hiddenModels()) != 1 || p.ownPrompt() != "Work well." {
			t.Fatalf("configured: %d models, recovery %t, rules %q, co-author %t", len(p.customModels()), p.autoRecovery.Load(), rules, coauthor)
		}
	}
	p.Configure(agentapi.ProviderSettings{})
	if rules, coauthor := p.git(); len(p.customModels()) != 0 || p.autoRecovery.Load() || rules != noAttribution || coauthor || len(p.hiddenModels()) != 0 || p.ownPrompt() != "" {
		t.Fatalf("cleared: %d models, recovery %t, rules %q, co-author %t", len(p.customModels()), p.autoRecovery.Load(), rules, coauthor)
	}
}
