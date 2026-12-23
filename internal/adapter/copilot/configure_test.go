package copilot

import (
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Configure replaces every setting: one left out goes back to its default.
func TestConfigure(t *testing.T) {
	p := &webProvider{}
	settings := agentapi.ProviderSettings{CustomModels: testCustom, AutoModeRecovery: true, GitRules: "Be brief.", ProviderCoAuthor: true}
	for range 2 { // a repeated one changes nothing
		p.Configure(settings)
		if rules, coauthor := p.git(); len(p.customModels()) != len(testCustom) || !p.autoRecovery.Load() || rules != "Be brief." || !coauthor {
			t.Fatalf("configured: %d models, recovery %t, rules %q, co-author %t", len(p.customModels()), p.autoRecovery.Load(), rules, coauthor)
		}
	}
	p.Configure(agentapi.ProviderSettings{})
	if rules, coauthor := p.git(); len(p.customModels()) != 0 || p.autoRecovery.Load() || rules != noAttribution || coauthor {
		t.Fatalf("cleared: %d models, recovery %t, rules %q, co-author %t", len(p.customModels()), p.autoRecovery.Load(), rules, coauthor)
	}
}
