package web

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

// The memory pin without a model (memory.go): the owner's own messages that no
// note job has read, because it failed, came too late or could not run.

const (
	ownerWordsHead = "\nThe owner's own messages from before the compaction, word for word, newest first. Keep to the rules and decisions in them. What they ask for can be done already, and a newer message goes before an older one:\n"
	recordsHead    = "\nuam's records:\n"
	// maxOwnerMessages bounds the messages that one pin looks at, and
	// maxOwnerText the bytes it reads of each: Manager.mu is held meanwhile.
	maxOwnerMessages = 200
	maxOwnerText     = 4 << 10
	// minCarriedRunes is the shortest message that a summary can have: "use
	// pnpm" is also in "do not use pnpm", and costs little to say again.
	minCarriedRunes = 30
)

// ownerWord is a message of the owner's, its spaces evened and clipped as a
// quote is.
type ownerWord struct {
	text string
	at   time.Time
}

var (
	// uamPromptLeads start the prompts uam writes. The turn's timing names most
	// of them too, but not one of an older version, nor one that joined a turn.
	uamPromptLeads = []string{"[uam", budgetWrapLead, strings.TrimSuffix(retryPrompt, "%s."), "UAM restarted ", "Ship this work. Commit everything ", pipelinePromptLead}
	// uamAddedRE is what uam adds below the owner's text: a routine's event, or
	// the issue a Thread started from, which can be of another project.
	uamAddedRE = regexp.MustCompile(`(?s)\n\n(?:\[uam\] |## \S+ issue \S*#\d+\n).*$`)
	// commandRE is a slash command, not a path, or a "!" command.
	commandRE = regexp.MustCompile(`^(?:/[A-Za-z][\w:.-]*(?:\s|$)|!\S)`)
	// answerWords say nothing without the question they answer.
	answerWords = wordSet("yes y yep yeah no n nope ok okay go on ahead continue proceed do it that this so please thanks thank you sure fine good great perfect nice cool right correct agreed approved lgtm done next now looks sounds works and")
)

// ownerStartedLocked reports whether it is sure that the owner wrote the first
// message of s: no agent, routine or investigation started it. A branch, and a
// message that runs again, have it from another Thread, so that one tells. The
// caller holds mu.
func (m *Manager) ownerStartedLocked(s *webSession) bool {
	source := s.origin.rerunOf
	if s.origin.fork != nil {
		source = s.origin.fork.SourceTaskID
	}
	if source != "" {
		from := m.sessions[source]
		if from == nil || from.origin.fork != nil || from.origin.rerunOf != "" || !from.ownerAgent("") {
			return false
		}
	}
	return s.ownerAgent("")
}

// ownerWordsLocked are the owner's messages to the main agent of s up to until
// that no note job has read and summary does not have word for word, each once
// and newest first, about as many as fill a pin. Left out is all that the owner
// may not have written, commands, and answers that say nothing by themselves.
// The caller holds mu.
func (m *Manager) ownerWordsLocked(s *webSession, until time.Time, summary string) []ownerWord {
	owners := map[string]bool{} // by a turn's message: is it the owner's
	for _, t := range s.turn.timings {
		owners[t.UserItemID] = t.Origin == turnOriginNames[turnOwner] && t.UAMPrompt == ""
	}
	for _, p := range s.peers.steeredItems {
		owners[p.ID] = false
	}
	// Of a cut record the first item is a later message.
	if !s.items.truncated && !m.ownerStartedLocked(s) {
		first := slices.IndexFunc(s.items.all, func(it agentapi.Item) bool { return it.AgentID == "" && it.Kind == agentapi.ItemUser })
		if first >= 0 {
			owners[s.items.all[first].ID] = false
		}
	}
	since, summary := s.memory.readTo(), foldText(summary)
	seen := map[string]bool{}
	var out []ownerWord
	for i, looked, size := len(s.items.all)-1, 0, 0; i >= 0 && looked < maxOwnerMessages && size < maxMemoryPinBytes; i-- {
		it := s.items.all[i]
		if it.AgentID != "" || it.Kind != agentapi.ItemUser {
			continue
		}
		looked++
		// A message without a turn of its own joined one, or is older than the
		// turns uam knows: ownerText tells uam's prompts from it.
		if owner, known := owners[it.ID]; known && !owner || !ownerMessage(it) || it.SteerStatus == agentapi.SteerNotDelivered || it.Time.After(until) || !it.Time.After(since) {
			continue
		}
		text := clipRunes(ownerText(it.Text), maxQuoteRunes)
		if text == "" || seen[text] || utf8.RuneCountInString(text) >= minCarriedRunes && strings.Contains(summary, foldText(strings.TrimSuffix(text, "…"))) {
			continue
		}
		seen[text] = true
		size += len(text)
		out = append(out, ownerWord{text: text, at: it.Time})
	}
	return out
}

// foldText is text with its spaces evened and without capitals.
func foldText(text string) string { return strings.ToLower(strings.Join(strings.Fields(text), " ")) }

// ownerText is what the owner wrote of a message, on one line: "" when it is a
// prompt of uam's, a command, or an answer that says nothing by itself. Of a long
// message it reads the start.
func ownerText(text string) string {
	if own, choice := speckit.Split(text); choice != "" {
		text = own
	}
	if len(text) > maxOwnerText {
		text = strings.ToValidUTF8(text[:maxOwnerText], "")
	}
	text = strings.Join(strings.Fields(uamAddedRE.ReplaceAllString(text, "")), " ")
	if text == defaultIssueInstruction || commandRE.MatchString(text) {
		return ""
	}
	for _, lead := range uamPromptLeads {
		if strings.HasPrefix(text, lead) {
			return ""
		}
	}
	for _, w := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != '\'' && r != '’' }) {
		if !answerWords[w] {
			return text
		}
	}
	return ""
}

// readTo is the time of the newest item that a note job has read. After a
// restart the newest note tells it.
func (memory *threadMemory) readTo() time.Time {
	to := memory.through
	for _, n := range memory.notes {
		if n.At.After(to) {
			to = n.At
		}
	}
	return to
}

// unread are the texts of words that no note job has read meanwhile.
func (memory *threadMemory) unread(words []ownerWord) []string {
	since := memory.readTo()
	var out []string
	for _, w := range words {
		if w.at.After(since) {
			out = append(out, w.text)
		}
	}
	return out
}

// writeOwnerWords writes the newest of words that fit in the pin beside facts,
// which keep at most half of it, and returns how many it wrote.
func writeOwnerWords(b *strings.Builder, words []string, facts string) int {
	room := maxMemoryPinBytes - b.Len() - len(ownerWordsHead) - min(len(recordsHead)+len(facts), maxMemoryPinBytes/2)
	n := 0
	for _, w := range words {
		line := fmt.Sprintf("- owner: %q\n", w)
		if room -= len(line); room < 0 {
			break
		}
		if n == 0 {
			b.WriteString(ownerWordsHead)
		}
		b.WriteString(line)
		n++
	}
	return n
}
