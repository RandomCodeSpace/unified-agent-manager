// Package computer lets agents run PowerShell commands on the owner's own Windows
// computer, through a port that the owner forwards to this server
// (docs/guide/my-computer.md). A small script of UAM runs there in a window
// (uam-windows.ps1). A command runs without a question only when it is on the
// owner's list, and the history keeps each one.
package computer

import (
	"context"
	"crypto/rand"
	_ "embed"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	// ToolName is the tool that runs a command.
	ToolName = "uam_powershell"
	// DefaultPort is the port of the script, and the one of this server that leads to it.
	DefaultPort = 9223
	minPort     = 1024
	maxPort     = 65535

	defaultSeconds = 120
	maxSeconds     = 600
	maxFolder      = 1000

	// The answers to the question. To decline it is "Do not run".
	runOnce     = "Run once"
	alwaysAllow = "Always allow"
)

//go:embed uam-windows.ps1
var script []byte

// Tool is uam_powershell as a Thread's conversation registers it.
var Tool = agentapi.HostTool{
	Name: ToolName, MainAgentOnly: true,
	Description: "Run a PowerShell command on the owner's own Windows computer, not on this server. A command that is not on the owner's list waits for their answer. Do only what the task needs. " +
		"Start a program that keeps running with Start-Process. To show the owner a page of a dev server on this server, start there `ssh -N -L 5173:localhost:5173 <this server>` with Start-Process and then the address.",
	Parameters: feature.ToolSchema([]string{"command"}, map[string]any{
		"command": feature.StringProp("The whole command, in the syntax of Windows PowerShell 5.1. It starts in the owner's home folder."),
		"folder":  feature.StringProp("The folder on that computer to run it in."),
		"seconds": map[string]any{"type": "integer", "minimum": 1, "maximum": maxSeconds, "description": fmt.Sprintf("The time limit, %d if you give none.", defaultSeconds)},
		"rule":    feature.StringProp("The same command with * for one argument that changes, for example `Get-Content *`. The owner can allow this for later commands too. Leave it out when only this exact command is safe."),
	}),
}

var (
	errOff = feature.Errorf(http.StatusConflict, "My computer is turned off in Settings")
	keyRE  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// Core is what the feature needs of the service.
type Core interface {
	// ComputerOn is the setting, as last saved.
	ComputerOn() bool
	// ComputerFor is why the Thread id cannot use the computer now, the setting
	// aside, and nil when it can.
	ComputerFor(id string) error
	// Computer has the port, the key and the list; ChangeComputer saves what change makes of them.
	Computer() (store.WebComputer, error)
	ChangeComputer(change func(*store.WebComputer) error) error
	// StartTurnCall ties a tool call to its Thread, which must be active: the
	// context ends when the Thread is put away or its turn is stopped. end must
	// run when the call returns.
	StartTurnCall(ctx context.Context, id string) (call context.Context, end func(), err error)
	// Ask shows a question of UAM on the Thread and waits for the owner. The end
	// of ctx takes the question away.
	Ask(ctx context.Context, id, prefix string, ix agentapi.Interaction) (agentapi.Answer, error)
	// ThreadName is the name of the Thread as the list shows it.
	ThreadName(id string) string
	// SetComputer shows on the Thread the computer and how many commands ran
	// there; an empty name, or the setting being off, shows none.
	SetComputer(id, name string, commands int)
	// Count adds one to a number of the service's statistics.
	Count(name string)
}

// Feature runs the commands of the Threads.
type Feature struct {
	core    Core
	history history
	client  client // without the port and the key
	// work counts the calls, for Wait.
	work sync.WaitGroup

	mu      sync.Mutex
	stopped bool
	// shown is whether the Threads show the computer.
	shown bool
	// calls has the Thread of each call that goes on.
	calls map[*context.CancelCauseFunc]string
}

// New builds the feature over core. dir is UAM's config folder.
func New(core Core, dir string) *Feature { return NewWithRecords(core, dir, nil) }

// NewWithRecords is New with the history in records, or on disk when records is
// nil.
func NewWithRecords(core Core, dir string, records *store.Records) *Feature {
	return &Feature{core: core, history: history{records: records, path: filepath.Join(dir, historyFile), now: time.Now},
		client: client{extra: 15 * time.Second, stopEvery: time.Second, stopWait: 10 * time.Second},
		calls:  map[*context.CancelCauseFunc]string{}}
}

// Load shows the history on the Threads, which the core has loaded, while the
// feature is on.
func (f *Feature) Load() { f.show(f.core.ComputerOn()) }

// show puts the computer on the Threads that used it, or takes it away.
func (f *Feature) show(on bool) {
	f.mu.Lock()
	changed := f.shown != on
	f.shown = on
	f.mu.Unlock()
	if !changed {
		return
	}
	for id, u := range f.history.threads() {
		if !on {
			u = used{}
		}
		f.core.SetComputer(id, u.computer, u.commands)
	}
}

// Routes registers the routes of the settings page.
func (f *Feature) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/computer", f.whenOn(f.handleStatus))
	mux.HandleFunc("PATCH /api/computer", f.whenOn(f.handleChange))
	mux.HandleFunc("GET /api/computer/script", f.whenOn(f.handleScript))
	mux.HandleFunc("GET /api/computer/history", f.whenOn(f.handleHistory))
	mux.HandleFunc("GET /api/computer/history/download", f.whenOn(f.handleDownload))
}

