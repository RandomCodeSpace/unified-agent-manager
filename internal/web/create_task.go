package web

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// uam_create_task is the host tool through which a Task starts another Task,
// with a first message (docs/web.md): in an existing Project, or in the
// Project of a folder, which the owner confirms adding when it has none
// (spawn_path.go). The owner confirms every new Task on a launch card
// (confirmLaunch), in every mode, and only the main agent may call the tool.
// A Task at its budget cannot start one, and one with a budget that has
// room starts one only when the owner chooses launchOutside on that card:
// the new Task spends outside the budget (spawnBudget). The new Task starts
// in yolo mode when its creator is in yolo, else in safe mode, and follows
// its creator out of yolo (safeChildrenLocked); it records its creator
// (spawnedBy), does not get
// the tool, and one Task may have at most maxSpawns active. Each time its turn
// ends, or it is settled or archived, its creator gets an end note
// (childEndLocked), and a note when it waits for the owner and when the
// owner answers (childAskLocked, childAnswerLocked).

const (
	createTaskToolName = "uam_create_task"
	// maxSpawns is how many active Tasks one Task may have created. It
	// counts the active records naming that Task as their creator and the
	// creates still running: settling, archiving or deleting one frees its
	// place. The owner's launch card bounds the churn.
	maxSpawns = 5
	// maxSpawnPrompt bounds a created Task's first message, in bytes.
	maxSpawnPrompt = 16 << 10
	// maxChildReply bounds the created Task's last reply in its end note,
	// in bytes; the uam tool's history op reads the rest.
	maxChildReply = 600
	// maxChildAsk bounds a question or its answer in a creator's note, in
	// bytes.
	maxChildAsk = 300
	// maxChildNotes bounds the notes waiting for a creator: a turn end, a
	// settle and a question to the owner of each Thread it may create.
	maxChildNotes = 3 * maxSpawns
)

var createTaskTool = agentapi.HostTool{
	Name: createTaskToolName,
	Description: fmt.Sprintf("Start a new top-level uam thread, a separate conversation in the owner's sidebar, with prompt as its first message, in a project or in the project of a folder. "+
		"Use it only when the owner explicitly asks for a new thread. To delegate, split or parallelize work, or when the owner says agents or subagents, use the task tool instead: subagents run inside this thread. Delegate, parallel and agents never mean a new thread. "+
		"For a change outside your own thread's folder, tell the owner, or ask whether to start a thread there. "+
		"The owner confirms every new thread in uam, which shows its project, mode, model and prompt, and the call waits for the answer; when they choose subagents instead, do the work here with the task tool and do not call this again for it. Give project or path, not both. "+
		"A path inside an existing project starts the thread there; a folder in no project needs the owner's confirmation in uam before it is added as a project (inside the home folder only; uam makes a missing folder). "+
		"The thread starts in yolo mode when you are in yolo, else in safe mode, and runs on its own: the owner sees it in the uam sidebar. Each time its turn ends, or it is settled, you get a 'uam thread:' note with its end state and the start of its last reply (the uam tool's history op reads the rest), at your next tool call or turn; wait for it instead of checking. With wake true, uam also starts a turn here to deliver the note when you are not running, so you can end your turn and carry on when the thread reports. Its questions and permission requests to the owner, and the owner's answers, come as notes too. "+
		"Pick model and effort for the work (a hard change: a stronger model or more effort; a small one: a cheaper model); uam op models lists the owner's enabled models with their efforts and cost tier. "+
		"By default it runs on a new branch in a git worktree of the project; pass worktree false only when the owner asks for the project's own folder. "+
		"A new thread spends outside your thread's budget, and subagents count toward it: while your thread has a budget the owner is asked whether to start the thread outside it, and once the budget is reached the call is refused. "+
		"You can start a new thread only while fewer than %d threads you started are active; settling or archiving one frees its place.", maxSpawns),
	Parameters: toolSchema([]string{"prompt"}, map[string]any{
		"project":  stringProp("An existing project: its ID, or its exact name."),
		"path":     stringProp("A folder to work in: absolute, ~/..., or relative to your folder."),
		"prompt":   stringProp(fmt.Sprintf("The new thread's first message, up to %d bytes.", maxSpawnPrompt)),
		"name":     stringProp(fmt.Sprintf("The new thread's name, up to %d characters. Without one, the thread is titled from its prompt.", maxNameRunes)),
		"model":    stringProp("A model ID the owner enabled (uam op models). Without one, the owner's default for new threads."),
		"effort":   stringProp("A reasoning effort the model offers (uam op models). Without one, the model's default."),
		"worktree": map[string]any{"type": "boolean", "description": "Default true: the thread runs on a new branch in its own git worktree of the project (a project outside git runs in its folder). false only when the owner asks for the project's own folder."},
		"base":     stringProp("For the worktree: the branch or commit its new branch starts from. Without one, your own branch when you work on one in that project (the thread then does not push; you merge its branch into yours), else the project's current branch."),
		"wake":     map[string]any{"type": "boolean", "description": "Default false: its end notes wait for your next tool call or turn. true: when its turn ends or it is settled and you are not running, uam starts a turn here with the note."},
	}),
	MainAgentOnly: true,
}

