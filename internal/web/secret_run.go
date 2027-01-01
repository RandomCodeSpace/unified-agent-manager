package web

import (
	"cmp"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Secret input: the owner types a value for one command, and the agent gets
// the command's result without it. The provider's own password prompts
// (OpenRequest.SecretPrompts) cover sudo, ssh and git. uam_run_with_secret
// covers every other program: uam runs the command itself, because the
// provider's journal keeps a tool's output as the tool returned it, before
// any hook can change it.
//
// This hides the value from the agent; it does not contain the command. A
// command can still send the value away, print it in a form uam does not know
// or leave it in a file, so the owner approves each command by its exact text.
// The value is never on disk: it lives until the command ends, or in memory for
// a day when the owner says so (saved_secrets.go).
const (
	maxSecretCommand = 4 << 10
	maxSecretReason  = 600
	// maxCredentialName bounds the name of a credential, in characters.
	maxCredentialName = 80
	maxSecretBytes    = 16 << 10
	// minSecretBytes is the shortest value uam can hide in the output without
	// replacing unrelated text.
	minSecretBytes = 4
	// maxSecretOutput is how much of the output's end is kept.
	maxSecretOutput  = 64 << 10
	secretRunTimeout = 30 * time.Minute
	secretMask       = "******"
)

var (
	secretEnvName = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,63}$`)
)

var secretTool = agentapi.HostTool{
	Name: "uam_run_with_secret", MainAgentOnly: true,
	Description: "Run one shell command that needs a password, token or key you must not see, such as npm publish or docker login. The owner reads the exact command, gives the value in uam (uam can remember it for a day, and can run the same command again without a question if the owner allows that), and uam runs the command once in this thread's folder with the value in an environment variable. You get the exit code and the output with the value hidden. " +
		"Never ask for a secret in a reply or with ask_user, and never print, encode or save it. Keep the command short and readable, with only the step that needs the secret. Prefer a program that reads the variable itself or takes the value on standard input: arguments are visible to other processes. " +
		"For git, ssh and sudo run bash instead: they ask the owner for the password themselves (use sudo -A), but not from a subagent. If the owner declines, do not ask again.",
	Parameters: toolSchema([]string{"command", "name", "credential", "reason"}, map[string]any{
		"command":    stringProp(fmt.Sprintf("The whole shell command, up to %d bytes. It gets no input and is stopped after %d minutes.", maxSecretCommand, int(secretRunTimeout.Minutes()))),
		"name":       stringProp("The environment variable the command reads the value from, in capitals, such as NPM_TOKEN."),
		"credential": stringProp("Which credential it is, in up to 80 characters: the service, and the account or scope, such as npm @acme or ghcr.io as build-bot. uam remembers the owner's value by this name in the project, so use the same words for the same credential and other words for another one, also when both go in the same variable. The uam tool's sense op lists the saved names."),
		"another":    map[string]any{"type": "boolean", "description": "True when the saved value is wrong, has expired or lacks access, as the output of the last run shows: the owner then gives another one."},
		"reason":     stringProp("One sentence for the owner: which secret this is, what access it needs and why the command needs it."),
	}),
}

type secretArgs struct {
	Command string `json:"command"`
	Name    string `json:"name"`
	// Credential says which one the command needs; without it, as from a
	// conversation that has the older tool, the variable stands for it.
	Credential string `json:"credential"`
	Reason     string `json:"reason"`
	// Another asks for a new value in the place of the one uam remembers.
	Another bool `json:"another,omitempty"`
}

func (a *secretArgs) check() error {
	hidden := func(r rune) bool {
		return r != '\n' && r != '\t' && unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || unicode.Is(unicode.Zl, r) || unicode.Is(unicode.Zp, r)
	}
	a.Command, a.Reason = strings.TrimSpace(a.Command), strings.TrimSpace(a.Reason)
	a.Credential = cmp.Or(strings.Join(strings.Fields(a.Credential), " "), a.Name)
	switch {
	case a.Command == "" || len(a.Command) > maxSecretCommand:
		return fmt.Errorf("command must have 1 to %d bytes, so the owner can read all of it", maxSecretCommand)
	case strings.ContainsFunc(a.Command, hidden):
		return errors.New("command holds a character the owner cannot see")
	case !secretEnvName.MatchString(a.Name):
		return errors.New("name must be an environment variable in capitals, such as NPM_TOKEN")
	case utf8.RuneCountInString(a.Credential) > maxCredentialName || strings.ContainsFunc(a.Credential, hidden):
		return fmt.Errorf("name the credential in up to %d visible characters", maxCredentialName)
	case a.Reason == "" || len(a.Reason) > maxSecretReason || strings.ContainsFunc(a.Reason, func(r rune) bool { return r == '\n' || hidden(r) }):
		return fmt.Errorf("give one short reason, up to %d bytes on one line", maxSecretReason)
	}
	return nil
}

// runWithSecret runs a uam_run_with_secret call of the Task id.
func (m *Manager) runWithSecret(ctx context.Context, id string, call agentapi.HostToolCall) agentapi.HostToolResult {
	res, err := m.secretRun(ctx, id, call)
	if err != nil {
		return agentapi.HostToolResult{Failed: true, Text: err.Error()}
	}
	return res
}

func (m *Manager) secretRun(ctx context.Context, id string, call agentapi.HostToolCall) (agentapi.HostToolResult, error) {
	var none agentapi.HostToolResult
	if call.TaskID != id || call.AgentID != "" || call.CallID == "" || !validToolCallID(call.CallID) {
		return none, errors.New("only the main agent may ask for a secret. Report the need to your main agent")
	}
	var a secretArgs
	if err := decodeToolArgs(call.Arguments, &a); err != nil {
		return none, err
	}
	if err := a.check(); err != nil {
		return none, err
	}
	ctx, end, err := m.startCall(ctx, id)
	if err != nil {
		return none, err
	}
	defer end()
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)

	key := "secret\x00" + a.Name + "\x00" + a.Command
	m.mu.Lock()
	s, err := m.uamCallerLocked(ctx, id)
	if err != nil {
		m.mu.Unlock()
		return none, err
	}
	use := agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": a.Command}, Workdir: s.workdir, ToolCallID: call.CallID}
	switch {
	case !s.mainAgent(""):
		err = errors.New("an automated run cannot ask for a secret")
	case s.asks.secretRun != nil:
		err = errors.New("another command already waits for a secret or runs with one. Wait for it to end")
	case s.asks.declined[key]:
		err = errors.New("the owner already declined this command. Do not retry or work around it")
	}
	if err != nil {
		m.mu.Unlock()
		return none, err
	}
	s.asks.secretRun = cancel
	m.secretRuns.Add(1)
	dir, stop, gitDeny := s.workdir, s.stop.seq, m.gitDenyLocked(s, use)
	m.mu.Unlock()
	defer func() {
		m.mu.Lock()
		s.asks.secretRun = nil
		m.mu.Unlock()
		m.secretRuns.Done()
	}()
	// The rules a bash call meets, before the owner types anything.
	if deny, _ := gitDeny(ctx); deny != "" {
		m.count("git_guard")
		return none, errors.New(deny)
	}

	ix := agentapi.Interaction{
		ToolCallID: call.CallID, Title: "Secret for " + a.Name,
		Questions: []agentapi.Question{{Text: a.Reason, Custom: true}},
		Secret:    &agentapi.SecretRequest{Name: a.Name, Credential: a.Credential, Command: a.Command, Cwd: dir, Input: agentapi.SecretInputSecret},
	}
	run := func(value string) (agentapi.HostToolResult, error) {
		m.count("secret_runs")
		call.ReportProgress("Running with " + a.Name)
		res, err := runSecretCommand(ctx, dir, a, value)
		if err != nil || res.Failed || valueRefused.MatchString(res.Text) {
			m.mu.Lock()
			if m.endQuietLocked(s, ix) {
				res.Text += "\n\nuam remembers the value of " + a.Credential + ". If the output says that the value is wrong, has expired or lacks access, call again with another set to true: the owner then gives another one."
			}
			m.mu.Unlock()
		}
		return res, err
	}
	m.mu.Lock()
	value, saved := "", false
	if k, ok := m.secretKeyOf(s, ix); ok {
		ix.Secret.Another = a.Another && m.savedLocked(k) != nil
	}
	if s.stop.seq == stop && s.stage == StageActive {
		value, saved = m.quietSecretLocked(s, ix)
	}
	m.mu.Unlock()
	if saved {
		return run(value)
	}
	answer, err := m.askIf(ctx, id, "uam-secret-", ix, func(current *webSession) error {
		if current != s || current.stop.seq != stop || current.stage != StageActive {
			return errTurnStopped
		}
		return nil
	})
	if err != nil {
		return none, cmp.Or(context.Cause(ctx), err)
	}
	if answer.Reject {
		m.mu.Lock()
		if s.asks.declined == nil {
			s.asks.declined = map[string]bool{}
		}
		s.asks.declined[key] = true
		m.mu.Unlock()
		m.count("secret_declined")
		return none, errors.New("the owner declined to give this secret. Do not retry, ask for it another way or work around this decision")
	}
	if err := context.Cause(ctx); err != nil {
		return none, err
	}
	return run(answer.Answers[0][0])
}

// validateSecretAnswer checks the one answer to a secret request. Its errors
// go to the browser and never name the answer.
func validateSecretAnswer(req *agentapi.SecretRequest, answers [][]string) error {
	if len(answers) != 1 || len(answers[0]) != 1 {
		return newError(http.StatusBadRequest, "a secret request takes one answer")
	}
	v := answers[0][0]
	switch {
	case v == "":
		return newError(http.StatusBadRequest, "enter a value, or decline")
	case len(v) > maxSecretBytes:
		return newError(http.StatusBadRequest, "the value is too long: up to %d bytes", maxSecretBytes)
	case strings.ContainsFunc(v, unicode.IsControl):
		return newError(http.StatusBadRequest, "the value must be one line without control characters")
	case req.Input == agentapi.SecretInputConfirm && v != "yes":
		return newError(http.StatusBadRequest, "confirm with yes, or decline")
	case req.Name != "" && len(v) < minSecretBytes:
		return newError(http.StatusBadRequest, "the value needs at least %d characters, or UAM cannot hide it in the output", minSecretBytes)
	}
	return nil
}

// runSecretCommand runs a's command in a shell in dir, in its own process
// group with no input, with value in the variable a names, and returns its
// result with the value hidden. The group ends with it.
func runSecretCommand(ctx context.Context, dir string, a secretArgs, value string) (agentapi.HostToolResult, error) {
	shell, err := feature.Shell()
	if err != nil {
		return agentapi.HostToolResult{}, fmt.Errorf("no shell found: %w", err)
	}
	runCtx, cancel := context.WithTimeout(ctx, secretRunTimeout)
	defer cancel()
	c := exec.CommandContext(runCtx, shell, "-c", a.Command) // #nosec G204 G702 -- the exact command the owner read and gave the secret to, in the service user's shell.
	c.Dir = dir
	c.Env = append(feature.CommandEnv(), a.Name+"="+value)
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.Cancel = func() error { return syscall.Kill(-c.Process.Pid, syscall.SIGKILL) }
	c.WaitDelay = time.Second
	out := &feature.Tail{Limit: maxSecretOutput}
	c.Stdout, c.Stderr = out, out
	if err := c.Start(); err != nil {
		return agentapi.HostToolResult{}, fmt.Errorf("the shell did not start: %w", err)
	}
	_ = c.Wait()
	_ = syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
	code := feature.ExitCode(c.ProcessState)
	log.Info("command with a secret ended", "code", code, "stopped", runCtx.Err() != nil)

	cut := out.Full()
	// Broken bytes go first: without them, two halves of the value would meet.
	text, hidden := hideSecret(out.String(), value, cut)
	res := agentapi.HostToolResult{Failed: code != 0 || runCtx.Err() != nil}
	switch {
	case ctx.Err() != nil:
		res.Text = fmt.Sprintf("The command was stopped (%s).", context.Cause(ctx))
	case runCtx.Err() != nil:
		res.Text = fmt.Sprintf("The command did not finish within %d minutes and was stopped.", int(secretRunTimeout.Minutes()))
	default:
		res.Text = fmt.Sprintf("Exit code %d.", code)
	}
	if hidden {
		res.Text += " uam replaced the secret in the output with " + secretMask + "."
	}
	if cut {
		res.Text += fmt.Sprintf(" Only the last %d KB of the output are kept.", maxSecretOutput>>10)
	}
	if text = strings.TrimSpace(strings.ToValidUTF8(text, "")); text != "" {
		res.Text += "\n\n" + text
	}
	return res, nil
}

// hideSecret masks value in text, as it is and in the encodings programs
// print it in, also when line breaks split it. cut says that text lost its
// start: a value cut in two there is dropped with the first bytes.
func hideSecret(text, value string, cut bool) (masked string, hidden bool) {
	// flat is text without line breaks, at[i] where its byte i stands in text.
	flat, at := make([]byte, 0, len(text)), make([]int, 0, len(text))
	for i := range len(text) {
		if text[i] != '\n' && text[i] != '\r' {
			flat, at = append(flat, text[i]), append(at, i)
		}
	}
	joined := string(flat)
	type span struct{ from, to int }
	var spans []span
	longest := 0
	for _, form := range secretForms(value) {
		longest = max(longest, len(form))
		for from := 0; ; {
			i := strings.Index(joined[from:], form)
			if i < 0 {
				break
			}
			from += i
			spans = append(spans, span{at[from], at[from+len(form)-1] + 1})
			from++
		}
	}
	hidden = len(spans) > 0
	if cut {
		end := len(text)
		if longest-1 < len(at) {
			end = at[longest-1]
		}
		spans = append(spans, span{0, end})
	}
	slices.SortFunc(spans, func(a, b span) int { return cmp.Or(a.from-b.from, b.to-a.to) })
	var b strings.Builder
	last := 0
	for _, s := range spans {
		if s.to <= last {
			continue
		}
		if s.from >= last {
			b.WriteString(text[last:s.from])
			b.WriteString(secretMask)
		}
		last = s.to
	}
	b.WriteString(text[last:])
	return b.String(), hidden
}

// secretForms is value and its usual encodings: JSON, URL, hex and base64,
// the last also as it stands inside a longer encoded text ("user:value").
func secretForms(value string) []string {
	forms := []string{value, url.QueryEscape(value), url.PathEscape(value), hex.EncodeToString([]byte(value)), strings.ToUpper(hex.EncodeToString([]byte(value)))}
	// Go escapes &, < and > in JSON; most other programs do not.
	for _, escape := range []bool{true, false} {
		var quoted strings.Builder
		enc := json.NewEncoder(&quoted)
		enc.SetEscapeHTML(escape)
		if enc.Encode(value) == nil {
			line := strings.TrimSpace(quoted.String())
			forms = append(forms, line[1:len(line)-1])
		}
	}
	for _, enc := range []*base64.Encoding{base64.RawStdEncoding, base64.RawURLEncoding} {
		whole := enc.EncodeToString([]byte(value))
		forms = append(forms, whole, whole+strings.Repeat("=", -len(whole)&3))
		for shift := range 3 {
			// Only the characters that value alone decides: the ones before and
			// after also hold bits of its neighbours.
			text := enc.EncodeToString(append(make([]byte, shift), value...))
			forms = append(forms, text[(shift*8+5)/6:(shift+len(value))*8/6])
		}
	}
	slices.Sort(forms)
	forms = slices.Compact(forms)
	return slices.DeleteFunc(forms, func(f string) bool { return len(f) < minSecretBytes })
}
