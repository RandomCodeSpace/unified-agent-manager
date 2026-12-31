package web

import (
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

const (
	// maxAskRunes caps each text of an Ask: the Task list shows a line or two.
	maxAskRunes = 200
	// maxAskCommand is up to where a command goes into an Ask whole, so that the
	// list can say what is risky in it; a longer one is cut at maxAskRunes.
	maxAskCommand = 2000
	// maxAskChoices caps its choices and its options.
	maxAskChoices = 6
)

// Ask is the request a Task waits on first, as the Task list's status line and
// the notices name it, with what the owner needs to answer it from the list.
// SessionSummary.Pending counts all that wait. The Task's detail carries every
// interaction whole. The summaries go to every window, so an Ask is small and
// says what it leaves out (Cut, MoreChoices, Fields).
type Ask struct {
	// ID names the request in the route that takes the answer.
	ID   string                   `json:"id"`
	Kind agentapi.InteractionKind `json:"kind"`
	// Title is a permission's title, or the first line of a question's text
	// (its header, else the interaction title, when the text is empty).
	Title string `json:"title"`
	// Detail is a permission's most specific text: the command, or the first
	// paragraph of the request's detail (the path or URL), empty when that is
	// JSON arguments, which say less than the title.
	// The Needs you rows show it under the title.
	Detail string `json:"detail,omitempty"`
	// Reason is why the agent asks its question: the message of Copilot's
	// ask_user.
	Reason string `json:"reason,omitempty"`
	// Cut says that these texts do not have all that the request says, so it
	// must be read in the Thread before it is allowed. A mark that has its own
	// field is not a cut.
	Cut bool `json:"cut,omitempty"`
	// Warned says that Copilot itself warns about the command, and Unsandboxed
	// that the request is to run outside the sandbox.
	Warned      bool `json:"warned,omitempty"`
	Unsandboxed bool `json:"unsandboxed,omitempty"`
	// Options are a permission's decisions, as the Thread's detail has them.
	Options []agentapi.Option `json:"options,omitempty"`
	// Choices are those of the one question asked, each whole, as an answer
	// must give it. MoreChoices counts the ones after them that are left out.
	Choices     []string `json:"choices,omitempty"`
	MoreChoices int      `json:"more_choices,omitempty"`
	// Multiple allows more than one choice, and Custom an answer in own words.
	Multiple bool `json:"multiple,omitempty"`
	Custom   bool `json:"custom,omitempty"`
	// Fields counts the fields of a form, which is answered in the Thread.
	Fields int `json:"fields,omitempty"`
}

// same reports whether a and b encode alike.
func (a *Ask) same(b *Ask) bool {
	return a.ID == b.ID && a.Kind == b.Kind && a.Title == b.Title && a.Detail == b.Detail && a.Reason == b.Reason &&
		a.Cut == b.Cut && a.Warned == b.Warned && a.Unsandboxed == b.Unsandboxed &&
		sameSlice(a.Options, b.Options) && sameSlice(a.Choices, b.Choices) && a.MoreChoices == b.MoreChoices &&
		a.Multiple == b.Multiple && a.Custom == b.Custom && a.Fields == b.Fields
}

// summary is what the Thread waits on the owner for: the first pending
// permission, else the first pending question. Requests yolo mode is
// answering do not wait for the user and are skipped. The pointer is kept
// while the Ask is unchanged, so an unchanged summary still compares equal
// and publishes nothing.
func (asks *threadAsks) summary() *Ask {
	var first *interaction
	for _, ix := range asks.all {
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
		asks.shown, asks.shownCommand = nil, ""
		return nil
	}
	asks.shownCommand = first.Command
	next := askOf(first.Interaction)
	if asks.shown == nil || !asks.shown.same(&next) {
		asks.shown = &next
	}
	return asks.shown
}

func askOf(ix agentapi.Interaction) Ask {
	a := Ask{ID: ix.ID, Kind: ix.Kind}
	switch {
	case ix.Kind == agentapi.InteractionPermission:
		a.permission(ix)
	case ix.Kind == agentapi.InteractionQuestion && ix.Secret == nil:
		a.question(ix)
	default:
		// The words of a program that asks for a password stay in the Thread.
		a.Title = ix.Title
	}
	a.Title = clipRunes(a.Title, maxAskRunes)
	return a
}

// showsNothing reports whether r takes no place on the screen, so that a text
// with it is not the one that a person reads.
func showsNothing(r rune) bool {
	return unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp, unicode.Other_Default_Ignorable_Code_Point)
}

