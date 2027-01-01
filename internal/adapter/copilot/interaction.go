package copilot

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"slices"
	"strings"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

type interaction struct {
	agentapi.Interaction
	decisions map[string]rpc.PermissionDecision         // permissions: option id -> decision
	reply     chan userReply                            // questions: releases the blocked SDK handler
	planReply chan copilot.AttributedExitPlanModeResult // native review: one explicit owner response
	answering bool                                      // a permission answer is in flight
	ended     *ending                                   // set while answering once the CLI resolved the request without that answer
	auto      bool                                      // Auto fallback needs a person's explicit Yes
	accepts   bool                                      // the runtime's policy takes an acceptance of its review as one
	requestID string                                    // questions and elicitations: the CLI's request ID from the callback

	defaultRequired bool // ask_user omitted the required list in the callback
}

// ending is how a request ended.
type ending struct {
	state      agentapi.InteractionState
	resolution string
}

type userReply struct {
	resp   copilot.AttributedUserInputResponse
	elicit copilot.AttributedElicitationResult
	shell  copilot.ShellAuthenticationResponse
	err    error
}

// attributedPermissionSession is optional so test sessions need not implement it.
type attributedPermissionSession interface {
	RespondPermissionAs(ctx context.Context, requestID string, decision rpc.PermissionDecision, who *rpc.PermissionDecisionContext) (bool, error)
}

// humanDecision attributes a permission or plan answer to the owner, who was
// asked in the browser. The runtime honours it only from the session's
// owning connection, which this client is.
func humanDecision() *rpc.PermissionDecisionContext {
	interactive := rpc.PermissionResponseCapabilityInteractive
	return &rpc.PermissionDecisionContext{Outcome: rpc.PermissionDecisionOutcomePromptedUser, Source: rpc.PermissionDecisionSourceHumanResponse, Surface: rpc.PermissionDecisionSurfaceSDK, ResponseCapability: &interactive}
}

func (c *conversation) emitInteractionLocked(in *interaction) {
	v := in.Interaction
	c.emitLocked(agentapi.Event{Kind: agentapi.EventInteraction, Interaction: &v})
}

func (c *conversation) Respond(ctx context.Context, id string, ans agentapi.Answer) error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return agentapi.ErrClosed
	}
	in := c.pending[id]
	if in == nil || in.answering {
		c.mu.Unlock()
		return agentapi.ErrInteractionGone
	}
	if in.planReply != nil {
		defer c.mu.Unlock()
		return c.answerPlanLocked(in, ans)
	}
	if in.reply != nil {
		defer c.mu.Unlock()
		return c.answerLocked(in, ans)
	}
	decision, ok := in.decisions[ans.Decision]
	if !ok {
		c.mu.Unlock()
		return fmt.Errorf("copilot: unknown permission decision %q", ans.Decision)
	}
	// Only an answer a person gave carries human provenance. An automated one
	// (Yolo, a rule) goes unattributed, except the acceptance of the CLI's own
	// assisted review.
	who := humanDecision()
	if ans.Auto {
		who = nil
		if _, once := decision.(*rpc.PermissionDecisionApproveOnce); once {
			decision = &rpc.PermissionDecisionApproveOnce{} // no person approved it
			if ans.Assisted && in.accepts {
				who = copilot.AcceptAssistedApproval().DecisionContext
			}
		}
	}
	in.answering = true
	c.mu.Unlock()

	var applied bool
	var err error
	if s, ok := c.sess.(attributedPermissionSession); ok && who != nil {
		applied, err = s.RespondPermissionAs(ctx, id, decision, who)
	} else {
		applied, err = c.sess.RespondPermission(ctx, id, decision)
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if c.pending[id] != in { // closed or withdrawn while the answer was in flight
		if err == nil && !applied {
			return agentapi.ErrInteractionGone
		}
		return err
	}
	if err != nil {
		in.answering = false
		c.p.poke()
		if in.ended == nil {
			return fmt.Errorf("copilot permission answer: %s", errText(err))
		}
		applied = false // it ended without this answer: nothing is left to answer
	}
	delete(c.pending, id)
	switch {
	case !applied && in.ended != nil:
		in.State, in.Resolution = in.ended.state, in.ended.resolution
	case !applied:
		in.State = agentapi.InteractionExpired
	case ans.Decision == "reject":
		in.State, in.Resolution = agentapi.InteractionRejected, optionLabel(in.Options, ans.Decision)
	default:
		in.State, in.Resolution = agentapi.InteractionAnswered, optionLabel(in.Options, ans.Decision)
	}
	c.emitInteractionLocked(in)
	if !applied {
		return agentapi.ErrInteractionGone
	}
	return nil
}

// declinedAnswer is what the model reads when the owner declines a question. A
// handler error would reach the model as a failed prompt, and it would ask again.
const declinedAnswer = "The owner declined this question. Do not ask it again; continue without it or stop and say what you need."

