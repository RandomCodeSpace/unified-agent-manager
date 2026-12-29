package copilot

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"testing/synctest"
	"time"
	"unicode/utf8"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

type fakeClient struct {
	mu        sync.Mutex
	started   int
	stopped   int
	forced    int
	startErr  error
	createErr error
	pingErr   error
	// pingScript answers the next pings in order, before pingErr does;
	// pings counts every ping.
	pingScript []error
	pings      int
	resumeErr  error
	models     []rpc.Model
	fusion     *rpc.AutoTierMetadata // Fusion's levels, listed beside the models
	modelsErr  error
	quota      map[string]rpc.AccountQuotaSnapshot
	quotaErr   error
	sessions   []*fakeSession
	create     []*copilot.CreateSessionOptions
	resume     []*copilot.ResumeSessionOptions
	// reply answers SendAndWait on the sessions created afterwards.
	reply     func(context.Context, copilot.MessageOptions) (string, error)
	deleted   []string
	deleteCtx []error // each DeleteSession context's error when it was called
	deleteErr error
	// journal is served by ReadEvents, backward in pages of pageSize (all
	// at once when 0); reads records every request.
	journal      []copilot.SessionEvent
	pageSize     int
	readErr      error
	reads        []rpc.SessionsReadPersistedEventsRequest
	listed       []copilot.SessionMetadata
	listErr      error
	listDirs     []string
	inUse        []string
	inUseErr     error
	checked      [][]string
	catalog      []rpc.CurrentToolMetadata
	catalogErr   error
	catalogHook  func(read int)
	toolCatalogs []fakeToolCatalog
	// expireRead makes the read with that number (from 1) append grow to
	// the journal and report its cursor expired, as when the CLI replaced
	// the journal a read had pinned.
	expireRead int
	grow       []copilot.SessionEvent
	// todos are the todo rows of the sessions resumed afterwards.
	todos []rpc.PlanSQLTodosRow
	// wrap, when set, returns the session a create or resume hands out, to
	// add optional runtime methods to the fake.
	wrap func(*fakeSession) sdkSession
	// permMode answers SetPermissionMode on the sessions opened afterwards.
	permMode func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error)
	// permCaps answers PermissionCapabilities on the sessions opened
	// afterwards; nil enables assisted approval.
	permCaps func() (*rpc.PermissionsCapabilities, error)
	// decisionModels is what ListModels lists beside the models.
	decisionModels []rpc.DecisionModelInfo
	// agents are the custom agents of the sessions opened afterwards, and
	// switchErr their model switches' error.
	agents    []rpc.AgentInfo
	switchErr error
}

// ReadEvents serves journal newest page first, as the CLI does for a
// backward read. The cursor is the index older events end at. A forward
// read's cursor is "f" and the index newer events start at.
func (f *fakeClient) ReadEvents(_ context.Context, req *rpc.SessionsReadPersistedEventsRequest) (*rpc.EventsReadResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads = append(f.reads, *req)
	if f.readErr != nil {
		return nil, f.readErr
	}
	if len(f.reads) == f.expireRead {
		f.journal = append(f.journal, f.grow...)
		return &rpc.EventsReadResult{Events: []copilot.SessionEvent{}, CursorStatus: rpc.EventsCursorStatusExpired}, nil
	}
	if req.Direction != nil && *req.Direction == rpc.EventsReadDirectionForward {
		start := 0
		if req.Cursor != nil {
			start, _ = strconv.Atoi(strings.TrimPrefix(*req.Cursor, "f"))
		}
		end := len(f.journal)
		if f.pageSize > 0 {
			end = min(end, start+f.pageSize)
		}
		return &rpc.EventsReadResult{Events: append([]copilot.SessionEvent(nil), f.journal[start:end]...), Cursor: "f" + strconv.Itoa(end),
			CursorStatus: rpc.EventsCursorStatusOk, HasMore: end < len(f.journal)}, nil
	}
	end := len(f.journal)
	if req.Cursor != nil {
		end, _ = strconv.Atoi(*req.Cursor)
	}
	start := 0
	if f.pageSize > 0 && end > f.pageSize {
		start = end - f.pageSize
	}
	return &rpc.EventsReadResult{Events: append([]copilot.SessionEvent(nil), f.journal[start:end]...), Cursor: strconv.Itoa(start),
		CursorStatus: rpc.EventsCursorStatusOk, HasMore: start > 0}, nil
}

func (f *fakeClient) ListSessions(_ context.Context, workdir string) ([]copilot.SessionMetadata, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.listDirs = append(f.listDirs, workdir)
	return append([]copilot.SessionMetadata(nil), f.listed...), f.listErr
}

func (f *fakeClient) CheckInUse(_ context.Context, ids []string) ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.checked = append(f.checked, append([]string(nil), ids...))
	return append([]string(nil), f.inUse...), f.inUseErr
}

func (f *fakeClient) ListModels(context.Context) (*rpc.ModelList, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.modelsErr != nil {
		return nil, f.modelsErr
	}
	return &rpc.ModelList{Models: f.models, Auto: f.fusion, DecisionModels: f.decisionModels}, nil
}

func (f *fakeClient) Quota(context.Context) (map[string]rpc.AccountQuotaSnapshot, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.quota, f.quotaErr
}

func (f *fakeClient) Start(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.started++
	return f.startErr
}
func (f *fakeClient) Stop() error { f.mu.Lock(); f.stopped++; f.mu.Unlock(); return nil }
func (f *fakeClient) ForceStop()  { f.mu.Lock(); f.forced++; f.mu.Unlock() }

func (f *fakeClient) Ping(context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pings++
	if len(f.pingScript) > 0 {
		err := f.pingScript[0]
		f.pingScript = f.pingScript[1:]
		return err
	}
	return f.pingErr
}

func (f *fakeClient) CreateSession(_ context.Context, cfg *copilot.CreateSessionOptions) (sdkSession, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.createErr != nil {
		return nil, f.createErr
	}
	id := cfg.SessionID
	if id == "" {
		id = fmt.Sprintf("created-%d", len(f.sessions)+1)
	}
	s := &fakeSession{id: id, onEvent: cfg.Events.OnEvent, askUser: cfg.Interaction.OnAttributedUserInputRequest, elicit: cfg.Interaction.OnAttributedElicitationRequest, perm: cfg.Permissions.OnRequest, reply: f.reply, catalog: f.catalog, catalogErr: f.catalogErr, catalogHook: f.catalogHook, toolCatalogs: f.toolCatalogs, permMode: f.permMode, permCaps: f.permCaps, agents: f.agents, modelErr: f.switchErr}
	f.create = append(f.create, cfg)
	f.sessions = append(f.sessions, s)
	if f.wrap != nil {
		return f.wrap(s), nil
	}
	return s, nil
}

func (f *fakeClient) ResumeSession(_ context.Context, id string, cfg *copilot.ResumeSessionOptions) (sdkSession, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.resumeErr != nil {
		return nil, f.resumeErr
	}
	s := &fakeSession{id: id, onEvent: cfg.Events.OnEvent, askUser: cfg.Interaction.OnAttributedUserInputRequest, elicit: cfg.Interaction.OnAttributedElicitationRequest, perm: cfg.Permissions.OnRequest, catalog: f.catalog, catalogErr: f.catalogErr, toolCatalogs: f.toolCatalogs, todoRows: f.todos, permMode: f.permMode, permCaps: f.permCaps, agents: f.agents, modelErr: f.switchErr}
	f.resume = append(f.resume, cfg)
	f.sessions = append(f.sessions, s)
	if f.wrap != nil {
		return f.wrap(s), nil
	}
	return s, nil
}

func (f *fakeClient) DeleteSession(ctx context.Context, id string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deleted = append(f.deleted, id)
	f.deleteCtx = append(f.deleteCtx, ctx.Err())
	return f.deleteErr
}

func (f *fakeClient) counts() (started, forced int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.started, f.forced
}

type fakeSession struct {
	id        string
	workspace string
	onEvent   copilot.SessionEventHandler
	askUser   copilot.AttributedUserInputHandler
	elicit    copilot.AttributedElicitationHandler
	perm      copilot.PermissionHandlerFunc

	mu        sync.Mutex
	sent      []string
	modes     []string
	msgs      []copilot.MessageOptions
	sendErr   error
	commands  []rpc.SlashCommandInfo
	invoked   []string
	invoke    rpc.SlashCommandInvocationResult
	invokeErr error
	// beforeReturn runs with the assigned message ID before Send returns it,
	// as CLI events can be handled before the send response.
	beforeReturn      func(id string)
	returnID          *string
	models            []string
	modelErr          error
	allowErr          error
	allowHook         func(context.Context) error // answers SetAllowedModels in place of allowErr
	modelRequests     []*rpc.ModelSwitchToRequest
	modelResult       *rpc.ModelSwitchToResult
	effortResets      int
	effortErr         error
	events            []copilot.SessionEvent
	answers           map[string]rpc.PermissionDecision
	notPending        map[string]bool
	disconnected      bool
	quotaInfo         *rpc.SessionQuotaGetResult
	subCancels        []string
	subCancelErr      error
	subCancelRejected bool
	tasks             []rpc.TaskInfo
	taskLists         int
	tasksErr          error
	readOutput        func(ctx context.Context, id, cursor string, waitMs int32) (*rpc.TasksReadOutputResult, error)
	todoRows          []rpc.PlanSQLTodosRow
	todoDeps          []rpc.PlanSQLTodoDependency
	todoReads         int
	todosErr          error
	todoHook          func(context.Context) // runs while the todos are being read
	abortErr          error
	aborts            int
	respondHook       func(context.Context, string, rpc.PermissionDecision) (bool, error)
	eventsErr         error
	disconnectHook    func() error
	reply             func(context.Context, copilot.MessageOptions) (string, error)
	names             []string
	nameErr           error
	added             []string // provider and model names AddProviders registered
	addErr            error
	catalog           []rpc.CurrentToolMetadata
	catalogErr        error
	catalogReads      int
	catalogHook       func(read int) // runs during catalog read number read, from 0
	toolCatalogs      []fakeToolCatalog
	toolCalls         []string
	permMode          func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error)
	permModes         []*rpc.PermissionsSetModeRequest
	permCaps          func() (*rpc.PermissionsCapabilities, error)
	permCapReads      int
	sentAtPermMode    int // sends before the first permission mode change
	// configure answers ConfigurePermissions, nil succeeds; configures are
	// the requests it got.
	configure  func(*rpc.PermissionsConfigureParams) (*rpc.PermissionsConfigureResult, error)
	configures []*rpc.PermissionsConfigureParams
	// getMode answers GetPermissionMode; nil reports the last applied mode.
	getMode     func() (*rpc.PermissionsGetModeResult, error)
	deselectErr error
	// agent is the selected custom agent, nil for the default one; agents
	// are the ones SelectAgent finds.
	agent     *rpc.AgentInfo
	agents    []rpc.AgentInfo
	selectErr error
	// current is the model selection CurrentModel reports: switches set it,
	// and so does selecting an agent with an authored model or effort.
	current         rpc.CurrentModel
	currentModelErr error
}

type fakeToolCatalog struct {
	tools []rpc.CurrentToolMetadata
	err   error
}

func (s *fakeSession) ToolCatalog(ctx context.Context) ([]rpc.CurrentToolMetadata, error) {
	s.mu.Lock()
	s.toolCalls = append(s.toolCalls, "catalog")
	i := s.catalogReads
	s.catalogReads++
	hook := s.catalogHook
	s.mu.Unlock()
	if hook != nil {
		hook(i)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if i < len(s.toolCatalogs) {
		return s.toolCatalogs[i].tools, s.toolCatalogs[i].err
	}
	return s.catalog, s.catalogErr
}

func (s *fakeSession) CurrentAgent(ctx context.Context) (*rpc.AgentInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	return s.agent, nil
}

func (s *fakeSession) SelectAgent(ctx context.Context, id string) (*rpc.AgentInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.toolCalls = append(s.toolCalls, "select "+id)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if s.selectErr != nil {
		return nil, s.selectErr
	}
	for _, agent := range s.agents {
		if agent.ID == id {
			s.agent = &agent
			if agent.Model != nil {
				s.current.ModelID = agent.Model
			}
			if agent.ReasoningEffort != nil {
				s.current.ReasoningEffort = agent.ReasoningEffort
			}
			return &agent, nil
		}
	}
	return nil, fmt.Errorf("Custom agent '%s' not found", id)
}

func (s *fakeSession) DeselectAgent(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.toolCalls = append(s.toolCalls, "deselect")
	if err := ctx.Err(); err != nil {
		return err
	}
	if s.deselectErr != nil {
		return s.deselectErr
	}
	s.agent = nil
	return nil
}

func (s *fakeSession) AddProviders(_ context.Context, providers []copilot.NamedProviderConfig, models []copilot.ProviderModelConfig) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.addErr != nil {
		return s.addErr
	}
	for _, p := range providers {
		s.added = append(s.added, "provider "+p.Name+" key "+p.APIKey)
	}
	for _, m := range models {
		s.added = append(s.added, "model "+m.Provider+"/"+m.ID)
	}
	return nil
}

func (s *fakeSession) CancelSubagent(_ context.Context, id string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.subCancels = append(s.subCancels, id)
	return !s.subCancelRejected, s.subCancelErr
}

func (s *fakeSession) ListTasks(context.Context) ([]rpc.TaskInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.taskLists++
	return append([]rpc.TaskInfo(nil), s.tasks...), s.tasksErr
}

func (s *fakeSession) ReadTodos(ctx context.Context) (*rpc.PlanReadSQLTodosWithDependenciesResult, error) {
	if s.todoHook != nil {
		s.todoHook(ctx)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.todoReads++
	if s.todosErr != nil {
		return nil, s.todosErr
	}
	return &rpc.PlanReadSQLTodosWithDependenciesResult{Rows: slices.Clone(s.todoRows), Dependencies: slices.Clone(s.todoDeps)}, nil
}

func (s *fakeSession) ListCommands(context.Context) ([]rpc.SlashCommandInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]rpc.SlashCommandInfo(nil), s.commands...), nil
}

func (s *fakeSession) InvokeCommand(_ context.Context, name, input string) (rpc.SlashCommandInvocationResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.invoked = append(s.invoked, name+" "+input)
	return s.invoke, s.invokeErr
}

func (s *fakeSession) ID() string            { return s.id }
func (s *fakeSession) WorkspacePath() string { return s.workspace }
func (s *fakeSession) Abort(context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.aborts++
	return s.abortErr
}

func (s *fakeSession) Send(_ context.Context, msg copilot.MessageOptions) (string, error) {
	s.mu.Lock()
	if s.sendErr != nil {
		defer s.mu.Unlock()
		return "", s.sendErr
	}
	s.sent = append(s.sent, msg.Prompt)
	s.modes = append(s.modes, msg.Mode)
	s.msgs = append(s.msgs, msg)
	id := fmt.Sprintf("msg-%d", len(s.sent))
	if s.returnID != nil {
		id = *s.returnID
	}
	hook := s.beforeReturn
	s.mu.Unlock()
	if hook != nil {
		hook(id)
	}
	return id, nil
}

func (s *fakeSession) SendAndWait(ctx context.Context, msg copilot.MessageOptions) (string, error) {
	s.mu.Lock()
	s.sent = append(s.sent, msg.Prompt)
	reply := s.reply
	s.mu.Unlock()
	if reply == nil {
		return "", errors.New("fake session has no reply")
	}
	return reply(ctx, msg)
}

func (s *fakeSession) Log(_ context.Context, text string) error {
	s.mu.Lock()
	event := ev(fmt.Sprintf("log-%d", len(s.events)), &rpc.SessionInfoData{InfoType: "notification", Message: text})
	s.events = append(s.events, event)
	onEvent := s.onEvent
	s.mu.Unlock()
	if onEvent != nil {
		onEvent(event)
	}
	return nil
}

func (s *fakeSession) QuotaInfo(context.Context) (*rpc.SessionQuotaGetResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.quotaInfo == nil {
		return nil, errors.New("session.quota.get not answered")
	}
	return s.quotaInfo, nil
}

func (s *fakeSession) SetName(_ context.Context, name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.names = append(s.names, name)
	return s.nameErr
}

func (s *fakeSession) SwitchModel(_ context.Context, req *rpc.ModelSwitchToRequest) (*rpc.ModelSwitchToResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.modelRequests = append(s.modelRequests, req)
	if s.modelErr != nil {
		return nil, s.modelErr
	}
	s.models = append(s.models, req.ModelID)
	s.toolCalls = append(s.toolCalls, "model "+req.ModelID)
	s.current.ModelID, s.current.ContextTier = &req.ModelID, req.ContextTier
	if req.ReasoningEffort != nil {
		s.current.ReasoningEffort = req.ReasoningEffort
	}
	if s.modelResult != nil {
		return s.modelResult, nil
	}
	status := "applied"
	return &rpc.ModelSwitchToResult{Status: &status, ModelID: &req.ModelID, ModelState: &rpc.CurrentModel{ModelID: &req.ModelID, ReasoningEffort: req.ReasoningEffort, ContextTier: req.ContextTier}}, nil
}

func (s *fakeSession) SetAllowedModels(ctx context.Context, ids []string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	call := "allow all"
	if ids != nil {
		call = fmt.Sprintf("allow %q", ids)
	}
	s.toolCalls = append(s.toolCalls, call)
	if s.allowHook != nil {
		return s.allowHook(ctx)
	}
	return s.allowErr
}

func (s *fakeSession) SetEffort(_ context.Context, effort string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if effort != "" {
		return fmt.Errorf("unexpected reset effort %q", effort)
	}
	s.effortResets++
	if s.effortErr == nil {
		s.current.ReasoningEffort = nil
	}
	return s.effortErr
}

func (s *fakeSession) CurrentModel(ctx context.Context) (*rpc.CurrentModel, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if s.currentModelErr != nil {
		return nil, s.currentModelErr
	}
	current := s.current
	return &current, nil
}

func (s *fakeSession) Events(context.Context) ([]copilot.SessionEvent, error) {
	return s.events, s.eventsErr
}

func (s *fakeSession) RespondPermission(ctx context.Context, id string, d rpc.PermissionDecision) (bool, error) {
	s.mu.Lock()
	if s.answers == nil {
		s.answers = map[string]rpc.PermissionDecision{}
	}
	s.answers[id] = d
	hook, applied := s.respondHook, !s.notPending[id]
	s.mu.Unlock()
	if hook != nil {
		return hook(ctx, id, d)
	}
	return applied, nil
}

func (s *fakeSession) Disconnect() error {
	s.mu.Lock()
	s.disconnected = true
	s.toolCalls = append(s.toolCalls, "disconnect")
	hook := s.disconnectHook
	s.mu.Unlock()
	if hook != nil {
		return hook()
	}
	return nil
}

func (s *fakeSession) answer(id string) rpc.PermissionDecision {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.answers[id]
}

type recSink struct {
	mu  sync.Mutex
	evs []agentapi.Event
}

func (r *recSink) Emit(e agentapi.Event) {
	r.mu.Lock()
	r.evs = append(r.evs, e)
	r.mu.Unlock()
}

func (r *recSink) all() []agentapi.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]agentapi.Event(nil), r.evs...)
}

func (r *recSink) last() agentapi.Event {
	evs := r.all()
	if len(evs) == 0 {
		return agentapi.Event{}
	}
	return evs[len(evs)-1]
}

// interaction returns the latest emitted state of interaction id.
func (r *recSink) interaction(id string) *agentapi.Interaction {
	var got *agentapi.Interaction
	for _, e := range r.all() {
		if e.Kind == agentapi.EventInteraction && e.Interaction.ID == id {
			got = e.Interaction
		}
	}
	return got
}

func (r *recSink) question() *agentapi.Interaction {
	var got *agentapi.Interaction
	for _, e := range r.all() {
		if e.Kind == agentapi.EventInteraction && e.Interaction.Kind == agentapi.InteractionQuestion {
			got = e.Interaction
		}
	}
	return got
}

func ev(id string, data rpc.SessionEventData) copilot.SessionEvent {
	return copilot.SessionEvent{ID: id, Timestamp: time.Unix(100, 0), Data: data}
}

// mustOK fails the test at once when err is set.
func mustOK(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// waitFor waits until cond holds. Its bound only ends a hang, so it counts
// looks at cond, not the clock: on a busy machine each look takes longer, and
// so does what the test waits for.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	const pause = 2 * time.Millisecond
	for range 3 * time.Second / pause {
		if cond() {
			return
		}
		time.Sleep(pause)
	}
	t.Fatalf("timed out waiting for %s", what)
}

type webHarness struct {
	p    *webProvider
	fc   *fakeClient
	fs   *fakeSession
	conv agentapi.Conversation
	sink *recSink
}

func openWeb(t *testing.T) webHarness {
	t.Helper()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	sink := &recSink{}
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: sink})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	return webHarness{p: p, fc: fc, fs: fc.sessions[0], conv: conv, sink: sink}
}

