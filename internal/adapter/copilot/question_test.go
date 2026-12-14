package copilot

import (
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
)

// A question is bare when no sentence of it states anything: a fact before
// it, after it or on its own line says why it asks; a path's dot, a short
// fragment and a second question do not.
func TestBareQuestion(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		text string
		bare bool
	}{
		{"Which region should I analyse?", true},
		{"Should I delete reports/low_stock.txt?", true},
		{"May I run `echo done && date` now?", true},
		{"Should I keep it? Or delete it?", true},
		{"Folder empty. Which format?", true},
		{"Which tests should I run? (Choose any that apply)", true},
		{"", true},
		{"The folder is empty, so there is no config to copy. Which export format should payouts use?", false},
		{"The old job left reports/low_stock.txt and nothing reads it.\nShould I delete it?", false},
		{"Which format should exports use? Finance reads CSV today.", false},
		{"Two jobs write the same file: which one should keep it?", false},
		{"I need the region to scope the analysis; which region should I analyse?", false},
	} {
		if got := bareQuestion(tc.text); got != tc.bare {
			t.Errorf("bareQuestion(%q) = %v, want %v", tc.text, got, tc.bare)
		}
	}
}

// A bare question gets uam's automatic answer once, with what to add, and
// never reaches the owner; the agent's next question goes to the owner
// whatever it says, and a question with its reason is never sent back.
func TestABareQuestionIsSentBackOnce(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	resp, err := c.askUser(copilot.UserInputRequest{Question: "Which export format?", Choices: []string{"CSV", "Parquet"}}, copilot.UserInputInvocation{})
	if err != nil || resp.Answer != bareQuestionNote || !resp.WasFreeform || resp.DecisionContext != nil {
		t.Fatalf("bare question = %+v, %v", resp, err)
	}
	c.mu.Lock()
	pending := len(c.pending)
	c.mu.Unlock()
	if pending != 0 {
		t.Fatalf("the owner was asked: %d pending", pending)
	}
	if note := c.sendBareQuestionBack("Which export format?"); note != "" {
		t.Fatalf("the second bare question was sent back again")
	}
	if note := c.sendBareQuestionBack("The folder is empty, so there is no config to copy. Which export format?"); note != "" {
		t.Fatalf("a question with its reason was sent back")
	}
	if note := c.sendBareQuestionBack("Which export format?"); note != bareQuestionNote {
		t.Fatalf("a later bare question went through")
	}
}