type createTaskArgs struct {
	Project  string `json:"project"`
	Path     string `json:"path"`
	Prompt   string `json:"prompt"`
	Name     string `json:"name"`
	Model    string `json:"model"`
	Effort   string `json:"effort"`
	Worktree *bool  `json:"worktree"`
	Base     string `json:"base"`
	Wake     bool   `json:"wake"`
}

// taskToolsLocked is the Manager's hostTools: uam_create_task unless
// spawned (that tool or a routine's run created the Task), uam_chart
// (charts.go), uam_publish (artifacts.go), uam_form (form.go), uam_surface (surface.go) and the uam
// read tool. Its
// CallTool dispatches by tool name. The caller holds mu.
func (m *Manager) taskToolsLocked(taskID string, spawned bool) ([]agentapi.HostTool, func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult) {
	var tools []agentapi.HostTool
	if !spawned {
		tools = append(tools, createTaskTool)
	}
	if m.settings.ThreadMessages {
		tools = append(tools, sendTool)
	}
	return append(tools, chartTool, publishTool, formTool, surfaceTool, uamTool), func(ctx context.Context, call agentapi.HostToolCall) agentapi.HostToolResult {
		switch {
		case call.Name == uamToolName:
			return m.uamCall(ctx, taskID, call)
		case call.Name == chartToolName:
			return m.chartCall(ctx, taskID, call)
		case call.Name == publishToolName:
			return m.publishCall(ctx, taskID, call)
		case call.Name == formToolName:
			return m.formCall(ctx, taskID, call)
		case call.Name == surfaceToolName:
			return m.surfaceCall(ctx, taskID, call)
		case call.Name == createTaskToolName && !spawned:
			return m.createTask(ctx, taskID, call)
		case call.Name == sendToolName:
			return m.sendCall(ctx, taskID, call)
		}
		return agentapi.HostToolResult{Text: fmt.Sprintf("there is no uam tool %q", call.Name), Failed: true}
	}
}

// errTaskEnded ends a host tool call whose Task was settled or archived
// while it ran.
var errTaskEnded = errors.New("the thread was settled or archived, so this call was discarded")

// decodeToolArgs decodes a call's JSON object into v, refusing unknown
// arguments as the schemas do.
func decodeToolArgs(raw json.RawMessage, v any) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		raw = json.RawMessage("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return newError(http.StatusBadRequest, "invalid arguments: %s", strings.TrimPrefix(err.Error(), "json: "))
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return newError(http.StatusBadRequest, "invalid arguments: one JSON object is expected")
	}
	return nil
}

// toolSchema is a strict JSON Schema object of the given properties.
func toolSchema(required []string, props map[string]any) map[string]any {
	if required == nil {
		required = []string{}
	}
	return map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
}

func stringProp(desc string) map[string]any {
	return map[string]any{"type": "string", "description": desc}
}

func enumProp(desc string, values ...string) map[string]any {
	return map[string]any{"type": "string", "enum": values, "description": desc}
}

func listProp(desc string, items map[string]any) map[string]any {
	return map[string]any{"type": "array", "items": items, "description": desc}
}

// taskCall is one host tool call of a Task in progress: cancel ends it, and
// done is closed once it has returned.
type taskCall struct {
	cancel context.CancelCauseFunc
	done   chan struct{}
}

// startCall ties a host tool call of the Task id to the Task. It refuses
// unless the Task is active, checked under mu, where Settle and Archive
// change the stage; the returned context ends with errTaskEnded once the
// Task leaves the active stage. end must run when the call returns.
func (m *Manager) startCall(ctx context.Context, id string) (context.Context, func(), error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch s := m.sessions[id]; {
	case s == nil:
		return nil, nil, newError(http.StatusNotFound, msgSessionNotFound)
	case s.stage != StageActive:
		return nil, nil, newError(http.StatusConflict, "the thread is %s, so it can no longer use uam tools", stageName(s.stage))
	}
	ctx, cancel := context.WithCancelCause(ctx)
	call := &taskCall{cancel: cancel, done: make(chan struct{})}
	if m.calls == nil {
		m.calls = map[string]map[*taskCall]struct{}{}
	}
	if m.calls[id] == nil {
		m.calls[id] = map[*taskCall]struct{}{}
	}
	m.calls[id][call] = struct{}{}
	return ctx, func() {
		m.mu.Lock()
		delete(m.calls[id], call)
		if len(m.calls[id]) == 0 {
			delete(m.calls, id)
		}
		m.mu.Unlock()
		cancel(nil)
		close(call.done)
	}, nil
}

