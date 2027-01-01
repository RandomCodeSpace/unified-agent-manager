package copilot

import (
	"cmp"
	"crypto/rand"
	"maps"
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
	events    []requestEvent // events without a callback yet, oldest first
	waiting   []*interaction // pending callbacks without an event yet, oldest first
	completed []string       // recently completed elicitation IDs, oldest first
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
		c.linkRequestLocked(in, l.events[i])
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
		c.linkRequestLocked(in, e)
		c.emitInteractionLocked(in)
		return
	}
	if len(l.events) >= maxRequestLinks {
		l.events = l.events[1:]
	}
	l.events = append(l.events, e)
}

func (c *conversation) linkRequestLocked(in *interaction, e requestEvent) {
	in.ToolCallID, in.AgentID, in.Title = e.toolCallID, e.agentID, cmp.Or(e.title, in.Title)
	if in.defaultRequired && c.tr != nil && c.tr.toolAgents[e.toolCallID] == e.agentID {
		in.restoreRequired(c.tr.tools[e.toolCallID])
	}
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

// bareQuestionNote is uam's automatic answer to a bare question. The CLI
// hands it to the agent as the response, so it says that uam, not the owner,
// wrote it. The web UI knows the call by how it starts (SENT_BACK in
// web/packages/ui/src/lib/transcript/interactions.ts) and shows no question.
const bareQuestionNote = "uam, not the owner: the owner has not seen this question, because it does not say why you ask. " +
	"Call ask_user again with the same fields, and start message with one sentence on what you found and what depends on the answer."

// questionSentence is one sentence of a question's text: up to an end mark that a
// space or the end follows (so a path's dot does not end it), or a line break.
var questionSentence = regexp.MustCompile(`(?s).*?(?:[.!?:;](?:\s+|$)|\n|$)`)

// bareQuestion reports whether an ask_user question is the question alone:
// none of its sentences of three words or more is a statement.
func bareQuestion(raw string) bool {
	text, _ := questionText(raw)
	for _, s := range questionSentence.FindAllString(text, -1) {
		s = strings.TrimSpace(s)
		if !strings.HasSuffix(s, "?") && len(strings.Fields(s)) >= 3 {
			return false
		}
	}
	return true
}

// sendBareQuestionBack is uam's answer to a question that does not say why
// it asks, or "". It answers once: the agent's next question goes to the
// owner whatever it says, so the owner always gets it.
func (c *conversation) sendBareQuestionBack(question string) string {
	// Compare-and-swap keeps it once with questions asked in parallel: of two
	// bare ones, only the first goes back.
	if c.bareSentBack.CompareAndSwap(true, false) || !bareQuestion(question) || !c.bareSentBack.CompareAndSwap(false, true) {
		return ""
	}
	return bareQuestionNote
}

// sendBareFormBack refuses an ask_user form call whose words do not say why
// it asks, once, before the owner sees it: an elicitation can only be
// accepted or declined, so the note goes back as the refusal's reason. The
// words are the message and each field's title and description, the whole
// of what the owner reads.
func (c *conversation) sendBareFormBack(in copilot.PreToolUseHookInput) string {
	if in.ToolName != "ask_user" {
		return ""
	}
	args, _ := in.ToolArgs.(map[string]any)
	schema, form := args["requestedSchema"].(map[string]any)
	if !form {
		return ""
	}
	message, _ := args["message"].(string)
	words := []string{message}
	props, _ := schema["properties"].(map[string]any)
	for _, name := range slices.Sorted(maps.Keys(props)) {
		p, _ := props[name].(map[string]any)
		for _, key := range []string{"title", "description"} {
			if s, ok := p[key].(string); ok {
				words = append(words, s)
			}
		}
	}
	return c.sendBareQuestionBack(strings.Join(words, "\n"))
}

// askUser is the SDK's ask_user callback. It runs on its own goroutine and
// blocks until the user answers or the conversation ends. The owner may always
// type their own answer, even when the agent sent allowFreeform false: the CLI
// hands a free-form answer to the model like any other.
func (c *conversation) askUser(req copilot.UserInputRequest, _ copilot.UserInputInvocation) (copilot.AttributedUserInputResponse, error) {
	// An error reaches the agent only as "unable to respond due to an error":
	// uam's own answer says what to add. No decision context marks it automatic.
	if note := c.sendBareQuestionBack(req.Question); note != "" {
		return copilot.AttributedUserInputResponse{UserInputResponse: copilot.UserInputResponse{Answer: note, WasFreeform: true}}, nil
	}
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
