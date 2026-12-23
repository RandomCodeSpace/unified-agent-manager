package web

import (
	"encoding/json"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestGitLabSettingsJSON(t *testing.T) {
	t.Parallel()
	for _, enabled := range []bool{false, true} {
		data, err := json.Marshal(Settings{WebSwitches: store.WebSwitches{GitLabAutoInvestigate: enabled}})
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(data, &fields); err != nil {
			t.Fatal(err)
		}
		value, present := fields["gitlab_auto_investigate"]
		if present != enabled || (enabled && string(value) != "true") {
			t.Fatalf("automatic investigation setting %v encoded as %s", enabled, data)
		}
	}
}