func TestWebOpenCreatesStreamingSessionWithoutApproveAll(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	cfg := h.fc.create[0]
	if h.conv.ID() != "s-1" || cfg.SessionID != "s-1" || cfg.WorkingDirectory != "/work" || cfg.Events.Streaming == nil || !*cfg.Events.Streaming {
		t.Fatalf("create config = %+v, id %q", cfg, h.conv.ID())
	}
	if cfg.Model != "" || cfg.Interaction.OnAttributedUserInputRequest == nil {
		t.Fatalf("model %q / question handler %v", cfg.Model, cfg.Interaction.OnAttributedUserInputRequest != nil)
	}
	d, err := cfg.Permissions.OnRequest(&rpc.PermissionRequestShell{FullCommandText: "rm -rf /"}, copilot.PermissionInvocation{})
	if _, ok := d.(*rpc.PermissionDecisionNoResult); !ok || err != nil {
		t.Fatalf("SDK permission callback decided %T %v, want no result", d, err)
	}
	if caps := h.p.Capabilities(); !caps.Cancel || !caps.Permissions || !caps.Questions || !caps.History || !caps.SessionDiff {
		t.Fatalf("capabilities = %+v", caps)
	}
	if _, err := h.conv.Diff(context.Background()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("Diff err = %v", err)
	}
}

func TestWebDeltasAndFinalMessageShareOneItem(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("e1", &rpc.AssistantMessageDeltaData{MessageID: "m1", DeltaContent: "Hel"}))
	h.fs.onEvent(ev("e2", &rpc.AssistantMessageDeltaData{MessageID: "m1", DeltaContent: "lo"}))
	h.fs.onEvent(ev("e3", &rpc.AssistantMessageData{MessageID: "m1", Content: "Hello"}))
	evs := h.sink.all()
	if len(evs) != 3 {
		t.Fatalf("events = %+v", evs)
	}
	for i, text := range []string{"Hel", "lo"} {
		if d := evs[i].Delta; evs[i].Kind != agentapi.EventDelta || d.ItemID != "m1" || d.Kind != agentapi.ItemAssistant || d.Text != text {
			t.Fatalf("delta %d = %+v", i, evs[i])
		}
	}
	if it := evs[2].Item; evs[2].Kind != agentapi.EventItem || it.ID != "m1" || it.Kind != agentapi.ItemAssistant || it.Text != "Hello" {
		t.Fatalf("final = %+v", evs[2])
	}
}

func TestWebSkillLoadsOnCreateAndResume(t *testing.T) {
	t.Parallel()
	for _, resume := range []bool{false, true} {
		t.Run(fmt.Sprintf("resume=%v", resume), func(t *testing.T) {
			fc := &fakeClient{}
			p := readerProvider(fc)
			t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
			sink := &recSink{}
			req := agentapi.OpenRequest{SessionID: "skills", Events: sink}
			if resume {
				req.ConversationID = "skills"
			}
			conv, err := p.Open(context.Background(), req)
			mustOK(t, err)
			journal := skillJournal(t)
			fs := fc.sessions[0]
			fs.events = journal
			for _, e := range journal {
				fs.onEvent(e)
			}
			var items []agentapi.Item
			var loads []agentapi.SkillLoad
			for _, e := range sink.all() {
				switch e.Kind {
				case agentapi.EventItem:
					items = append(items, *e.Item)
				case agentapi.EventSkill:
					loads = append(loads, *e.Skill)
				}
			}
			// Neither the skill tool call nor the loads are transcript items;
			// each load is reported as one, a repeated event again (the
			// service counts it once).
			if got := itemIDs(items); !reflect.DeepEqual(got, []string{"u1", "a1"}) {
				t.Fatalf("live items = %v", got)
			}
			want := wantSkillLoads(journal)
			again := want[0]
			again.At = journal[3].Timestamp
			if wantLive := []agentapi.SkillLoad{want[0], again, want[1], want[2]}; !reflect.DeepEqual(loads, wantLive) {
				t.Fatalf("live loads = %+v, want %+v", loads, wantLive)
			}
			if resume {
				// Resuming reads the task and todo lists on goroutines of
				// their own; their lists must land before History is checked
				// for emitting none.
				c := conv.(*conversation)
				waitFor(t, "the list reads on resume", func() bool {
					fs.mu.Lock()
					read := fs.taskLists > 0 && fs.todoReads > 0
					fs.mu.Unlock()
					c.mu.Lock()
					defer c.mu.Unlock()
					return read && !c.listing && !c.todos.reading
				})
			}
			before := len(sink.all())
			recorded, err := conv.History(context.Background())
			mustOK(t, err)
			if got := itemIDs(recorded.Items); !reflect.DeepEqual(got, []string{"u1", "a1"}) || !reflect.DeepEqual(recorded.Skills, want) {
				t.Fatalf("recorded items %v, skills %+v", got, recorded.Skills)
			}
			if after := sink.all()[before:]; len(after) != 0 {
				t.Fatalf("History emitted %+v", after)
			}
		})
	}
}

func TestWebSkillLoadsAreBoundedDisplayText(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ name, want string }{
		{"\x1b[31m uam\x1b[0m\nreview\x00\t", "uam review"},
		{"  \n\t\x00", ""},
		{strings.Repeat("界", 100), strings.Repeat("界", 85)},
		{"my_skill*[docs](https://example.test)<b>`", "my_skill*[docs](https://example.test)<b>`"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := openWeb(t)
			h.fs.onEvent(ev("skill", &rpc.SkillInvokedData{Name: tc.name, Description: copilot.String("Checks\nthe \x1b[1mbuild\x1b[0m"), Path: "/private/SKILL.md", Content: strings.Repeat("private body", 1000)}))
			evs := h.sink.all()
			if tc.want == "" {
				if len(evs) != 0 {
					t.Fatalf("empty name emitted %+v", evs)
				}
				return
			}
			if len(evs) != 1 || evs[0].Kind != agentapi.EventSkill || evs[0].Skill.Name != tc.want || evs[0].Skill.Description != "Checks the build" || !utf8.ValidString(evs[0].Skill.Name) {
				t.Fatalf("load = %+v", evs)
			}
		})
	}
}

func TestWebToolEventsUpsertOneItem(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("e1", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "bash", Arguments: map[string]any{"command": "ls"}}))
	h.fs.onEvent(ev("e2", &rpc.ToolShellOutputData{ToolCallID: "t1", Sequence: 0, Text: "a\n"}))
	h.fs.onEvent(ev("e3", &rpc.ToolShellOutputData{ToolCallID: "t1", Sequence: 1, Text: "b"}))
	h.fs.onEvent(ev("e4", &rpc.ToolExecutionCompleteData{ToolCallID: "t1", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: "done"}}))
	h.fs.onEvent(ev("e5", &rpc.ToolExecutionStartData{ToolCallID: "t2", ToolName: "view"}))
	h.fs.onEvent(ev("e6", &rpc.ToolExecutionCompleteData{ToolCallID: "t2", Error: &rpc.ToolExecutionCompleteError{Message: "no such file"}}))
	evs := notActivity(h.sink.all())
	if len(evs) != 6 {
		t.Fatalf("events = %d", len(evs))
	}
	want := []agentapi.ToolCall{
		{Name: "bash", Status: agentapi.ToolRunning, Input: `{"command":"ls"}`},
		{Name: "bash", Status: agentapi.ToolRunning, Input: `{"command":"ls"}`, Output: "a\n", Tail: []agentapi.OutputLine{{Text: "a"}}},
		{Name: "bash", Status: agentapi.ToolRunning, Input: `{"command":"ls"}`, Output: "a\nb", Tail: []agentapi.OutputLine{{Text: "a"}, {Text: "b"}}},
		{Name: "bash", Status: agentapi.ToolCompleted, Input: `{"command":"ls"}`, Output: "done"},
		{Name: "view", Status: agentapi.ToolRunning},
		{Name: "view", Status: agentapi.ToolFailed, Output: "no such file"},
	}
	for i, w := range want {
		it := evs[i].Item
		id := "t1"
		if i >= 4 {
			id = "t2"
		}
		if evs[i].Kind != agentapi.EventItem || it.ID != id || it.Kind != agentapi.ItemTool || !reflect.DeepEqual(*it.Tool, w) {
			t.Fatalf("event %d = %+v tool %+v, want %+v", i, it, it.Tool, w)
		}
	}
}

func TestShellOutputSnapshotsAcrossClip(t *testing.T) {
	t.Parallel()
	first := strings.Repeat("x", maxToolText-2) + "\n"
	for _, whole := range []bool{false, true} {
		tr := newTranscript()
		tr.whole = whole
		var items [3]agentapi.Item
		for i, text := range []string{first, "界\n", "last"} {
			if !tr.shellOutput(&rpc.ToolShellOutputData{ToolCallID: "id", Sequence: int64(i), Text: text}, &items[i]) {
				t.Fatalf("missing event %d", i)
			}
		}
		for i, want := range []string{first, first + "界\n", first + "界\nlast"} {
			want, cut := tr.clip(want, maxToolText)
			if items[i].Tool.Output != want || items[i].Clipped != cut {
				t.Fatalf("whole=%v event %d has %d bytes, clipped=%v", whole, i, len(items[i].Tool.Output), items[i].Clipped)
			}
		}
	}
}

// tool.shell_output chunks are deltas: they append, a repeated or older
// sequence is dropped, and past maxToolText the output stays its head while
// the tail keeps following the newest lines. The completion clears the tail.
func TestWebShellOutputAppendsAndTailFollows(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("start", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "bash"}))
	shell := func(seq int64, text string) {
		h.fs.onEvent(ev(fmt.Sprint("s", seq), &rpc.ToolShellOutputData{ToolCallID: "t1", Sequence: seq, Text: text}))
	}
	for i, chunk := range []string{"one\n", "two\n", "three\n"} {
		shell(int64(i), chunk)
	}
	if got := h.sink.last().Item.Tool.Output; got != "one\ntwo\nthree\n" {
		t.Fatalf("appended output = %q", got)
	}
	count := len(h.sink.all())
	shell(2, "three\n")
	shell(1, "two\n")
	if got := len(h.sink.all()); got != count {
		t.Fatalf("an applied sequence emitted again: %d -> %d", count, got)
	}
	long := strings.Repeat("x", maxToolText)
	shell(3, long)
	it := h.sink.last().Item
	if !it.Clipped || it.Tool.Output != "one\ntwo\nthree\n"+long[:maxToolText-len("one\ntwo\nthree\n")] {
		t.Fatalf("capped output: clipped %v, %d bytes", it.Clipped, len(it.Tool.Output))
	}
	head := it.Tool.Output
	for i := range 12 {
		shell(int64(4+i), fmt.Sprintf("\nline %d", i))
	}
	it = h.sink.last().Item
	var tail []string
	for _, line := range it.Tool.Tail {
		tail = append(tail, line.Text)
	}
	if !it.Clipped || it.Tool.Output != head || strings.Join(tail, "|") != "line 2|line 3|line 4|line 5|line 6|line 7|line 8|line 9|line 10|line 11" {
		t.Fatalf("past the cap: clipped %v, head kept %v, tail %q", it.Clipped, it.Tool.Output == head, tail)
	}
	h.fs.onEvent(ev("end", &rpc.ToolExecutionCompleteData{ToolCallID: "t1", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: "final"}}))
	if it := h.sink.last().Item; it.Tool.Status != agentapi.ToolCompleted || it.Tool.Output != "final" || it.Tool.Tail != nil {
		t.Fatalf("completion = %+v", it.Tool)
	}
}

// stderr lines are marked; stdout, an omitted stream and terminal output are
// not. Each stream keeps its own unfinished line until a chunk ends it, and a
// line is cut at maxTailLine bytes.
func TestWebShellOutputTailStreamsAndSplitLines(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("start", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "bash"}))
	stream := func(s rpc.ToolShellOutputStream) *rpc.ToolShellOutputStream { return &s }
	chunks := []rpc.ToolShellOutputData{
		{Text: "out-1\nou"},
		{Stream: stream(rpc.ToolShellOutputStreamStderr), Text: "err-1\ner"},
		{Stream: stream(rpc.ToolShellOutputStreamStdout), Text: "t-2\n"},
		{Stream: stream(rpc.ToolShellOutputStreamTerminal), Text: "term\n" + strings.Repeat("é", maxTailLine)},
		{Stream: stream(rpc.ToolShellOutputStreamStderr), Text: "r-2"},
	}
	for i, d := range chunks {
		d.ToolCallID, d.Sequence = "t1", int64(i)
		h.fs.onEvent(ev(fmt.Sprint("s", i), &d))
	}
	it := h.sink.last().Item
	want := []agentapi.OutputLine{{Text: "out-1"}, {Text: "err-1", Err: true}, {Text: "ou" + "t-2"}, {Text: "term"}, {Text: "er" + "r-2", Err: true}, {Text: strings.Repeat("é", maxTailLine/2)}}
	if !reflect.DeepEqual(it.Tool.Tail, want) {
		t.Fatalf("tail = %+v\nwant %+v", it.Tool.Tail, want)
	}
	if got := it.Tool.Output; !strings.HasPrefix(got, "out-1\nouerr-1\nert-2\nterm\n") || !strings.HasSuffix(got, "r-2") {
		t.Fatalf("output keeps arrival order: %q", got)
	}
}

func TestWebTurnStates(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	turn := func() agentapi.Turn {
		t.Helper()
		e := h.sink.last()
		if e.Kind != agentapi.EventTurn {
			t.Fatalf("last event = %+v, want turn", e)
		}
		return *e.Turn
	}
	if err := h.conv.Send(ctx, agentapi.Prompt{Text: "hi"}); err != nil || turn().State != agentapi.TurnWorking {
		t.Fatalf("Send err %v", err)
	}
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
	if turn().State != agentapi.TurnCancelled {
		t.Fatalf("aborted idle = %+v", turn())
	}
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "again"})
	h.fs.onEvent(ev("err1", &rpc.SessionErrorData{ErrorType: "rate_limit", Message: "rate\x1b[31m limited\nretry later"}))
	notice := h.sink.last()
	if notice.Kind != agentapi.EventItem || notice.Item.ID != "err1" || notice.Item.Kind != agentapi.ItemNotice {
		t.Fatalf("error notice = %+v", notice)
	}
	h.fs.onEvent(ev("i2", &rpc.SessionIdleData{}))
	if got := turn(); got.State != agentapi.TurnFailed || got.Error != "rate limited retry later" {
		t.Fatalf("failed turn = %+v", got)
	}
	// A request too large for the model says what to do about it.
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "big"})
	h.fs.onEvent(ev("err2", &rpc.SessionErrorData{ErrorType: "query", ErrorCode: copilot.String(requestTooLarge), Message: "Request too large"}))
	h.fs.onEvent(ev("i2b", &rpc.SessionIdleData{}))
	if got := turn(); got.State != agentapi.TurnFailed || !strings.HasPrefix(got.Error, "Request too large The request is too large") || !strings.Contains(got.Error, "Compact the conversation") ||
		got.Failure == nil || got.Failure.Code != requestTooLarge {
		t.Fatalf("too-large turn = %+v", got)
	}
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "third"})
	h.fs.onEvent(ev("i3", &rpc.SessionIdleData{}))
	if got := turn(); got.State != agentapi.TurnCompleted || got.Error != "" {
		t.Fatalf("completed turn = %+v", got)
	}
	if strings.Join(h.fs.sent, ",") != "hi,again,big,third" {
		t.Fatalf("sent = %v", h.fs.sent)
	}
}

// An error the main agent goes on after did not end the turn: its next model
// call, message or tool call shows that, and the turn ends as completed.
func TestWebErrorTheTurnRecoversFromDoesNotFailIt(t *testing.T) {
	t.Parallel()
	for name, progress := range map[string]rpc.SessionEventData{
		"model call": &rpc.AssistantTurnStartData{TurnID: "1"},
		"message":    &rpc.AssistantMessageData{MessageID: "m1", Content: "done"},
		"tool call":  &rpc.ToolExecutionStartData{ToolCallID: "call-1", ToolName: "bash"},
	} {
		t.Run(name, func(t *testing.T) {
			h := openWeb(t)
			startTurn(t, h)
			h.fs.onEvent(ev("err1", &rpc.SessionErrorData{ErrorType: "rate_limit", Message: "rate limited", EligibleForAutoSwitch: copilot.Bool(true)}))
			h.fs.onEvent(ev("p1", progress))
			h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
			if got := lastTurn(h.sink); got.State != agentapi.TurnCompleted || got.Error != "" {
				t.Fatalf("turn = %+v", got)
			}
		})
	}
	// A subagent's progress says nothing about the main agent's error, and
	// an error after the progress is the one that ended the turn.
	h := openWeb(t)
	startTurn(t, h)
	h.fs.onEvent(ev("err1", &rpc.SessionErrorData{ErrorType: "rate_limit", Message: "rate limited"}))
	h.fs.onEvent(ev("s1", &rpc.AssistantTurnStartData{TurnID: "1"}))
	h.fs.onEvent(ev("err2", &rpc.SessionErrorData{ErrorType: "quota", Message: "no quota"}))
	h.fs.onEvent(agentEv("sub-m1", "agent-1", &rpc.AssistantMessageData{MessageID: "sm1", Content: "still here"}))
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
	if got := lastTurn(h.sink); got.State != agentapi.TurnFailed || got.Error != "no quota" {
		t.Fatalf("turn the second error ended = %+v", got)
	}
}

// A failed turn carries the error's category, code, status and remediation;
// a category the SDK does not document, or none, is "other".
func TestWebFailedTurnCarriesTheErrorKind(t *testing.T) {
	t.Parallel()
	kinds := map[string]agentapi.ErrorKind{"": agentapi.ErrorOther, "brand_new": agentapi.ErrorOther, "other": agentapi.ErrorOther}
	for _, k := range agentapi.ErrorKinds {
		kinds[string(k)] = k
	}
	for errorType, want := range kinds {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("err1", &rpc.SessionErrorData{ErrorType: errorType, Message: "boom"}))
		h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
		if got := lastTurn(h.sink); got.State != agentapi.TurnFailed || got.Failure == nil || *got.Failure != (agentapi.TurnFailure{Kind: want}) {
			t.Fatalf("errorType %q: turn = %+v, failure = %+v", errorType, got, got.Failure)
		}
	}
	h := openWeb(t)
	startTurn(t, h)
	action, status := rpc.RemediationActionSignIn, int32(429)
	h.fs.onEvent(ev("err1", &rpc.SessionErrorData{ErrorType: "rate_limit", Message: "slow down", ErrorCode: copilot.String("user_weekly\x1b[31m_rate_limited"), StatusCode: &status, Remediation: &action}))
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
	want := agentapi.TurnFailure{Kind: agentapi.ErrorRateLimit, Code: "user_weekly_rate_limited", Status: 429, Remediation: "sign_in"}
	if got := lastTurn(h.sink); got.Failure == nil || *got.Failure != want {
		t.Fatalf("failure = %+v, want %+v", got.Failure, want)
	}
	// A turn that did not fail carries none.
	startTurn(t, h)
	h.fs.onEvent(ev("i2", &rpc.SessionIdleData{}))
	if got := lastTurn(h.sink); got.State != agentapi.TurnCompleted || got.Failure != nil {
		t.Fatalf("completed turn = %+v", got)
	}
}

// An error while no turn runs is a notice only: it fails no later turn.
func TestWebErrorBetweenTurnsFailsNoTurn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	startTurn(t, h)
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
	h.fs.onEvent(ev("err1", &rpc.SessionErrorData{ErrorType: "query", Message: "background hiccup"}))
	if notice := h.sink.last(); notice.Kind != agentapi.EventItem || notice.Item.ID != "err1" || notice.Item.Kind != agentapi.ItemNotice {
		t.Fatalf("error notice = %+v", notice)
	}
	// The next turn ends without one progress event of its own.
	startTurn(t, h)
	h.fs.onEvent(ev("i2", &rpc.SessionIdleData{}))
	if got := lastTurn(h.sink); got.State != agentapi.TurnCompleted || got.Error != "" {
		t.Fatalf("turn after an error between turns = %+v", got)
	}
}

// An error that arrives while the prompt is still on its way to the CLI
// belongs to the turn that prompt starts.
func TestWebErrorWhileThePromptIsSentFailsItsTurn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.beforeReturn = func(string) {
		h.fs.onEvent(ev("err1", &rpc.SessionErrorData{ErrorType: "quota", Message: "no quota"}))
	}
	startTurn(t, h)
	h.fs.beforeReturn = nil
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
	if got := lastTurn(h.sink); got.State != agentapi.TurnFailed || got.Error != "no quota" {
		t.Fatalf("turn = %+v", got)
	}
}

// After an earlier turn, an error and the idle that ends its turn can both
// arrive before the prompt's send returns. The idle ends that turn as failed:
// the send must not start it afterwards and leave it working for good.
func TestWebErrorAndIdleBeforeTheSendReturnsFailTheTurn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	startTurn(t, h)
	h.fs.onEvent(ev("i1", &rpc.AssistantIdleData{}))
	h.fs.beforeReturn = func(string) {
		h.fs.onEvent(ev("err1", &rpc.SessionErrorData{ErrorType: "quota", Message: "no quota"}))
		h.fs.onEvent(ev("i2", &rpc.AssistantIdleData{}))
	}
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "again"}))
	if got := lastTurn(h.sink); got.State != agentapi.TurnFailed || got.Error != "no quota" {
		t.Fatalf("turn = %+v", got)
	}
	// The error is spent: the next turn completes.
	h.fs.beforeReturn = nil
	startTurn(t, h)
	h.fs.onEvent(ev("i3", &rpc.AssistantIdleData{}))
	if got := lastTurn(h.sink); got.State != agentapi.TurnCompleted || got.Error != "" {
		t.Fatalf("next turn = %+v", got)
	}
}

