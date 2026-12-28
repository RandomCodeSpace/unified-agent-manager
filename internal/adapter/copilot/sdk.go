// Package copilot is the agentapi provider for GitHub Copilot: it drives the
// Copilot CLI through its SDK and makes UAM's events of the CLI's events.
//
// To find a fault, start with docs/contributing/find-a-fault.md.
package copilot

import (
	"cmp"
	"context"
	"errors"
	"sync/atomic"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

// sdkClient is the part of the Copilot SDK client the web provider drives.
// Tests replace it with a fake so no CLI or model is involved.
type sdkClient interface {
	Start(ctx context.Context) error
	Stop() error
	ForceStop()
	Ping(ctx context.Context) error
	// ListModels reads the catalog: the models and, beside them, Fusion's levels.
	ListModels(ctx context.Context) (*rpc.ModelList, error)
	// Quota reads the signed-in account's quota snapshots by type.
	Quota(ctx context.Context) (map[string]rpc.AccountQuotaSnapshot, error)
	CreateSession(ctx context.Context, cfg *copilot.CreateSessionOptions) (sdkSession, error)
	ResumeSession(ctx context.Context, id string, cfg *copilot.ResumeSessionOptions) (sdkSession, error)
	// DeleteSession deletes a session and its stored data for good.
	DeleteSession(ctx context.Context, id string) error
	// ReadEvents reads one page of a session's persisted journal without
	// creating, resuming or activating the session.
	ReadEvents(ctx context.Context, req *rpc.SessionsReadPersistedEventsRequest) (*rpc.EventsReadResult, error)
	// ListSessions lists the sessions whose working directory is exactly
	// workdir.
	ListSessions(ctx context.Context, workdir string) ([]copilot.SessionMetadata, error)
	// CheckInUse returns the ids another process holds by a live in-use lock.
	CheckInUse(ctx context.Context, ids []string) ([]string, error)
}

// sdkSession is the part of a Copilot SDK session the web provider drives.
type sdkSession interface {
	ID() string
	// WorkspacePath is the session's folder in the CLI's session state.
	WorkspacePath() string
	// Send submits a message and returns the message ID the CLI assigned to
	// it.
	Send(ctx context.Context, msg copilot.MessageOptions) (string, error)
	// SendAndWait submits a message, waits for the session to go idle and
	// returns the text of the last assistant message.
	SendAndWait(ctx context.Context, msg copilot.MessageOptions) (string, error)
	// SetName names the session through the experimental session.name.set,
	// which also stops the CLI from naming it.
	SetName(ctx context.Context, name string) error
	// Log persists a notification in the provider timeline.
	Log(ctx context.Context, text string) error
	// ListCommands lists the session's built-in commands and skills.
	ListCommands(ctx context.Context) ([]rpc.SlashCommandInfo, error)
	// InvokeCommand resolves a command; it starts no turn.
	InvokeCommand(ctx context.Context, name, input string) (rpc.SlashCommandInvocationResult, error)
	SwitchModel(ctx context.Context, req *rpc.ModelSwitchToRequest) (*rpc.ModelSwitchToResult, error)
	// AddProviders registers custom providers and models on the open
	// session through the experimental session.provider.add.
	AddProviders(ctx context.Context, providers []copilot.NamedProviderConfig, models []copilot.ProviderModelConfig) error
	SetEffort(ctx context.Context, effort string) error
	// SetAllowedModels replaces the models that may run in the session; nil
	// allows every one.
	SetAllowedModels(ctx context.Context, ids []string) error
	// CurrentModel reads the session's model selection.
	CurrentModel(ctx context.Context) (*rpc.CurrentModel, error)
	// ToolCatalog verifies the declaration's visible name and MCP tool kinds.
	ToolCatalog(ctx context.Context) ([]rpc.CurrentToolMetadata, error)
	// CurrentAgent returns the selected custom agent, nil for the default
	// agent. SelectAgent selects one by ID and returns it; DeselectAgent
	// returns to the default agent.
	CurrentAgent(ctx context.Context) (*rpc.AgentInfo, error)
	SelectAgent(ctx context.Context, id string) (*rpc.AgentInfo, error)
	DeselectAgent(ctx context.Context) error
	Abort(ctx context.Context) error
	CancelSubagent(ctx context.Context, agentID string) (bool, error)
	// ListTasks returns the tasks the CLI tracks, subagents included.
	ListTasks(ctx context.Context) ([]rpc.TaskInfo, error)
	// ReadTaskOutput reads a detached shell's output after cursor, from the
	// start when cursor is empty (background_output.go).
	ReadTaskOutput(ctx context.Context, id, cursor string, waitMs int32) (*rpc.TasksReadOutputResult, error)
	// ReadTodos reads the rows of the session's todo list (todos.go).
	ReadTodos(ctx context.Context) (*rpc.PlanReadSQLTodosWithDependenciesResult, error)
	Events(ctx context.Context) ([]copilot.SessionEvent, error)
	// RespondPermission answers a pending permission request. It reports false
	// when the CLI no longer considered the request pending.
	RespondPermission(ctx context.Context, requestID string, decision rpc.PermissionDecision) (bool, error)
	Disconnect() error
}

// rejectedError marks a request the CLI answered with a JSON-RPC error: it
// reached the CLI and was refused, so nothing was accepted.
type rejectedError struct{ err error }

func (e rejectedError) Error() string { return e.err.Error() }
func (e rejectedError) Unwrap() error { return e.err }

type sdkClientAdapter struct {
	c *copilot.Client
	// rpc is the RPC surface of the CLI Start started, nil before it and once
	// the CLI is stopped: the SDK clears Client.RPC at a stop, under a lock of
	// its own, so nothing here may read it while the client can stop.
	rpc *atomic.Pointer[rpc.ServerRPC]
	// stopped is set once the CLI was stopped for good (sameCLI).
	stopped *atomic.Bool
	// export is the CLI's usage export file, "" for none. One the CLI never
	// wrote to is removed once the CLI has stopped.
	export string
}

func newSDKClientAdapter(c *copilot.Client, export string) sdkClientAdapter {
	return sdkClientAdapter{c: c, rpc: new(atomic.Pointer[rpc.ServerRPC]), stopped: new(atomic.Bool), export: export}
}

// GetStatus starts the CLI and checks its release even when the protocol handshake succeeds.
// No stop can run yet: the caller has not handed the client out.
func (a sdkClientAdapter) Start(ctx context.Context) error {
	status, err := a.c.GetStatus(ctx)
	if err != nil {
		return err
	}
	if belowMinimum(status.Version) {
		return cliTooOld{status.Version}
	}
	a.rpc.Store(a.c.RPC)
	return nil
}

func (a sdkClientAdapter) Stop() error {
	a.rpc.Store(nil)
	err := a.c.Stop()
	// A call that was on its way can have started another CLI since. One that
	// ends from now on sees stopped.
	a.stopped.Store(true)
	a.c.ForceStop()
	if err == nil {
		removeEmptyExport(a.export)
	}
	return err
}

func (a sdkClientAdapter) ForceStop() {
	a.rpc.Store(nil)
	a.stopped.Store(true)
	a.c.ForceStop()
	removeEmptyExport(a.export)
}

// Ping sends a raw ping on the current connection. Client.Ping starts a new
// CLI when the connection is gone, which would hide a CLI that died.
func (a sdkClientAdapter) Ping(ctx context.Context) error {
	server, err := a.server()
	if err != nil {
		return err
	}
	_, err = server.Ping(ctx, nil)
	return err
}

// sameCLIPing bounds the ping after a call of the SDK's client (sameCLI). A
// connection that is closed answers at once.
const sameCLIPing = 2 * time.Second

var errNotConnected = errors.New("client is not connected")

// sameCLI makes call, a call of the SDK's client, and fails when the CLI is
// gone or stopped. The client starts a new CLI for a call when the connection
// is gone, also after a stop, and the watchdog and every call through rpc know
// nothing of that one. The SDK has no switch for that, so a CLI started during
// the call is stopped again, also when the caller's time is over. The CLI that
// was there is shared: a ping that it answers with an error, or not in time,
// is for the watchdog to judge.
func (a sdkClientAdapter) sameCLI(ctx context.Context, call func() error) error {
	if err := a.Ping(ctx); err != nil && !isRPCError(err) {
		return err
	}
	err := call()
	pctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), sameCLIPing)
	defer cancel()
	gone := a.Ping(pctx)
	switch {
	case a.rpc.Load() == nil:
		// While a stop still runs the client starts nothing, and Stop looks
		// again at its end.
		if a.stopped.Load() {
			a.c.ForceStop()
		}
		return cmp.Or(err, errNotConnected)
	case gone != nil && !isRPCError(gone) && !errors.Is(gone, context.DeadlineExceeded):
		// Closed or ended, which the SDK's client saw too.
		a.ForceStop()
		return gone
	}
	return err
}