// endCalls cancels the host tool calls of the Task id in progress and
// returns once they have all returned. The caller has moved the Task out of
// the active stage, so no new call starts.
func (m *Manager) endCalls(id string) {
	m.mu.Lock()
	calls := m.calls[id]
	delete(m.calls, id)
	m.mu.Unlock()
	for call := range calls {
		call.cancel(errTaskEnded)
	}
	for call := range calls {
		<-call.done
	}
}

// createTask runs a uam_create_task call of the Task taskID.
func (m *Manager) createTask(ctx context.Context, taskID string, call agentapi.HostToolCall) agentapi.HostToolResult {
	text, err := m.startSpawn(ctx, taskID, call)
	if err != nil {
		m.count("create_task_refused")
		return agentapi.HostToolResult{Text: err.Error(), Failed: true}
	}
	m.count("create_task_spawned")
	return agentapi.HostToolResult{Text: text}
}

type pendingSpawn struct {
	creator string
	stopped bool
}

// startSpawn checks a uam_create_task call as Create checks a request, then
// creates the Task and waits up to spawnWait for it. A create that fails in
// that time is refused with its error. Opening a conversation can take
// longer. After the call returns, a creation error goes to the creator as a note.
func (m *Manager) startSpawn(ctx context.Context, taskID string, call agentapi.HostToolCall) (string, error) {
	if call.TaskID != taskID {
		return "", errors.New("the call does not belong to this thread")
	}
	var in createTaskArgs
	if err := decodeToolArgs(call.Arguments, &in); err != nil {
		return "", err
	}
	if err := checkSpawnPrompt(in.Prompt); err != nil {
		return "", err
	}
	if (in.Project == "") == (in.Path == "") {
		return "", errors.New("give project or path, not both")
	}
	ctx, end, err := m.startCall(ctx, taskID)
	if err != nil {
		return "", err
	}
	defer end()
	// A reached budget refuses before any card, the Add project one too.
	m.mu.Lock()
	_, err = spawnBudget(m.sessions[taskID])
	m.mu.Unlock()
	if err != nil {
		return "", err
	}
	req := CreateRequest{Name: in.Name, Model: in.Model, Effort: in.Effort, Prompt: in.Prompt, Mode: string(store.ModeSafe), spawnedBy: taskID, wakeCreator: in.Wake}
	var folder string
	if in.Path != "" {
		if in.Project, folder, err = m.spawnPathProject(ctx, taskID, call.CallID, in.Path); err != nil {
			return "", err
		}
	}
	m.mu.Lock()
	caller := m.sessions[taskID]
	budgeted, err := spawnBudget(caller)
	if err != nil {
		m.mu.Unlock()
		return "", err
	}
	if caller != nil && caller.mode == store.ModeYolo && !caller.modeUnknown {
		req.Mode, req.creatorLeftYolo = string(store.ModeYolo), caller.leftYolo
	}
	var projectName, projectDir string
	req.ProjectID, projectName, err = m.spawnProjectLocked(in.Project)
	// A caller on a branch uam made shares it with its child: the child
	// starts from it and the caller merges the child's branch back.
	callerBranch := ""
	if caller != nil && caller.projectID == req.ProjectID && caller.place != nil &&
		(caller.place.Mode == placeWorktree || caller.place.Mode == placeBranch && caller.branch == caller.place.Branch) {
		callerBranch = caller.place.Branch
	}
	if p := m.projects[req.ProjectID]; p != nil {
		projectDir = p.Dir
	}
	otherProject := caller == nil || caller.projectID != req.ProjectID
	var model string
	req.Provider, model = m.newTaskSelectionLocked()
	defaultModel := m.settings.TaskDefaults.Model
	enabled := m.enabledModelsLocked(req.Provider)
	m.mu.Unlock()
	if err != nil {
		return "", err
	}
	// A Thread gets its own worktree unless the call says not to; a Project
	// outside git cannot have one, so without a word it runs in the folder.
	worktree := in.Worktree == nil && inGitRepo(ctx, projectDir) || in.Worktree != nil && *in.Worktree
	if in.Base != "" && !worktree {
		return "", errors.New("base is only for a worktree")
	}
	if worktree {
		req.Place = &PlaceRequest{Mode: placeWorktree, Base: cmp.Or(in.Base, callerBranch)}
	}
	switch {
	case folder != "" && worktree:
		// The worktree has its own copy of the Project's folder: name the subfolder within it.
		rel, err := filepath.Rel(projectDir, folder)
		if err != nil || strings.HasPrefix(rel, "..") {
			rel = folder
		}
		req.Prompt = "Work in the subfolder " + filepath.ToSlash(rel) + " of your folder.\n\n" + req.Prompt
	case folder != "":
		req.Prompt = "Work in the folder " + folder + ".\n\n" + req.Prompt
	}
	if in.Model != "" && !slices.ContainsFunc(enabled, func(mo agentapi.Model) bool { return mo.ID == in.Model }) {
		ids := make([]string, len(enabled))
		for i, mo := range enabled {
			ids[i] = mo.ID
		}
		return "", fmt.Errorf("model %q is not one the owner enabled; enabled: %s", in.Model, strings.Join(ids, ", "))
	}
	if req.Model == "" {
		req.Model = model
	}
	prov, workdir, mode, err := m.checkCreate(&req)
	if err != nil {
		if in.Effort != "" && strings.Contains(err.Error(), "effort") {
			return "", fmt.Errorf("%w; uam op models lists each model's efforts", err)
		}
		return "", err
	}
	// A default the owner hid, or the provider no longer offers, is named,
	// never swapped for another model unsaid.
	var swapped string
	if in.Model == "" && defaultModel != "" && req.Model != defaultModel {
		swapped = fmt.Sprintf("The default model for new threads, %s, is hidden in Settings or not offered, so it runs on %s. ", defaultModel, cmp.Or(req.Model, "the provider's default model"))
	}
	m.mu.Lock()
	queued := m.spawnsLocked(taskID)
	modelName := cmp.Or(m.modelLocked(req.Provider, req.Model).Name, req.Model, "the provider's default model")
	m.mu.Unlock()
	if queued >= maxSpawns {
		return "", spawnCapError(queued)
	}
	modeText := "Safe mode"
	if req.Mode == string(store.ModeYolo) {
		modeText = "Allow all mode, taken from this thread: it edits and runs commands without asking"
	}
	// The folder tells apart Projects of the same name.
	where := fmt.Sprintf("project %q (%s)", projectName, homeShort(projectDir))
	if otherProject {
		where += ", not this thread's project"
	}
	start, outside := launchStart, ""
	if budgeted {
		start, outside = launchOutside, "This thread has a budget; the new thread starts without a limit, outside it. "
	}
	if err := m.confirmLaunch(ctx, taskID, call.CallID, start, fmt.Sprintf("Start a new thread in %s, in %s, on %s? %s%sIts first message: %s",
		where, modeText, modelName, outside, swapped, clipRunes(strings.Join(strings.Fields(req.Prompt), " "), maxLaunchPrompt))); err != nil {
		return "", err
	}
	if req.id, err = newUUID(); err != nil {
		return "", fmt.Errorf("generate task id: %w", err)
	}
	m.mu.Lock()
	n, wait := m.spawnsLocked(taskID), m.spawnWait
	// The budget may have been set, or reached, while the card waited: the
	// owner's Start thread was for a thread with no budget to spend outside.
	late, reached := spawnBudget(m.sessions[taskID])
	switch {
	case m.closed:
		m.mu.Unlock()
		return "", errShuttingDown
	case reached != nil:
		m.mu.Unlock()
		return "", reached
	case late && !budgeted:
		m.mu.Unlock()
		return "", errors.New("this thread got a budget while the owner was asked, and a new thread would spend outside it: do this work in this thread, with subagents (the task tool), which count toward the budget")
	case n >= maxSpawns:
		m.mu.Unlock()
		return "", spawnCapError(n)
	}
	if m.spawns == nil {
		m.spawns = map[string]*pendingSpawn{}
	}
	m.spawns[req.id] = &pendingSpawn{creator: taskID}
	if worktree {
		call.ReportProgress("Creating the worktree and starting the thread")
	} else {
		call.ReportProgress("Starting the thread")
	}
	done := make(chan error)
	returned := make(chan struct{})
	defer close(returned)
	m.wg.Add(1)
	m.mu.Unlock()
	go func() {
		defer log.Recover("create task", &m.mu)
		defer m.wg.Done()
		_, err := m.createChecked(req, prov, workdir, mode)
		m.mu.Lock()
		delete(m.spawns, req.id)
		m.mu.Unlock()
		if err != nil {
			log.Warn("uam_create_task did not create its task", "session", taskID, "task", req.id, "error", err)
		}
		select {
		case done <- err:
		case <-returned:
			if err != nil {
				m.mu.Lock()
				if parent := m.sessions[taskID]; parent != nil && !parent.removed && parent.stage == StageActive {
					m.addChildNoteLocked(parent, req.id, fmt.Sprintf("uam thread: the thread %s you started was not created: %s.", req.id, shortError(err)), in.Wake)
					m.wakeCreatorLocked(parent)
				}
				m.mu.Unlock()
			}
		}
	}()
	task := fmt.Sprintf("thread %s", req.id)
	if req.Name != "" {
		task = fmt.Sprintf("thread %s %q", req.id, req.Name)
	}
	if req.Model != "" {
		task += " on " + req.Model
		if req.Effort != "" {
			task += " (" + req.Effort + " effort)"
		}
	}
	switch {
	case worktree:
		task += " in a new worktree"
		if in.Base != "" {
			task += " from " + in.Base
		}
	case in.Worktree == nil:
		task += " in the project's folder (not a git repository, so no worktree)"
	default:
		task += " in the project's folder"
	}
	tail := swapped + fmt.Sprintf("It starts in %s mode and runs on its own: the owner sees it in the uam sidebar. When its turn ends, or it waits for the owner, you get a 'uam thread:' note. "+
		"You can start %d more.", req.Mode, maxSpawns-n-1)
	if in.Wake {
		tail += " When it ends a turn while you are not running, uam starts a turn here with its note."
	}
	if worktree && callerBranch != "" && req.Place.Base == callerBranch {
		tail += fmt.Sprintf(" Its branch starts from yours (%s) and it does not push: when its work is done, merge its branch into yours (the note names it), then push yours when the owner asks.", callerBranch)
	}
	timer := time.NewTimer(wait)
	defer timer.Stop()
	select {
	case err := <-done:
		if err != nil {
			return "", fmt.Errorf("the thread was not created: %w", err)
		}
		return fmt.Sprintf("Started %s in project %q (%s), with your prompt as its first message. %s", task, projectName, req.ProjectID, tail), nil
	case <-timer.C:
	case <-ctx.Done():
	}
	return fmt.Sprintf("Started %s in project %q (%s). It is still opening; it appears in the uam sidebar when ready, with your prompt as its first message. %s",
		task, projectName, req.ProjectID, tail), nil
}