// erringSendSession is a session whose Send reports a session error and
// then fails, as when the CLI loses the prompt.
type erringSendSession struct{ *fakeSession }

func (s erringSendSession) Send(context.Context, copilot.MessageOptions) (string, error) {
	s.onEvent(ev("send-err", &rpc.SessionErrorData{ErrorType: "query", Message: "prompt lost"}))
	return "", errors.New("connection reset")
}

// An error that arrives during a send that then fails started no turn: it
// fails no later one.
func TestWebErrorOfAFailedSendFailsNoLaterTurn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	useSession(h.conv, erringSendSession{h.fs})
	if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "lost"}); err == nil {
		t.Fatal("the failed send reported no error")
	}
	useSession(h.conv, h.fs)
	// The next turn ends without one progress event of its own.
	startTurn(t, h)
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
	if got := lastTurn(h.sink); got.State != agentapi.TurnCompleted || got.Error != "" {
		t.Fatalf("turn after a failed send = %+v", got)
	}
}

// Tool calls whose end was never reported are forgotten when the next turn
// starts, so they do not pile up; a late end before that still finds its
// call, and a running subagent's call stays.
func TestWebUnendedToolCallsAreForgottenAtTheNextTurn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	subagentWaiting(t, h)
	h.fs.onEvent(agentEv("sub-tool", "agent-1", &rpc.ToolExecutionStartData{ToolCallID: "sub-call", ToolName: "bash"}))
	h.fs.onEvent(ev("tool-1", &rpc.ToolExecutionStartData{ToolCallID: "call-1", ToolName: "bash"}))
	h.fs.onEvent(ev("tool-2", &rpc.ToolExecutionStartData{ToolCallID: "call-2", ToolName: "bash"}))
	h.fs.onEvent(ev("i1", &rpc.AssistantIdleData{}))
	h.fs.onEvent(ev("late-1", &rpc.ToolExecutionCompleteData{ToolCallID: "call-1", Success: true}))
	var late *agentapi.Item
	for _, e := range h.sink.all() {
		if e.Kind == agentapi.EventItem && e.Item.ID == "call-1" {
			late = e.Item
		}
	}
	if late == nil || late.Tool == nil || late.Tool.Name != "bash" || late.Tool.Status != agentapi.ToolCompleted {
		t.Fatalf("late end = %+v", late)
	}
	startTurn(t, h)
	conv := h.conv.(*conversation)
	conv.mu.Lock()
	defer conv.mu.Unlock()
	if _, kept := conv.tr.tools["sub-call"]; !kept || len(conv.tr.tools) != 1 || len(conv.tr.toolAgents) != 1 {
		t.Fatalf("running calls after the next turn's start = %v", conv.tr.toolAgents)
	}
}

// Skill calls whose end was never reported are forgotten the same way.
func TestWebUnendedSkillCallsAreForgottenAtTheNextTurn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	subagentWaiting(t, h)
	h.fs.onEvent(agentEv("sub-skill", "agent-1", &rpc.ToolExecutionStartData{ToolCallID: "sub-skill-call", ToolName: skillTool}))
	h.fs.onEvent(ev("skill-1", &rpc.ToolExecutionStartData{ToolCallID: "skill-call", ToolName: skillTool}))
	h.fs.onEvent(ev("i1", &rpc.AssistantIdleData{}))
	startTurn(t, h)
	conv := h.conv.(*conversation)
	conv.mu.Lock()
	defer conv.mu.Unlock()
	if !conv.tr.isHidden("sub-skill-call") || len(conv.tr.hidden) != 1 {
		t.Fatalf("running skill calls after the next turn's start = %v", conv.tr.hidden)
	}
}

func TestWebSendFailureClassification(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.sendErr = rejectedError{errors.New("JSON-RPC Error -32603: invalid")}
	err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "p"})
	if err == nil || errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("rejected send err = %v, want definite", err)
	}
	h.fs.sendErr = errors.New("CLI process exited: signal: killed")
	if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "p"}); !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("send after CLI exit err = %v, want uncertain", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := h.conv.Send(ctx, agentapi.Prompt{Text: "p"}); !errors.Is(err, context.Canceled) || errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("cancelled send err = %v", err)
	}
	for _, e := range h.sink.all() {
		if e.Kind == agentapi.EventTurn {
			t.Fatalf("failed sends reported a turn: %+v", e.Turn)
		}
	}
}

func shellRequest(id string) *rpc.PermissionRequestedData {
	return &rpc.PermissionRequestedData{
		RequestID:         id,
		PermissionRequest: &rpc.PermissionRequestShell{FullCommandText: "rm -rf build"},
		PromptRequest:     &rpc.PermissionPromptRequestCommands{FullCommandText: "rm -rf build", CanOfferSessionApproval: true, CommandIdentifiers: []string{"rm"}},
	}
}

// Only approve_once is marked for yolo, and not when a managed policy asks for
// a person, by the runtime's approval policy or on the request itself, nor for
// a request this SDK cannot read. The runtime's policy also refuses a request
// to leave the sandbox: that one keeps the mark and says that it leaves.
func TestWebAllowOnceMarkerFollowsApprovalPolicy(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("e1", shellRequest("plain")))
	managed := shellRequest("managed")
	managed.PermissionRequest = &rpc.PermissionRequestShell{FullCommandText: "rm -rf build", ManagedApprovalRequired: copilot.Bool(true)}
	h.fs.onEvent(ev("e2", managed))
	unreadable := shellRequest("unreadable")
	unreadable.PermissionRequest = nil
	h.fs.onEvent(ev("e3", unreadable))
	unknown := shellRequest("unknown")
	unknown.PermissionRequest = &rpc.RawPermissionRequest{Discriminator: "future-kind", Raw: []byte(`{"kind":"future-kind"}`)}
	h.fs.onEvent(ev("e4", unknown))
	bypass := shellRequest("bypass")
	bypass.PermissionRequest = &rpc.PermissionRequestShell{FullCommandText: "rm -rf build", RequestSandboxBypass: copilot.Bool(true)}
	h.fs.onEvent(ev("e5", bypass))
	bypassPrompt := shellRequest("bypass prompt")
	bypassPrompt.PromptRequest.(*rpc.PermissionPromptRequestCommands).RequestSandboxBypass = copilot.Bool(true)
	h.fs.onEvent(ev("e6", bypassPrompt))
	managedBypass := shellRequest("managed bypass")
	managedBypass.PermissionRequest = &rpc.PermissionRequestShell{FullCommandText: "rm -rf build", RequestSandboxBypass: copilot.Bool(true), ManagedApprovalRequired: copilot.Bool(true)}
	h.fs.onEvent(ev("e8", managedBypass))
	allowed, refused := &rpc.PermissionApprovalPolicy{HostAutoApprovalAllowed: true}, &rpc.PermissionApprovalPolicy{CanAcceptAssistedApproval: true}
	for id, policy := range map[string]*rpc.PermissionApprovalPolicy{"policy allows": allowed, "policy refuses": refused} {
		d := shellRequest(id)
		d.ApprovalPolicy = policy
		h.fs.onEvent(ev("e-"+id, d))
	}
	for id, from := range map[string]*rpc.PermissionRequestedData{"policy refuses bypass": bypass, "policy refuses bypass prompt": bypassPrompt, "policy refuses managed bypass": managedBypass} {
		d := *from
		d.RequestID, d.ApprovalPolicy = id, &rpc.PermissionApprovalPolicy{}
		h.fs.onEvent(ev("e-"+id, &d))
	}
	unknownAllowed := shellRequest("unknown, policy allows")
	unknownAllowed.PermissionRequest, unknownAllowed.ApprovalPolicy = unknown.PermissionRequest, allowed
	h.fs.onEvent(ev("e7", unknownAllowed))
	for id, want := range map[string]string{
		"plain": "approve_once", "managed": "", "unreadable": "", "unknown": "",
		"bypass": "approve_once", "bypass prompt": "approve_once", "managed bypass": "",
		"policy allows": "approve_once", "policy refuses": "", "unknown, policy allows": "",
		"policy refuses bypass": "approve_once", "policy refuses bypass prompt": "approve_once", "policy refuses managed bypass": "",
	} {
		if got := h.sink.interaction(id).LeavesSandbox; got != strings.Contains(id, "bypass") {
			t.Errorf("%s: leaves the sandbox = %v", id, got)
		}
		var marked []string
		for _, o := range h.sink.interaction(id).Options {
			if o.AllowOnce {
				marked = append(marked, o.ID)
			}
		}
		if strings.Join(marked, ",") != want {
			t.Fatalf("%s: options marked allow-once = %v, want %q", id, marked, want)
		}
	}
}

// The CLI's summary of a shell command stands in for a reason the model did
// not give; the CLI words that as "Running command". Bullet lines read as one
// line, and a stated reason or no summary changes nothing.
func TestWebPermissionShowsCommandSummaryWithoutAReason(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	const bullets = "- Deletes the \x1b[31mbuild folder\n- Pushes main to origin\n"
	for i, tc := range []struct{ intention, summary, want string }{
		{"", "Deletes the build folder.", "Deletes the build folder."},
		{"Running command", bullets, "Deletes the build folder. Pushes main to origin"},
		{"Clean and push", bullets, "Clean and push"},
		{"Running command", " ", "Running command"},
		{"", "", ""},
	} {
		d := shellRequest(fmt.Sprint("p", i))
		d.PromptRequest.(*rpc.PermissionPromptRequestCommands).Intention = tc.intention
		if tc.summary != "" {
			d.CommandSummary = &tc.summary
		}
		h.fs.onEvent(ev(fmt.Sprint("e", i), d))
		if got := h.sink.interaction(d.RequestID).Intention; got != tc.want {
			t.Errorf("intention %q with summary %q shows %q, want %q", tc.intention, tc.summary, got, tc.want)
		}
	}
}

// The model's stated reason reaches the interaction, sanitized and bounded;
// a kind without one carries none.
func TestWebPermissionCarriesIntention(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	shell := shellRequest("shell")
	shell.PromptRequest.(*rpc.PermissionPromptRequestCommands).Intention = "  Remove the build folder\x1b[31m  "
	h.fs.onEvent(ev("e1", shell))
	long := &rpc.PermissionRequestedData{RequestID: "write", PermissionRequest: &rpc.PermissionRequestWrite{FileName: "a.txt"}, PromptRequest: &rpc.PermissionPromptRequestWrite{FileName: "a.txt", Intention: strings.Repeat("é", 400)}}
	h.fs.onEvent(ev("e2", long))
	mcp := &rpc.PermissionRequestedData{RequestID: "mcp", PermissionRequest: &rpc.PermissionRequestMCP{ServerName: "s", ToolName: "t"}, PromptRequest: &rpc.PermissionPromptRequestMCP{ServerName: "s", ToolName: "t"}}
	h.fs.onEvent(ev("e3", mcp))
	if got := h.sink.interaction("shell").Intention; got != "Remove the build folder" {
		t.Fatalf("shell intention = %q", got)
	}
	if got := h.sink.interaction("write").Intention; len(got) > maxIntention || !utf8.ValidString(got) || !strings.HasPrefix(got, "éé") {
		t.Fatalf("write intention = %d bytes %q", len(got), got)
	}
	if got := h.sink.interaction("mcp").Intention; got != "" {
		t.Fatalf("mcp intention = %q", got)
	}
}

// A permission request names the tool call it is for, whatever its kind, and
// that name is the ID of the call's tool item.
func TestWebPermissionNamesItsToolCall(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("e0", &rpc.ToolExecutionStartData{ToolCallID: "call_shell", ToolName: "bash"}))
	id := func(s string) *string { return &s }
	cases := []struct {
		name string
		pr   rpc.PermissionRequest
		want string
	}{
		{"shell", &rpc.PermissionRequestShell{FullCommandText: "ls", ToolCallID: id("call_shell")}, "call_shell"},
		{"url", &rpc.PermissionRequestURL{URL: "https://example.com", ToolCallID: id(" call_url\n")}, "call_url"},
		{"write", &rpc.PermissionRequestWrite{FileName: "a.go", ToolCallID: id("call_write")}, "call_write"},
		{"read", &rpc.PermissionRequestRead{Path: "/x", ToolCallID: id("call_read")}, "call_read"},
		{"mcp", &rpc.PermissionRequestMCP{ServerName: "s", ToolName: "t", ToolCallID: id("call_mcp")}, "call_mcp"},
		{"custom", &rpc.PermissionRequestCustomTool{ToolName: "t", ToolCallID: id("call_custom")}, "call_custom"},
		{"memory", &rpc.PermissionRequestMemory{ToolCallID: id("call_memory")}, "call_memory"},
		{"hook", &rpc.PermissionRequestHook{ToolName: "t", ToolCallID: id("call_hook")}, "call_hook"},
		{"workflow", &rpc.PermissionRequestWorkflow{ToolCallID: id("call_workflow")}, "call_workflow"},
		{"env", &rpc.PermissionRequestExtensionEnvAccess{ToolCallID: id("call_env")}, "call_env"},
		{"extension", &rpc.PermissionRequestExtensionManagement{ToolCallID: id("call_ext")}, "call_ext"},
		{"extension-launch", &rpc.PermissionRequestExtensionLaunch{ToolCallID: id("call_extp")}, "call_extp"},
		{"raw", &rpc.RawPermissionRequest{Discriminator: "future-kind", Raw: []byte(`{"kind":"future-kind","toolCallId":" call_raw "}`)}, "call_raw"},
		{"shell-without", &rpc.PermissionRequestShell{FullCommandText: "ls"}, ""},
		{"url-blank", &rpc.PermissionRequestURL{URL: "https://example.com", ToolCallID: id("  ")}, ""},
		{"read-without", &rpc.PermissionRequestRead{Path: "/x"}, ""},
		{"raw-without", &rpc.RawPermissionRequest{Discriminator: "future-kind", Raw: []byte(`{"kind":"future-kind"}`)}, ""},
		{"raw-not-a-string", &rpc.RawPermissionRequest{Discriminator: "future-kind", Raw: []byte(`{"kind":"future-kind","toolCallId":7}`)}, ""},
		{"unreadable", nil, ""},
	}
	for i, c := range cases {
		d := shellRequest(c.name)
		d.PermissionRequest = c.pr
		h.fs.onEvent(ev(fmt.Sprintf("p%d", i), d))
		if got := h.sink.interaction(c.name).ToolCallID; got != c.want {
			t.Errorf("%s: ToolCallID = %q, want %q", c.name, got, c.want)
		}
	}
	tool := notActivity(h.sink.all())[0].Item
	if tool == nil || tool.Kind != agentapi.ItemTool || tool.ID != h.sink.interaction("shell").ToolCallID {
		t.Fatalf("tool item %+v does not match the shell request's tool call", tool)
	}
}

// Only a person's approve_once is reported as approved interactively; an
// automatic (yolo) approval leaves the flag off.
func TestWebApproveOnceReportsWhetherAPersonApproved(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	h.fs.onEvent(ev("e1", shellRequest("human")))
	h.fs.onEvent(ev("e2", shellRequest("auto")))
	if err := h.conv.Respond(ctx, "human", agentapi.Answer{Decision: "approve_once"}); err != nil {
		t.Fatalf("Respond human: %v", err)
	}
	if err := h.conv.Respond(ctx, "auto", agentapi.Answer{Decision: "approve_once", Auto: true}); err != nil {
		t.Fatalf("Respond auto: %v", err)
	}
	if d, ok := h.fs.answer("human").(*rpc.PermissionDecisionApproveOnce); !ok || d.ApprovedInteractively == nil || !*d.ApprovedInteractively {
		t.Fatalf("human decision = %#v", h.fs.answer("human"))
	}
	if d, ok := h.fs.answer("auto").(*rpc.PermissionDecisionApproveOnce); !ok || d.ApprovedInteractively != nil {
		t.Fatalf("auto decision = %#v", h.fs.answer("auto"))
	}
}

func TestWebPermissionWaitsForRespond(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	h.fs.onEvent(ev("e1", shellRequest("p1")))
	in := h.sink.interaction("p1")
	if in == nil || in.Kind != agentapi.InteractionPermission || in.State != agentapi.InteractionPending || !strings.Contains(in.Detail, "rm -rf build") {
		t.Fatalf("interaction = %+v", in)
	}
	var ids []string
	for _, o := range in.Options {
		ids = append(ids, o.ID)
	}
	if strings.Join(ids, ",") != "approve_once,approve_session,reject" || !in.Options[2].Reject {
		t.Fatalf("options = %+v", in.Options)
	}
	if want := "Allows every rm command without asking until this Copilot session ends."; in.Options[1].Hint != want || in.Options[1].Label != "Allow all rm commands in this session" {
		t.Fatalf("session option = %+v, want the hint %q", in.Options[1], want)
	}
	if h.fs.answer("p1") != nil {
		t.Fatal("permission answered before Respond")
	}
	if err := h.conv.Respond(ctx, "p1", agentapi.Answer{Decision: "bogus"}); err == nil || errors.Is(err, agentapi.ErrInteractionGone) {
		t.Fatalf("unknown decision err = %v", err)
	}
	if err := h.conv.Respond(ctx, "p1", agentapi.Answer{Decision: "approve_session"}); err != nil {
		t.Fatalf("Respond: %v", err)
	}
	d, ok := h.fs.answer("p1").(*rpc.PermissionDecisionApproveForSession)
	if !ok {
		t.Fatalf("decision = %T", h.fs.answer("p1"))
	}
	if a, ok := d.Approval.(*rpc.PermissionDecisionApproveForSessionApprovalCommands); !ok || strings.Join(a.CommandIdentifiers, ",") != "rm" {
		t.Fatalf("session approval = %+v", d.Approval)
	}
	if in := h.sink.interaction("p1"); in.State != agentapi.InteractionAnswered || in.Resolution != "Allow all rm commands in this session" {
		t.Fatalf("answered interaction = %+v", in)
	}
	if err := h.conv.Respond(ctx, "p1", agentapi.Answer{Decision: "approve_once"}); !errors.Is(err, agentapi.ErrInteractionGone) {
		t.Fatalf("second Respond err = %v", err)
	}

	// The CLI no longer waits: Respond reports gone and the interaction expires.
	h.fs.onEvent(ev("e2", shellRequest("p2")))
	h.fs.notPending = map[string]bool{"p2": true}
	if err := h.conv.Respond(ctx, "p2", agentapi.Answer{Decision: "reject"}); !errors.Is(err, agentapi.ErrInteractionGone) {
		t.Fatalf("stale Respond err = %v", err)
	}
	if in := h.sink.interaction("p2"); in.State != agentapi.InteractionExpired {
		t.Fatalf("stale interaction = %+v", in)
	}

	// Resolved elsewhere (a hook or policy) ends the interaction here too.
	h.fs.onEvent(ev("e3", shellRequest("p3")))
	h.fs.onEvent(ev("e4", &rpc.PermissionCompletedData{RequestID: "p3", Result: &rpc.PermissionDeniedByRules{}}))
	if in := h.sink.interaction("p3"); in.State != agentapi.InteractionRejected || in.Resolution != "Denied by rules" {
		t.Fatalf("completed elsewhere = %+v", in)
	}
	if err := h.conv.Respond(ctx, "p3", agentapi.Answer{Decision: "approve_once"}); !errors.Is(err, agentapi.ErrInteractionGone) {
		t.Fatalf("Respond after completion err = %v", err)
	}

	// Hook-resolved requests never reach the user; URL prompts get no session option.
	h.fs.onEvent(ev("e5", &rpc.PermissionRequestedData{RequestID: "p4", ResolvedByHook: copilot.Bool(true), PromptRequest: &rpc.PermissionPromptRequestRead{Path: "/x"}}))
	h.fs.onEvent(ev("e6", &rpc.PermissionRequestedData{RequestID: "p5", PromptRequest: &rpc.PermissionPromptRequestURL{URL: "https://example.com"}}))
	if h.sink.interaction("p4") != nil || len(h.sink.interaction("p5").Options) != 2 {
		t.Fatalf("hook/url interactions = %+v %+v", h.sink.interaction("p4"), h.sink.interaction("p5"))
	}
}

func optionIDs(in *agentapi.Interaction) string {
	var ids []string
	for _, o := range in.Options {
		ids = append(ids, o.ID)
	}
	return strings.Join(ids, ",")
}

// A repeated request must not silently promote a broader grant.
func TestWebRepeatedApprovalKeepsOnceFirst(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	for i, id := range []string{"r1", "r2", "r3"} {
		h.fs.onEvent(ev(fmt.Sprintf("e%d", i), shellRequest(id)))
		want := "approve_once,approve_session,reject"
		if got := optionIDs(h.sink.interaction(id)); got != want {
			t.Fatalf("%s options = %s, want %s", id, got, want)
		}
		if err := h.conv.Respond(ctx, id, agentapi.Answer{Decision: "approve_once"}); err != nil {
			t.Fatalf("Respond %s: %v", id, err)
		}
	}
	if d, ok := h.fs.answer("r3").(*rpc.PermissionDecisionApproveOnce); !ok || d.ApprovedInteractively == nil || !*d.ApprovedInteractively {
		t.Fatalf("repeated approve_once decision = %#v", h.fs.answer("r3"))
	}
	other := shellRequest("other")
	other.PromptRequest = &rpc.PermissionPromptRequestCommands{FullCommandText: "git status", CanOfferSessionApproval: true, CommandIdentifiers: []string{"git status"}}
	h.fs.onEvent(ev("e9", other))
	h.fs.onEvent(ev("e10", &rpc.PermissionRequestedData{RequestID: "read", PromptRequest: &rpc.PermissionPromptRequestRead{Path: "/x"}}))
	for _, id := range []string{"other", "read"} {
		if got := optionIDs(h.sink.interaction(id)); got != "approve_once,approve_session,reject" {
			t.Fatalf("%s options = %s", id, got)
		}
	}
}

