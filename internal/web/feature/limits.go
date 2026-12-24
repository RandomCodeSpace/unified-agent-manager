package feature

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode"
)

const (
	// MaxNameRunes bounds the name of a Thread.
	MaxNameRunes = 120
	// MaxDetailRunes bounds the reason that a page shows with a state.
	MaxDetailRunes = 300
	// MaxFirstMessage bounds the first message of a Thread that the owner does
	// not send, in bytes.
	MaxFirstMessage = 16 << 10
	// MaxBudgetCredits bounds a Thread's credit budget.
	MaxBudgetCredits = 1_000_000
)

// CheckFirstMessage refuses a first message that is blank, longer than
// MaxFirstMessage bytes, or holds a control character other than a newline or
// a tab.
func CheckFirstMessage(prompt string) error {
	switch {
	case strings.TrimSpace(prompt) == "":
		return errors.New("prompt is required")
	case len(prompt) > MaxFirstMessage:
		return fmt.Errorf("prompt is longer than %d bytes", MaxFirstMessage)
	case strings.ContainsFunc(prompt, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return errors.New("prompt has a control character; only newlines and tabs may be used")
	}
	return nil
}

// CheckBudget refuses limits no budget can have.
func CheckBudget(credits, quotaPercent float64) error {
	if !(credits >= 0 && credits <= MaxBudgetCredits) || !(quotaPercent >= 0 && quotaPercent <= 100) {
		return Errorf(http.StatusBadRequest, "budget credits must be 0 to %d and quota_percent 0 to 100", MaxBudgetCredits)
	}
	return nil
}