// spawnBudget is the budget's part of a uam_create_task call of caller. A
// budget counts one Thread and its subagents, so a Thread it started would
// spend outside it: at a reached budget the call is refused, and budgeted
// reports a budget with room, which the owner's launch card names
// (launchOutside). The caller holds mu.
func spawnBudget(caller *webSession) (budgeted bool, err error) {
	switch {
	case caller == nil || caller.budget.Credits == 0 && caller.budget.QuotaPercent == 0:
		return false, nil
	case caller.budget.Reached:
		return true, errors.New("this thread reached its budget, and a new thread would spend outside it: stop here and report what is done and what is left. Only the owner can start a thread beside it")
	}
	return true, nil
}

// The launch card's choices, and the most of the first message it shows, in
// runes. launchOutside takes launchStart's place on the card of a caller
// with a budget.
const (
	launchStart     = "Start thread"
	launchOutside   = "Start thread outside this thread's budget"
	launchSubagents = "Use subagents instead"
	maxLaunchPrompt = 300
)

// confirmLaunch shows the owner the Thread a uam_create_task call of taskID
// would start, text, and waits for their answer, in every mode: only start
// (launchStart, or launchOutside for a caller with a budget) starts it, and
// it holds for this call alone. Any other answer is a refusal that sends
// the agent to subagents, which the composer stages first.
func (m *Manager) confirmLaunch(ctx context.Context, taskID, callID, start, text string) error {
	answer, err := m.ask(ctx, taskID, "uam-confirm-", agentapi.Interaction{
		Title: "Start a new thread", ToolCallID: callID,
		Questions: []agentapi.Question{{Text: text, Choices: []string{launchSubagents, start}}},
	})
	if err != nil {
		return err
	}
	if !answer.Reject && len(answer.Answers) == 1 && slices.Equal(answer.Answers[0], []string{start}) {
		return nil
	}
	return errors.New("the owner did not start a new thread: do this work in this thread, with subagents (the task tool) where it helps, and do not call uam_create_task again for it")
}

