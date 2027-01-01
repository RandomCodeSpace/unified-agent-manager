package copilot

import (
	"cmp"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// shellAuth is the SDK's callback for a password, a user name or a host key
// check that a command of the agent (sudo -A, ssh, git) asks for. The owner's
// answer goes to that program only: the CLI keeps it from the model and the
// journal and masks it in the command's output (probed with aimock on CLI
// 1.0.128: git and ssh, not sudo; it masks the exact value only, not an
// encoded one, and a subagent's command gets no prompt and fails). It blocks
// until the owner answers or the command stops waiting.
func (c *conversation) shellAuth(req copilot.ShellAuthenticationRequest, inv copilot.ShellAuthenticationInvocation) (copilot.ShellAuthenticationResponse, error) {
	cancelled := copilot.ShellAuthenticationResponse{Action: copilot.ShellAuthenticationActionCancel}
	program := cmp.Or(clip(strings.TrimSpace(displaytext.Sanitize(visible(req.Program))), 64), "a program")
	prompt := strings.TrimSpace(displaytext.SanitizeText(visible(req.Prompt)))
	if len(prompt) > maxFormLabel {
		// The web service knows a saved password by its prompt: two long ones stay two.
		prompt = fmt.Sprintf("%s… (cut, %x)", clip(prompt, maxFormLabel), sha256.Sum256([]byte(prompt)))
	}
	// Its line breaks stay: on one line, a comment could hide what follows it.
	command := displaytext.SanitizeText(visible(req.Command))
	if len(command) > maxToolText {
		command = clip(command, maxToolText) + "\n… (the rest is not shown)"
	}
	cwd := clip(displaytext.Sanitize(req.Cwd), maxFormLabel)
	input, title := agentapi.SecretInputSecret, "Password for "+program
	switch req.InputKind {
	case copilot.ShellAuthenticationInputKindText:
		input, title = agentapi.SecretInputText, "Answer for "+program
	case copilot.ShellAuthenticationInputKindConfirm:
		input, title = agentapi.SecretInputConfirm, "Confirm for "+program
	}
	in := &interaction{
		Interaction: agentapi.Interaction{
			ID:        "secret-" + rand.Text(),
			Kind:      agentapi.InteractionQuestion,
			Title:     title,
			Questions: []agentapi.Question{{Text: cmp.Or(prompt, title), Custom: true}},
			Secret: &agentapi.SecretRequest{
				Program: program,
				Command: command,
				Cwd:     cwd,
				Input:   input,
				Inexact: command != req.Command || cwd != req.Cwd,
			},
			State: agentapi.InteractionPending,
			Time:  time.Now(),
		},
		reply: make(chan userReply, 1),
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return cancelled, nil
	}
	c.pending[in.ID] = in
	c.emitInteractionLocked(in)
	c.mu.Unlock()
	select {
	case r := <-in.reply:
		if r.err != nil {
			return cancelled, nil
		}
		return r.shell, nil
	case <-inv.Context.Done():
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.pending[in.ID] == in {
			delete(c.pending, in.ID)
			in.State, in.Resolution = agentapi.InteractionExpired, "the command no longer waits for an answer"
			c.emitInteractionLocked(in)
		}
		return cancelled, nil
	}
}

// visible shows each character of s that a browser draws as nothing, or that
// changes how the text around it reads, as its code point: the owner decides
// by this text.
func visible(s string) string {
	var b strings.Builder
	for _, r := range s {
		if unicode.In(r, unicode.Cf, unicode.Zl, unicode.Zp) {
			fmt.Fprintf(&b, "<U+%04X>", r)
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

// answerShellAuthLocked releases a blocked shellAuth. Its errors never name
// the answer.
func (c *conversation) answerShellAuthLocked(in *interaction, ans agentapi.Answer) error {
	r := copilot.ShellAuthenticationResponse{Action: copilot.ShellAuthenticationActionCancel}
	switch {
	case ans.Auto:
		return errors.New("copilot: only the owner can answer a password prompt")
	case ans.Cancel || ans.Reject:
		in.State, in.Resolution = agentapi.InteractionRejected, "declined"
	case len(ans.Answers) != 1 || len(ans.Answers[0]) != 1:
		return errors.New("copilot: a password prompt needs one answer")
	default:
		r = copilot.ShellAuthenticationResponse{Action: copilot.ShellAuthenticationActionAccept, Value: ans.Answers[0][0]}
		in.State, in.Resolution = agentapi.InteractionAnswered, "answered"
	}
	delete(c.pending, in.ID)
	c.emitInteractionLocked(in)
	in.reply <- userReply{shell: r}
	return nil
}