func TestWebMixedApprovalsKeepOnceFirst(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	answers := []agentapi.Answer{{Decision: "approve_once", Auto: true}, {Decision: "approve_once", Auto: true}, {Decision: "approve_session"}, {Decision: "approve_once"}}
	for i, ans := range answers {
		id := fmt.Sprintf("a%d", i)
		h.fs.onEvent(ev("e"+id, shellRequest(id)))
		if err := h.conv.Respond(ctx, id, ans); err != nil {
			t.Fatalf("Respond %s: %v", id, err)
		}
	}
	h.fs.onEvent(ev("elast", shellRequest("last")))
	if got := optionIDs(h.sink.interaction("last")); got != "approve_once,approve_session,reject" {
		t.Fatalf("options after one owner approval = %s", got)
	}
}

func askAsync(fs *fakeSession, req copilot.UserInputRequest) <-chan userReply {
	done := make(chan userReply, 1)
	go func() {
		resp, err := fs.askUser(req, copilot.UserInputInvocation{})
		done <- userReply{resp: resp, err: err}
	}()
	return done
}

// Recorded history keeps a message's thinking in reasoningText; the CLI does
// not record assistant.reasoning events. The transcript rebuilds a reasoning
// item from it, before the message, and never beside a live one.
func TestWebHistoryRebuildsReasoningFromMessages(t *testing.T) {
	t.Parallel()
	raw, err := os.ReadFile(filepath.Join("testdata", "reasoning_history.jsonl"))
	mustOK(t, err)
	var evs []copilot.SessionEvent
	for _, line := range bytes.Split(bytes.TrimSpace(raw), []byte("\n")) {
		var ev copilot.SessionEvent
		if err := json.Unmarshal(line, &ev); err != nil {
			t.Fatalf("decode fixture: %v", err)
		}
		evs = append(evs, ev)
	}
	var withReasoning, without *rpc.AssistantMessageData
	var agent string
	for _, ev := range evs {
		if d, ok := ev.Data.(*rpc.AssistantMessageData); ok {
			if reasoningText(d) != "" {
				withReasoning, agent = d, agentOf(ev)
			} else {
				without = d
			}
		}
	}
	if withReasoning == nil || without == nil {
		t.Fatal("fixture needs one message with reasoningText and one without")
	}
	items := history(evs).Items
	var reasoning []agentapi.Item
	for _, it := range items {
		if it.Kind == agentapi.ItemReasoning {
			reasoning = append(reasoning, it)
		}
	}
	if len(reasoning) != 1 || reasoning[0].ID != reasoningItemID(withReasoning.MessageID) || reasoning[0].Text != reasoningText(withReasoning) || reasoning[0].AgentID != agent {
		t.Fatalf("reasoning items = %+v, want one for message %s of agent %q", reasoning, withReasoning.MessageID, agent)
	}
	// The thinking precedes what the message did: its tool call, since the
	// recorded message itself has no text.
	at := slices.IndexFunc(items, func(it agentapi.Item) bool { return it.ID == reasoning[0].ID })
	if at+1 >= len(items) || items[at+1].Kind != agentapi.ItemTool || items[at+1].AgentID != agent {
		t.Fatalf("item after the thinking = %+v", items[at+1:])
	}

	// Live, the same message follows a streamed assistant.reasoning event,
	// which already holds the text: no second reasoning item.
	h := openWeb(t)
	text := "Plan first."
	h.fs.onEvent(ev("l1", &rpc.AssistantReasoningDeltaData{ReasoningID: "r1", DeltaContent: "Plan"}))
	h.fs.onEvent(ev("l2", &rpc.AssistantReasoningData{ReasoningID: "r1", Content: text}))
	h.fs.onEvent(ev("l3", &rpc.AssistantMessageData{MessageID: "m1", Content: "Done.", ReasoningText: &text}))
	// A message whose thinking never streamed (another agent, or a model
	// the CLI does not stream reasoning for) still shows it.
	h.fs.onEvent(ev("l4", &rpc.AssistantMessageData{MessageID: "m2", Content: "", ReasoningText: &text}))
	sub := "agent-1"
	h.fs.onEvent(copilot.SessionEvent{ID: "l5", AgentID: &sub, Data: &rpc.AssistantMessageData{MessageID: "m3", Content: "Sub.", ReasoningText: &text}})
	var got []string
	for _, e := range h.sink.all() {
		if e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemReasoning {
			got = append(got, e.Item.AgentID+"/"+e.Item.ID)
		}
	}
	if want := []string{"/reasoning:r1", "/reasoning:m2", "agent-1/reasoning:m3"}; !slices.Equal(got, want) {
		t.Fatalf("live reasoning items = %v, want %v", got, want)
	}
}

// Questions pair with their events by request ID, never by text: two
// identical questions asked at once each take their own event, whichever
// order the events and callbacks come in, and a late event for an answered
// question links nothing.
func TestWebQuestionLinksPairByRequestID(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	id := func(s string) *string { return &s }
	sub := "agent-1"
	questions := func() []*agentapi.Interaction {
		var out []*agentapi.Interaction
		seen := map[string]bool{}
		for _, e := range slices.Backward(h.sink.all()) {
			if e.Kind == agentapi.EventInteraction && e.Interaction.Kind == agentapi.InteractionQuestion && !seen[e.Interaction.ID] {
				seen[e.Interaction.ID] = true
				out = append([]*agentapi.Interaction{e.Interaction}, out...)
			}
		}
		return out
	}
	ask := func(requestID, text string) <-chan userReply {
		return askAsync(h.fs, copilot.UserInputRequest{RequestID: requestID, Question: text, Choices: []string{"a"}})
	}

	// Callbacks first, same text, main agent then a subagent. The events come
	// in the other order and still link their own question.
	d1 := ask("r1", "The run needs your answer. Colour?")
	waitFor(t, "first question", func() bool { return len(questions()) == 1 })
	d2 := ask("r2", "The run needs your answer. Colour?")
	waitFor(t, "second question", func() bool { return len(questions()) == 2 })
	h.fs.onEvent(copilot.SessionEvent{ID: "e2", AgentID: &sub, Data: &rpc.UserInputRequestedData{RequestID: "r2", Question: "The run needs your answer. Colour?", ToolCallID: id("call_sub")}})
	first, second := questions()[0].ID, questions()[1].ID
	h.fs.onEvent(ev("e1", &rpc.UserInputRequestedData{RequestID: "r1", Question: "The run needs your answer. Colour?", ToolCallID: id("call_main")}))
	qs := []*agentapi.Interaction{h.sink.interaction(first), h.sink.interaction(second)}
	if qs[0].ToolCallID != "call_main" || qs[0].AgentID != "" || qs[1].ToolCallID != "call_sub" || qs[1].AgentID != sub {
		t.Fatalf("paired questions = %+v %+v", qs[0], qs[1])
	}
	for i, d := range []<-chan userReply{d1, d2} {
		if err := h.conv.Respond(ctx, qs[i].ID, agentapi.Answer{Answers: [][]string{{"a"}}}); err != nil {
			t.Fatalf("Respond %d: %v", i, err)
		}
		<-d
	}

	// Events first, same text: the callbacks come in the other order and
	// each takes its own event.
	h.fs.onEvent(ev("e3", &rpc.UserInputRequestedData{RequestID: "r3", Question: "The run needs your answer. Size?", ToolCallID: id("call_s1")}))
	h.fs.onEvent(ev("e4", &rpc.UserInputRequestedData{RequestID: "r4", Question: "The run needs your answer. Size?", ToolCallID: id("call_s2")}))
	d4 := ask("r4", "The run needs your answer. Size?")
	waitFor(t, "third question", func() bool { return len(questions()) == 3 })
	d3 := ask("r3", "The run needs your answer. Size?")
	waitFor(t, "fourth question", func() bool { return len(questions()) == 4 })
	qs = questions()
	if qs[2].ToolCallID != "call_s2" || qs[3].ToolCallID != "call_s1" {
		t.Fatalf("event-first questions = %+v %+v", qs[2], qs[3])
	}
	for i, d := range []<-chan userReply{d4, d3} {
		if err := h.conv.Respond(ctx, qs[2+i].ID, agentapi.Answer{Answers: [][]string{{"a"}}}); err != nil {
			t.Fatalf("Respond %d: %v", i, err)
		}
		<-d
	}

	// A question answered before its event: the late event links nothing,
	// and the next question with that text waits for its own.
	d5 := ask("r5", "The run needs your answer. Shape?")
	waitFor(t, "fifth question", func() bool { return len(questions()) == 5 })
	if err := h.conv.Respond(ctx, questions()[4].ID, agentapi.Answer{Reject: true}); err != nil {
		t.Fatalf("reject: %v", err)
	}
	<-d5
	d6 := ask("r6", "The run needs your answer. Shape?")
	waitFor(t, "sixth question", func() bool { return len(questions()) == 6 })
	h.fs.onEvent(ev("e5", &rpc.UserInputRequestedData{RequestID: "r5", Question: "The run needs your answer. Shape?", ToolCallID: id("call_late")}))
	if q := questions()[5]; q.ToolCallID != "" {
		t.Fatalf("question after a late event = %+v, want no tool call", q)
	}
	h.fs.onEvent(ev("e6", &rpc.UserInputRequestedData{RequestID: "r6", Question: "The run needs your answer. Shape?", ToolCallID: id("call_own")}))
	if q := questions()[5]; q.ToolCallID != "call_own" || q.State != agentapi.InteractionPending {
		t.Fatalf("question with its own event = %+v", q)
	}
	mustOK(t, h.conv.Respond(ctx, questions()[5].ID, agentapi.Answer{Answers: [][]string{{"a"}}}))
	<-d6
}

// The ask_user callback carries no tool call or agent; the user_input.requested
// event does, and links the question whichever of the two arrives first.
func TestWebQuestionNamesItsToolCall(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	id := func(s string) *string { return &s }
	answer := func(q *agentapi.Interaction, done <-chan userReply) {
		t.Helper()
		if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{"a"}}}); err != nil {
			t.Fatalf("Respond: %v", err)
		}
		<-done
	}

	// Event first: the callback picks the link up.
	h.fs.onEvent(ev("q0", &rpc.UserInputRequestedData{RequestID: "r0", Question: "The run needs your answer. Colour?", Choices: []string{"a", "b"}, ToolCallID: id(" call_ask0 ")}))
	done := askAsync(h.fs, copilot.UserInputRequest{RequestID: "r0", Question: "The run needs your answer. Colour?", Choices: []string{"a", "b"}})
	waitFor(t, "question", func() bool { return h.sink.question() != nil })
	if q := h.sink.question(); q.ToolCallID != "call_ask0" || q.AgentID != "" {
		t.Fatalf("event-first question = %+v, want tool call call_ask0", q)
	}
	answer(h.sink.question(), done)

	// Callback first: the event re-emits the pending question with the link and the agent.
	done = askAsync(h.fs, copilot.UserInputRequest{RequestID: "r1", Question: "The run needs your answer. Size?", Choices: []string{"a"}})
	waitFor(t, "second question", func() bool {
		q := h.sink.question()
		return q != nil && q.Questions[0].Text == "The run needs your answer. Size?"
	})
	if q := h.sink.question(); q.ToolCallID != "" {
		t.Fatalf("question before its event = %+v", q)
	}
	agent := "agent-1"
	h.fs.onEvent(copilot.SessionEvent{ID: "q1", AgentID: &agent, Data: &rpc.UserInputRequestedData{RequestID: "r1", Question: "The run needs your answer. Size?", Choices: []string{"a"}, ToolCallID: id("call_ask1")}})
	q := h.sink.question()
	if q.ToolCallID != "call_ask1" || q.AgentID != agent || q.State != agentapi.InteractionPending {
		t.Fatalf("callback-first question = %+v, want tool call call_ask1 for %s", q, agent)
	}
	answer(q, done)

	// No tool call on the event: nothing to link.
	h.fs.onEvent(ev("q2", &rpc.UserInputRequestedData{RequestID: "r2", Question: "The run needs your answer. Shape?", Choices: []string{"a"}}))
	done = askAsync(h.fs, copilot.UserInputRequest{RequestID: "r2", Question: "The run needs your answer. Shape?", Choices: []string{"a"}})
	waitFor(t, "third question", func() bool {
		q := h.sink.question()
		return q != nil && q.Questions[0].Text == "The run needs your answer. Shape?"
	})
	if q := h.sink.question(); q.ToolCallID != "" || q.AgentID != "" {
		t.Fatalf("unlinked question = %+v", q)
	}
	answer(h.sink.question(), done)
}

func TestWebQuestionAnswers(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	cases := []struct {
		name     string
		freeform *bool
		answer   string
		want     copilot.UserInputResponse
	}{
		{"choice", nil, "blue", copilot.UserInputResponse{Answer: "blue", WasFreeform: false}},
		{"custom", copilot.Bool(true), "teal", copilot.UserInputResponse{Answer: "teal", WasFreeform: true}},
		// The owner may always type their own answer, even where the agent asked for a choice only.
		{"choice only", copilot.Bool(false), "teal", copilot.UserInputResponse{Answer: "teal", WasFreeform: true}},
		{"choice only, picked", copilot.Bool(false), "red", copilot.UserInputResponse{Answer: "red", WasFreeform: false}},
	}
	for _, tc := range cases {
		done := askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Colour?", Choices: []string{"red", "blue"}, AllowFreeform: tc.freeform})
		waitFor(t, "question", func() bool { q := h.sink.question(); return q != nil && q.State == agentapi.InteractionPending })
		q := h.sink.question()
		if q.Questions[0].Text != "The run needs your answer. Colour?" || !q.Questions[0].Custom || len(q.Questions[0].Choices) != 2 {
			t.Fatalf("%s: question = %+v", tc.name, q)
		}
		if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{tc.answer}}}); err != nil {
			t.Fatalf("%s: Respond: %v", tc.name, err)
		}
		if r := <-done; r.err != nil || r.resp.UserInputResponse != tc.want {
			t.Fatalf("%s: handler got %+v %v, want %+v", tc.name, r.resp, r.err, tc.want)
		}
		if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{"red"}}}); !errors.Is(err, agentapi.ErrInteractionGone) {
			t.Fatalf("%s: second Respond err = %v", tc.name, err)
		}
	}

	done := askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Pick", Choices: []string{"a"}, AllowFreeform: copilot.Bool(false)})
	waitFor(t, "declined question", func() bool { q := h.sink.question(); return q.Questions[0].Text == "The run needs your answer. Pick" })
	q := h.sink.question()
	if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Reject: true}); err != nil {
		t.Fatalf("reject: %v", err)
	}
	if r := <-done; r.err != nil || r.resp.Answer != declinedAnswer || !r.resp.WasFreeform {
		t.Fatalf("rejected question handler got %+v %v, want the declined answer", r.resp, r.err)
	}
	if h.sink.question().State != agentapi.InteractionRejected {
		t.Fatalf("rejected question = %+v", h.sink.question())
	}
}

func TestWebCloseReleasesPendingInteractions(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	h.fs.onEvent(ev("e1", shellRequest("p1")))
	done := askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Continue?"})
	waitFor(t, "question", func() bool { return h.sink.question() != nil })

	if err := h.conv.Close(ctx); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if r := <-done; r.err == nil || r.resp.Answer != "" {
		t.Fatalf("question handler got %+v %v, want error", r.resp, r.err)
	}
	if _, ok := h.fs.answer("p1").(*rpc.PermissionDecisionUserNotAvailable); !ok {
		t.Fatalf("permission decision on close = %T", h.fs.answer("p1"))
	}
	if h.sink.interaction("p1").State != agentapi.InteractionExpired || h.sink.question().State != agentapi.InteractionExpired {
		t.Fatalf("interactions after close = %+v %+v", h.sink.interaction("p1"), h.sink.question())
	}
	if !h.fs.disconnected {
		t.Fatal("session not disconnected")
	}
	n := len(h.sink.all())
	h.fs.onEvent(ev("late", &rpc.AssistantMessageDeltaData{MessageID: "m", DeltaContent: "x"}))
	if len(h.sink.all()) != n {
		t.Fatal("event emitted after Close")
	}
	if err := h.conv.Send(ctx, agentapi.Prompt{Text: "p"}); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("Send after Close err = %v", err)
	}
	if err := h.conv.Close(ctx); err != nil {
		t.Fatalf("second Close: %v", err)
	}
}

func TestWebWatchdogFailureEndsConversationsAndResetsClient(t *testing.T) {
	t.Parallel()
	var mu sync.Mutex
	var clients []*fakeClient
	p := newWebProvider(func() (sdkClient, error) {
		mu.Lock()
		defer mu.Unlock()
		c := &fakeClient{}
		clients = append(clients, c)
		return c, nil
	}, 5*time.Millisecond)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	ctx := context.Background()
	s1, s2 := &recSink{}, &recSink{}
	c1, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "a", Events: s1})
	mustOK(t, err)
	if _, err := p.Open(ctx, agentapi.OpenRequest{ConversationID: "b", Events: s2}); err != nil {
		t.Fatal(err)
	}
	first := clients[0]
	fs1 := first.sessions[0]
	fs1.onEvent(ev("e1", shellRequest("p1")))
	done := askAsync(fs1, copilot.UserInputRequest{Question: "The run needs your answer. Q"})
	waitFor(t, "question", func() bool { return s1.question() != nil })

	first.mu.Lock()
	first.pingErr = errors.New("CLI process exited: exit status 1\nstderr: \x1b[31mboom")
	first.mu.Unlock()

	for _, s := range []*recSink{s1, s2} {
		waitFor(t, "exit event", func() bool { return s.last().Kind == agentapi.EventExit })
		if msg := s.last().Error; !strings.Contains(msg, "Copilot CLI stopped") || strings.ContainsAny(msg, "\x1b\n") {
			t.Fatalf("exit reason = %q", msg)
		}
	}
	if r := <-done; r.err == nil {
		t.Fatalf("question released with answer %+v", r.resp)
	}
	if s1.interaction("p1").State != agentapi.InteractionExpired || fs1.answer("p1") != nil {
		t.Fatalf("permission after failure = %+v decision %v", s1.interaction("p1"), fs1.answer("p1"))
	}
	waitFor(t, "force stop", func() bool { _, forced := first.counts(); return forced == 1 })
	if err := c1.Send(ctx, agentapi.Prompt{Text: "p"}); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("Send after failure err = %v", err)
	}

	if _, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "c", Events: &recSink{}}); err != nil {
		t.Fatalf("Open after failure: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(clients) != 2 || clients[1].started != 1 || len(first.sessions) != 2 {
		t.Fatalf("clients %d, second started %d, first sessions %d", len(clients), clients[1].started, len(first.sessions))
	}
	for _, s := range append(first.sessions, clients[1].sessions...) {
		if len(s.sent) != 0 {
			t.Fatalf("prompt resent: %v", s.sent)
		}
	}
}

func TestWebWatchdogToleratesPingTimeoutsBelowTheLimit(t *testing.T) {
	t.Parallel()
	timeout := context.DeadlineExceeded
	fc := &fakeClient{pingScript: []error{timeout, timeout, nil, timeout, timeout, nil}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Millisecond)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	sink := &recSink{}
	if _, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "a", Events: sink}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "scripted pings", func() bool { fc.mu.Lock(); defer fc.mu.Unlock(); return fc.pings > 6 })
	if _, forced := fc.counts(); forced != 0 || sink.last().Kind == agentapi.EventExit {
		t.Fatalf("CLI stopped after %d timeouts in a row: forced %d, last event %+v", webPingMisses-1, forced, sink.last())
	}

	fc.mu.Lock()
	fc.pingScript = slices.Repeat([]error{timeout}, webPingMisses)
	fc.mu.Unlock()
	waitFor(t, "exit event", func() bool { return sink.last().Kind == agentapi.EventExit })
	if msg := sink.last().Error; !strings.Contains(msg, "Copilot CLI stopped") {
		t.Fatalf("exit reason = %q", msg)
	}
	waitFor(t, "force stop", func() bool { _, forced := fc.counts(); return forced == 1 })
}

// npmCopilot lays out an npm global install of copilot under a temporary
// prefix: the loader in its package folder and the command linking to it.
// It returns the command and the global node_modules folder.
func npmCopilot(t *testing.T) (cmd, root string) {
	t.Helper()
	prefix := t.TempDir()
	root = filepath.Join(prefix, "lib", "node_modules")
	for _, d := range []string{filepath.Join(root, "@github", "copilot"), filepath.Join(prefix, "bin")} {
		mustOK(t, os.MkdirAll(d, 0o755))
	}
	writeFile(t, filepath.Join(root, "@github", "copilot", "npm-loader.js"), "#!/usr/bin/env node\n", 0o755)
	cmd = filepath.Join(prefix, "bin", "copilot")
	mustOK(t, os.Symlink("../lib/node_modules/@github/copilot/npm-loader.js", cmd))
	return cmd, root
}

