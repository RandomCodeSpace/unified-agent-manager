package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// The check gate (docs/guide/conversation.md "Check gate"): with the setting on,
// a completed turn that edited files has its Project's check command run in
// the Thread's folder. A failure goes back to the agent as one uam prompt, at
// most checkGateRounds times per owner message; a pass ends the gate.
const (
	checkGateTimeout = 10 * time.Minute
	checkGateRounds  = 2
	// maxCheckGateTail bounds the output the prompt and the note carry.
	maxCheckGateTail = 4 << 10
	// checkGateCapture is how much of the end of the output is kept to read
	// the counts and the failures from.
	checkGateCapture     = 256 << 10
	maxCheckCommandBytes = 1024
	// maxDetectBytes bounds a file read to find the check command.
	maxDetectBytes = 1 << 20
	// gateRequestPrefix marks the prompt the gate sends; no owner request ID
	// (a UUID) has it.
	gateRequestPrefix = "uam-gate-"
	// checkGatePromptLead starts the gate's prompt: the transcript shows no
	// bubble for it, the note before it says it was sent.
	checkGatePromptLead = "[uam] check gate: "
)

// checkGateRun is a Thread's running check; cancel ends it.
type checkGateRun struct{ cancel context.CancelFunc }

// checkResult is how a check command ended. output is the end of what it
// printed, its stdout and stderr together.
type checkResult struct {
	exit      int
	took      time.Duration
	output    string
	timedOut  bool
	cancelled bool
}

func (r checkResult) passed() bool { return r.exit == 0 && !r.timedOut }

// cleanCommand checks a command the owner set for a Project, its check or
// setup command by field, and returns it trimmed.
func cleanCommand(field, raw string) (string, error) {
	command := strings.TrimSpace(raw)
	if len(command) > maxCheckCommandBytes || strings.ContainsRune(command, '`') || strings.ContainsFunc(command, unicode.IsControl) {
		return "", newError(http.StatusBadRequest, "%s must be one line of at most %d bytes, without backticks", field, maxCheckCommandBytes)
	}
	return command, nil
}

// loadedCommand is a stored check or setup command, or "" when it is invalid.
func loadedCommand(stored string) string {
	command, err := cleanCommand("command", stored)
	if err != nil {
		return ""
	}
	return command
}

var makeTestRE = regexp.MustCompile(`(?m)^test[ \t]*::?(?:[^=]|$)`)

// detectCheckCommand finds the check command in dir's files, in this order:
// a Makefile test target, a package.json test script run by the package
// manager its lockfile names, a Go module. foundIn is the file that said so;
// both are "" when none is found.
func detectCheckCommand(dir string) (command, foundIn string) {
	// GNU make's own order.
	for _, name := range []string{"GNUmakefile", "makefile", "Makefile"} {
		if makeTestRE.Match(readSmall(filepath.Join(dir, name))) {
			return "make test", nameIn(dir, name)
		}
	}
	var pkg struct {
		Scripts map[string]string `json:"scripts"`
	}
	// npm init writes a test script that only fails.
	if json.Unmarshal(readSmall(filepath.Join(dir, "package.json")), &pkg) == nil && pkg.Scripts["test"] != "" && !strings.Contains(pkg.Scripts["test"], "no test specified") {
		pm := "npm"
		for _, lock := range []struct{ file, pm string }{{"pnpm-lock.yaml", "pnpm"}, {"yarn.lock", "yarn"}, {"bun.lock", "bun run"}, {"bun.lockb", "bun run"}} {
			if _, err := os.Stat(filepath.Join(dir, lock.file)); err == nil {
				pm = lock.pm
				break
			}
		}
		return pm + " test", "package.json"
	}
	if st, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil && st.Mode().IsRegular() {
		return "go test ./...", "go.mod"
	}
	return "", ""
}

// nameIn is name as dir spells it: where case does not count, as on a Mac,
// makefile opens Makefile too.
func nameIn(dir, name string) string {
	entries, _ := os.ReadDir(dir)
	found := name
	for _, e := range entries {
		if e.Name() == name {
			return name
		}
		if strings.EqualFold(e.Name(), name) {
			found = e.Name()
		}
	}
	return found
}

// readSmall reads up to maxDetectBytes of a regular file; nil otherwise.
func readSmall(path string) []byte {
	f, err := os.Open(path) // #nosec G304 -- a fixed file name in a Project's or Thread's folder.
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		return nil
	}
	b, _ := io.ReadAll(io.LimitReader(f, maxDetectBytes))
	return b
}

// CheckCommandFound is the check command found in a Project's folder.
type CheckCommandFound struct {
	Command string `json:"command"`
	FoundIn string `json:"found_in"`
}