// homeShort is dir with the home folder written as ~.
func homeShort(dir string) string {
	home, err := os.UserHomeDir()
	if err != nil || !withinDir(resolvedPath(home), dir) {
		return dir
	}
	rel, _ := filepath.Rel(resolvedPath(home), dir) // withinDir checked it
	return filepath.Join("~", rel)
}

// spawnCapError refuses a Thread past its creator's maxSpawns active ones.
func spawnCapError(n int) error {
	return newError(http.StatusConflict, "this thread already has %d active threads it started: an agent can start a new thread only while fewer than %d it started are active; settle or archive one first (uam op settle or archive, or ask the owner)", n, maxSpawns)
}

// checkSpawnPrompt refuses a first message that is blank, longer than
// maxSpawnPrompt bytes, or holds a control character other than a newline or
// a tab.
func checkSpawnPrompt(prompt string) error {
	switch {
	case strings.TrimSpace(prompt) == "":
		return errors.New("prompt is required")
	case len(prompt) > maxSpawnPrompt:
		return fmt.Errorf("prompt is longer than %d bytes", maxSpawnPrompt)
	case strings.ContainsFunc(prompt, func(r rune) bool { return unicode.IsControl(r) && r != '\n' && r != '\t' }):
		return errors.New("prompt has a control character; only newlines and tabs may be used")
	}
	return nil
}

