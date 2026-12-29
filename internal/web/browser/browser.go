// Package browser gets a browser ready for agents, who then use it in their shell
// with Microsoft's playwright-cli: the Edge or Chrome on the owner's own computer,
// with the owner's sign-ins, through a port that the owner forwards to this server
// (owner.go), or a Chrome that UAM runs on this server (server.go). This package
// has the tool, checks the setup (status.go) and ends the sessions. See
// docs/guide/my-browser.md.
package browser

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	// ToolName is the tool that gets a browser ready.
	ToolName = "uam_browser"

	onServer = "server"
	onOwner  = "owner"

	// lookEvery is how often UAM looks for sessions that ended by themselves.
	lookEvery = time.Minute
	// answerWait bounds a command that does not wait for a page or a person.
	answerWait = 10 * time.Second
)

var (
	errOff       = feature.Errorf(http.StatusConflict, "My browser is turned off in Settings")
	errServerOff = feature.Errorf(http.StatusConflict, "The browser on the server is turned off in Settings")
	errNewSetup  = errors.New("the owner changed the settings of the browser. Call uam_browser again if you still need it")
	errCut       = errors.New("the owner disconnected the browser. Do not connect again unless the owner asks for it")
	errClosed    = errors.New("the owner closed the browser on the server. The next call starts it again, without your tabs and sign-ins")
	errEnded     = errors.New("the session ended")
)

// Offer says which browsers a conversation got with its tool: the owner's own one
// and the one on the server.
type Offer struct{ Owner, Server bool }

// Tool is uam_browser as a Thread's conversation registers it. Only an agent that
// has both browsers gets the argument that chooses one.
func (o Offer) Tool() agentapi.HostTool {
	const (
		owner  = "the Edge or Chrome on the owner's own computer, where the owner is signed in, for pages that need the owner's account"
		server = "a Chrome on this server, without the owner's sign-ins, for public pages and for a page that you build"
	)
	use, props := owner, map[string]any{}
	switch {
	case o.Owner && o.Server:
		use = server + ", or with `browser` = owner " + owner
		props["browser"] = feature.EnumProp("server is the default. Use owner only for a page that needs the owner's sign-in.", onServer, onOwner)
	case o.Server:
		use = server
	}
	return agentapi.HostTool{
		Name: ToolName, MainAgentOnly: true,
		Description: "Gets a web browser ready for you: " + use + ". The answer says how you then read pages, click, type and take screenshots, with the command playwright-cli in your shell. Do not start a browser for this in another way.",
		Parameters:  feature.ToolSchema(nil, props),
	}
}

// choose gives the browser of a call that names it, or else the one that the tool
// was described with: a switch that changed since then must not send the call to
// the other one.
func (o Offer) choose(name string) (owner bool, err error) {
	switch {
	case o.Server && (name == "" || name == onServer):
		return false, nil
	case o.Owner && (name == onOwner || name == "" && !o.Server):
		return true, nil
	}
	return false, fmt.Errorf("you have no browser %q", clip(name, 40))
}

// Core is what the browsers need of the service.
type Core interface {
	// BrowserOn and ServerBrowserOn are the two switches, as last saved,
	// BrowserPort the port on this server that leads to the owner's browser, and
	// ServerBrowserNoSandbox whether the other one starts without its sandbox.
	BrowserOn() bool
	BrowserPort() int
	ServerBrowserOn() bool
	ServerBrowserNoSandbox() bool
	// BrowserFor is why the Thread id cannot use the owner's browser now, the
	// switch aside, and nil when it can.
	BrowserFor(id string) error
	Thread(id string) (feature.Thread, error)
	// StartTurnCall ties a tool call to its Thread, which must be active: the
	// context ends when the Thread is put away or its turn is stopped. end must
	// run when the call returns.
	StartTurnCall(ctx context.Context, id string) (call context.Context, end func(), err error)
	// AskOwner shows a question with one choice on the Thread and returns when
	// the owner chose it. The end of ctx takes the question away.
	AskOwner(ctx context.Context, id, callID, title, text, choice string) error
	// Count adds one to a number of the service's statistics.
	Count(name string)
}