// server is the connection's RPC surface, read once per call: a call made
// after a stop fails instead of panicking.
func (a sdkClientAdapter) server() (*rpc.ServerRPC, error) {
	if server := a.rpc.Load(); server != nil {
		return server, nil
	}
	return nil, errNotConnected
}

// ListModels sends the same models.list request as Client.ListModels, which
// caches its answer until the CLI stops; an entitlement change must show up
// while the service runs.
func (a sdkClientAdapter) ListModels(ctx context.Context) (*rpc.ModelList, error) {
	server, err := a.server()
	if err != nil {
		return nil, err
	}
	return server.Models.List(ctx, &rpc.ModelsListRequest{})
}

// Quota sends the experimental account.getQuota request.
func (a sdkClientAdapter) Quota(ctx context.Context) (map[string]rpc.AccountQuotaSnapshot, error) {
	server, err := a.server()
	if err != nil {
		return nil, err
	}
	res, err := server.Account.GetQuota(ctx, &rpc.AccountGetQuotaRequest{})
	if err != nil {
		return nil, err
	}
	return res.QuotaSnapshots, nil
}

func (a sdkClientAdapter) CreateSession(ctx context.Context, cfg *copilot.CreateSessionOptions) (sdkSession, error) {
	return a.session(ctx, func() (*copilot.Session, error) { return a.c.CreateSession(ctx, cfg) })
}