// platformPackage installs the platform package named by platform under
// modules with exports as its exports field, and returns its binary.
func platformPackage(t *testing.T, modules, platform, exports string, mode os.FileMode) string {
	t.Helper()
	arch := map[string]string{"amd64": "x64", "arm64": "arm64"}[runtime.GOARCH]
	dir := filepath.Join(modules, "@github", "copilot-"+platform+"-"+arch)
	mustOK(t, os.MkdirAll(dir, 0o755))
	writeFile(t, filepath.Join(dir, "package.json"), `{"name":"@github/copilot-`+platform+`-`+arch+`","exports":`+exports+`}`, 0o644)
	bin := filepath.Join(dir, "copilot")
	writeFile(t, bin, "\x7fELF", mode)
	real, err := filepath.EvalSymlinks(bin)
	mustOK(t, err)
	return real
}

func TestNativeCopilotRunsThePlatformBinary(t *testing.T) {
	if runtime.GOOS != "linux" && runtime.GOOS != "darwin" || runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64" {
		t.Skip("no Copilot CLI platform package for this platform")
	}
	ldd := func(body string) {
		path := filepath.Join(t.TempDir(), "ldd")
		writeFile(t, path, body, 0o755)
		old := lddPath
		lddPath = path
		t.Cleanup(func() { lddPath = old })
	}
	ldd("#!/bin/bash\n# This file is part of the GNU C Library.\n")
	nested := func(root string) string { return filepath.Join(root, "@github", "copilot", "node_modules") }

	t.Run("nested package", func(t *testing.T) {
		cmd, root := npmCopilot(t)
		want := platformPackage(t, nested(root), runtime.GOOS, `{".":"./copilot"}`, 0o755)
		if got := nativeCopilot(cmd); got != want {
			t.Fatalf("nativeCopilot = %q, want %q", got, want)
		}
	})
	t.Run("hoisted package", func(t *testing.T) {
		cmd, root := npmCopilot(t)
		want := platformPackage(t, root, runtime.GOOS, `"./copilot"`, 0o755)
		if got := nativeCopilot(cmd); got != want {
			t.Fatalf("nativeCopilot = %q, want %q", got, want)
		}
	})
	t.Run("no usable package keeps the loader", func(t *testing.T) {
		for name, exports := range map[string]string{"none": "", "escaping": `"../../../../bin/sh"`, "no main": `{"./x":"./copilot"}`} {
			cmd, root := npmCopilot(t)
			if exports != "" {
				platformPackage(t, nested(root), runtime.GOOS, exports, 0o755)
			}
			if got := nativeCopilot(cmd); got != cmd {
				t.Fatalf("%s: nativeCopilot = %q, want the loader", name, got)
			}
		}
		cmd, root := npmCopilot(t)
		platformPackage(t, nested(root), runtime.GOOS, `"./copilot"`, 0o644)
		if got := nativeCopilot(cmd); got != cmd {
			t.Fatalf("not executable: nativeCopilot = %q, want the loader", got)
		}
	})
	t.Run("a binary on PATH is kept", func(t *testing.T) {
		cmd := filepath.Join(t.TempDir(), "copilot")
		writeFile(t, cmd, "#!/bin/sh\n", 0o755)
		if got := nativeCopilot(cmd); got != cmd {
			t.Fatalf("nativeCopilot = %q, want %q", got, cmd)
		}
	})
	if runtime.GOOS != "linux" {
		return
	}
	t.Run("musl prefers the musl build", func(t *testing.T) {
		ldd("#!/bin/sh\nexec /lib/ld-musl-x86_64.so.1 --list \"$@\"\n")
		cmd, root := npmCopilot(t)
		glibcBuild := platformPackage(t, nested(root), "linux", `"./copilot"`, 0o755)
		if got := nativeCopilot(cmd); got != glibcBuild {
			t.Fatalf("only the glibc build: nativeCopilot = %q, want %q", got, glibcBuild)
		}
		want := platformPackage(t, nested(root), "linuxmusl", `"./copilot"`, 0o755)
		if got := nativeCopilot(cmd); got != want {
			t.Fatalf("nativeCopilot = %q, want %q", got, want)
		}
	})
	t.Run("an unknown C library keeps the loader", func(t *testing.T) {
		ldd("#!/bin/sh\n")
		cmd, root := npmCopilot(t)
		platformPackage(t, nested(root), "linux", `"./copilot"`, 0o755)
		if got := nativeCopilot(cmd); got != cmd {
			t.Fatalf("nativeCopilot = %q, want the loader", got)
		}
	})
}

func TestWebReopen(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{resumeErr: errors.New("failed to resume session: JSON-RPC Error -32603: Request session.resume failed with message: Failed to load session events: Session not found: gone")}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	ctx := context.Background()
	if _, err := p.Open(ctx, agentapi.OpenRequest{ConversationID: "gone", Events: &recSink{}}); !errors.Is(err, agentapi.ErrConversationNotFound) {
		t.Fatalf("missing conversation err = %v", err)
	}
	if len(fc.create) != 0 {
		t.Fatal("missing conversation was replaced by a new one")
	}
	fc.resumeErr = nil
	conv, err := p.Open(ctx, agentapi.OpenRequest{ConversationID: "c-7", Workdir: "/w", Events: &recSink{}})
	mustOK(t, err)
	cfg := fc.resume[0]
	if conv.ID() != "c-7" || cfg.WorkingDirectory != "/w" || cfg.Events.Streaming == nil || !*cfg.Events.Streaming || cfg.Model != "" {
		t.Fatalf("resume config = %+v", cfg)
	}
	// Guard: true swallowed the next prompt after a restart (probe 2026-11-04).
	if cfg.ContinuePendingWork == nil || *cfg.ContinuePendingWork {
		t.Fatalf("ContinuePendingWork = %v, want explicit false", cfg.ContinuePendingWork)
	}
	if cfg.Permissions.OnRequest == nil || cfg.Interaction.OnAttributedUserInputRequest == nil || cfg.Events.OnEvent == nil {
		t.Fatal("resume lost its handlers")
	}
}

func TestWebHistory(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	eph := func(e copilot.SessionEvent) copilot.SessionEvent { e.Ephemeral = copilot.Bool(true); return e }
	msgID := "u1"
	h.fs.events = []copilot.SessionEvent{
		ev("e1", &rpc.UserMessageData{Content: "fix it", MessageID: &msgID}),
		ev("e2", &rpc.AssistantReasoningData{ReasoningID: "r1", Content: "thinking"}),
		eph(ev("e3", &rpc.AssistantMessageDeltaData{MessageID: "m1", DeltaContent: "Do"})),
		ev("e4", &rpc.AssistantMessageData{MessageID: "m1", Content: "Done."}),
		ev("e5", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "edit"}),
		eph(ev("e6", &rpc.ToolShellOutputData{ToolCallID: "t1", Text: "…"})),
		ev("e7", &rpc.ToolExecutionCompleteData{ToolCallID: "t1", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: "ok"}}),
		ev("e8", &rpc.AssistantMessageData{MessageID: "m2"}),
		ev("e9", &rpc.SessionErrorData{Message: "quota"}),
		ev("e10", &rpc.SessionIdleData{}),
	}
	recorded, err := h.conv.History(context.Background())
	mustOK(t, err)
	var got []string
	for _, it := range recorded.Items {
		s := string(it.Kind) + ":" + it.ID + ":" + it.Text
		if it.Tool != nil {
			s += string(it.Tool.Status) + "/" + it.Tool.Output
		}
		got = append(got, s)
	}
	want := "user:u1:fix it|reasoning:reasoning:r1:thinking|assistant:m1:Done.|tool:t1:completed/ok|notice:e9:Error: quota"
	if strings.Join(got, "|") != want {
		t.Fatalf("history =\n%s\nwant\n%s", strings.Join(got, "|"), want)
	}
	if len(h.sink.all()) != 0 {
		t.Fatal("History emitted events")
	}
}

func userMessage(id string, delivery rpc.UserMessageDelivery, text string) *rpc.UserMessageData {
	return &rpc.UserMessageData{Content: text, MessageID: &id, Delivery: &delivery}
}

// notices returns the texts of the notice items in evs.
func notices(evs []agentapi.Event) []string {
	var out []string
	for _, e := range evs {
		if e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemNotice {
			out = append(out, e.Item.ID+"|"+e.Item.Text)
		}
	}
	return out
}

func TestWebSendOmitsModeAndSteerInterjects(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	mustOK(t, h.conv.Send(ctx, agentapi.Prompt{Text: "start"}))
	before := len(h.sink.all())
	mustOK(t, h.conv.Steer(ctx, agentapi.Prompt{Text: "also this"}))
	if got := strings.Join(h.fs.modes, ","); got != ",immediate" || strings.Join(h.fs.sent, ",") != "start,also this" {
		t.Fatalf("modes = %s, sent = %v", got, h.fs.sent)
	}
	if evs := h.sink.all()[before:]; len(evs) != 1 || evs[0].Kind != agentapi.EventItem || evs[0].Item == nil || evs[0].Item.ID != "msg-2" || evs[0].Item.Kind != agentapi.ItemUser {
		t.Fatalf("accepted steer has no immediate user item: %+v", evs)
	}
	h.fs.sendErr = rejectedError{errors.New("JSON-RPC Error -32603: invalid")}
	if err := h.conv.Steer(ctx, agentapi.Prompt{Text: "p"}); err == nil || errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("rejected steer err = %v, want definite", err)
	}
	h.fs.sendErr = errors.New("CLI process exited: signal: killed")
	if err := h.conv.Steer(ctx, agentapi.Prompt{Text: "p"}); !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("steer after CLI exit err = %v, want uncertain", err)
	}
}

// The receipt shows the owner's text as it is, and none for the blank that
// stands for a message with only attachments.
func TestWebSteerReceiptKeepsTheText(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	mustOK(t, h.conv.Send(t.Context(), agentapi.Prompt{Text: "start"}))
	for text, want := range map[string]string{"  indented\n": "  indented\n", " ": ""} {
		mustOK(t, h.conv.Steer(t.Context(), agentapi.Prompt{Text: text}))
		if it := h.sink.last().Item; it == nil || it.Text != want {
			t.Fatalf("receipt of %q = %+v", text, it)
		}
	}
}

func TestWebSteerReceiptReconcilesByProviderMessageID(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "start"})
	before := len(h.sink.all())
	var accepted []string
	for i, text := range []string{"same text", "same text"} {
		prompt := agentapi.Prompt{Text: text, SteerAccepted: func(id string) { accepted = append(accepted, id) }}
		if i == 0 {
			prompt.Attachments = []agentapi.Blob{{Name: "note.txt", MIME: "text/plain", Data: []byte("raw bytes")}}
		}
		mustOK(t, h.conv.Steer(ctx, prompt))
	}
	if !slices.Equal(accepted, []string{"msg-2", "msg-3"}) {
		t.Fatalf("accepted item IDs = %v", accepted)
	}
	evs := h.sink.all()[before:]
	if len(evs) != 2 {
		t.Fatalf("want two immediate accepted items before echo, got %+v", evs)
	}
	for i, id := range []string{"msg-2", "msg-3"} {
		it := evs[i].Item
		if evs[i].Kind != agentapi.EventItem || it == nil || it.ID != id || it.Text != "same text" || it.Delivery != agentapi.DeliverySteer {
			t.Fatalf("accepted item %d = %+v", i, evs[i])
		}
		data, err := json.Marshal(it)
		if err != nil || !bytes.Contains(data, []byte(`"steer_status":"accepted"`)) {
			t.Fatalf("accepted item must say delivery is unconfirmed: %s, %v", data, err)
		}
	}
	if a := evs[0].Item.Attachments; len(a) != 1 || a[0].Name != "note.txt" || a[0].MIME != "text/plain" || a[0].Size != 9 || a[0].SHA256 == "" {
		t.Fatalf("receipt lost upload metadata: %+v", a)
	}
	h.fs.onEvent(ev("u2", userMessage("msg-2", rpc.UserMessageDeliverySteering, "same text")))
	got := h.sink.last().Item
	data, _ := json.Marshal(got)
	if got == nil || got.ID != "msg-2" || got.Delivery != agentapi.DeliverySteer || bytes.Contains(data, []byte("steer_status")) {
		t.Fatalf("provider echo must replace receipt without pending status: %s", data)
	}
	beforeClose := len(h.sink.all())
	mustOK(t, h.conv.Close(ctx))
	h.fs.onEvent(ev("u3", userMessage("msg-3", rpc.UserMessageDeliverySteering, "same text")))
	if got := len(h.sink.all()); got != beforeClose {
		t.Fatalf("closed conversation claimed a late provider echo: %d events, want %d", got, beforeClose)
	}
}

func TestWebSteerWithoutMessageIDHasUncertainOutcome(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	_ = h.conv.Send(context.Background(), agentapi.Prompt{Text: "start"})
	empty := ""
	h.fs.returnID = &empty
	before := len(h.sink.all())
	if err := h.conv.Steer(context.Background(), agentapi.Prompt{Text: "no id"}); !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("missing message ID outcome = %v, want uncertain", err)
	}
	if evs := h.sink.all()[before:]; len(evs) != 0 {
		t.Fatalf("missing message ID fabricated a receipt: %+v", evs)
	}
}

func TestWebSteerDeliveredIsMarked(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "start"}) // msg-1
	h.fs.onEvent(ev("u1", userMessage("msg-1", rpc.UserMessageDeliveryIdle, "start")))
	if it := h.sink.last().Item; it == nil || it.ID != "msg-1" || it.Delivery != "" {
		t.Fatalf("prompt item = %+v", it)
	}
	if err := h.conv.Steer(ctx, agentapi.Prompt{Text: "use tabs"}); err != nil { // msg-2
		t.Fatal(err)
	}
	h.fs.onEvent(ev("u2", userMessage("msg-2", rpc.UserMessageDeliverySteering, "use tabs")))
	if it := h.sink.last().Item; it == nil || it.ID != "msg-2" || it.Kind != agentapi.ItemUser || it.Delivery != agentapi.DeliverySteer {
		t.Fatalf("steer item = %+v", it)
	}
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
	if got := notices(h.sink.all()); len(got) != 0 {
		t.Fatalf("a delivered steer was reported as not delivered: %q", got)
	}
}

func TestWebSteerTheTurnDidNotUseIsReportedOnce(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "start"})
	_ = h.conv.Steer(ctx, agentapi.Prompt{Text: "too late"})      // msg-2
	_ = h.conv.Steer(ctx, agentapi.Prompt{Text: "line one\ntwo"}) // msg-3
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
	evs := h.sink.all()
	want := []string{
		"steer-undelivered:msg-2|Steer not delivered: the turn was stopped\n\n> too late",
		"steer-undelivered:msg-3|Steer not delivered: the turn was stopped\n\n> line one\n> two",
	}
	if got := notices(evs); strings.Join(got, "#") != strings.Join(want, "#") {
		t.Fatalf("notices = %q\nwant %q", got, want)
	}
	for _, id := range []string{"msg-2", "msg-3"} {
		var status string
		for _, event := range evs {
			if event.Kind == agentapi.EventItem && event.Item != nil && event.Item.ID == id {
				status = event.Item.SteerStatus
			}
		}
		if status != agentapi.SteerNotDelivered {
			t.Fatalf("steer %s ended with status %q, want not delivered", id, status)
		}
	}
	if last := evs[len(evs)-1]; last.Kind != agentapi.EventTurn || last.Turn.State != agentapi.TurnCancelled {
		t.Fatalf("the notices must come before the turn ends: last event %+v", last)
	}
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "again"})
	h.fs.onEvent(ev("i2", &rpc.SessionIdleData{}))
	if got := notices(h.sink.all()); len(got) != 2 {
		t.Fatalf("notices after the next turn = %q", got)
	}
}

// A steer moves a running shell to the background: the call completes, and
// the shell's later output arrives under the same ID.
func TestWebBackgroundedShellOutputKeepsTheCallCompleted(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("e1", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "bash"}))
	h.fs.onEvent(ev("e2", &rpc.ToolExecutionCompleteData{ToolCallID: "t1", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: "moved to background"}}))
	h.fs.onEvent(ev("e3", &rpc.ToolShellOutputData{ToolCallID: "t1", Sequence: 7, Text: "first-done\n"}))
	evs := notActivity(h.sink.all())
	if last := evs[len(evs)-1].Item; len(evs) != 2 || last.Tool.Name != "bash" || last.Tool.Status != agentapi.ToolCompleted {
		t.Fatalf("events = %d, last tool %+v", len(evs), last.Tool)
	}
}

// A steer that reaches the CLI after its idle starts a new turn there, which
// reports the steer's user message with delivery "idle".
func TestWebSteerDeliveredAfterIdleStartsATurn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "start"})                     // msg-1
	if err := h.conv.Steer(ctx, agentapi.Prompt{Text: "late"}); err != nil { // msg-2
		t.Fatal(err)
	}
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
	if got := notices(h.sink.all()); len(got) != 0 {
		t.Fatalf("a completed turn reported its steer as not delivered: %q", got)
	}
	before := len(h.sink.all())
	h.fs.onEvent(ev("u2", userMessage("msg-2", rpc.UserMessageDeliveryIdle, "late")))
	var turns []agentapi.TurnState
	for _, e := range h.sink.all()[before:] {
		if e.Kind == agentapi.EventTurn {
			turns = append(turns, e.Turn.State)
		}
	}
	if len(turns) != 1 || turns[0] != agentapi.TurnWorking {
		t.Fatalf("turns after the idle-delivered steer = %v, want [working]", turns)
	}
	if it := h.sink.last().Item; it == nil || it.ID != "msg-2" || it.Kind != agentapi.ItemUser {
		t.Fatalf("steer item = %+v", it)
	}
	h.fs.onEvent(ev("i2", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
	if got := notices(h.sink.all()); len(got) != 0 {
		t.Fatalf("a used steer was reported as not delivered: %q", got)
	}
}

func TestWebToolStartReusingAnEndedIDStreamsItsOutput(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("e1", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "bash"}))
	h.fs.onEvent(ev("e2", &rpc.ToolExecutionCompleteData{ToolCallID: "t1", Success: true}))
	h.fs.onEvent(ev("e3", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "bash"}))
	h.fs.onEvent(ev("e4", &rpc.ToolShellOutputData{ToolCallID: "t1", Sequence: 0, Text: "second\n"}))
	last := h.sink.last().Item
	if last == nil || last.Tool == nil || last.Tool.Status != agentapi.ToolRunning || last.Tool.Output != "second\n" || len(last.Tool.Tail) != 1 {
		t.Fatalf("last item = %+v", last)
	}
}

// The CLI can use a steer before the Send that carried it returns its ID.
func TestWebSteerUsedBeforeSendReturns(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "start"})
	h.fs.beforeReturn = func(id string) {
		h.fs.onEvent(ev("u2", userMessage(id, rpc.UserMessageDeliverySteering, "quick")))
	}
	before := len(h.sink.all())
	mustOK(t, h.conv.Steer(ctx, agentapi.Prompt{Text: "quick"}))
	var sameID []agentapi.Item
	for _, event := range h.sink.all()[before:] {
		if event.Kind == agentapi.EventItem && event.Item != nil && event.Item.ID == "msg-2" {
			sameID = append(sameID, *event.Item)
		}
	}
	if len(sameID) != 1 || sameID[0].SteerStatus != "" {
		t.Fatalf("provider echo before Send return must not gain a receipt: %+v", sameID)
	}
	h.fs.beforeReturn = nil
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
	if got := notices(h.sink.all()); len(got) != 0 {
		t.Fatalf("a used steer was reported as not delivered: %q", got)
	}
}

func TestWebSteerIdleBeforeSendReturns(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name   string
		failed bool
		idle   *rpc.SessionIdleData
		reason string
	}{
		{name: "aborted", idle: &rpc.SessionIdleData{Aborted: copilot.Bool(true)}, reason: "the turn was stopped"},
		{name: "failed", failed: true, idle: &rpc.SessionIdleData{}, reason: "the turn failed"},
		{name: "completed", idle: &rpc.SessionIdleData{}},
	} {
		for _, used := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/used=%t", tc.name, used), func(t *testing.T) {
				h := openWeb(t)
				ctx := context.Background()
				mustOK(t, h.conv.Send(ctx, agentapi.Prompt{Text: "start"}))
				if tc.name == "aborted" {
					h.fs.onEvent(ev("permission", shellRequest("p1")))
				}
				h.fs.beforeReturn = func(id string) {
					if used {
						h.fs.onEvent(ev("u2", userMessage(id, rpc.UserMessageDeliverySteering, "line one\ntwo")))
					}
					if tc.failed {
						h.fs.onEvent(ev("error", &rpc.SessionErrorData{Message: "failed"}))
					}
					h.fs.onEvent(ev("idle", tc.idle))
				}
				mustOK(t, h.conv.Steer(ctx, agentapi.Prompt{Text: "line one\ntwo"}))
				h.fs.beforeReturn = nil
				if tc.name == "aborted" && h.sink.interaction("p1").State != agentapi.InteractionExpired {
					t.Fatal("aborted idle did not expire the pending permission")
				}
				var want []string
				if tc.failed {
					want = append(want, "error|Error: failed")
				}
				if tc.reason != "" && !used {
					want = append(want, "steer-undelivered:msg-2|Steer not delivered: "+tc.reason+"\n\n> line one\n> two")
				}
				if got := notices(h.sink.all()); strings.Join(got, "#") != strings.Join(want, "#") {
					t.Fatalf("notices after Send returned = %q, want %q", got, want)
				}
				mustOK(t, h.conv.Send(ctx, agentapi.Prompt{Text: "again"}))
				h.fs.onEvent(ev("later-idle", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
				if got := notices(h.sink.all()); strings.Join(got, "#") != strings.Join(want, "#") {
					t.Fatalf("notices after a later abort = %q, want %q", got, want)
				}
			})
		}
	}
}