// CheckCommands are the check commands found in each Project's folder, by
// Project ID; a Project with none is absent.
func (m *Manager) CheckCommands() map[string]CheckCommandFound {
	m.mu.Lock()
	dirs := map[string]string{}
	for id, p := range m.projects {
		if !p.Scratch {
			dirs[id] = p.Dir
		}
	}
	m.mu.Unlock()
	out := map[string]CheckCommandFound{}
	for id, dir := range dirs {
		if command, foundIn := detectCheckCommand(dir); command != "" {
			out[id] = CheckCommandFound{Command: command, FoundIn: foundIn}
		}
	}
	return out
}

func (s *Server) handleCheckCommands(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.m.CheckCommands())
}

// checkGateOpenLocked reports whether the gate may run, or send, in s now:
// the setting is on, the Thread runs in Allow all (the check runs code the
// agent wrote without asking, which Safe and Assisted never allow), it is
// active and idle after a completed turn, with nothing of the owner's
// waiting, no Stop holding it and no budget reached. The caller holds mu.
func (m *Manager) checkGateOpenLocked(s *webSession) bool {
	return m.settings.CheckGate && s.mode == store.ModeYolo && !s.modeChange.unknown && !m.closed && !s.removed && s.stage == StageActive && s.state() == StateCompleted &&
		s.stop.ownerSeq == 0 && !s.budget.limit.Reached && s.budget.wrap == nil && len(s.queue.prompts) == 0
}

// startCheckGateLocked runs the check gate after s's turn that completed at
// ended, when that turn edited files and the gate is open. The caller holds
// mu.
func (m *Manager) startCheckGateLocked(s *webSession, ended time.Time) {
	f, ok := s.turnFacts()
	p := m.projects[s.projectID]
	if !ok || len(f.edits) == 0 || p == nil || s.loops.gate != nil || !m.checkGateOpenLocked(s) {
		return
	}
	override, dir := p.CheckCommand, s.workdir
	ctx, cancel := context.WithTimeout(m.ctx, checkGateTimeout)
	run := &checkGateRun{cancel: cancel}
	s.loops.gate = run
	m.count("check_gate_runs")
	m.wg.Add(1)
	go func() {
		defer log.Recover("check gate", &m.mu)
		defer m.wg.Done()
		defer cancel()
		command := override
		if command == "" {
			command, _ = detectCheckCommand(dir)
		}
		var res checkResult
		if command != "" {
			res = runCheckCommand(ctx, dir, command)
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		m.awaitQueueLocked(s) // a message the owner removes can be back
		if s.loops.gate != run {
			return // a new turn or the Thread's end took it
		}
		s.loops.gate = nil
		if command != "" && !res.cancelled && m.checkGateOpenLocked(s) {
			m.checkGateEndLocked(s, command, res, ended)
		}
		m.startWaitingLocked() // a Thread that starts after this one
	}()
}

// endCheckGateLocked cancels s's running check, as a turn starts or the
// Thread ends. anew starts the gate's rounds again: the owner's message does,
// and the Thread's end. The caller holds mu.
func (m *Manager) endCheckGateLocked(s *webSession, anew bool) {
	if s.loops.gate != nil {
		s.loops.gate.cancel()
		s.loops.gate = nil
	}
	if anew {
		s.loops.gateRounds = 0
	}
}

// checkGateEndLocked shows the check's result after the turn, and on a
// failure, while rounds are left, queues the prompt that sends it back. The
// caller holds mu.
func (m *Manager) checkGateEndLocked(s *webSession, command string, res checkResult, ended time.Time) {
	id, err := newUUID()
	if err != nil {
		log.Warn("check gate: generate id", "thread", s.id, "error", err)
		return
	}
	before := m.summaryLocked(s)
	note := "UAM ran `" + command + "` · "
	if res.passed() {
		note += "passed in " + shortDuration(res.took)
	} else {
		tail := checkGateTail(res.output)
		failure := checkGateFailure(res)
		if s.loops.gateRounds < checkGateRounds {
			s.loops.gateRounds++
			note += fmt.Sprintf("%s · sent the failures back (%d of %d)", failure, s.loops.gateRounds, checkGateRounds)
			s.queue.prompts = append(s.queue.prompts, QueuedPrompt{RequestID: gateRequestPrefix + id, Text: checkGatePrompt(command, res, tail, s.loops.gateRounds), QueuedAt: m.now(),
				Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}})
			m.logThread(s.id, "message queued", "request", gateRequestPrefix+id, "by", "gate", "round", s.loops.gateRounds)
			s.queue.changed = true
			m.count("check_gate_prompts")
		} else {
			note += fmt.Sprintf("%s · not sent back: its %d rounds were used", failure, checkGateRounds)
		}
		if tail != "" {
			f := fence(tail)
			note += "\n\n" + f + "text\n" + tail + "\n" + f
		}
	}
	// Just before the turn's end, so the note stays in the turn it checked
	// (a row begun after a turn's end is the next turn's).
	m.upsertItemLocked(s, agentapi.Item{ID: "check-gate-" + id, Kind: agentapi.ItemNotice, Text: note, Time: ended.Add(-time.Millisecond)}, true)
	m.changedLocked(s, before)
	m.kickDrainLocked(s)
}

