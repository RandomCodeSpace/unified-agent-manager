package web

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Subagent names. What the agent says its subagent does, which Copilot asks
// for in three to five words, names it; the subagent's own name stays when
// that is missing or too long for a name. No model is asked.
const (
	// maxSubagentLabelRunes bounds a name; maxSubagentLabelWords its words.
	maxSubagentLabelRunes = 48
	maxSubagentLabelWords = 6
)

// subagentLabel is the name in a subagent's description: its first line, in
// sentence case unless it starts with a code name (uam_send, .env). "" when
// it is empty or longer than a name, such as what a kind of agent is for.
func subagentLabel(description string) string {
	words := strings.Fields(firstLine(strings.TrimSpace(description)))
	label := strings.TrimRight(strings.Join(words, " "), ".,:; ")
	if label == "" || len(words) > maxSubagentLabelWords || utf8.RuneCountInString(label) > maxSubagentLabelRunes {
		return ""
	}
	if first, size := utf8.DecodeRuneInString(label); !strings.ContainsAny(words[0], "_.") {
		label = string(unicode.ToUpper(first)) + label[size:]
	}
	return label
}

// loadSubagentLabels keeps the names an earlier uam saved, which its Utility
// model gave, that are still names.
func loadSubagentLabels(stored map[string]string) map[string]string {
	var out map[string]string
	for id, label := range stored {
		if id != "" && label != "" && subagentLabel(label) == label {
			if out == nil {
				out = map[string]string{}
			}
			out[id] = label
		}
	}
	return out
}

// loadSubagentModes keeps the saved permissions that this uam knows.
func loadSubagentModes(stored map[string]store.Mode) map[string]store.Mode {
	var out map[string]store.Mode
	for id, mode := range stored {
		if id != "" && (mode == store.ModeSafe || mode == store.ModeAssisted || mode == store.ModeYolo) {
			if out == nil {
				out = map[string]store.Mode{}
			}
			out[id] = mode
		}
	}
	return out
}
