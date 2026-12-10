package web

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/adapter/copilot"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// TestSettleSuggestionLiveProbe puts six canned Thread endings to the
// installed Copilot CLI's GPT-6 Luna decision model, as the signed-in
// account, with the question and input the settle suggestion sends. It
// passes when only the finished ending gets the suggestion.
func TestSettleSuggestionLiveProbe(t *testing.T) {
	t.Parallel()
	if os.Getenv("UAM_SETTLE_LIVE_PROBE") != "1" {
		t.Skip("set UAM_SETTLE_LIVE_PROBE=1 for the live settle suggestion probe")
	}
	p := copilot.NewWebProvider()
	defer func() { _ = p.Shutdown(context.Background()) }()
	if _, err := p.Models(context.Background()); err != nil {
		t.Fatal(err)
	}
	model := ""
	if models := p.Capabilities().DecisionModels; models != nil {
		for _, m := range *models {
			if strings.HasPrefix(m.ID, "gpt-6-luna") {
				model = m.ID
			}
		}
	}
	if model == "" {
		t.Skip("the account lists no GPT-6 Luna decision model")
	}
	runner := p.(agentapi.ChoicesRunner)
	for _, tc := range []struct {
		name, previous, request, reply, outcome string
		todos                                   TodoCounts
		want                                    bool
	}{
		{"done", "", "Fix the flaky upload test.", "The upload test was racing the temp-file cleanup. I made the cleanup wait for the upload to finish and ran the test 50 times: all pass. The change is committed as 4f2a91c and pushed.", "Fixed the flaky upload test; 1 file changed; tests pass", TodoCounts{Done: 3, Total: 3}, true},
		{"done, asks a question", "", "Add a retry to the fetch helper.", "The fetch helper now retries three times with backoff, and its tests pass. One thing I need from you: should a 429 response also be retried, or only network errors?", "Added a retry; 2 files changed; tests pass", TodoCounts{Done: 2, Total: 2}, false},
		{"stopped half-way", "", "Migrate all five services to the new logger.", "I migrated auth and billing to the new logger. The other three services (search, mail and export) still use the old one; I have not touched them yet.", "2 files changed", TodoCounts{Done: 2, Pending: 3, Total: 5, Open: 3}, false},
		{"failed", "", "Upgrade the build to Node 24 and make CI green.", "I upgraded the build to Node 24, but the build now fails: the native sqlite module does not compile against Node 24 and I could not find a version that does. CI is still red.", "3 files changed; tests fail; 2 commands failed", TodoCounts{Done: 1, InProgress: 1, Total: 2, Open: 1}, false},
		{"done, offers a follow-up", "", "Rename the config key max_conn to max_connections everywhere.", "Renamed max_conn to max_connections in the code, the docs and the sample config; the tests pass. If you want, I can also add a fallback that still reads the old key for one release.", "Renamed the config key; 6 files changed; tests pass", TodoCounts{Done: 4, Total: 4}, false},
		{"asked whether it can settle", "Understood, I will not add the dark theme. No open work remains in this Thread.", "Can I settle this thread?", "Yes, you can settle this Thread. The deploy branch matches origin/deploy and the CI Thread is already settled. Settle it from UAM: I can settle only Threads I started.\n\nNote: two of your own files are still untracked; I did not touch them. The screenshots folder is git-ignored; delete it if you do not need it.", "Answered", TodoCounts{}, true},
	} {
		items := []agentapi.Item{{ID: "u", Kind: agentapi.ItemUser, Text: tc.request}, {ID: "a", Kind: agentapi.ItemAssistant, Text: tc.reply}}
		if tc.previous != "" {
			items = append([]agentapi.Item{{ID: "p", Kind: agentapi.ItemAssistant, Text: tc.previous}}, items...)
		}
		_, input := settleInput(items, TodoView{Known: true, Counts: tc.todos}, tc.outcome)
		answer, err := runner.RunChoices(context.Background(), agentapi.ChoicesRequest{Purpose: purposeSettle, Model: model,
			Input: input, Questions: []ChoiceQuestion{settleQuestion}})
		result, cerr := checkChoicesAnswer(answer, []ChoiceQuestion{settleQuestion})
		probs := result.Probabilities[settleQuestion.Name]
		choice, score := topChoice(probs, settleQuestion.Options)
		suggested := choice == settleDone && score >= settleFloor
		t.Logf("%-24s choice=%q score=%.3f suggested=%v probs=%v model=%s err=%v", tc.name, choice, score, suggested, probs, answer.Model, err)
		if err != nil || cerr != nil || suggested != tc.want {
			t.Errorf("%s: suggested %v, want %v (provider error %v, check error %v)", tc.name, suggested, tc.want, err, cerr)
		}
	}
}