// answerLocked releases a blocked ask_user handler. A rejected question
// answers with declinedAnswer; the interaction stays Rejected.
func (c *conversation) answerLocked(in *interaction, ans agentapi.Answer) error {
	if in.auto && ans.Auto {
		return errors.New("copilot: Auto fallback needs an explicit user answer")
	}
	if in.Elicitation != nil {
		return c.answerElicitationLocked(in, ans)
	}
	if in.Secret != nil {
		return c.answerShellAuthLocked(in, ans)
	}
	if ans.Cancel {
		return errors.New("copilot: only a form or a link can be cancelled")
	}
	q := in.Questions[0]
	var r userReply
	if ans.Reject {
		r.resp = copilot.AttributedUserInputResponse{UserInputResponse: copilot.UserInputResponse{Answer: declinedAnswer, WasFreeform: true}, DecisionContext: humanAnswer()}
		in.State = agentapi.InteractionRejected
	} else {
		if len(ans.Images) > 0 && q.Images == nil {
			return errors.New("copilot: this question takes no images")
		}
		if len(ans.Answers) != 1 || len(ans.Answers[0]) == 0 && len(ans.Images) == 0 || slices.Contains(ans.Answers[0], "") {
			return errors.New("copilot: a question needs an answer")
		}
		if len(ans.Answers[0]) > 1 && !q.Multiple {
			return errors.New("copilot: a question needs exactly one answer")
		}
		// The CLI takes one string back: several chosen options go joined, as a free-form answer.
		a := strings.Join(ans.Answers[0], ", ")
		chosen := len(ans.Answers[0]) == 1 && slices.Contains(q.Choices, a)
		if !chosen && !q.Custom {
			return errors.New("copilot: the answer must be one of the offered choices")
		}
		r.resp = copilot.AttributedUserInputResponse{UserInputResponse: copilot.UserInputResponse{Answer: a, WasFreeform: !chosen}, Attachments: imageAttachments(ans.Images)}
		if !ans.Auto {
			r.resp.DecisionContext = humanAnswer()
		}
		in.State = agentapi.InteractionAnswered
	}
	delete(c.pending, in.ID)
	c.links.settled(in)
	c.emitInteractionLocked(in)
	in.reply <- r
	return nil
}

// imageAttachments are an answer's images as the CLI takes them: base64, no data URL prefix.
func imageAttachments(images []agentapi.Blob) []rpc.UserInputImageAttachment {
	var out []rpc.UserInputImageAttachment
	for _, b := range images {
		att := rpc.UserInputImageAttachment{
			Type:     rpc.UserInputImageAttachmentTypeImage,
			MIMEType: b.MIME,
			Data:     base64.StdEncoding.EncodeToString(b.Data),
		}
		if b.Name != "" {
			att.DisplayName = copilot.String(b.Name)
		}
		out = append(out, att)
	}
	return out
}

// optionLabel returns the label the user saw for a permission option.
func optionLabel(options []agentapi.Option, id string) string {
	for _, o := range options {
		if o.ID == id {
			return o.Label
		}
	}
	return id
}

// expireSubagentLocked withdraws only this agent's abandoned interactions.
// The CLI may leave its permissions pending after a successful stop.
func (c *conversation) expireSubagentLocked(agentID string) {
	c.answerNobodyLocked(c.withdrawLocked("the subagent was stopped", func(in *interaction) bool { return in.AgentID == agentID }))
}

// expireAbortedLocked withdraws the interactions of what the abort of the
// main turn stopped: the main agent and the subagents it waited for. One of a
// subagent that goes on stays the owner's to answer.
func (c *conversation) expireAbortedLocked() {
	c.answerNobodyLocked(c.withdrawLocked("", func(in *interaction) bool { return !c.outlivesTurnLocked(in.AgentID) }))
}

// expireLocked withdraws every pending interaction. It returns the
// permission request ids the CLI may still be waiting on.
func (c *conversation) expireLocked() []string {
	c.expirePlansLocked()
	return c.withdrawLocked("", func(*interaction) bool { return true })
}

// withdrawLocked withdraws the pending interactions gone names, with why as
// their resolution: blocked questions get an error, never an answer. It
// returns the permission request ids the CLI may still be waiting on; one
// whose answer is in flight gets no second one.
func (c *conversation) withdrawLocked(why string, gone func(*interaction) bool) []string {
	var perms []string
	for id, in := range c.pending {
		if in.planReply != nil || !gone(in) {
			continue // a plan review ends in expirePlansLocked
		}
		delete(c.pending, id)
		in.State, in.Resolution = agentapi.InteractionExpired, why
		c.emitInteractionLocked(in)
		switch {
		case in.reply != nil:
			c.links.settled(in)
			in.reply <- userReply{err: errNoUser}
		case !in.answering:
			perms = append(perms, id)
		}
	}
	return perms
}

// answerNobodyLocked tells the CLI that nobody answers the permission
// requests perms: an agent that is still there would wait on them for good.
// The detach waits for it (begin): a resumed session would wait on them too.
func (c *conversation) answerNobodyLocked(perms []string) {
	if len(perms) == 0 || c.sess == nil || c.closed {
		return
	}
	sess := c.sess
	c.acting.Go(func() {
		defer log.Recover("copilot permission withdrawal", &c.mu, &c.p.mu)
		ctx, cancel := context.WithTimeout(context.Background(), webStopTimeout)
		defer cancel()
		if err := answerNobody(ctx, sess, perms); err != nil {
			c.mu.Lock()
			c.withdrawErr = err
			c.mu.Unlock()
			c.p.poke()
			log.Warn("copilot permission withdrawal failed", "conversation", c.id, "error", err)
		}
	})
}

// Only an unavailable answer is safe to repeat. The CLI reports false with
// no error when a request is already gone, including after a lost reply.
func answerNobody(ctx context.Context, sess sdkSession, perms []string) error {
	var first error
	for _, id := range perms {
		_, err := sess.RespondPermission(ctx, id, &rpc.PermissionDecisionUserNotAvailable{})
		if err != nil && ctx.Err() == nil {
			_, err = sess.RespondPermission(ctx, id, &rpc.PermissionDecisionUserNotAvailable{})
		}
		if err != nil && first == nil {
			first = fmt.Errorf("withdraw permission request: %s", errText(err))
		}
	}
	return first
}