// Feature has the sessions of the Threads in both browsers.
type Feature struct {
	core Core
	// dir has what the sessions write, the text of signed-in pages too, and the
	// profile of the Chrome on this server. Only its user can read it.
	dir string
	// find gives playwright-cli, and findChrome the Chrome of this server.
	find       func(name string) (string, error)
	findChrome func() string
	versions   versions
	// What the tests shorten.
	look, allow, ownerRest, serverRest time.Duration

	// work counts what runs without a call, for Wait.
	work sync.WaitGroup

	// mu guards what follows. Nothing waits under it.
	mu       sync.Mutex
	stopped  bool
	sessions map[key]*session
	// cut is set from Disconnect until a check in Settings: the agent would connect
	// again with its next call.
	cut bool
	// chrome is nil while none runs, and problem why the last start failed.
	chrome  *chrome
	problem error
}

// key names a session: a Thread has at most one in each browser.
type key struct {
	thread string
	owner  bool
}

// name is the one that playwright-cli knows the session by.
func (k key) name() string {
	name := "uam-" + k.thread[:min(8, len(k.thread))]
	if k.owner {
		name += "-owner"
	}
	return name
}

// session is a session of playwright-cli, from the first call to its end.
type session struct {
	key
	// dir is the folder of the Thread, out what the session writes, and config the
	// file with its settings there.
	dir, out, config string
	// ctx ends with the session, and its cause says why.
	ctx context.Context
	end context.CancelCauseFunc
	// turn is held by the call that connects, and by the end: one by one.
	turn chan struct{}
	// open is whether it was connected. Feature.mu guards it.
	open bool
	// gone is closed once nothing of it is left.
	gone chan struct{}
}

// New builds the feature over core. dir is a folder that only this service uses.
func New(core Core, dir string) *Feature {
	return &Feature{core: core, dir: dir, find: exec.LookPath, findChrome: findChrome, look: lookEvery, allow: allowTimeout, ownerRest: time.Hour, serverRest: 10 * time.Minute, sessions: map[key]*session{}}
}

// Start ends the sessions that a service that was killed left behind, and removes
// what they wrote.
func (f *Feature) Start() {
	left, _ := os.ReadDir(f.dir)
	for _, folder := range left {
		if err := endProcesses(filepath.Join(f.dir, folder.Name(), configName)); err != nil {
			log.Warn("browser session of the last run not ended", "session", folder.Name(), "error", err)
		}
	}
	if err := os.RemoveAll(f.dir); err != nil {
		log.Warn("folder of the browser sessions not removed", "error", err)
	}
}

// Call runs a uam_browser call of the Thread id.
func (f *Feature) Call(ctx context.Context, offer Offer, id string, call agentapi.HostToolCall) agentapi.HostToolResult {
	text, err := f.call(ctx, offer, id, call)
	if err != nil {
		return agentapi.HostToolResult{Text: err.Error(), Failed: true}
	}
	return agentapi.HostToolResult{Text: text}
}

func (f *Feature) call(ctx context.Context, offer Offer, id string, call agentapi.HostToolCall) (string, error) {
	if call.TaskID != id || call.AgentID != "" || call.CallID == "" || len(call.CallID) > feature.MaxCallID {
		return "", errors.New("only the main agent can use the browser. Report the need to your main agent")
	}
	var in struct {
		Browser string `json:"browser"`
	}
	if err := feature.DecodeToolArgs(call.Arguments, &in); err != nil {
		return "", err
	}
	owner, err := offer.choose(in.Browser)
	if err != nil {
		return "", err
	}
	if err := f.refused(key{id, owner}); err != nil {
		return "", err
	}
	ctx, end, err := f.core.StartTurnCall(ctx, id)
	if err != nil {
		return "", err
	}
	defer end()
	cli, err := f.program()
	if err != nil {
		return "", err
	}
	s, err := f.take(ctx, key{id, owner})
	if err != nil {
		return "", err
	}
	defer func() { <-s.turn }()
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	defer context.AfterFunc(s.ctx, func() { cancel(context.Cause(s.ctx)) })()
	again := f.opened(s)
	if again {
		if again = reaches(ctx, cli, s); ctx.Err() != nil {
			return "", context.Cause(ctx)
		}
	}
	if !again {
		if err := f.connect(ctx, cli, s, call); err != nil {
			f.mu.Lock()
			defer f.mu.Unlock()
			f.endLocked(s, err)
			return "", context.Cause(s.ctx)
		}
	}
	if owner {
		f.core.Count("browser_calls")
	} else {
		f.core.Count("server_browser_calls")
	}
	return answer(s, cli, again), nil
}