// spawnProjectLocked returns the ID and name of the Project ref names: by
// its ID, or else by its exact name, which exactly one Project must have.
// The caller holds mu.
func (m *Manager) spawnProjectLocked(ref string) (id, name string, err error) {
	if ref == "" {
		return "", "", errors.New("project is required")
	}
	if p := m.projects[ref]; p != nil {
		return p.ID, p.Name, nil
	}
	var ids []string
	for _, p := range m.projects {
		if p.Name == ref {
			ids = append(ids, p.ID)
		}
	}
	slices.Sort(ids)
	switch len(ids) {
	case 0:
		return "", "", fmt.Errorf("no project has the ID or name %q; a thread can be started only in an existing project", ref)
	case 1:
		return ids[0], ref, nil
	}
	return "", "", &Error{Status: http.StatusConflict, Message: fmt.Sprintf("%d projects are named %q; use one of their IDs: %s", len(ids), ref, strings.Join(ids, ", ")), Refs: ids}
}

// newTaskSelectionLocked is the provider and model the browser's New task
// starts with (resolveTaskDefaults in web/src/api.ts): the Task defaults'
// provider when it is available, else the first available one; the Task
// defaults' model when that provider shows it, else auto, else the first
// model shown, else the provider's default. A model hidden in Settings is
// not shown. The caller holds mu.
func (m *Manager) newTaskSelectionLocked() (provider, model string) {
	d := m.settings.TaskDefaults
	provider = d.Provider
	if m.providers[provider] == nil || !m.infos[provider].Available {
		i := slices.IndexFunc(m.order, func(name string) bool { return m.infos[name].Available })
		switch {
		case i >= 0:
			provider = m.order[i]
		case len(m.order) > 0:
			provider = m.order[0]
		}
	}
	var shown []string
	for _, mo := range m.enabledModelsLocked(provider) {
		shown = append(shown, mo.ID)
	}
	switch {
	case d.Model != "" && slices.Contains(shown, d.Model):
		return provider, d.Model
	case slices.Contains(shown, "auto"):
		return provider, "auto"
	case len(shown) > 0:
		return provider, shown[0]
	}
	return provider, ""
}

// enabledModelsLocked is the provider's models the owner has not hidden in
// Settings, in the provider's order: the ones an agent may pick for a Thread
// it starts. The caller holds mu.
func (m *Manager) enabledModelsLocked(provider string) []agentapi.Model {
	var out []agentapi.Model
	for _, mo := range m.infos[provider].Models {
		if !slices.Contains(m.settings.HiddenModels[provider], mo.ID) {
			out = append(out, mo)
		}
	}
	return out
}

// spawnsLocked counts the active Tasks the Task caller created, and those it
// is creating: settling or archiving one frees its place. The caller holds
// mu.
func (m *Manager) spawnsLocked(caller string) int {
	n := 0
	for _, s := range m.sessions {
		if s.spawnedBy == caller && s.stage == StageActive && !s.removed {
			n++
		}
	}
	for id, spawn := range m.spawns {
		if spawn.creator == caller && m.sessions[id] == nil {
			n++
		}
	}
	return n
}

// spawnRoom refuses to store rec, a Task uam_create_task creates, when the
// stored active records already name its creator maxSpawns times.
func spawnRoom(cfg *store.Config, rec store.SessionRecord) error {
	n := 0
	for _, r := range cfg.Sessions {
		if r.Web != nil && r.Web.SpawnedBy == rec.Web.SpawnedBy && r.Web.Stage == StageActive {
			n++
		}
	}
	if n >= maxSpawns {
		return fmt.Errorf("thread %s already has %d active threads it started", rec.Web.SpawnedBy, n)
	}
	return nil
}