// permission fills a in for a permission request.
func (a *Ask) permission(ix agentapi.Interaction) {
	a.Title = ix.Title
	text := strings.TrimSpace(ix.Detail)
	// What the request is about. After a command or an address the provider's
	// adapter writes its marks into the same text.
	about := text
	for _, one := range append([]string{ix.Command}, ix.URLs...) {
		one = strings.TrimSpace(one)
		marks, ok := strings.CutPrefix(text, one)
		marks = strings.TrimSpace(marks)
		warned := strings.HasPrefix(marks, "Warning: ")
		if one != "" && ok && (warned || marks == "" || strings.HasPrefix(marks, "Requests to run outside the sandbox.")) {
			about, a.Warned = one, warned
			break
		}
	}
	a.Unsandboxed = ix.LeavesSandbox
	if about == strings.TrimSpace(ix.Command) && utf8.RuneCountInString(about) <= maxAskCommand {
		a.Detail = about
	} else if d, _, _ := strings.Cut(about, "\n\n"); d != "" && d[0] != '{' && d[0] != '[' {
		a.Detail = clipRunes(d, maxAskRunes)
	}
	// The text must be all of the command, or of the one address, and show each
	// sign of it.
	command := strings.TrimSpace(ix.Command)
	a.Cut = a.Detail != about || tooLong(a.Title) || command != "" && command != about || displaytext.SanitizeText(about) != about || strings.ContainsFunc(about, showsNothing) ||
		slices.ContainsFunc(ix.URLs, func(url string) bool { return strings.TrimSpace(url) != about })
	if len(ix.Options) > maxAskChoices || slices.ContainsFunc(ix.Options, func(o agentapi.Option) bool { return tooLong(o.Label) || tooLong(o.Hint) }) {
		a.Cut = true
		return
	}
	a.Options = ix.Options
}

// question fills a in for a question or a form.
func (a *Ask) question(ix agentapi.Interaction) {
	detail := strings.TrimSpace(ix.Detail)
	// Copilot's own ask_user form (no source) with one field reads as a
	// question: its field holds the question, its message the reason.
	askUser := ix.Elicitation != nil && ix.Elicitation.Source == "" && ix.Elicitation.Mode == agentapi.ElicitationForm && len(ix.Questions) == 1
	if ix.Elicitation != nil && !askUser {
		// A form's or a link's message says what it is for; its fields do not.
		a.Title = firstNonEmpty(firstLine(detail), ix.Title)
		a.Cut, a.Fields = detail != "" && detail != a.Title || tooLong(a.Title), len(ix.Questions)
		return
	}
	if len(ix.Questions) == 0 {
		a.Title = ix.Title
		return
	}
	a.Title = questionTitle(ix)
	q := ix.Questions[0]
	text := strings.TrimSpace(q.Text)
	a.Cut = text != "" && text != a.Title || tooLong(a.Title)
	if askUser {
		a.Reason = clipRunes(detail, maxAskRunes)
	}
	a.Cut = a.Cut || a.Reason != detail
	// A form's own actions are buttons that only the Thread shows.
	if len(ix.Questions) > 1 || len(ix.Options) > 0 {
		a.Fields = len(ix.Questions)
		return
	}
	n := 0
	for n < min(len(q.Choices), maxAskChoices) && !tooLong(q.Choices[n]) {
		n++
	}
	if n > 0 {
		a.Choices = q.Choices[:n:n]
	}
	a.MoreChoices, a.Multiple, a.Custom = len(q.Choices)-n, q.Multiple, q.Custom
}

// questionTitle is the first line of the first question of ix.
func questionTitle(ix agentapi.Interaction) string {
	q := ix.Questions[0]
	return firstNonEmpty(firstLine(q.Text), strings.TrimSpace(q.Header), ix.Title)
}

// tooLong reports whether a text does not go into an Ask whole.
func tooLong(text string) bool { return utf8.RuneCountInString(text) > maxAskRunes }