// checkGateFailure says how the check failed: its failed tests, else what
// its output failed on, else its exit code.
func checkGateFailure(res checkResult) string {
	if res.timedOut {
		return "timed out after " + shortDuration(checkGateTimeout)
	}
	f := gitLabFailureOf(res.output)
	switch {
	case f.Kind == "tests":
		return fmt.Sprintf("%d failed", gitLabFailedTests(res.output))
	case f.Kind != "":
		return strings.ToLower(gitLabFailureLabels[f.Kind])
	}
	return fmt.Sprintf("exit %d", res.exit)
}

// checkGatePrompt is the prompt that sends a failed check back to the agent.
func checkGatePrompt(command string, res checkResult, tail string, round int) string {
	how := fmt.Sprintf("exit %d", res.exit)
	if res.timedOut {
		how = "it " + checkGateFailure(res)
	} else if c := countsOf(res.output); c != nil {
		how += "; " + c.label
	}
	text := fmt.Sprintf("%suam ran `%s` in this thread's folder after your last turn, and it failed (%s). "+
		"Fix what it reports, then end your turn: uam runs it again then. This message comes from uam, not the owner (round %d of %d).",
		checkGatePromptLead, command, how, round, checkGateRounds)
	if tail == "" {
		return text
	}
	f := fence(tail)
	return text + "\n\nOutput, failures first:\n" + f + "text\n" + tail + "\n" + f
}

// checkFailLineRE matches an output line that names a failure.
var checkFailLineRE = regexp.MustCompile(`(?i)^\s*(?:--- FAIL|FAIL\b|FAILED\b|panic:|✕|×)|\berror\b|\.\w+:\d+(?::\d+)?:`)

// checkGateTail is at most maxCheckGateTail bytes of a check's output: the
// lines that name a failure first, up to half of it, then its end; all of it
// when it fits.
func checkGateTail(output string) string {
	output = strings.TrimSpace(displaytext.SanitizeText(output))
	if len(output) <= maxCheckGateTail {
		return output
	}
	var head strings.Builder
	for line := range strings.SplitSeq(output, "\n") {
		if !checkFailLineRE.MatchString(line) {
			continue
		}
		if head.Len()+len(line)+1 > maxCheckGateTail/2 {
			break
		}
		head.WriteString(line + "\n")
	}
	room := maxCheckGateTail - head.Len() - len("…\n")
	tail := output
	if len(tail) > room {
		tail = tail[len(tail)-room:]
		if i := strings.IndexByte(tail, '\n'); i >= 0 {
			tail = tail[i+1:]
		}
		tail = strings.ToValidUTF8(tail, "")
	}
	if head.Len() == 0 {
		return tail
	}
	return head.String() + "…\n" + tail
}

// shortDuration is "41s", "2m 10s" or "10m".
func shortDuration(d time.Duration) string {
	secs := int(d.Round(time.Second) / time.Second)
	switch {
	case secs < 60:
		return fmt.Sprintf("%ds", secs)
	case secs%60 == 0:
		return fmt.Sprintf("%dm", secs/60)
	}
	return fmt.Sprintf("%dm %ds", secs/60, secs%60)
}

// runCheckCommand runs command, a check or a worktree's setup, in a shell in
// dir, in its own process group with no input and without uam's own
// environment but env, until it exits or ctx ends; the group goes with it.
func runCheckCommand(ctx context.Context, dir, command string, env ...string) checkResult {
	res := checkResult{exit: -1}
	shell, err := feature.Shell()
	if err != nil {
		res.output = "uam found no shell to run it: " + err.Error()
		return res
	}
	c := exec.CommandContext(ctx, shell, "-c", command) // #nosec G204 G702 -- the setup command the owner set, or the check command they set or uam found in the Project's files, run because they turned the check gate on.
	c.Dir = dir
	c.Env = append(feature.CommandEnv(), env...)
	c.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	c.Cancel = func() error { return syscall.Kill(-c.Process.Pid, syscall.SIGKILL) }
	c.WaitDelay = time.Second
	out := &tailBuffer{limit: checkGateCapture}
	c.Stdout, c.Stderr = out, out
	started := time.Now()
	if err := c.Start(); err != nil {
		res.output = "the shell did not start: " + err.Error()
		return res
	}
	_ = c.Wait()
	_ = syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
	res.took, res.exit, res.output = time.Since(started), feature.ExitCode(c.ProcessState), out.String()
	res.timedOut = errors.Is(ctx.Err(), context.DeadlineExceeded)
	res.cancelled = errors.Is(ctx.Err(), context.Canceled)
	return res
}