func TestWebSteerConcurrentSendsBeforeAbortedIdle(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	mustOK(t, h.conv.Send(ctx, agentapi.Prompt{Text: "start"}))
	started := make(chan string, 2)
	release := map[string]chan struct{}{
		"msg-2": make(chan struct{}, 1),
		"msg-3": make(chan struct{}, 1),
	}
	defer close(release["msg-2"])
	defer close(release["msg-3"])
	h.fs.beforeReturn = func(id string) {
		started <- id
		<-release[id]
	}
	done := make(chan error, 2)
	go func() { done <- h.conv.Steer(ctx, agentapi.Prompt{Text: "used"}) }()
	if id := <-started; id != "msg-2" {
		t.Fatalf("first steer ID = %q", id)
	}
	go func() { done <- h.conv.Steer(ctx, agentapi.Prompt{Text: "unused"}) }()
	if id := <-started; id != "msg-3" {
		t.Fatalf("second steer ID = %q", id)
	}
	h.fs.onEvent(ev("used", userMessage("msg-2", rpc.UserMessageDeliverySteering, "used")))
	h.fs.onEvent(ev("idle", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
	// Return the unused call first; the used call must retain its delivery
	// evidence until it receives its own response.
	release["msg-3"] <- struct{}{}
	mustOK(t, <-done)
	h.fs.onEvent(ev("later-idle", &rpc.SessionIdleData{}))
	release["msg-2"] <- struct{}{}
	mustOK(t, <-done)
	h.fs.onEvent(ev("later-abort", &rpc.SessionIdleData{Aborted: copilot.Bool(true)}))
	want := "steer-undelivered:msg-3|Steer not delivered: the turn was stopped\n\n> unused"
	if got := notices(h.sink.all()); len(got) != 1 || got[0] != want {
		t.Fatalf("notices = %q, want [%q]", got, want)
	}
}

func TestWebHistoryMarksSteers(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.events = []copilot.SessionEvent{
		ev("e1", userMessage("u1", rpc.UserMessageDeliveryIdle, "start")),
		ev("e2", userMessage("u2", rpc.UserMessageDeliverySteering, "steer")),
		ev("e3", userMessage("u3", rpc.UserMessageDeliveryQueued, "queued")),
	}
	recorded, err := h.conv.History(context.Background())
	mustOK(t, err)
	var got []string
	for _, it := range recorded.Items {
		got = append(got, it.ID+":"+it.Delivery)
	}
	if strings.Join(got, ",") != "u1:,u2:steer,u3:" {
		t.Fatalf("history deliveries = %v", got)
	}
}

func TestWebModelsKeepOnlySelectableEntries(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{models: []rpc.Model{
		{ID: "auto", Name: "Auto"},
		{ID: "claude-haiku-4.5", Name: "Claude Haiku 4.5", Policy: &rpc.ModelPolicy{State: rpc.ModelPolicyStateEnabled}},
		{ID: "gpt-locked", Name: "Locked", Policy: &rpc.ModelPolicy{State: rpc.ModelPolicyStateDisabled}},
		{ID: "gpt-unset", Name: "Unconfigured", Policy: &rpc.ModelPolicy{State: rpc.ModelPolicyStateUnconfigured}},
	}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	models, err := p.Models(context.Background())
	mustOK(t, err)
	want := []agentapi.Model{{ID: "auto", Name: "Fusion"}, {ID: "claude-haiku-4.5", Name: "Claude Haiku 4.5"}}
	if fmt.Sprint(models) != fmt.Sprint(want) {
		t.Fatalf("models = %+v, want %+v", models, want)
	}
	fc.mu.Lock()
	fc.models, fc.modelsErr = nil, errors.New("not signed in")
	fc.mu.Unlock()
	if _, err := p.Models(context.Background()); err == nil || !strings.Contains(err.Error(), "not signed in") {
		t.Fatalf("models error = %v", err)
	}
}

func TestWebModelOnCreateOnlyAndSetModel(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	ctx := context.Background()
	conv, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "s-1", Workdir: "/w", Model: "gpt-5-mini", Events: &recSink{}})
	mustOK(t, err)
	if fc.create[0].Model != "gpt-5-mini" {
		t.Fatalf("create model = %q", fc.create[0].Model)
	}
	if _, err := p.Open(ctx, agentapi.OpenRequest{ConversationID: "c-1", Model: "ignored", Events: &recSink{}}); err != nil || fc.resume[0].Model != "" {
		t.Fatalf("resume model = %q, %v", fc.resume[0].Model, err)
	}
	mustOK(t, conv.SetModel(ctx, "claude-haiku-4.5", "", "default"))
	fs := fc.sessions[0]
	if strings.Join(fs.models, ",") != "claude-haiku-4.5" {
		t.Fatalf("switched models = %q", fs.models)
	}
	fs.modelErr = errors.New("JSON-RPC Error: bad")
	if err := conv.SetModel(ctx, "x", "", "default"); err == nil || !strings.Contains(err.Error(), "bad") {
		t.Fatalf("refused switch err = %v", err)
	}
	mustOK(t, conv.Close(ctx))
	if err := conv.SetModel(ctx, "x", "", "default"); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("SetModel after Close err = %v", err)
	}
}

func agentEv(id, agentID string, data rpc.SessionEventData) copilot.SessionEvent {
	e := ev(id, data)
	e.AgentID = &agentID
	return e
}

func TestWebTitleAndTurnModel(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	h.fs.onEvent(ev("t1", &rpc.SessionTitleChangedData{Title: "Fix the build"}))
	if e := h.sink.last(); e.Kind != agentapi.EventTitle || e.Title != "Fix the build" {
		t.Fatalf("title event = %+v", e)
	}
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "hi"})
	h.fs.onEvent(ev("u1", &rpc.AssistantUsageData{Model: "gpt-5-mini"}))
	h.fs.onEvent(agentEv("u2", "agent-1", &rpc.AssistantUsageData{Model: "sub-model"}))
	h.fs.onEvent(ev("u3", &rpc.AssistantUsageData{Model: "claude-haiku-4.5"}))
	h.fs.onEvent(agentEv("u4", "agent-1", &rpc.AssistantUsageData{Model: "sub-model"}))
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
	if e := h.sink.last(); e.Kind != agentapi.EventTurn || e.Turn.State != agentapi.TurnCompleted || e.Turn.Model != "claude-haiku-4.5" {
		t.Fatalf("turn = %+v", e.Turn)
	}
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "again"})
	h.fs.onEvent(ev("i2", &rpc.SessionIdleData{}))
	if e := h.sink.last(); e.Turn.Model != "" {
		t.Fatalf("second turn reused the first turn's model: %+v", e.Turn)
	}
}

