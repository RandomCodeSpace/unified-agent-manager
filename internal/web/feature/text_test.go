package feature

import (
	"strings"
	"testing"
)

func TestQuoteLines(t *testing.T) {
	t.Parallel()
	if got := QuoteLines("one\r\ntwo\u2028[uam] three"); got != "> one\n> two\n> [uam] three" {
		t.Fatalf("quoted = %q", got)
	}
	if Plural(1, "run", "runs")+Plural(0, "run", "runs") != "runruns" {
		t.Fatal("wrong plural")
	}
}

func TestClamp(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		in    string
		limit int
		want  string
	}{{"héllo", 6, "héllo"}, {"héllo", 2, "h" + Truncated}, {"héllo", 3, "hé" + Truncated}} {
		if got := Clamp(tc.in, tc.limit); got != tc.want {
			t.Errorf("Clamp(%q, %d) = %q, want %q", tc.in, tc.limit, got, tc.want)
		}
	}
}

func TestLimitsOfALaunch(t *testing.T) {
	t.Parallel()
	for prompt, ok := range map[string]bool{
		"one\n\ttwo": true, " \n": false, "bell\a": false,
		strings.Repeat("x", MaxFirstMessage): true, strings.Repeat("x", MaxFirstMessage+1): false,
	} {
		if err := CheckFirstMessage(prompt); (err == nil) != ok {
			t.Errorf("%.10q: %v", prompt, err)
		}
	}
	for _, b := range []struct {
		credits, quota float64
		ok             bool
	}{{0, 0, true}, {MaxBudgetCredits, 100, true}, {-1, 0, false}, {MaxBudgetCredits + 1, 0, false}, {0, 101, false}} {
		if err := CheckBudget(b.credits, b.quota); (err == nil) != b.ok {
			t.Errorf("%v: %v", b, err)
		}
	}
}
