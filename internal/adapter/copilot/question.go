package copilot

import (
	"cmp"
	"crypto/rand"
	"regexp"
	"slices"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// requestLinks pairs each ask_user or elicitation callback with its
// user_input.requested or elicitation.requested event by the request ID both
// carry. The event adds what the callback lacks: the tool call, the agent and,
// for a Connector-owned server, a form title. Whichever side comes first waits
// for the other. Each side is bounded; an unpaired event expires.
type requestLinks struct {
	events  []requestEvent // events without a callback yet, oldest first
	waiting []*interaction // pending callbacks without an event yet, oldest first
}

type requestEvent struct {
	requestID, toolCallID, agentID, title string
	at                                    time.Time
}

// maxRequestLinks bounds each side of requestLinks; requestLinkTTL is how long
// an event waits for its callback. A callback past either shows without the
// event's tool call and agent.
const (
	maxRequestLinks = 16
	requestLinkTTL  = 30 * time.Second
)

// linkedLocked gives a new callback its event's tool call, agent and title
// when the event came first; otherwise it waits for the event. A callback
// without a request ID (no supported CLI sends one) shows without them.
func (c *conversation) linkedLocked(in *interaction, now time.Time) {
	l := &c.links
	l.events = slices.DeleteFunc(l.events, func(e requestEvent) bool { return now.Sub(e.at) > requestLinkTTL })
	if in.requestID == "" {
		return
	}
	if i := slices.IndexFunc(l.events, func(e requestEvent) bool { return e.requestID == in.requestID }); i >= 0 {
		in.link(l.events[i])
		l.events = slices.Delete(l.events, i, i+1)
		return
	}
	if len(l.waiting) >= maxRequestLinks {
		l.waiting = l.waiting[1:]
	}
	l.waiting = append(l.waiting, in)
}

// requestedLocked handles a user_input.requested or elicitation.requested
// event: it links the waiting callback with its request ID, which is emitted
// again with the link, or keeps the event for its callback.
func (c *conversation) requestedLocked(e requestEvent) {
	if e.requestID == "" {
		return
	}
	l := &c.links
	l.events = slices.DeleteFunc(l.events, func(old requestEvent) bool { return e.at.Sub(old.at) > requestLinkTTL })
	if i := slices.IndexFunc(l.waiting, func(in *interaction) bool { return in.requestID == e.requestID }); i >= 0 {
		in := l.waiting[i]
		l.waiting = slices.Delete(l.waiting, i, i+1)
		in.link(e)
		c.emitInteractionLocked(in)
		return
	}
	if len(l.events) >= maxRequestLinks {
		l.events = l.events[1:]
	}
	l.events = append(l.events, e)
}

func (in *interaction) link(e requestEvent) {
	in.ToolCallID, in.AgentID, in.Title = e.toolCallID, e.agentID, cmp.Or(e.title, in.Title)
}

// settled forgets a callback that ended. Its event, if it comes later, links
// nothing: no other callback has its request ID.
func (l *requestLinks) settled(in *interaction) {
	l.waiting = slices.DeleteFunc(l.waiting, func(w *interaction) bool { return w == in })
}

// multipleChoice marks a question whose options may be chosen together: the agent ends
// its text with "(Choose any that apply)" (the taskSystem convention; "select" and "pick",
// "all" and a bare "any" read the same). The marker leaves the text the owner reads.
var multipleChoice = regexp.MustCompile(`(?i)\s*\((?:choose|select|pick)\s+(?:any|all)(?:\s+that\s+apply)?\)\s*$`)

// questionOf is the owner's question for an ask_user request. The owner may always type
// their own answer, so Custom is set even when the agent sent allowFreeform false.
func questionOf(req copilot.UserInputRequest) agentapi.Question {
	q := agentapi.Question{Choices: req.Choices, Custom: true}
	q.Text, q.Multiple = questionText(req.Question)
	if c := req.ImageAttachmentConstraints; c != nil {
		q.Images = &agentapi.ImageLimits{MIMETypes: c.AllowedMIMETypes, MaxBytes: c.MaxBytesPerImage, MaxCount: int(c.MaxCount)}
	}
	return q
}

// questionText is the agent's question text without the multiple-choice
// marker, and whether the marker was there.
func questionText(raw string) (string, bool) {
	if !multipleChoice.MatchString(raw) {
		return raw, false
	}
	return strings.TrimSpace(multipleChoice.ReplaceAllString(raw, "")), true
}

// askUser is the SDK's ask_user callback. It runs on its own goroutine and
// blocks until the user answers or the conversation ends. The owner may always
// type their own answer, even when the agent sent allowFreeform false: the CLI
// hands a free-form answer to the model like any other.
func (c *conversation) askUser(req copilot.UserInputRequest, _ copilot.UserInputInvocation) (copilot.AttributedUserInputResponse, error) {
	in := &interaction{
		Interaction: agentapi.Interaction{
			ID:        "question-" + rand.Text(),
			Kind:      agentapi.InteractionQuestion,
			Title:     "Question from Copilot",
			Questions: []agentapi.Question{questionOf(req)},
			State:     agentapi.InteractionPending,
			Time:      time.Now(),
		},
		reply:     make(chan userReply, 1),
		requestID: req.RequestID,
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return copilot.AttributedUserInputResponse{}, errNoUser
	}
	c.linkedLocked(in, time.Now())
	c.pending[in.ID] = in
	c.emitInteractionLocked(in)
	c.mu.Unlock()
	r := <-in.reply
	return r.resp, r.err
}