func (f *Feature) whenOn(handle http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !f.core.ComputerOn() {
			feature.WriteFailure(w, errOff)
			return
		}
		handle(w, r)
	}
}

// SettingsChanged ends the calls once the feature is off.
func (f *Feature) SettingsChanged(on bool) {
	if !on {
		f.EndCalls("", errOff)
	}
	f.show(on)
}

// Stop ends the calls for the stop of the service. It does not wait (Wait).
func (f *Feature) Stop() {
	f.mu.Lock()
	f.stopped = true
	f.mu.Unlock()
	f.EndCalls("", feature.ErrShuttingDown)
}

// Wait waits, after Stop, until the calls have ended or ctx does.
func (f *Feature) Wait(ctx context.Context) {
	ended := make(chan struct{})
	go func() { f.work.Wait(); close(ended) }()
	select {
	case <-ended:
	case <-ctx.Done():
	}
}

// EndCalls ends the calls of the Thread id for why, or those of all for "".
func (f *Feature) EndCalls(id string, why error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for cancel, thread := range f.calls {
		if id == "" || id == thread {
			(*cancel)(why)
		}
	}
}

// off is why the Thread id cannot use the computer now.
func (f *Feature) off(id string) error {
	if !f.core.ComputerOn() {
		return errOff
	}
	return f.core.ComputerFor(id)
}

// start registers a call of the Thread id, which EndCalls then ends.
func (f *Feature) start(ctx context.Context, id string) (context.Context, func(), error) {
	ctx, cancel := context.WithCancelCause(ctx)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.stopped {
		cancel(nil)
		return nil, nil, feature.ErrShuttingDown
	}
	f.calls[&cancel] = id
	f.work.Add(1)
	return ctx, func() {
		f.mu.Lock()
		delete(f.calls, &cancel)
		f.mu.Unlock()
		cancel(nil)
		f.work.Done()
	}, nil
}

type args struct {
	Command string `json:"command"`
	Folder  string `json:"folder"`
	Seconds int    `json:"seconds"`
	Rule    string `json:"rule"`
}