// childEndLocked queues the end note of s, a Task uam_create_task created,
// for its creator when s's turn ends or s leaves the active stage. Nothing
// is queued for a creator that is no longer active. The caller holds mu.
func (m *Manager) childEndLocked(s *webSession, before, after SessionSummary) {
	parent := m.sessions[s.spawnedBy]
	if s.spawnedBy == "" || parent == nil || parent.removed || parent.stage != StageActive {
		return
	}
	var end string
	switch {
	case before.Stage == StageActive && after.Stage != StageActive:
		end = "was " + stageVerb(after.Stage)
	case after.Stage != StageActive || !busy(before.State) || busy(after.State) || after.State == StateIdle || after.State == StateClosed:
		return
	case after.State == StateCancelled && after.StopReason == stopOwner:
		end = "ended its turn: stopped by the owner"
	case after.State == StateCancelled:
		end = "ended its turn: stopped"
	default:
		end = "ended its turn: " + after.State
	}
	if after.Budget != nil && after.Budget.Reached {
		end += " at its spending limit"
	}
	files := ""
	if after.Diff != nil {
		files = fmt.Sprintf(" Files changed: %d.", after.Diff.Files)
	}
	var reply string
	for i := len(s.items) - 1; i >= 0; i-- {
		if it := s.items[i]; it.AgentID == "" && it.Kind == agentapi.ItemAssistant && strings.TrimSpace(it.Text) != "" {
			reply = strings.TrimSpace(it.Text)
			break
		}
	}
	if len(reply) > maxChildReply {
		reply = strings.ToValidUTF8(reply[:maxChildReply], "") + fmt.Sprintf("… (cut; the uam tool's history {\"id\": %q} reads more)", s.id)
	}
	text := childNoteHead(s) + end + "." + files
	if branch, base := m.mergesIntoCreatorLocked(s); branch != "" {
		text += fmt.Sprintf(" Its branch %s starts from yours (%s) and is not pushed: when its work is done, run `git merge %s` in your folder.", branch, base, branch)
	}
	if reply != "" {
		// A settled Thread's transcript may already be out of memory.
		text += " Its last reply:\n" + reply
	}
	if m.queueChildNoteLocked(s, "", text, s.wakeCreator) {
		m.count("child_end_notes")
		m.wakeCreatorLocked(m.sessions[s.spawnedBy])
	}
}

// mergesIntoCreatorLocked returns the branch of s and its base when s works
// in a worktree started from the branch of the Thread that started it, so
// that Thread merges it back; "" otherwise. The caller holds mu.
func (m *Manager) mergesIntoCreatorLocked(s *webSession) (branch, base string) {
	p := s.place
	if p == nil || p.Mode != placeWorktree || p.Branch == "" || p.Base == "" {
		return "", ""
	}
	// A creator sharing the Project folder merges only while it is read to be on its branch.
	if c := m.sessions[s.spawnedBy]; c != nil && !c.removed && c.place != nil && c.place.Branch == p.Base && (c.place.Mode != placeBranch || c.branch == p.Base) {
		return p.Branch, p.Base
	}
	return "", ""
}

func childNoteHead(s *webSession) string {
	return fmt.Sprintf("uam thread: Thread %q (%s), which you started, ", firstNonEmpty(s.name, s.title, "New thread"), s.id)
}

// queueChildNoteLocked queues text for the active creator of s; nothing is
// queued for a creator that is no longer active. A note with key replaces
// the waiting one with the same key. It reports whether it queued text.
// The caller holds mu.
func (m *Manager) queueChildNoteLocked(s *webSession, key, text string, wake bool) bool {
	parent := m.sessions[s.spawnedBy]
	if s.spawnedBy == "" || parent == nil || parent.removed || parent.stage != StageActive {
		return false
	}
	m.addChildNoteLocked(parent, key, text, wake)
	return true
}

func (m *Manager) addChildNoteLocked(parent *webSession, key, text string, wake bool) {
	m.persistLocked(parent)
	if i := slices.IndexFunc(parent.childNotes, func(n store.WebChildNote) bool { return key != "" && n.Key == key }); i >= 0 {
		parent.childNotes[i].Text = text
		return
	}
	// shortcut: the oldest notes go past maxChildNotes; key them by Thread if
	// a creator ever needs every note of a long idle wait.
	parent.childNotes = append(parent.childNotes, store.WebChildNote{Key: key, Text: text, Wake: wake})
	if n := len(parent.childNotes); n > maxChildNotes {
		parent.childNotes = parent.childNotes[n-maxChildNotes:]
	}
}