func TestWebSubagentEventsNeverEnterTheMainTranscript(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	_ = h.conv.Send(ctx, agentapi.Prompt{Text: "delegate"})
	subPrompt := "sub-prompt"
	h.fs.onEvent(ev("e1", &rpc.ToolExecutionStartData{ToolCallID: "call_1", ToolName: "task"}))
	h.fs.onEvent(agentEv("e2", "agent-1", &rpc.SubagentStartedData{ToolCallID: "call_1", AgentName: "general-purpose", AgentDisplayName: "General purpose", AgentDescription: "Does things"}))
	h.fs.onEvent(agentEv("e3", "agent-1", &rpc.UserMessageData{Content: "delegated prompt", MessageID: &subPrompt}))
	h.fs.onEvent(agentEv("e4", "agent-1", &rpc.AssistantMessageDeltaData{MessageID: "m1", DeltaContent: "part"}))
	h.fs.onEvent(agentEv("e5", "agent-1", &rpc.AssistantMessageData{MessageID: "m1", Content: "sub answer"}))
	h.fs.onEvent(agentEv("e6", "agent-1", &rpc.SessionErrorData{Message: "sub hiccup"}))
	h.fs.onEvent(agentEv("e7", "agent-1", &rpc.SessionIdleData{}))
	h.fs.onEvent(agentEv("e8", "agent-1", shellRequest("p1")))
	h.fs.onEvent(agentEv("e9", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1", AgentName: "general-purpose"}))
	// Copilot repeats the completion, cancelled, when the client disconnects.
	h.fs.onEvent(agentEv("e10", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1", Cancelled: copilot.Bool(true)}))
	// A failure without an envelope agent is matched by its tool call.
	h.fs.onEvent(agentEv("e11", "agent-2", &rpc.SubagentStartedData{ToolCallID: "call_2", AgentName: "explore"}))
	h.fs.onEvent(ev("e12", &rpc.SubagentFailedData{ToolCallID: "call_2", Error: "boom\x1b[31m"}))
	h.fs.onEvent(ev("e13", &rpc.SubagentFailedData{ToolCallID: "unknown", Error: "who"}))

	var subs []agentapi.Subagent
	for _, e := range h.sink.all() {
		switch e.Kind {
		case agentapi.EventItem:
			if e.Item.ID != "call_1" && e.Item.AgentID != "agent-1" {
				t.Fatalf("subagent item without its agent: %+v", e.Item)
			}
			if e.Item.ID == "call_1" && e.Item.AgentID != "" {
				t.Fatalf("main tool item tagged: %+v", e.Item)
			}
		case agentapi.EventDelta:
			if e.Delta.AgentID != "agent-1" {
				t.Fatalf("subagent delta without its agent: %+v", e.Delta)
			}
		case agentapi.EventTurn:
			if e.Turn.State != agentapi.TurnWorking {
				t.Fatalf("a subagent event ended the main turn: %+v", e.Turn)
			}
		case agentapi.EventInteraction:
			if e.Interaction.AgentID != "agent-1" {
				t.Fatalf("subagent permission without its agent: %+v", e.Interaction)
			}
		case agentapi.EventSubagent:
			subs = append(subs, *e.Subagent)
		}
	}
	if len(subs) != 4 {
		t.Fatalf("subagent events = %+v", subs)
	}
	if s := subs[0]; s.ID != "agent-1" || s.Status != agentapi.SubagentRunning || s.ParentToolCallID != "call_1" || s.Name != "General purpose" || s.Description != "Does things" || s.StartedAt.IsZero() {
		t.Fatalf("started = %+v", s)
	}
	if s := subs[1]; s.ID != "agent-1" || s.Status != agentapi.SubagentCompleted || s.EndedAt.IsZero() {
		t.Fatalf("completed = %+v", s)
	}
	if s := subs[3]; s.ID != "agent-2" || s.Status != agentapi.SubagentFailed || s.Error != "boom" {
		t.Fatalf("failed = %+v", s)
	}
	h.fs.onEvent(ev("i1", &rpc.SessionIdleData{}))
	if e := h.sink.last(); e.Kind != agentapi.EventTurn || e.Turn.State != agentapi.TurnCompleted {
		t.Fatalf("main turn after a subagent error = %+v", e.Turn)
	}
}

func TestWebHistorySeparatesSubagents(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	msgID, subID := "u1", "u2"
	h.fs.events = []copilot.SessionEvent{
		ev("e1", &rpc.UserMessageData{Content: "fix it", MessageID: &msgID}),
		ev("e2", &rpc.ToolExecutionStartData{ToolCallID: "call_1", ToolName: "task"}),
		agentEv("e3", "agent-1", &rpc.SubagentStartedData{ToolCallID: "call_1", AgentName: "general-purpose"}),
		agentEv("e4", "agent-1", &rpc.UserMessageData{Content: "delegated", MessageID: &subID}),
		agentEv("e5", "agent-1", &rpc.AssistantMessageData{MessageID: "m1", Content: "sub answer"}),
		agentEv("e6", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1"}),
		agentEv("e7", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1", Cancelled: copilot.Bool(true)}),
		ev("e8", &rpc.ToolExecutionCompleteData{ToolCallID: "call_1", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: "sub answer"}}),
		ev("e9", &rpc.AssistantMessageData{MessageID: "m2", Content: "Done."}),
	}
	recorded, err := h.conv.History(context.Background())
	mustOK(t, err)
	var main, sub []string
	for _, it := range recorded.Items {
		if it.AgentID == "" {
			main = append(main, it.ID)
		} else {
			sub = append(sub, it.AgentID+"/"+it.ID)
		}
	}
	if strings.Join(main, ",") != "u1,call_1,m2" || strings.Join(sub, ",") != "agent-1/u2,agent-1/m1" {
		t.Fatalf("history main %q sub %q", main, sub)
	}
	if len(recorded.Subagents) != 1 || recorded.Subagents[0].Status != agentapi.SubagentCompleted || recorded.Subagents[0].ParentToolCallID != "call_1" {
		t.Fatalf("history subagents = %+v", recorded.Subagents)
	}
}

func digest(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func b64(data []byte) string { return base64.StdEncoding.EncodeToString(data) }

func TestWebToolImagesFromALiveResult(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	shot, view, sub := []byte("\x89PNG shot"), []byte("\x89PNG view"), []byte("GIF89a sub")
	h.fs.onEvent(ev("e1", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "screenshot"}))
	h.fs.onEvent(ev("e2", &rpc.ToolExecutionCompleteData{ToolCallID: "t1", Success: true, Result: &rpc.ToolExecutionCompleteResult{
		Content: "captured",
		Contents: []rpc.ToolExecutionCompleteContent{
			&rpc.ToolExecutionCompleteContentText{Text: "captured"},
			&rpc.ToolExecutionCompleteContentImage{Data: b64(shot), MIMEType: "image/png"},
			&rpc.ToolExecutionCompleteContentAudio{Data: b64([]byte("RIFF")), MIMEType: "audio/wav"},
			&rpc.ToolExecutionCompleteContentImage{Data: "not base64!", MIMEType: "image/png"},
		},
		BinaryResultsForLlm: []rpc.PersistedBinaryResult{
			&rpc.PersistedBinaryImage{Data: b64(view), MIMEType: "image/png"},
			&rpc.PersistedBinaryImage{Data: b64([]byte("%PDF-")), MIMEType: "application/pdf", Discriminator: rpc.PersistedBinaryImageTypeResource},
			&rpc.OmittedBinaryResult{ByteLength: 9 << 20, MIMEType: "image/png", OmittedReason: "size-limit"},
		},
	}}))
	// A subagent's tool call carries its images the same way.
	h.fs.onEvent(agentEv("e3", "agent-1", &rpc.ToolExecutionCompleteData{ToolCallID: "t2", Success: true, Result: &rpc.ToolExecutionCompleteResult{
		BinaryResultsForLlm: []rpc.PersistedBinaryResult{&rpc.PersistedBinaryImage{Data: b64(sub), MIMEType: "image/gif"}},
	}}))
	// A failed call has no result and no images.
	h.fs.onEvent(ev("e4", &rpc.ToolExecutionCompleteData{ToolCallID: "t3", Error: &rpc.ToolExecutionCompleteError{Message: "no display"}}))
	evs := notActivity(h.sink.all())
	if len(evs) != 4 {
		t.Fatalf("events = %d", len(evs))
	}
	if evs[0].Item.Images != nil {
		t.Fatalf("a started call has images: %+v", evs[0].Item.Images)
	}
	got := evs[1].Item.Images
	if len(got) != 2 || !bytes.Equal(got[0].Data, shot) || got[0].MIME != "image/png" || got[0].SHA256 != "" ||
		!bytes.Equal(got[1].Data, view) || got[1].SHA256 != "" || got[0].ID != "" || got[0].Size != 0 {
		t.Fatalf("live images = %+v", got)
	}
	if it := evs[2].Item; it.AgentID != "agent-1" || len(it.Images) != 1 || !bytes.Equal(it.Images[0].Data, sub) || it.Images[0].MIME != "image/gif" {
		t.Fatalf("subagent tool item = %+v", it)
	}
	if it := evs[3].Item; it.Tool.Status != agentapi.ToolFailed || it.Images != nil {
		t.Fatalf("failed tool item = %+v", it)
	}
}

// TestWebToolImagesFromHistory decodes the recorded shape a real CLI 1.0.88
// wrote for a view of a png (2026-09-24): the bytes sit in a
// session.binary_asset event, and the completion names them by asset ID.
func TestWebToolImagesFromHistory(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	img, gone := []byte("\x89PNG recorded"), []byte("\x89PNG forgotten")
	asset := "sha256:" + digest(img)
	lines := []string{
		`{"id":"e1","timestamp":"2026-09-24T17:14:30.127Z","type":"tool.execution_start","data":{"toolCallId":"t1","toolName":"view","arguments":{"path":"/w/image.png"}}}`,
		`{"id":"e2","timestamp":"2026-09-24T17:14:30.133Z","type":"session.binary_asset","data":{"assetId":"` + asset + `","byteLength":15,"data":"` + b64(img) + `","description":"Image file at path /w/image.png","mimeType":"image/png","type":"image"}}`,
		`{"id":"e3","timestamp":"2026-09-24T17:14:30.133Z","type":"tool.execution_complete","data":{"toolCallId":"t1","success":true,"result":{"content":"Viewed image file successfully.","binaryResultsForLlm":[{"type":"image","assetId":"` + asset + `","byteLength":15,"mimeType":"image/png"}]}}}`,
		`{"id":"e4","agentId":"agent-1","timestamp":"2026-09-24T17:14:54.937Z","type":"session.binary_asset","data":{"assetId":"` + asset + `","byteLength":15,"data":"` + b64(img) + `","mimeType":"image/png","type":"image"}}`,
		`{"id":"e5","agentId":"agent-1","timestamp":"2026-09-24T17:14:54.940Z","type":"tool.execution_complete","data":{"toolCallId":"t2","success":true,"result":{"content":"Viewed image file successfully.","binaryResultsForLlm":[{"type":"image","assetId":"` + asset + `","byteLength":15,"mimeType":"image/png"}]}}}`,
		`{"id":"e6","timestamp":"2026-09-24T17:15:00.000Z","type":"tool.execution_complete","data":{"toolCallId":"t3","success":true,"result":{"content":"ok","binaryResultsForLlm":[{"type":"image","assetId":"sha256:` + strings.ToUpper(digest(gone)) + `","byteLength":16,"mimeType":"image/png"}]}}}`,
	}
	for _, line := range lines {
		var e copilot.SessionEvent
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			t.Fatalf("decode %s: %v", line, err)
		}
		h.fs.events = append(h.fs.events, e)
	}
	recorded, err := h.conv.History(context.Background())
	mustOK(t, err)
	if len(recorded.Items) != 3 {
		t.Fatalf("history items = %+v", recorded.Items)
	}
	for i, agentID := range []string{"", "agent-1"} {
		it := recorded.Items[i]
		if it.AgentID != agentID || len(it.Images) != 1 || !bytes.Equal(it.Images[0].Data, img) || it.Images[0].SHA256 != "" || it.Images[0].MIME != "image/png" {
			t.Fatalf("recorded item %d = %+v", i, it)
		}
	}
	// Without its asset event only the digest is known.
	if got := recorded.Items[2].Images; len(got) != 1 || got[0].Data != nil || got[0].SHA256 != digest(gone) {
		t.Fatalf("image without its asset = %+v", got)
	}
}

func TestWebCheck(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir)
	// No runtime starts here, so the sign-in is not checked.
	p := newWebProvider(func() (sdkClient, error) { return nil, errors.New("no runtime in this test") }, time.Hour)
	ctx := context.Background()
	err := p.Check(ctx)
	if err == nil || !strings.Contains(err.Error(), "not installed") {
		t.Fatalf("missing CLI err = %v", err)
	}
	if want := "run curl -fsSL https://gh.io/copilot-install | bash, then start uam web again from that shell"; !strings.Contains(err.Error(), want) {
		t.Fatalf("missing CLI err = %v, want the next step", err)
	}
	script := func(body string) {
		t.Helper()
		mustOK(t, os.WriteFile(filepath.Join(dir, "copilot"), []byte(body), 0o755))
	}
	script("#!/bin/sh\necho 'GitHub Copilot CLI 1.0.88.'\n")
	if err := p.Check(ctx); err != nil {
		t.Fatalf("Check: %v", err)
	}
	// A runtime that answers it is signed out fails the check as signed out.
	out, fc := accountProvider(t, nil)
	fc.status = copilot.GetAuthStatusResponse{StatusMessage: copilot.String("Not authenticated")}
	if err := out.Check(ctx); !errors.Is(err, agentapi.ErrSignedOut) {
		t.Fatalf("signed-out Check = %v", err)
	}
	script("#!/bin/sh\necho 'something else'\n")
	if err := p.Check(ctx); err == nil {
		t.Fatal("Check accepted output without a version")
	}
	script("#!/bin/sh\necho 'bad flag' >&2; exit 2\n")
	if err := p.Check(ctx); err == nil || !strings.Contains(err.Error(), "bad flag") {
		t.Fatalf("failing CLI err = %v", err)
	}
	script("#!/usr/bin/env node\n")
	if err := p.Check(ctx); err == nil || !strings.Contains(err.Error(), "node is not on PATH") || !strings.Contains(err.Error(), "install Node.js 22 or newer, then start uam web again") {
		t.Fatalf("node shim without node err = %v", err)
	}
}

// The start check names what this shell's PATH lacks or has too old, and the
// steps that fix it. Installing the CLI and a standalone CLI need no Node.js.
func TestCheckSetupSaysWhatIsMissingAndHowToGetIt(t *testing.T) {
	const (
		loader  = "#!/usr/bin/env node\n"
		getNode = "Install Node.js 22 or newer: https://nodejs.org/en/download"
		getCLI  = "curl -fsSL https://gh.io/copilot-install | bash"
		update  = "npm install -g @github/copilot"
	)
	// A node that reports version, and runs the npm loader as release cli.
	node := func(version, cli string) string {
		return "#!/bin/sh\nif [ \"$1\" = --version ]; then echo " + version + "; else echo 'GitHub Copilot CLI " + cli + ".'; fi\n"
	}
	for _, tc := range []struct {
		name, copilot, node, problem string
		fix                          []string
	}{
		{"nothing installed", "", "", "GitHub Copilot CLI (copilot) is not installed or not on PATH", []string{getCLI}},
		{"no copilot, node too old", "", node("v18.20.4", ""), "GitHub Copilot CLI (copilot) is not installed or not on PATH", []string{getCLI}},
		{"no copilot", "", node("v22.12.0", ""), "GitHub Copilot CLI (copilot) is not installed or not on PATH", []string{getCLI}},
		{"npm copilot without node", loader, "", "the GitHub Copilot CLI needs Node.js 22 or newer, and node is not on PATH", []string{getNode}},
		{"npm copilot, node too old", loader, node("v18.20.4", minCLIVersion), "the GitHub Copilot CLI needs Node.js 22 or newer, and node is v18.20.4", []string{getNode}},
		{"npm copilot too old", loader, node("v24.1.0", "1.0.88"), "the installed Copilot CLI 1.0.88 is too old for this uam, which needs " + minCLIVersion + " or newer", []string{update}},
		{"npm copilot", loader, node("v24.1.0", minCLIVersion), "", nil},
		{"a node that reports no version", loader, node("''", minCLIVersion), "", nil},
		{"standalone copilot too old", fmt.Sprintf(binaryScript, "1.0.88"), "", "the installed Copilot CLI 1.0.88 is too old for this uam, which needs " + minCLIVersion + " or newer", []string{"copilot update"}},
		{"standalone copilot", fmt.Sprintf(binaryScript, minCLIVersion), "", "", nil},
		{"broken copilot", "#!/bin/sh\necho 'libssl.so.3 is missing' >&2; exit 1\n", "", "copilot --version: libssl.so.3 is missing", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("PATH", dir)
			for name, body := range map[string]string{"copilot": tc.copilot, "node": tc.node} {
				if body != "" {
					mustOK(t, os.WriteFile(filepath.Join(dir, name), []byte(body), 0o755))
				}
			}
			problem, fix := CheckSetup(context.Background())
			if problem != tc.problem || !slices.Equal(fix, tc.fix) {
				t.Fatalf("CheckSetup = %q, %q; want %q, %q", problem, fix, tc.problem, tc.fix)
			}
		})
	}
}

// A timed-out check stops the CLI the npm loader started as its child, and
// asks the binary itself, not a self-update the loader downloaded.
func TestWebCheckStopsTheLoadersChild(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	pidFile, argsFile := filepath.Join(dir, "child.pid"), filepath.Join(dir, "args")
	script := "#!/bin/sh\necho \"$@\" >" + argsFile + "\nsleep 60 >/dev/null 2>&1 &\necho $! >" + pidFile + "\nwait\n"
	mustOK(t, os.WriteFile(filepath.Join(dir, "copilot"), []byte(script), 0o755))
	p := newWebProvider(func() (sdkClient, error) { return nil, errors.New("no runtime in this test") }, time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { // the time of the check is up once the loader and its child run
		for ; ctx.Err() == nil; time.Sleep(5 * time.Millisecond) {
			if raw, _ := os.ReadFile(pidFile); strings.HasSuffix(string(raw), "\n") {
				cancel()
			}
		}
	}()
	if err := p.Check(ctx); err == nil {
		t.Fatal("a hung check passed")
	}
	waitProcessGone(t, pidFile)
	if args, _ := os.ReadFile(argsFile); strings.TrimSpace(string(args)) != "--no-auto-update --version" {
		t.Fatalf("check ran copilot %q", args)
	}
}

// TestWebRealCopilotCreateWithoutPrompt starts the installed CLI and opens a
// conversation without sending anything, so no model call is made.
func TestWebRealCopilotCreateWithoutPrompt(t *testing.T) {
	if os.Getenv("UAM_WEB_REAL_COPILOT") != "1" {
		t.Skip("set UAM_WEB_REAL_COPILOT=1 to start the installed copilot CLI")
	}
	// A private COPILOT_HOME keeps the test's session out of ~/.copilot.
	t.Setenv("COPILOT_HOME", t.TempDir())
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	p := NewWebProvider()
	if err := p.Check(ctx); err != nil {
		t.Fatalf("Check: %v", err)
	}
	id := testUUID(t)
	sink := &recSink{}
	conv, err := p.Open(ctx, agentapi.OpenRequest{SessionID: id, Workdir: t.TempDir(), Title: "uam web test", Events: sink})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if conv.ID() != id {
		t.Fatalf("conversation id %q, want %q", conv.ID(), id)
	}
	if _, err := p.Open(ctx, agentapi.OpenRequest{ConversationID: testUUID(t), Workdir: t.TempDir(), Events: &recSink{}}); !errors.Is(err, agentapi.ErrConversationNotFound) {
		t.Fatalf("reopen of unknown id err = %v", err)
	}
	procs := cliProcesses(t)
	if len(procs) != 2 { // npm node shim and the native CLI it runs
		t.Logf("CLI processes before shutdown: %v", procs)
	}
	if err := conv.Close(ctx); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if err := p.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
	for _, pid := range procs {
		waitFor(t, fmt.Sprintf("CLI process %d to exit", pid), func() bool { return syscall.Kill(pid, 0) != nil })
	}
	for _, e := range sink.all() {
		if e.Kind == agentapi.EventExit {
			t.Fatalf("unexpected exit event: %+v", e)
		}
	}
}

func testUUID(t *testing.T) string {
	t.Helper()
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		t.Fatal(err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

// cliProcesses lists the headless CLI processes this test process started,
// including the native binary the npm shim runs as its child.
func cliProcesses(t *testing.T) []int {
	t.Helper()
	out, err := exec.Command("ps", "-eo", "pid=,ppid=,args=").Output()
	if err != nil {
		t.Fatalf("ps: %v", err)
	}
	parents := map[int]bool{os.Getpid(): true}
	var pids []int
	for range 2 {
		for _, line := range strings.Split(string(out), "\n") {
			f := strings.Fields(line)
			if len(f) < 3 || !strings.Contains(line, "--headless --no-auto-update --stdio") {
				continue
			}
			pid, _ := strconv.Atoi(f[0])
			ppid, _ := strconv.Atoi(f[1])
			if parents[ppid] && !parents[pid] {
				parents[pid] = true
				pids = append(pids, pid)
			}
		}
	}
	return pids
}

func TestExitTextDropsWrapperStderr(t *testing.T) {
	t.Parallel()
	err := errors.New("CLI process exited: signal: killed\nstderr: Error: no platform package found. Reinstall")
	if got := exitText(err); got != "CLI process exited: signal: killed" {
		t.Fatalf("exitText = %q", got)
	}
}

func TestWebCancelSubagentTargetsExactAgent(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	h.fs.onEvent(agentEv("s1", "agent-1", &rpc.SubagentStartedData{ToolCallID: "parent-call-1"}))
	h.fs.onEvent(agentEv("s2", "agent-2", &rpc.SubagentStartedData{ToolCallID: "parent-call-2"}))
	mustOK(t, h.conv.CancelSubagent(ctx, "agent-1"))
	if len(h.fs.subCancels) != 1 || h.fs.subCancels[0] != "agent-1" {
		t.Fatalf("cancel calls = %v", h.fs.subCancels)
	}
	// It ends at once, as the CLI may report no end: only this agent, once,
	// and not the turn.
	ends := func() (n int) {
		t.Helper()
		for _, e := range h.sink.all() {
			switch {
			case e.Kind == agentapi.EventTurn || e.Kind == agentapi.EventSubagent && e.Subagent.ID != "agent-1" && e.Subagent.Status != agentapi.SubagentRunning:
				t.Fatalf("the stop of agent-1 changed %+v", e)
			case e.Kind == agentapi.EventSubagent && e.Subagent.Status != agentapi.SubagentRunning:
				n++
			}
		}
		return n
	}
	if sa := h.sink.subagent("agent-1"); ends() != 1 || sa.Status != agentapi.SubagentCancelled || sa.Error != stopCauseUser || sa.EndedAt.IsZero() {
		t.Fatalf("after the stop: %d ends, %+v", ends(), sa)
	}
	// What the CLI still reports of it neither ends nor starts it again.
	h.fs.onEvent(agentEv("done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "parent-call-1"}))
	h.fs.onEvent(agentEv("late", "agent-1", &rpc.AssistantTurnStartData{}))
	h.fs.mu.Lock()
	h.fs.tasks = []rpc.TaskInfo{&rpc.TaskAgentInfo{ID: "agent-1", Status: rpc.TaskStatusRunning, ActiveStartedAt: new(time.Now().Add(time.Hour))}}
	h.fs.mu.Unlock()
	c := h.conv.(*conversation)
	c.mu.Lock()
	c.applyTasksLocked(h.fs.tasks)
	c.mu.Unlock()
	if ends() != 1 {
		t.Fatalf("%d ends of one agent", ends())
	}
	h.fs.onEvent(agentEv("totals", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "parent-call-1", TotalTokens: new(int64(900))}))
	if sa := h.sink.subagent("agent-1"); sa.Status != agentapi.SubagentCancelled || sa.Tokens != 900 {
		t.Fatalf("after its totals = %+v", sa)
	}
	mustOK(t, h.conv.CancelSubagent(ctx, "agent-1"))
	if len(h.fs.subCancels) != 1 || len(h.fs.sent) != 0 {
		t.Fatalf("repeat resent or prompted: cancels %v sends %v", h.fs.subCancels, h.fs.sent)
	}
	// One uam did not stop says what its failed task call said.
	h.fs.onEvent(ev("call-2", &rpc.ToolExecutionCompleteData{ToolCallID: "parent-call-2", Error: &rpc.ToolExecutionCompleteError{Message: "Agent completed but produced no response."}}))
	h.fs.onEvent(agentEv("done-2", "agent-2", &rpc.SubagentCompletedData{ToolCallID: "parent-call-2", Cancelled: copilot.Bool(true)}))
	if sa := h.sink.subagent("agent-2"); sa == nil || sa.Status != agentapi.SubagentCancelled || sa.Error != "Agent completed but produced no response." {
		t.Fatalf("agent-2 = %+v", sa)
	}
}

func TestWebCancelledSubagentPermissionsStayExpired(t *testing.T) {
	t.Parallel()
	for _, source := range []string{"response", "event", "history"} {
		t.Run(source, func(t *testing.T) {
			h := openWeb(t)
			ctx := context.Background()
			started := agentEv("start", "target", &rpc.SubagentStartedData{ToolCallID: "call-target"})
			ended := agentEv("end", "target", &rpc.SubagentCompletedData{ToolCallID: "call-target", Cancelled: copilot.Bool(true)})
			h.fs.onEvent(started)
			h.fs.onEvent(agentEv("p1", "target", shellRequest("target-permission")))
			h.fs.onEvent(agentEv("p2", "sibling", shellRequest("sibling-permission")))
			h.fs.onEvent(ev("p3", shellRequest("parent-permission")))
			switch source {
			case "response":
				mustOK(t, h.conv.CancelSubagent(ctx, "target"))
			case "event":
				h.fs.onEvent(ended)
			case "history":
				h.fs.events = []copilot.SessionEvent{started, ended}
				if _, err := h.conv.History(ctx); err != nil {
					t.Fatal(err)
				}
			}
			if ix := h.sink.interaction("target-permission"); ix.State != agentapi.InteractionExpired {
				t.Fatalf("target permission = %+v", ix)
			}
			// The provider can replay a stale pending permission after cancellation.
			h.fs.onEvent(agentEv("late", "target", shellRequest("target-permission")))
			h.fs.onEvent(agentEv("new-late", "target", shellRequest("new-target-permission")))
			for _, id := range []string{"target-permission", "new-target-permission"} {
				if err := h.conv.Respond(ctx, id, agentapi.Answer{Decision: "approve_once"}); !errors.Is(err, agentapi.ErrInteractionGone) {
					t.Fatalf("Respond %s = %v", id, err)
				}
			}
			for _, id := range []string{"sibling-permission", "parent-permission"} {
				if ix := h.sink.interaction(id); ix.State != agentapi.InteractionPending {
					t.Fatalf("unrelated permission = %+v", ix)
				}
				mustOK(t, h.conv.Respond(ctx, id, agentapi.Answer{Decision: "approve_once"}))
			}
		})
	}
}

func TestWebCancelSubagentFailureKeepsPermissionForRetry(t *testing.T) {
	t.Parallel()
	for _, transport := range []bool{false, true} {
		t.Run(strconv.FormatBool(transport), func(t *testing.T) {
			h := openWeb(t)
			h.fs.onEvent(agentEv("start", "target", &rpc.SubagentStartedData{ToolCallID: "call"}))
			h.fs.onEvent(agentEv("permission", "target", shellRequest("pending")))
			h.fs.subCancelRejected = true
			if transport {
				h.fs.subCancelErr = errors.New("transport failed")
			}
			if err := h.conv.CancelSubagent(context.Background(), "target"); err == nil {
				t.Fatal("failed stop reported success")
			}
			if len(h.fs.subCancels) != 1 || h.sink.interaction("pending").State != agentapi.InteractionPending {
				t.Fatalf("failure retried or expired request: %v %+v", h.fs.subCancels, h.sink.interaction("pending"))
			}
			h.fs.subCancelRejected, h.fs.subCancelErr = false, nil
			mustOK(t, h.conv.CancelSubagent(context.Background(), "target"))
			mustOK(t, h.conv.CancelSubagent(context.Background(), "target"))
			if len(h.fs.subCancels) != 2 || h.sink.interaction("pending").State != agentapi.InteractionExpired {
				t.Fatalf("retry = %v %+v", h.fs.subCancels, h.sink.interaction("pending"))
			}
		})
	}
}

func TestWebStepTimesComeFromTheRecord(t *testing.T) {
	t.Parallel()
	at := func(id string, sec int64, data rpc.SessionEventData) copilot.SessionEvent {
		return copilot.SessionEvent{ID: id, Timestamp: time.Unix(sec, 0), Data: data}
	}
	thought := "Look for the file."
	evs := []copilot.SessionEvent{
		at("s1", 100, &rpc.AssistantTurnStartData{TurnID: "0"}),
		at("m1", 109, &rpc.AssistantMessageData{MessageID: "m1", ReasoningText: &thought}),
		at("t1", 109, &rpc.ToolExecutionStartData{ToolCallID: "c1", ToolName: "glob"}),
		at("t2", 121, &rpc.ToolExecutionCompleteData{ToolCallID: "c1", Success: true}),
		// A completion without its start (attached mid-call) has no known span.
		at("t3", 125, &rpc.ToolExecutionCompleteData{ToolCallID: "c2", Success: true}),
	}
	check := func(what string, items []agentapi.Item) {
		t.Helper()
		byID := map[string]agentapi.Item{}
		for _, it := range items {
			byID[it.ID] = it
		}
		want := map[string][2]int64{reasoningItemID("m1"): {100, 109}, "c1": {109, 121}}
		for id, w := range want {
			it := byID[id]
			if it.Time.Unix() != w[0] || it.EndedAt.Unix() != w[1] {
				t.Errorf("%s %s = %v..%v, want %d..%d", what, id, it.Time.Unix(), it.EndedAt.Unix(), w[0], w[1])
			}
		}
		if c2, ok := byID["c2"]; ok && !c2.EndedAt.IsZero() {
			t.Errorf("%s c2 ended_at = %v, want zero", what, c2.EndedAt)
		}
	}
	check("history", history(evs).Items)

	h := openWeb(t)
	for _, e := range evs {
		h.fs.onEvent(e)
	}
	// Live, each event is its own upsert; the web store keeps the start.
	last := map[string]agentapi.Item{}
	for _, e := range h.sink.all() {
		if e.Kind == agentapi.EventItem {
			if prev, ok := last[e.Item.ID]; ok && prev.Time.Before(e.Item.Time) {
				e.Item.Time = prev.Time
			}
			last[e.Item.ID] = *e.Item
		}
	}
	var live []agentapi.Item
	for _, it := range last {
		live = append(live, it)
	}
	check("live", live)
}

// Unmatched events and waiting callbacks each stay within maxRequestLinks,
// the oldest giving way; an event without a request ID is ignored, a callback
// without one never waits, and unmatched events expire.
func TestWebRequestLinksStayBounded(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	c.mu.Lock()
	defer c.mu.Unlock()
	l := &c.links
	now := time.Now()
	at := func(i int) time.Time { return now.Add(time.Duration(i) * time.Millisecond) }
	event := func(requestID string, i int) {
		c.requestedLocked(requestEvent{requestID: requestID, toolCallID: "call-" + requestID, at: at(i)})
	}
	callback := func(requestID string, i int) *interaction {
		in := &interaction{requestID: requestID}
		c.linkedLocked(in, at(i))
		return in
	}

	event("", 0)
	for i := range maxRequestLinks + 1 {
		event(fmt.Sprintf("e%d", i), i)
	}
	if len(l.events) != maxRequestLinks || l.events[0].requestID != "e1" {
		t.Fatalf("events past the bound = %+v", l.events)
	}
	if in := callback("e0", 20); in.ToolCallID != "" || !slices.Contains(l.waiting, in) {
		t.Fatalf("callback for a dropped event = %+v", in.Interaction)
	}
	if in := callback("e5", 20); in.ToolCallID != "call-e5" || slices.Contains(l.waiting, in) || len(l.events) != maxRequestLinks-1 {
		t.Fatalf("callback for a kept event = %+v", in.Interaction)
	}
	if in := callback("", 20); in.ToolCallID != "" || slices.Contains(l.waiting, in) {
		t.Fatalf("callback without a request ID = %+v", in.Interaction)
	}

	clear(l.waiting)
	l.waiting = l.waiting[:0]
	var asked []*interaction
	for i := range maxRequestLinks + 1 {
		asked = append(asked, callback(fmt.Sprintf("w%d", i), 21))
	}
	if len(l.waiting) != maxRequestLinks || l.waiting[0] != asked[1] {
		t.Fatalf("waiting past the bound = %d, first %q", len(l.waiting), l.waiting[0].requestID)
	}
	event(fmt.Sprintf("w%d", maxRequestLinks), 22)
	if last := asked[maxRequestLinks]; last.ToolCallID != fmt.Sprintf("call-w%d", maxRequestLinks) || slices.Contains(l.waiting, last) {
		t.Fatalf("linked callback = %+v", last.Interaction)
	}
	l.settled(asked[1])
	if slices.Contains(l.waiting, asked[1]) {
		t.Fatal("settled callback still waits")
	}

	// Expiry, past requestLinkTTL: a callback finds no stale event, and a new
	// event clears the stale ones.
	if in := callback("e6", int((requestLinkTTL+time.Second)/time.Millisecond)); in.ToolCallID != "" || len(l.events) != 0 {
		t.Fatalf("after expiry: callback %+v, events %+v", in.Interaction, l.events)
	}
	event("x0", 0)
	event("x1", int((requestLinkTTL+time.Second)/time.Millisecond))
	if len(l.events) != 1 || l.events[0].requestID != "x1" {
		t.Fatalf("events after expiry = %+v", l.events)
	}

	for i := range maxRequestLinks + 1 {
		c.elicitCompletedLocked(&rpc.ElicitationCompletedData{RequestID: fmt.Sprintf("r%d", i)})
	}
	c.elicitCompletedLocked(&rpc.ElicitationCompletedData{})
	if len(l.completed) != maxRequestLinks || l.completed[0] != "r1" {
		t.Fatalf("completed requests past the bound = %v", l.completed)
	}
}

// A window keeps at most webWindowBytes after its item; the item that would
// pass the bound is where the next read starts.
func TestWindowFoldBoundsBytesAfterTheItem(t *testing.T) {
	t.Parallel()
	f := newWindowFold(agentapi.WindowRequest{ItemID: "b", Before: 10, After: 10})
	for _, it := range []agentapi.Item{
		{ID: "a"}, {ID: "b"},
		{ID: "c", Images: []agentapi.Image{{MIME: "image/png", Data: make([]byte, 16)}}},
		{ID: "d", Text: strings.Repeat("x", webWindowBytes)},
		{ID: "e"},
	} {
		f.add(it)
	}
	w, err := f.window()
	if err != nil || len(w.Items) != 3 || w.Items[2].ID != "c" || w.At != 1 || !w.Start || w.Next != "d" {
		t.Fatalf("window = %+v, %v", w, err)
	}
	if f.bytes[1] != len("c")+16 {
		t.Fatalf("bytes after the item = %d", f.bytes[1])
	}
}

// One item over the byte bound is still kept whole on its side: the window
// before the newest item then holds it, so paging older reaches the start.
func TestWindowFoldKeepsOneOversizedItemOnEachSide(t *testing.T) {
	t.Parallel()
	big := strings.Repeat("x", webWindowBytes+1)
	record := []agentapi.Item{{ID: "a"}, {ID: "big", Text: big}, {ID: "c"}}
	fold := func(req agentapi.WindowRequest) agentapi.HistoryWindow {
		f := newWindowFold(req)
		for _, it := range record {
			f.add(it)
		}
		w, err := f.window()
		mustOK(t, err)
		return w
	}
	if w := fold(agentapi.WindowRequest{Before: 10}); !slices.Equal(itemIDs(w.Items), []string{"c"}) || w.At != 1 || w.Start {
		t.Fatalf("head = %v at %d, start %v", itemIDs(w.Items), w.At, w.Start)
	}
	if w := fold(agentapi.WindowRequest{ItemID: "c", Before: 10}); !slices.Equal(itemIDs(w.Items), []string{"big", "c"}) || w.At != 1 || w.Start {
		t.Fatalf("before c = %v at %d, start %v", itemIDs(w.Items), w.At, w.Start)
	}
	if w := fold(agentapi.WindowRequest{ItemID: "big", Before: 10}); !slices.Equal(itemIDs(w.Items), []string{"a", "big"}) || w.At != 1 || !w.Start {
		t.Fatalf("before big = %v at %d, start %v", itemIDs(w.Items), w.At, w.Start)
	}
	if w := fold(agentapi.WindowRequest{ItemID: "a", After: 10}); !slices.Equal(itemIDs(w.Items), []string{"a", "big"}) || w.Next != "c" {
		t.Fatalf("after a = %v, next %q", itemIDs(w.Items), w.Next)
	}
}

// Calls that need the CLI report one that cannot start; incomplete requests
// are refused without starting it.
func TestWebProviderCallsReportACLIThatCannotStart(t *testing.T) {
	t.Parallel()
	var starts atomic.Int32
	p := newWebProvider(func() (sdkClient, error) {
		starts.Add(1)
		return nil, errors.New("copilot is not installed")
	}, time.Hour)
	ctx := context.Background()
	if p.DisplayName() != "GitHub Copilot" {
		t.Fatalf("DisplayName = %q", p.DisplayName())
	}
	if _, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work"}); err == nil || !strings.Contains(err.Error(), "Events is required") {
		t.Fatalf("Open without events = %v", err)
	}
	if _, err := p.ReadHistoryWindow(ctx, agentapi.WindowRequest{ItemID: "i-1"}); err == nil || !strings.Contains(err.Error(), "ConversationID is required") {
		t.Fatalf("ReadHistoryWindow without a conversation = %v", err)
	}
	if _, err := p.ReadSubagents(ctx, agentapi.SubagentRequest{AgentID: "agent-1"}); err == nil || !strings.Contains(err.Error(), "ConversationID is required") {
		t.Fatalf("ReadSubagents without a conversation = %v", err)
	}
	if n := starts.Load(); n != 0 {
		t.Fatalf("incomplete requests started the CLI %d times", n)
	}
	read := agentapi.ReadRequest{ConversationID: "s-1", Workdir: "/work"}
	for name, call := range map[string]func() error{
		"Models": func() error { _, err := p.Models(ctx); return err },
		"Quota":  func() error { _, err := p.Quota(ctx); return err },
		"Title": func() error {
			_, err := p.Title(ctx, agentapi.TitleRequest{Workdir: "/work", Text: "fix it"})
			return err
		},
		"ReadHistory": func() error { _, err := p.ReadHistory(ctx, read); return err },
		"ReadHistoryWindow": func() error {
			_, err := p.ReadHistoryWindow(ctx, agentapi.WindowRequest{ReadRequest: read, ItemID: "i-1"})
			return err
		},
		"ReadSubagents": func() error {
			_, err := p.ReadSubagents(ctx, agentapi.SubagentRequest{ReadRequest: read, AgentID: "agent-1"})
			return err
		},
		"Previous": func() error { _, err := p.Previous(ctx, "/work"); return err },
		"InUse":    func() error { _, err := p.InUse(ctx, []string{"s-1"}); return err },
	} {
		if err := call(); err == nil || !strings.Contains(err.Error(), "not installed") {
			t.Errorf("%s err = %v", name, err)
		}
	}

	// A journal that cannot be read fails the subagent read at once.
	fc := &fakeClient{readErr: errors.New("disk failure")}
	p = newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	if _, err := p.ReadSubagents(ctx, agentapi.SubagentRequest{ReadRequest: read, AgentID: "agent-1"}); err == nil || !strings.Contains(err.Error(), "read copilot history: disk failure") || len(fc.reads) != 1 {
		t.Fatalf("ReadSubagents = %v after %d reads", err, len(fc.reads))
	}
}

func TestCostTierMapsTheCatalogTiers(t *testing.T) {
	t.Parallel()
	for tier, want := range map[rpc.ModelPickerPriceCategory]string{
		rpc.ModelPickerPriceCategoryLow:      agentapi.CostLow,
		rpc.ModelPickerPriceCategoryMedium:   agentapi.CostMedium,
		rpc.ModelPickerPriceCategoryHigh:     agentapi.CostHigh,
		rpc.ModelPickerPriceCategoryVeryHigh: agentapi.CostVeryHigh,
		"priceless":                          "",
	} {
		if got := costTier(&tier); got != want {
			t.Errorf("costTier(%s) = %q, want %q", tier, got, want)
		}
	}
	if got := costTier(nil); got != "" {
		t.Errorf("costTier(nil) = %q", got)
	}
}

// stopStub is a client whose Stop is stop.
type stopStub struct {
	*fakeClient
	stop func() error
}

func (s *stopStub) Stop() error { return s.stop() }

// Shutdown reports a conversation or CLI that failed to stop; a CLI that
// does not stop in time is killed, and a conversation that does not
// disconnect in time is left.
func TestWebShutdownReportsStopFailures(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) {
		return &stopStub{fc, func() error { return errors.New("stop refused") }}, nil
	}, time.Hour)
	if _, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	fc.sessions[0].disconnectHook = func() error { return errors.New("detach refused") }
	if err := p.Shutdown(ctx); err == nil || !strings.Contains(err.Error(), "stop copilot CLI: stop refused") || !strings.Contains(err.Error(), "close copilot conversation: detach refused") {
		t.Fatalf("Shutdown = %v", err)
	}

	release := make(chan struct{})
	defer close(release)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	slow := &fakeClient{}
	if err := stopClient(cancelled, &stopStub{slow, func() error { <-release; return nil }}); !errors.Is(err, context.Canceled) {
		t.Fatalf("slow stop = %v", err)
	}
	if _, forced := slow.counts(); forced != 1 {
		t.Fatalf("slow CLI force-stopped %d times", forced)
	}

	h := openWeb(t)
	h.fs.disconnectHook = func() error { <-release; return nil }
	if err := h.conv.Close(cancelled); !errors.Is(err, context.Canceled) {
		t.Fatalf("slow disconnect = %v", err)
	}
}

// A failure reported for a CLI the provider no longer runs ends nothing.
func TestWebStaleClientFailureKeepsConversations(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.p.fail(&fakeClient{}, "stale watchdog")
	if h.conv.(*conversation).isClosed() {
		t.Fatal("stale failure closed the conversation")
	}
	if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "still here"}); err != nil {
		t.Fatalf("Send after a stale failure: %v", err)
	}
}

// A question ending in "(Choose any that apply)" takes several answers: the marker marks
// it and leaves the text, and the chosen labels reach the CLI joined, as free-form text.
// Any other question still takes exactly one.
func TestWebAskUserMultipleChoice(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	question := func(text string) *agentapi.Interaction {
		for _, e := range slices.Backward(h.sink.all()) {
			if e.Kind == agentapi.EventInteraction && e.Interaction.Kind == agentapi.InteractionQuestion && e.Interaction.Questions[0].Text == text {
				return e.Interaction
			}
		}
		return nil
	}

	d := askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Which targets? (Choose any that apply)", Choices: []string{"a", "b", "c"}})
	waitFor(t, "multiple-choice question", func() bool { return question("The run needs your answer. Which targets?") != nil })
	q := question("The run needs your answer. Which targets?")
	if !q.Questions[0].Multiple || !q.Questions[0].Custom {
		t.Fatalf("question = %+v", q.Questions[0])
	}
	if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{"a", "c"}}}); err != nil {
		t.Fatalf("Respond: %v", err)
	}
	if r := <-d; r.err != nil || r.resp.Answer != "a, c" || !r.resp.WasFreeform {
		t.Fatalf("reply = %+v, %v", r.resp, r.err)
	}

	d = askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Colour?", Choices: []string{"a", "b"}})
	waitFor(t, "single-choice question", func() bool { return question("The run needs your answer. Colour?") != nil })
	q = question("The run needs your answer. Colour?")
	if q.Questions[0].Multiple {
		t.Fatalf("question = %+v", q.Questions[0])
	}
	if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{"a", "b"}}}); err == nil {
		t.Fatal("two answers to a single-choice question were accepted")
	}
	if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{"b"}}}); err != nil {
		t.Fatalf("Respond: %v", err)
	}
	if r := <-d; r.err != nil || r.resp.Answer != "b" || r.resp.WasFreeform {
		t.Fatalf("reply = %+v, %v", r.resp, r.err)
	}
}