// off is the refusal while the switch of a browser is off.
func (f *Feature) off(owner bool) error {
	switch {
	case owner && !f.core.BrowserOn():
		return errOff
	case !owner && !f.core.ServerBrowserOn():
		return errServerOff
	}
	return nil
}

// refused is off, or why the Thread of k cannot use the owner's browser now.
func (f *Feature) refused(k key) error {
	if err := f.off(k.owner); err != nil || !k.owner {
		return err
	}
	return f.core.BrowserFor(k.thread)
}

// take gives the session of k, a new one if there is none, once the earlier calls
// of the Thread are done. The caller gives its turn back.
func (f *Feature) take(ctx context.Context, k key) (*session, error) {
	thread, err := f.core.Thread(k.thread)
	if err != nil {
		return nil, err
	}
	for {
		f.mu.Lock()
		s := f.sessions[k]
		if s == nil {
			if f.stopped {
				f.mu.Unlock()
				return nil, feature.ErrShuttingDown
			}
			out := filepath.Join(f.dir, k.name())
			s = &session{key: k, dir: thread.Workdir, out: out, config: filepath.Join(out, configName), turn: make(chan struct{}, 1), gone: make(chan struct{})}
			s.ctx, s.end = context.WithCancelCause(context.Background())
			s.turn <- struct{}{} // of this call: it connects s or ends it
			f.sessions[k] = s
			f.work.Go(func() { f.watch(s) })
			f.mu.Unlock()
			return s, nil
		}
		ended := s.ctx.Err() != nil
		f.mu.Unlock()
		if ended { // the next one has the same name, so this one must be gone
			select {
			case <-s.gone:
				continue
			case <-ctx.Done():
				return nil, context.Cause(ctx)
			}
		}
		select {
		case s.turn <- struct{}{}:
			if s.ctx.Err() == nil {
				return s, nil
			}
			<-s.turn
			return nil, context.Cause(s.ctx)
		case <-s.ctx.Done():
			return nil, context.Cause(s.ctx)
		case <-ctx.Done():
			return nil, context.Cause(ctx)
		}
	}
}

// connect makes the session with an empty folder for what it writes. The caller
// has the turn of s.
func (f *Feature) connect(ctx context.Context, cli string, s *session, call agentapi.HostToolCall) error {
	f.setOpen(s, false)
	// Again, now that SettingsChanged and EndOwner can end s.
	if err := f.refused(s.key); err != nil {
		return err
	}
	// playwright-cli also reads its settings in the project's folder and in the home
	// folder. They can put a script in each page, so also in those with the owner's
	// sign-ins. A file of UAM takes the place of the first and overrides the second.
	if err := errors.Join(s.clear(), os.MkdirAll(s.out, 0o700), os.WriteFile(s.config, []byte(`{"browser":{"initScript":[],"initPage":[]}}`), 0o600)); err != nil {
		return fmt.Errorf("the session cannot be made: %w", err)
	}
	open := func(ctx context.Context, env []string, args ...string) error {
		_, err := run(ctx, cli, s.dir, append(env, "PLAYWRIGHT_MCP_OUTPUT_DIR="+s.out), append([]string{"-s=" + s.name(), configArg + s.config}, args...)...)
		return err
	}
	var err error
	if s.owner {
		err = f.attach(ctx, cli, s, call, open)
	} else {
		err = f.openTab(ctx, open)
	}
	if err == nil {
		f.setOpen(s, true)
	}
	return err
}

func (f *Feature) opened(s *session) bool { f.mu.Lock(); defer f.mu.Unlock(); return s.open }

func (f *Feature) setOpen(s *session, open bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	s.open = open
}

// reaches reports whether a command still reaches s. The agent can have ended it,
// and so does the time without a command, or the end of the browser.
func reaches(ctx context.Context, cli string, s *session) bool {
	ctx, cancel := context.WithTimeout(ctx, answerWait)
	defer cancel()
	_, err := run(ctx, cli, s.dir, nil, "-s="+s.name(), "tab-list")
	return err == nil
}