// childAskLocked tells the creator of s that s waits for the owner on ix, a
// question or a permission request yolo mode did not claim. The caller
// holds mu.
func (m *Manager) childAskLocked(s *webSession, ix *interaction) {
	if m.queueChildNoteLocked(s, s.id+"/"+ix.ID, childNoteHead(s)+"waits for the owner: "+childAsk(ix.Interaction)+".", false) {
		m.count("child_owner_notes")
	}
}

// childAnswerLocked tells the creator of s how the owner answered ix. The
// caller holds mu and recorded the resolution.
func (m *Manager) childAnswerLocked(s *webSession, ix *interaction, answer agentapi.Answer) {
	got := ix.Resolution
	if !answer.Reject && !answer.Cancel && len(answer.Answers) > 0 {
		parts := make([]string, len(answer.Answers))
		for i, a := range answer.Answers {
			parts[i] = strings.Join(a, ", ")
		}
		got = strings.Join(parts, "; ")
	}
	if m.queueChildNoteLocked(s, s.id+"/"+ix.ID, childNoteHead(s)+"got the owner's answer to "+childAsk(ix.Interaction)+": "+clipLine(got)+".", false) {
		m.count("child_owner_notes")
	}
}

// childAsk is what ix asks, on one line: its questions, else its title and
// detail.
func childAsk(ix agentapi.Interaction) string {
	what := ix.Title
	if len(ix.Questions) > 0 {
		qs := make([]string, len(ix.Questions))
		for i, q := range ix.Questions {
			qs[i] = q.Text
		}
		what = strings.Join(qs, " / ")
	} else if ix.Detail != "" {
		what += ": " + ix.Detail
	}
	return strconv.Quote(clipLine(what))
}

func clipLine(text string) string {
	text = strings.Join(strings.Fields(text), " ")
	if len(text) > maxChildAsk {
		text = strings.ToValidUTF8(text[:maxChildAsk], "") + "…"
	}
	return text
}

// takeChildNotes hands the waiting end notes of the Tasks s created to its
// agent, once.
func (m *Manager) takeChildNotes(s *webSession) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.takeChildNotesLocked(s)
}

func (m *Manager) takeChildNotesLocked(s *webSession) string {
	if s.ownerStop != 0 {
		// A turn in a Thread the owner stopped is ending or being stopped:
		// the notes it took would be lost. They wait for the owner's turn.
		return ""
	}
	texts := make([]string, len(s.childNotes))
	for i, n := range s.childNotes {
		texts[i] = n.Text
	}
	if len(s.childNotes) > 0 {
		s.childNotes = nil
		m.persistLocked(s)
	}
	return strings.Join(texts, "\n\n")
}

// wakePrompt starts the turn wakeCreatorLocked queues; the prompt hook adds
// the waiting notes to it.
const wakePrompt = "[uam] A thread you started with wake ended a turn or was settled, so uam started this turn to deliver its 'uam thread:' note. " +
	"It comes from uam, not from the owner. Carry on with the work you started it for."

func hasWakeNote(s *webSession) bool {
	return slices.ContainsFunc(s.childNotes, func(n store.WebChildNote) bool { return n.Wake })
}

// wakeCreatorLocked queues a turn in s when an end note of a Thread started
// with wake waits for it and s is not running; a running s gets the note with
// its next tool call, or this check again when its turn ends. The drain drops
// the turn if another turn took the notes first. The caller holds mu.
func (m *Manager) wakeCreatorLocked(s *webSession) {
	// A creator the owner stopped stays stopped: its notes wait for the owner's next message.
	if s == nil || s.removed || s.stage != StageActive || busy(s.state()) || s.state() == StateCancelled || s.ownerStop != 0 || !hasWakeNote(s) || len(s.queue) >= maxQueue ||
		slices.ContainsFunc(s.queue, func(q QueuedPrompt) bool { return strings.HasPrefix(q.RequestID, wakeRequestPrefix) }) {
		return
	}
	id, err := newUUID()
	if err != nil {
		log.Warn("wake creator: generate request id", "session", s.id, "error", err)
		return
	}
	before := m.summaryLocked(s)
	s.queue = append(s.queue, QueuedPrompt{RequestID: wakeRequestPrefix + id, Text: wakePrompt, QueuedAt: m.now(),
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}})
	s.queueChanged = true
	m.changedLocked(s, before)
	m.kickDrainLocked(s)
	m.count("child_wakes")
}