func (a sdkClientAdapter) DeleteSession(ctx context.Context, id string) error {
	return a.sameCLI(ctx, func() error { return a.c.DeleteSession(ctx, id) })
}

func (a sdkClientAdapter) ResumeSession(ctx context.Context, id string, cfg *copilot.ResumeSessionOptions) (sdkSession, error) {
	return a.session(ctx, func() (*copilot.Session, error) { return a.c.ResumeSession(ctx, id, cfg) })
}

// session is the session open gives on this CLI.
func (a sdkClientAdapter) session(ctx context.Context, open func() (*copilot.Session, error)) (sdkSession, error) {
	var s *copilot.Session
	err := a.sameCLI(ctx, func() (err error) {
		s, err = open()
		return err
	})
	if err != nil {
		return nil, err
	}
	return sdkSessionAdapter{s}, nil
}

func (a sdkClientAdapter) ReadEvents(ctx context.Context, req *rpc.SessionsReadPersistedEventsRequest) (*rpc.EventsReadResult, error) {
	server, err := a.server()
	if err != nil {
		return nil, err
	}
	return server.Sessions.ReadPersistedEvents(ctx, req)
}

func (a sdkClientAdapter) ListSessions(ctx context.Context, workdir string) (list []copilot.SessionMetadata, err error) {
	err = a.sameCLI(ctx, func() error {
		list, err = a.c.ListSessions(ctx, &copilot.SessionListFilter{WorkingDirectory: workdir})
		return err
	})
	return list, err
}

func (a sdkClientAdapter) CheckInUse(ctx context.Context, ids []string) ([]string, error) {
	server, err := a.server()
	if err != nil {
		return nil, err
	}
	res, err := server.Sessions.CheckInUse(ctx, &rpc.SessionsCheckInUseRequest{SessionIDs: ids})
	if err != nil {
		return nil, err
	}
	return res.InUse, nil
}

type sdkSessionAdapter struct{ s *copilot.Session }

func (a sdkSessionAdapter) ID() string { return a.s.SessionID }

// TranscriptRecovery is the repair a resume made to a damaged journal, nil for none.
func (a sdkSessionAdapter) TranscriptRecovery() *copilot.TranscriptRecoveryReport {
	return a.s.TranscriptRecovery()
}
func (a sdkSessionAdapter) WorkspacePath() string           { return a.s.WorkspacePath() }
func (a sdkSessionAdapter) Abort(ctx context.Context) error { return a.s.Abort(ctx) }
func (a sdkSessionAdapter) Disconnect() error               { return a.s.Disconnect() }
func (a sdkSessionAdapter) Events(ctx context.Context) ([]copilot.SessionEvent, error) {
	return a.s.GetEvents(ctx)
}

func (a sdkSessionAdapter) CancelSubagent(ctx context.Context, agentID string) (bool, error) {
	result, err := a.s.RPC.Tasks.Cancel(ctx, &rpc.TasksCancelRequest{ID: agentID})
	if err != nil {
		return false, err
	}
	return result.Cancelled, nil
}