// check makes the call ready: the folder becomes a part of the command and of
// the proposed rule. So the question, the list, the history and the window on
// the computer all have the one text that runs.
func (a *args) check() error {
	a.Command = strings.TrimSpace(strings.ReplaceAll(a.Command, "\r\n", "\n"))
	a.Rule, a.Folder = strings.TrimSpace(a.Rule), strings.TrimSpace(a.Folder)
	switch {
	case a.Seconds == 0:
		a.Seconds = defaultSeconds
	case a.Seconds < 0 || a.Seconds > maxSeconds:
		return fmt.Errorf("seconds must be 1 to %d. Start a program that runs longer with Start-Process", maxSeconds)
	}
	if a.Command == "" {
		return errors.New("give the command")
	}
	if a.Folder != "" {
		if len(a.Folder) > maxFolder || strings.ContainsAny(a.Folder, quotes+"\n\t") {
			return errors.New("folder must be the path of one folder, without quotes")
		}
		in := "Set-Location -LiteralPath '" + a.Folder + "' -ErrorAction Stop; "
		a.Command = in + a.Command
		if a.Rule != "" {
			a.Rule = in + a.Rule
		}
	}
	return checkText("command", a.Command)
}

// always is the rule that "Always allow" adds: the one that the agent proposed
// when it is a rule and allows this command, else the command alone.
func (a *args) always() store.WebComputerRule {
	r := store.WebComputerRule{Text: a.Rule}
	// The question shows the rule as code: what would end that early is left out.
	if a.Rule != a.Command && !strings.ContainsAny(a.Rule, "`\n") && checkRule(r) == nil && matches(r, a.Command) {
		return r
	}
	return store.WebComputerRule{Text: a.Command, Exact: strings.Contains(a.Command, "*")}
}

// Call runs a uam_powershell call of the Thread id.
func (f *Feature) Call(ctx context.Context, id string, call agentapi.HostToolCall) agentapi.HostToolResult {
	text, failed, err := f.call(ctx, id, call)
	if err != nil {
		return agentapi.HostToolResult{Text: err.Error(), Failed: true}
	}
	return agentapi.HostToolResult{Text: text, Failed: failed}
}

func (f *Feature) call(ctx context.Context, id string, call agentapi.HostToolCall) (text string, failed bool, err error) {
	if call.TaskID != id || call.AgentID != "" || call.CallID == "" || len(call.CallID) > feature.MaxCallID {
		return "", false, errors.New("only the main agent can use the owner's computer. Report the need to your main agent")
	}
	var a args
	if err := feature.DecodeToolArgs(call.Arguments, &a); err != nil {
		return "", false, err
	}
	if err := a.check(); err != nil {
		return "", false, err
	}
	ctx, end, err := f.core.StartTurnCall(ctx, id)
	if err != nil {
		return "", false, err
	}
	defer end()
	ctx, done, err := f.start(ctx, id)
	if err != nil {
		return "", false, err
	}
	defer done()
	if err := f.off(id); err != nil {
		return "", false, err
	}
	set, err := f.core.Computer()
	if err != nil {
		return "", false, err
	}
	c := f.clientFor(set)
	who, state := c.check(ctx)
	if err := context.Cause(ctx); err != nil {
		return "", false, err
	}
	if state != stateReady {
		f.core.Count("computer_not_there")
		return "", false, errors.New(missing(state, c.port))
	}
	e := entry{ID: rand.Text(), At: f.history.now().UTC(), ThreadID: id, Thread: f.core.ThreadName(id), Computer: who.Computer, Command: a.Command}
	if err := f.allow(ctx, &e, a, set, call); err != nil {
		return "", false, err
	}
	began := time.Now()
	call.ReportProgress("Running on " + who.Computer)
	got, err := c.run(ctx, e.ID, a.Command, a.Seconds)
	e.Millis = time.Since(began).Milliseconds()
	if no := notTaken(""); errors.As(err, &no) {
		return "", false, f.notRun(e, err)
	}
	switch {
	case err != nil:
		e.Ended = endedLost
	case got.Ended != "":
		e.Ended = got.Ended
	case got.Error != "":
		e.Ended = endedFailed
	case got.Errors:
		e.Ended, e.Exit = endedErrors, got.Exit
	default:
		e.Ended, e.Exit = endedDone, got.Exit
	}
	f.save(e)
	f.core.Count("computer_commands")
	if e.Decided == decidedRule {
		f.core.Count("computer_by_rule")
	}
	if e.Ended != endedDone || e.Exit != 0 {
		f.core.Count("computer_failed")
	}
	if u, ok := f.history.threads()[id]; ok {
		if u.commands == 1 {
			f.core.Count("computer_threads")
		}
		f.core.SetComputer(id, u.computer, u.commands)
	}
	if err != nil {
		return "", false, err
	}
	text, failed = got.text(a.Seconds, context.Cause(ctx))
	return text, failed, nil
}