// A question whose request advertises image constraints carries them to the
// owner, and an answer's images reach the CLI as base64 attachments, with or
// without text. A request without constraints (an older CLI) takes no images.
func TestWebAskUserImages(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	question := func(text string) *agentapi.Interaction {
		for _, e := range slices.Backward(h.sink.all()) {
			if e.Kind == agentapi.EventInteraction && e.Interaction.Kind == agentapi.InteractionQuestion && e.Interaction.Questions[0].Text == text {
				return e.Interaction
			}
		}
		return nil
	}
	limits := &rpc.UserInputImageAttachmentConstraints{AllowedMIMETypes: []string{"image/png"}, MaxBytesPerImage: 3 << 20, MaxCount: 50}
	png := agentapi.Blob{Name: "shot.png", MIME: "image/png", Data: []byte("png")}

	d := askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Show me?", ImageAttachmentConstraints: limits})
	waitFor(t, "image question", func() bool { return question("The run needs your answer. Show me?") != nil })
	q := question("The run needs your answer. Show me?")
	if got := q.Questions[0].Images; got == nil || !slices.Equal(got.MIMETypes, []string{"image/png"}) || got.MaxBytes != 3<<20 || got.MaxCount != 50 {
		t.Fatalf("images = %+v", got)
	}
	if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{}}, Images: []agentapi.Blob{png}}); err != nil {
		t.Fatalf("Respond image only: %v", err)
	}
	r := <-d
	if r.err != nil || r.resp.Answer != "" || !r.resp.WasFreeform || len(r.resp.Attachments) != 1 {
		t.Fatalf("reply = %+v, %v", r.resp, r.err)
	}
	if a := r.resp.Attachments[0]; a.Type != rpc.UserInputImageAttachmentTypeImage || a.MIMEType != "image/png" || a.Data != "cG5n" || a.DisplayName == nil || *a.DisplayName != "shot.png" {
		t.Fatalf("attachment = %+v", a)
	}

	d = askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. And this?", ImageAttachmentConstraints: limits})
	waitFor(t, "second image question", func() bool { return question("The run needs your answer. And this?") != nil })
	if err := h.conv.Respond(ctx, question("The run needs your answer. And this?").ID, agentapi.Answer{Answers: [][]string{{"see"}}, Images: []agentapi.Blob{png}}); err != nil {
		t.Fatalf("Respond text and image: %v", err)
	}
	if r := <-d; r.err != nil || r.resp.Answer != "see" || len(r.resp.Attachments) != 1 {
		t.Fatalf("reply = %+v, %v", r.resp, r.err)
	}

	d = askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Old CLI?"})
	waitFor(t, "text question", func() bool { return question("The run needs your answer. Old CLI?") != nil })
	q = question("The run needs your answer. Old CLI?")
	if q.Questions[0].Images != nil {
		t.Fatalf("images = %+v", q.Questions[0].Images)
	}
	if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{"yes"}}, Images: []agentapi.Blob{png}}); err == nil {
		t.Fatal("an image answer to a question without constraints was accepted")
	}
	if err := h.conv.Respond(ctx, q.ID, agentapi.Answer{Answers: [][]string{{"yes"}}}); err != nil {
		t.Fatalf("Respond: %v", err)
	}
	if r := <-d; r.err != nil || r.resp.Answer != "yes" || r.resp.Attachments != nil {
		t.Fatalf("reply = %+v, %v", r.resp, r.err)
	}
}

func TestWebSubagentDescriptionIsWhatItsCallAsked(t *testing.T) {
	t.Parallel()
	// A predefined agent reports the same description on every spawn; the task call's own words say what this one does.
	events := []copilot.SessionEvent{
		ev("c1", &rpc.ToolExecutionStartData{ToolCallID: "call_1", ToolName: "task", Arguments: map[string]any{"description": "Verify RTK installed", "agent_type": "task"}}),
		agentEv("s1", "agent-1", &rpc.SubagentStartedData{ToolCallID: "call_1", AgentName: "task", AgentDescription: "Execute development commands like tests and builds"}),
		ev("c2", &rpc.ToolExecutionStartData{ToolCallID: "call_2", ToolName: "task", Arguments: map[string]any{"agent_type": "explore"}}),
		agentEv("s2", "agent-2", &rpc.SubagentStartedData{ToolCallID: "call_2", AgentName: "explore", AgentDescription: "Explores the codebase"}),
	}
	want := []string{"Verify RTK installed", "Explores the codebase"}
	check := func(where string, subs []agentapi.Subagent) {
		t.Helper()
		if len(subs) != len(want) {
			t.Fatalf("%s: subagents = %+v", where, subs)
		}
		for i, s := range subs {
			if s.Description != want[i] {
				t.Fatalf("%s: %s description = %q, want %q", where, s.ID, s.Description, want[i])
			}
		}
	}
	check("recorded", history(events).Subagents)

	h := openWeb(t)
	_ = h.conv.Send(context.Background(), agentapi.Prompt{Text: "delegate"})
	for _, e := range events {
		h.fs.onEvent(e)
	}
	var live []agentapi.Subagent
	for _, e := range h.sink.all() {
		if e.Kind == agentapi.EventSubagent && e.Subagent.Status == agentapi.SubagentRunning && e.Subagent.Tokens == 0 {
			live = append(live, *e.Subagent)
		}
	}
	check("live", live)
}

// hangingStartClient is a fakeClient whose Start waits for release.
type hangingStartClient struct {
	*fakeClient
	started chan struct{}
	release chan struct{}
}

func (h hangingStartClient) Start(ctx context.Context) error {
	close(h.started)
	select {
	case <-h.release:
	case <-ctx.Done():
	}
	return h.fakeClient.Start(ctx)
}

// Capabilities answers while a CLI start hangs: web asks for it under its
// own lock, so waiting behind the start would stall every handler.
func TestCapabilitiesDoNotWaitForACLIStart(t *testing.T) {
	t.Parallel()
	h := hangingStartClient{fakeClient: &fakeClient{}, started: make(chan struct{}), release: make(chan struct{})}
	p := newWebProvider(func() (sdkClient, error) { return h, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	go func() { _, _ = p.ensureStarted(context.Background()) }()
	<-h.started
	defer close(h.release)
	done := make(chan agentapi.Capabilities, 1)
	go func() { done <- p.Capabilities() }()
	select {
	case caps := <-done:
		if !caps.Fork || !caps.Rewind || !caps.AssistedPermissions {
			t.Fatalf("capabilities during a start = %+v", caps)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Capabilities waited for the CLI start")
	}
}

// hangingStart returns a client whose Start waits for release.
func hangingStart(startErr error) hangingStartClient {
	return hangingStartClient{fakeClient: &fakeClient{startErr: startErr}, started: make(chan struct{}), release: make(chan struct{})}
}

// Calls that arrive during a CLI start share it. It runs without the
// provider lock, so a state read answers meanwhile, and a call whose own
// context ends gives up alone.
func TestCallsDuringACLIStartShareIt(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := hangingStart(nil)
		var clients atomic.Int32
		p := newWebProvider(func() (sdkClient, error) { clients.Add(1); return h, nil }, time.Hour)
		defer func() { _ = p.Shutdown(context.Background()) }()
		got := make(chan sdkClient, 2)
		for range 2 {
			go func() { c, _ := p.ensureStarted(context.Background()); got <- c }()
		}
		synctest.Wait()
		if n := p.openConversations(); n != 0 {
			t.Fatalf("open conversations during a start = %d", n)
		}
		short, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if _, err := p.ensureStarted(short); err == nil || !strings.Contains(err.Error(), "start copilot CLI: context deadline exceeded") {
			t.Fatalf("call bounded by its own context = %v", err)
		}
		close(h.release)
		for range 2 {
			if c := <-got; c != sdkClient(h) {
				t.Fatalf("a call during the start got %v", c)
			}
		}
		if started, _ := h.counts(); clients.Load() != 1 || started != 1 {
			t.Fatalf("clients = %d, starts = %d, want one of each", clients.Load(), started)
		}
	})
}

// A failed start is reported to every call that waited for it, and the next
// call starts the CLI again.
func TestAFailedCLIStartIsReportedToEveryWaiter(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h, fc := hangingStart(errors.New("CLI unavailable")), &fakeClient{}
		var clients atomic.Int32
		p := newWebProvider(func() (sdkClient, error) {
			if clients.Add(1) == 1 {
				return h, nil
			}
			return fc, nil
		}, time.Hour)
		defer func() { _ = p.Shutdown(context.Background()) }()
		got := make(chan error, 2)
		for range 2 {
			go func() { _, err := p.ensureStarted(context.Background()); got <- err }()
		}
		synctest.Wait()
		close(h.release)
		for range 2 {
			if err := <-got; err == nil || !strings.Contains(err.Error(), "CLI unavailable") {
				t.Fatalf("a call during the failed start = %v", err)
			}
		}
		if _, forced := h.counts(); clients.Load() != 1 || forced != 1 {
			t.Fatalf("after the failed start: clients = %d, forced = %d", clients.Load(), forced)
		}
		if c, err := p.ensureStarted(context.Background()); err != nil || c != sdkClient(fc) {
			t.Fatalf("the next call = %v, %v", c, err)
		}
	})
}

// Shutdown ends a CLI start in flight instead of waiting for it, and the
// CLI it started is stopped.
func TestShutdownDuringACLIStartLeavesNoCLIRunning(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := hangingStart(nil)
		p := newWebProvider(func() (sdkClient, error) { return h, nil }, time.Hour)
		got := make(chan error, 1)
		go func() { _, err := p.ensureStarted(context.Background()); got <- err }()
		synctest.Wait()
		mustOK(t, p.Shutdown(context.Background()))
		if err := <-got; !errors.Is(err, agentapi.ErrClosed) {
			t.Fatalf("the call that waited for the start = %v", err)
		}
		p.mu.Lock()
		client, starting := p.client, p.starting
		p.mu.Unlock()
		if started, forced := h.counts(); started != 1 || forced != 1 || client != nil || starting != nil {
			t.Fatalf("started = %d, forced = %d, client = %v, starting = %v", started, forced, client, starting)
		}
		if _, err := p.ensureStarted(context.Background()); !errors.Is(err, agentapi.ErrClosed) {
			t.Fatalf("start after shutdown = %v", err)
		}
	})
}

// A restart for a new sign-in waits for a CLI start in flight and stops the
// CLI it started, which read the sign-in before.
func TestRestartWaitsForACLIStartInFlight(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		h := hangingStart(nil)
		p := newWebProvider(func() (sdkClient, error) { return h, nil }, time.Hour)
		defer func() { _ = p.Shutdown(context.Background()) }()
		go func() { _, _ = p.ensureStarted(context.Background()) }()
		synctest.Wait()
		done := make(chan error, 1)
		go func() { done <- p.restartClient(context.Background()) }()
		synctest.Wait()
		select {
		case err := <-done:
			t.Fatalf("the restart did not wait for the start: %v", err)
		default:
		}
		close(h.release)
		mustOK(t, <-done)
		if started, stopped, _ := h.lifecycle(); started != 1 || stopped != 1 {
			t.Fatalf("started = %d, stopped = %d", started, stopped)
		}
	})
}

func TestIsRPCErrorFindsTheSDKErrorAnywhereInTheChain(t *testing.T) {
	t.Parallel()
	rpcErr := &copilot.RPCError{Code: -32602, Message: "invalid params"}
	for _, err := range []error{rpcErr, fmt.Errorf("send: %w", rpcErr), errors.Join(errors.New("detach failed"), rpcErr)} {
		if !isRPCError(err) {
			t.Fatalf("isRPCError(%v) = false", err)
		}
	}
	if isRPCError(errors.New("broken pipe")) || isRPCError(nil) {
		t.Fatal("a transport error read as an RPC error")
	}
}