func (a sdkSessionAdapter) ListTasks(ctx context.Context) ([]rpc.TaskInfo, error) {
	result, err := a.s.RPC.Tasks.List(ctx)
	if err != nil {
		return nil, err
	}
	return result.Tasks, nil
}

func (a sdkSessionAdapter) SwitchModel(ctx context.Context, req *rpc.ModelSwitchToRequest) (*rpc.ModelSwitchToResult, error) {
	return a.s.RPC.Model.SwitchTo(ctx, req)
}

func (a sdkSessionAdapter) AddProviders(ctx context.Context, providers []copilot.NamedProviderConfig, models []copilot.ProviderModelConfig) error {
	_, err := a.s.RPC.Provider.Add(ctx, addProviders(providers, models))
	return err
}

func (a sdkSessionAdapter) CurrentModel(ctx context.Context) (*rpc.CurrentModel, error) {
	return a.s.RPC.Model.GetCurrent(ctx)
}

func (a sdkSessionAdapter) SetEffort(ctx context.Context, effort string) error {
	_, err := a.s.RPC.Model.SetReasoningEffort(ctx, &rpc.ModelSetReasoningEffortRequest{ReasoningEffort: effort})
	return err
}

func (a sdkSessionAdapter) Send(ctx context.Context, msg copilot.MessageOptions) (string, error) {
	id, err := a.s.Send(ctx, msg)
	if err != nil && isRPCError(err) {
		return "", rejectedError{err}
	}
	return id, err
}

func (a sdkSessionAdapter) SendAndWait(ctx context.Context, msg copilot.MessageOptions) (string, error) {
	ev, err := a.s.SendAndWait(ctx, msg)
	if err != nil || ev == nil {
		return "", err
	}
	if d, ok := ev.Data.(*copilot.AssistantMessageData); ok {
		return d.Content, nil
	}
	return "", nil
}

func (a sdkSessionAdapter) Log(ctx context.Context, text string) error {
	return a.s.Log(ctx, text, &copilot.LogOptions{Ephemeral: copilot.Bool(false)})
}

// QuotaInfo reads the session's quota and account projection through the
// experimental session.quota.get, which makes no network request.
func (a sdkSessionAdapter) QuotaInfo(ctx context.Context) (*rpc.SessionQuotaGetResult, error) {
	return a.s.RPC.Quota.Get(ctx)
}

func (a sdkSessionAdapter) SetName(ctx context.Context, name string) error {
	_, err := a.s.RPC.Name.Set(ctx, &rpc.NameSetRequest{Name: name})
	return err
}

func (a sdkSessionAdapter) ListCommands(ctx context.Context) ([]rpc.SlashCommandInfo, error) {
	res, err := a.s.RPC.Commands.List(ctx, &rpc.SessionCommandsListRequest{
		IncludeBuiltins: copilot.Bool(true), IncludeSkills: copilot.Bool(true), IncludeClientCommands: copilot.Bool(false),
	})
	if err != nil {
		return nil, err
	}
	return res.Commands, nil
}

func (a sdkSessionAdapter) InvokeCommand(ctx context.Context, name, input string) (rpc.SlashCommandInvocationResult, error) {
	return a.s.RPC.Commands.Invoke(ctx, &rpc.CommandsInvokeRequest{Name: name, Input: &input})
}

func (a sdkSessionAdapter) RespondPermission(ctx context.Context, requestID string, decision rpc.PermissionDecision) (bool, error) {
	return a.RespondPermissionAs(ctx, requestID, decision, nil)
}

// RespondPermissionAs answers like RespondPermission and says who decided;
// a nil who leaves the decision unattributed.
func (a sdkSessionAdapter) RespondPermissionAs(ctx context.Context, requestID string, decision rpc.PermissionDecision, who *rpc.PermissionDecisionContext) (bool, error) {
	res, err := a.s.RPC.Permissions.HandlePendingPermissionRequest(ctx, &rpc.PermissionDecisionRequest{RequestID: requestID, Result: decision, DecisionContext: who})
	if err != nil {
		return false, err
	}
	return res.Success, nil
}

// isRPCError reports whether err carries the SDK's JSON-RPC error response.
func isRPCError(err error) bool {
	var rpcErr *copilot.RPCError
	return errors.As(err, &rpcErr)
}