// allow returns once the command may run now. The owner can stop it or change the
// settings while it waits for the answer or for the disk, so it looks again as
// the last step.
func (f *Feature) allow(ctx context.Context, e *entry, a args, set store.WebComputer, call agentapi.HostToolCall) error {
	for {
		if err := f.decide(ctx, e, a, set.Rules, call); err != nil {
			return err
		}
		now, err := f.core.Computer()
		off := f.off(e.ThreadID)
		switch why := context.Cause(ctx); {
		case why != nil:
			err = why
		case err != nil:
		case off != nil:
			err = off
		case now.Port != set.Port || now.Key != set.Key:
			err = errors.New("the port or the key of the owner's computer changed in Settings before the command ran, so it did not run. Call this again")
		}
		if err != nil {
			return f.notRun(*e, err)
		}
		if rule, ok := allowing(now.Rules, a.Command); e.Decided == decidedOnce || ok && rule.Text == e.Rule {
			return nil
		}
		set = now
	}
}

// notRun writes that a command that could run did not, and gives why.
func (f *Feature) notRun(e entry, why error) error {
	e.Decided, e.Rule = decidedNone, ""
	f.save(e)
	return why
}

// decide returns once the command may run, with the history written: by a rule
// of the list, or by the owner's answer.
func (f *Feature) decide(ctx context.Context, e *entry, a args, rules []store.WebComputerRule, call agentapi.HostToolCall) error {
	put := func() error {
		if err := f.history.put(*e); err != nil {
			return f.notRun(*e, fmt.Errorf("UAM could not write its history of commands, so it did not run this one: %w", err))
		}
		return nil
	}
	if rule, ok := allowing(rules, a.Command); ok {
		e.Decided, e.Rule = decidedRule, rule.Text
		return put()
	}
	e.Decided, e.Rule = decidedWaiting, ""
	if err := put(); err != nil {
		return err
	}
	rule := a.always()
	adds := "Always allow adds this exact command."
	if rule.Text != a.Command {
		adds = "Always allow adds `" + rule.Text + "`"
	}
	call.ReportProgress("Waiting for your answer")
	answer, err := f.core.Ask(ctx, e.ThreadID, "uam-computer-", agentapi.Interaction{
		ToolCallID: call.CallID, Title: "Command for your computer", Detail: a.Command,
		Questions: []agentapi.Question{{Text: "Run this command on your computer?\n\n" + adds, Choices: []string{runOnce, alwaysAllow}}},
	})
	why := context.Cause(ctx)
	switch {
	case answer.Reject || err == nil && why == nil && (len(answer.Answers) != 1 || len(answer.Answers[0]) != 1): // a "no" counts, also with a Stop
		e.Decided = decidedRefused
		f.save(*e)
		f.core.Count("computer_refused")
		return errors.New("the owner does not want this command to run. Do not run it again, and do not try the same with other words or in another way. Go on without it, and say what you could not do")
	case why != nil:
		return f.notRun(*e, why)
	case err != nil:
		return f.notRun(*e, err)
	}
	e.Decided = decidedOnce
	if answer.Answers[0][0] == alwaysAllow {
		if err := f.core.ChangeComputer(func(c *store.WebComputer) error { return addRule(c, rule) }); err != nil {
			log.Warn("add a command to the list of the owner's computer failed", "error", err)
		} else {
			e.Decided, e.Rule = decidedRule, rule.Text
		}
	}
	return put()
}

// save is put for a command that has ended or does not run.
func (f *Feature) save(e entry) {
	if err := f.history.put(e); err != nil {
		log.Warn("write the history of the owner's computer failed", "error", err)
	}
}