// clear ends the processes of s and removes what it wrote. The connection to the
// browser ends with them, also when playwright-cli is gone or looks for its
// sessions in a different place now. The tabs in the owner's browser stay open.
func (s *session) clear() error {
	return errors.Join(endProcesses(s.config), os.RemoveAll(s.out))
}

// watch ends s when playwright-cli ended it, so that its folder does not stay.
func (f *Feature) watch(s *session) {
	defer log.Recover("browser session", &f.mu)
	tick := time.NewTicker(f.look)
	defer tick.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-tick.C:
		}
		select {
		case s.turn <- struct{}{}:
		default: // a call connects it
			continue
		}
		if f.opened(s) && len(processes(configArg+s.config)) == 0 {
			f.mu.Lock()
			f.endLocked(s, errEnded)
			f.mu.Unlock()
		}
		<-s.turn
	}
}

// endLocked ends s for why, and its call too. What is left of it goes away in the
// background. The caller holds mu.
func (f *Feature) endLocked(s *session, why error) {
	if s.ctx.Err() != nil {
		return
	}
	s.end(why)
	s.open = false
	f.work.Go(func() {
		defer log.Recover("end of a browser session", &f.mu)
		s.turn <- struct{}{}
		if err := s.clear(); err != nil {
			log.Warn("browser session not ended", "session", s.name(), "error", err)
		}
		f.mu.Lock()
		delete(f.sessions, s.key)
		var unused *chrome
		if !f.anyLocked(false) {
			unused, f.chrome = f.chrome, nil
		}
		f.mu.Unlock()
		if unused != nil {
			unused.stop()
			<-unused.gone
		}
		close(s.gone)
	})
}

// anyLocked reports whether one of the browsers has a session. The caller holds mu.
func (f *Feature) anyLocked(owner bool) bool {
	for k := range f.sessions {
		if k.owner == owner {
			return true
		}
	}
	return false
}

// endAll ends the sessions in one of the browsers, and the Chrome on this server
// with its last ones: the next call must not get one that was started in a way that
// the owner changed. wait returns when nothing of them is left.
func (f *Feature) endAll(owner bool, why error) (wait func()) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var gone []chan struct{}
	for k, s := range f.sessions {
		if k.owner == owner {
			f.endLocked(s, why)
			gone = append(gone, s.gone)
		}
	}
	if c := f.chrome; !owner && c != nil {
		f.chrome = nil
		c.stop()
		gone = append(gone, c.gone)
	}
	return func() {
		for _, g := range gone {
			<-g
		}
	}
}

// ThreadEnded ends the sessions of the Thread id, which was settled or archived,
// and waits for that: its folder can go next.
func (f *Feature) ThreadEnded(id string) {
	for _, owner := range []bool{true, false} {
		f.mu.Lock()
		s := f.sessions[key{id, owner}]
		if s != nil {
			f.endLocked(s, errEnded)
		}
		f.mu.Unlock()
		if s != nil {
			<-s.gone
		}
	}
}

// EndOwner ends the session of the Thread id in the owner's browser for why, and
// the call that connects it.
func (f *Feature) EndOwner(id string, why error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if s := f.sessions[key{id, true}]; s != nil {
		f.endLocked(s, why)
	}
}

// SettingsChanged ends the sessions in a browser that is off now, and those in one
// whose port or way to start is not the same. The service calls it after each
// save, in the order of the saves.
func (f *Feature) SettingsChanged(samePort, sameStart bool) {
	if !sameStart {
		f.mu.Lock()
		f.problem = nil
		f.mu.Unlock()
	}
	for owner, same := range map[bool]bool{true: samePort, false: sameStart} {
		if err := f.off(owner); err != nil {
			f.endAll(owner, err)
		} else if !same {
			f.endAll(owner, errNewSetup)
		}
	}
}

// Stop ends all sessions for the stop of the service. It does not wait (Wait).
func (f *Feature) Stop() {
	f.mu.Lock()
	f.stopped = true
	f.mu.Unlock()
	f.endAll(true, feature.ErrShuttingDown)
	f.endAll(false, feature.ErrShuttingDown)
}

// Wait waits, after Stop, until all sessions have ended or ctx does.
func (f *Feature) Wait(ctx context.Context) {
	ended := make(chan struct{})
	go func() { f.work.Wait(); close(ended) }()
	select {
	case <-ended:
	case <-ctx.Done():
	}
}
