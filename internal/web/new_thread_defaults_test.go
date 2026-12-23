package web

import (
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The cases of resolveTaskDefaults in web/packages/ui/src/api.ts.
func TestNewThreadDefaults(t *testing.T) {
	t.Parallel()
	models := []agentapi.Model{{ID: "first"}, {ID: "auto"}, {ID: "big", Efforts: []string{"high"}, ContextSizes: []agentapi.ContextSize{{ID: "long"}}}}
	off := ProviderInfo{Name: "off", Models: models}
	on := ProviderInfo{Name: "on", Available: true, Models: models, Capabilities: agentapi.Capabilities{ContextSize: true}}
	want := TaskDefaults{Provider: "on", Model: "big", Effort: "high", ContextSize: "long", Mode: "yolo"}
	for name, tc := range map[string]struct {
		providers []ProviderInfo
		s         Settings
		want      TaskDefaults
	}{
		"as set":                       {[]ProviderInfo{off, on}, Settings{TaskDefaults: want}, want},
		"nothing set":                  {[]ProviderInfo{off, on}, Settings{}, TaskDefaults{Provider: "on", Model: "auto", ContextSize: "default", Mode: "safe"}},
		"hidden model":                 {[]ProviderInfo{on}, Settings{TaskDefaults: want, HiddenModels: map[string][]string{"on": {"auto", "big"}}}, TaskDefaults{Provider: "on", Model: "first", ContextSize: "default", Mode: "yolo"}},
		"provider away":                {[]ProviderInfo{off, on}, Settings{TaskDefaults: TaskDefaults{Provider: "off", Model: "big", Effort: "low", ContextSize: "short"}}, TaskDefaults{Provider: "on", Model: "big", ContextSize: "default", Mode: "safe"}},
		"none available and no models": {[]ProviderInfo{{Name: "off"}}, Settings{}, TaskDefaults{Provider: "off", ContextSize: "default", Mode: "safe"}},
		"no provider":                  {nil, Settings{}, TaskDefaults{ContextSize: "default", Mode: "safe"}},
	} {
		if got := NewThreadDefaults(tc.providers, tc.s); got != tc.want {
			t.Errorf("%s = %+v, want %+v", name, got, tc.want)
		}
	}
}