func addRule(c *store.WebComputer, r store.WebComputerRule) error {
	switch err := checkRule(r); {
	case err != nil:
		return feature.Errorf(http.StatusBadRequest, "%s", err)
	case slices.Contains(c.Rules, r):
		return nil
	case len(c.Rules) >= maxRules:
		return feature.Errorf(http.StatusBadRequest, "the list has %d commands already. Remove one first", maxRules)
	}
	c.Rules = append(c.Rules, r)
	return nil
}

func (f *Feature) clientFor(set store.WebComputer) client {
	c := f.client
	c.port, c.key = DefaultPort, set.Key
	if set.Port != 0 {
		c.port = set.Port
	}
	return c
}

// status is GET /api/computer. It never has the key.
type status struct {
	Port  int    `json:"port"`
	State string `json:"state"`
	host
	// HasKey is whether a key is saved, and KeyError why it cannot be used.
	HasKey   bool                    `json:"has_key"`
	KeyError string                  `json:"key_error,omitempty"`
	Rules    []store.WebComputerRule `json:"rules"`
}

func (f *Feature) handleStatus(w http.ResponseWriter, r *http.Request) {
	set, err := f.core.Computer()
	if err != nil {
		feature.WriteFailure(w, err)
		return
	}
	c := f.clientFor(set)
	s := status{Port: c.port, HasKey: set.Key != "" || set.SealedKey != "", KeyError: set.KeyError, Rules: set.Rules}
	if s.Rules == nil {
		s.Rules = []store.WebComputerRule{}
	}
	s.host, s.State = c.check(r.Context())
	feature.WriteJSON(w, http.StatusOK, s)
}

// change is the body of PATCH /api/computer: the port, the key, or one more or
// one less rule.
type change struct {
	Port   *int                   `json:"port"`
	Key    *string                `json:"key"`
	Add    *string                `json:"add_rule"`
	Remove *store.WebComputerRule `json:"remove_rule"`
}

func (f *Feature) handleChange(w http.ResponseWriter, r *http.Request) {
	var body change
	if !feature.DecodeBody(w, r, &body) {
		return
	}
	err := f.core.ChangeComputer(func(c *store.WebComputer) error {
		if body.Port != nil {
			if *body.Port < minPort || *body.Port > maxPort {
				return feature.Errorf(http.StatusBadRequest, "the port must be %d to %d", minPort, maxPort)
			}
			c.Port = *body.Port
			if c.Port == DefaultPort {
				c.Port = 0
			}
		}
		if body.Key != nil {
			key := strings.TrimSpace(*body.Key)
			if key != "" && !keyRE.MatchString(key) {
				return feature.Errorf(http.StatusBadRequest, "this is not the key of the script: it has 64 characters, 0 to 9 and a to f")
			}
			c.Key, c.SealedKey, c.KeyError = key, "", ""
		}
		if body.Remove != nil {
			c.Rules = slices.DeleteFunc(slices.Clone(c.Rules), func(x store.WebComputerRule) bool { return x == *body.Remove })
		}
		if body.Add != nil {
			return addRule(c, store.WebComputerRule{Text: strings.TrimSpace(*body.Add)})
		}
		return nil
	})
	if err != nil {
		feature.WriteFailure(w, err)
		return
	}
	f.handleStatus(w, r)
}

func (f *Feature) handleScript(w http.ResponseWriter, _ *http.Request) {
	attachment(w, "text/plain; charset=utf-8", "uam-windows.ps1", script)
}

func (f *Feature) handleHistory(w http.ResponseWriter, r *http.Request) {
	feature.WriteJSON(w, http.StatusOK, map[string][]entry{"commands": f.history.newest(r.URL.Query().Get("q"))})
}

func (f *Feature) handleDownload(w http.ResponseWriter, _ *http.Request) {
	attachment(w, "application/x-ndjson", "uam-computer-history.jsonl", f.history.all())
}

func attachment(w http.ResponseWriter, kind, name string, data []byte) {
	w.Header().Set("Content-Type", kind)
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if _, err := w.Write(data); err != nil {
		log.Debug("write web response failed", "error", err)
	}
}
