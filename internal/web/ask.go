package web

import (
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// maxAskRunes caps an Ask's title: the Task list shows one line.
const maxAskRunes = 200

// Ask is the request a Task waits on, as the Task list's status line and
// the notices name it: its kind and one line. The Task's detail carries
// every interaction whole.
type Ask struct {
	Kind agentapi.InteractionKind `json:"kind"`
	// Title is a permission's title, or the first line of a question's text
	// (its header, else the interaction title, when the text is empty).
	Title string `json:"title"`
	// Detail is a permission's most specific text for a notice body: the
	// first paragraph of the request's detail (the command, path or URL),
	// empty when that is JSON arguments, which say less than the title.
	// The Needs you rows show it under the title.
	Detail string `json:"detail,omitempty"`
}

// pendingAsk is the Ask for the request the state reports: the first pending
// permission, else the first pending question. Requests yolo mode is
// answering do not wait for the user and are skipped. The pointer is kept
// while the Ask is unchanged, so an unchanged summary still compares equal
// and publishes nothing.
func (s *webSession) pendingAsk() *Ask {
	var first *interaction
	for _, ix := range s.asks.all {
		if ix.State != agentapi.InteractionPending || ix.claimed() {
			continue
		}
		if ix.Kind == agentapi.InteractionPermission {
			first = ix
			break
		}
		if first == nil {
			first = ix
		}
	}
	if first == nil {
		s.asks.shown, s.asks.shownCommand = nil, ""
		return nil
	}
	s.asks.shownCommand = first.Command
	next := askOf(first.Interaction)
	if s.asks.shown == nil || *s.asks.shown != next {
		s.asks.shown = &next
	}
	return s.asks.shown
}

func askOf(ix agentapi.Interaction) Ask {
	a := Ask{Kind: ix.Kind, Title: ix.Title}
	// Copilot's own ask_user form (no source) with one field reads as a
	// question: its field holds the question, its message the reason.
	askUser := ix.Elicitation != nil && ix.Elicitation.Source == "" && ix.Elicitation.Mode == agentapi.ElicitationForm && len(ix.Questions) == 1
	if ix.Elicitation != nil && !askUser {
		// A form's or a link's message says what it is for; its fields do not.
		a.Title = firstNonEmpty(firstLine(ix.Detail), ix.Title)
	} else if ix.Kind != agentapi.InteractionPermission && len(ix.Questions) > 0 {
		q := ix.Questions[0]
		a.Title = firstNonEmpty(firstLine(q.Text), strings.TrimSpace(q.Header), ix.Title)
	}
	a.Title = clipRunes(a.Title, maxAskRunes)
	if ix.Kind == agentapi.InteractionPermission {
		if d, _, _ := strings.Cut(strings.TrimSpace(ix.Detail), "\n\n"); d != "" && d[0] != '{' && d[0] != '[' {
			a.Detail = clipRunes(d, maxAskRunes)
		}
	}
	return a
}
