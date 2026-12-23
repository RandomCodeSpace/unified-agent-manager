package cli

import (
	"bytes"
	"strings"
	"testing"
)

// The codes of "tools.bash=67947\ntools.view=41448\nuam.settle=260\n", as
// web/packages/ui/src/lib/statsCodes.ts writes them.
const statsLines = "tools.bash=67947\ntools.view=41448\nuam.settle=260\n"

var statsCodes = []string{
	"UAM1:1/4:4O59CQ0D5EN9+T5JCM:",
	"UAM1:2/4:9O6-Q63AT.509YIV2L:",
	"UAM1:3/4:DYR/43UBJLAED-4UQT:",
	"UAM1:4/4:H8L1$I$$KEG3W93V50:",
}

func TestStatsReadGivesTheLinesBack(t *testing.T) {
	inOrder := strings.Join(statsCodes, "\n")
	for name, text := range map[string]string{
		"in order":              inOrder,
		"in another order":      statsCodes[2] + "\n" + statsCodes[0] + " \r\n" + statsCodes[3] + "\n" + statsCodes[1],
		"one after the other":   strings.Join(statsCodes, ""),
		"with words and a copy": "scanned:\n" + inOrder + "\n" + statsCodes[1] + "\n",
	} {
		t.Run(name, func(t *testing.T) {
			var out bytes.Buffer
			if err := runStats([]string{"read"}, strings.NewReader(text), &out); err != nil {
				t.Fatal(err)
			}
			if out.String() != statsLines {
				t.Errorf("lines = %q", out.String())
			}
		})
	}
}

func TestStatsReadSaysWhatIsWrong(t *testing.T) {
	first := statsCodes[0]
	for _, tc := range []struct{ name, text, want string }{
		{"nothing", "hello", "no code of the session stats"},
		{"one is missing", strings.Join(statsCodes[:2], "\n") + "\n" + statsCodes[3], "code 3 of 4 is missing"},
		{"the end of one is cut", first[:len(first)-2] + "\n" + strings.Join(statsCodes[1:], "\n"), "no whole code"},
		{"no place", "UAM1:x/4:ABC:", "no whole code"},
		{"other sets", "UAM1:1/2:ABC:\nUAM1:2/3:ABC:", "no whole code"},
		{"a letter that no code has", "UAM1:1/1:AbC:", "is in no code"},
		{"three digits above two bytes", "UAM1:1/1::::", "lost or changed"},
		{"a digit alone", "UAM1:1/1:A:", "lost or changed"},
		{"parts of other stats", strings.Join(statsCodes[:3], "\n") + "\nUAM1:4/4:QED:", "do not belong together"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var out bytes.Buffer
			err := runStats([]string{"read"}, strings.NewReader(tc.text), &out)
			if err == nil || !strings.Contains(err.Error(), tc.want) || out.Len() != 0 {
				t.Errorf("err = %v, out = %q, want %q", err, out.String(), tc.want)
			}
		})
	}
	for _, args := range [][]string{nil, {"write"}, {"read", "file"}} {
		if err := runStats(args, strings.NewReader(""), &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "usage") {
			t.Errorf("%q: err = %v", args, err)
		}
	}
}
