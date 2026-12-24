package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// uam_create_task starts a Task in a Project or the Project of a folder.
// Only the main agent of an owner-started Task can call it. In Allow all,
// without a budget, no call shows a card (AllowAllLaunch), but in a turn that
// another Thread started or joined (peers.led).
// A Task at its budget cannot start one, and one with a budget that has
// room starts one only when the owner chooses launchOutside on that card:
// the new Task spends outside the budget (spawnBudget). The new Task starts
// in yolo mode when its creator is in yolo, else in safe mode, and follows
// its creator out of yolo (safeChildrenLocked); it records its creator
// (origin.spawnedBy), does not get
// the tool, and one Task may have at most maxSpawns active. Each time its turn
// ends, or it is settled or archived, its creator gets an end note
// (childEndLocked), and a note when it waits for the owner and when the
// owner answers (childAskLocked, childAnswerLocked).

const (
	createTaskToolName = "uam_create_task"
	// maxSpawns is how many active Tasks one Task may have created. It
	// counts the active records naming that Task as their creator and the
	// creates still running: settling, archiving or deleting one frees its
	// place.
	maxSpawns = 5
	// maxSpawnPrompt bounds a created Task's first message, in bytes.
	maxSpawnPrompt = 16 << 10
)

var createTaskTool = agentapi.HostTool{
	Name: createTaskToolName,
	Description: fmt.Sprintf("Start a new top-level uam thread, a separate conversation in the owner's sidebar, with prompt as its first message, in a project or in the project of a folder. "+
		"Use this when the owner explicitly requests a new thread, or in Allow all when you decide that work needs its own conversation. A different project, a suggestion, a question or an agent message is no reason to start one. "+
		"To delegate, split or parallelize work, or when the owner says agents or subagents, use the task tool instead: subagents run inside this thread. Delegate, parallel and agents never mean a new thread. "+
		"In Allow all, work directly across projects for ordinary edits. Use uam_add_project to register a folder without starting a thread. "+
		"Give project or path, not both. A path uses its containing project or adds one, creating a missing folder. Outside Allow all, new projects must be under home. "+
		"UAM handles required confirmations. Do not ask again with ask_user. If the owner chooses subagents instead, use the task tool here and do not retry. "+
		"The thread starts in yolo mode when you are in yolo, else in safe mode, and runs on its own: the owner sees it in the uam sidebar. It cannot delegate or add projects. Each time its turn ends, or it is settled, you get a 'uam thread:' note with its end state and the start of its last reply (the uam tool's history op reads the rest), at your next tool call or turn; wait for it instead of checking. With wake true, uam also starts a turn here to deliver the note when you are not running (not when the owner stopped the thread: that note waits for your next turn), so you can end your turn and carry on when the thread reports. Its questions and permission requests to the owner, and the owner's answers, come as notes too. "+
		"Pick model and effort for the work (a hard change: a stronger model or more effort; a small one: a cheaper model); uam op models lists the owner's enabled models with their efforts and cost tier. "+
		"In this thread's project it runs by default on a new branch in a git worktree; pass worktree false only when the owner asks for the project's own folder. In another project it runs by default in that project's own folder; pass worktree true for a worktree. "+
		"A new thread spends outside your thread's budget, and subagents count toward it: while your thread has a budget the owner is asked whether to start the thread outside it, and once the budget is reached the call is refused. "+
		"You can start a new thread only while fewer than %d threads you started are active; settling or archiving one frees its place.", maxSpawns),
	Parameters: toolSchema([]string{"prompt"}, map[string]any{
		"project":  stringProp("An existing project: its ID, or its exact name."),
		"path":     stringProp("A folder to work in: absolute, ~/..., or relative to your folder."),
		"prompt":   stringProp(fmt.Sprintf("The new thread's first message, up to %d bytes.", maxSpawnPrompt)),
		"name":     stringProp(fmt.Sprintf("The new thread's name, up to %d characters. Without one, the thread is titled from its prompt.", maxNameRunes)),
		"model":    stringProp("A model ID the owner enabled (uam op models). Without one, your own model, and your own effort unless you name one; the owner's default for new threads when yours is hidden."),
		"effort":   stringProp("A reasoning effort the model offers (uam op models). Without one, the model's default."),
		"worktree": map[string]any{"type": "boolean", "description": "In this thread's project, default true: the thread runs on a new branch in its own git worktree (a project outside git runs in its folder); false only when the owner asks for the project's own folder. In another project, default false: it runs in that project's own folder; true for a worktree."},
		"base":     stringProp("For the worktree: the branch or commit its new branch starts from. Without one, your own branch when you work on one in that project (the thread then does not push; you merge its branch into yours), else the newest default branch of origin; the project's current branch when that has commits origin's default branch lacks, or there is no origin. Pass HEAD for the project's current branch."),
		"wake":     map[string]any{"type": "boolean", "description": "Default false: its end notes wait for your next tool call or turn. true: when its turn ends or it is settled (not when the owner stopped it) and you are not running, uam starts a turn here with the note."},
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

// spawnLaunch is one uam_create_task call, from its checked arguments to the
// create of its Thread.
type spawnLaunch struct {
	call agentapi.HostToolCall
	in   createTaskArgs
	// caller is the Thread that asks, and dest what in.Path names.
	caller *webSession
	dest   agentDestination
	// req asks for the Thread; prov, workdir and mode are what its check found.
	req     CreateRequest
	prov    agentapi.Provider
	workdir string
	mode    store.Mode
	// projectName and projectDir are those of the Project the Thread goes to.
	// scratch is set for No Project, otherProject for one that is not the
	// caller's.
	projectName, projectDir string
	scratch, otherProject   bool
	// callerBranch is the branch uam made that the caller works on in that
	// Project, "" for none.
	callerBranch string
	worktree     bool
	models       spawnModels
	// modelNote says why the Thread runs on its model when the call did not
	// choose it, "" when there is nothing to say.
	modelNote string
	// budgeted is set when the caller has a budget with room, and skipCard when
	// the owner is not asked.
	budgeted, skipCard bool
	// others counts the caller's active Threads when this one got its place,
	// and wait is how long the call waits for the create.
	others int
	wait   time.Duration
}

// spawnModels are the models a call can choose from.
type spawnModels struct {
	enabled []agentapi.Model
	// preset is the model a Thread the owner starts gets, and wanted the one
	// Settings name for it, which can be hidden.
	preset, wanted string
	// creator and creatorEffort are the caller's own, "" when it runs on
	// another provider.
	creator, creatorEffort string
}

// startSpawn checks a uam_create_task call as Create checks a request, then
// creates the Task and waits up to spawnWait for it. A create that fails in
// that time is refused with its error. Opening a conversation can take
// longer. After the call returns, a creation error goes to the creator as a note.
func (m *Manager) startSpawn(ctx context.Context, taskID string, call agentapi.HostToolCall) (string, error) {
	in, err := spawnArgs(taskID, call)
	if err != nil {
		return "", err
	}
	ctx, end, err := m.startCall(ctx, taskID)
	if err != nil {
		return "", err
	}
	defer end()
	l := &spawnLaunch{call: call, in: in, req: CreateRequest{Name: in.Name, Model: in.Model, Effort: in.Effort, Prompt: in.Prompt, Mode: string(store.ModeSafe), spawnedBy: taskID, spawnCall: call.CallID, wakeCreator: in.Wake}}
	if in.Path != "" {
		if l.dest, err = m.agentProjectPath(ctx, call, in.Path, "", true); err != nil {
			return "", err
		}
	}
	if err := m.readSpawnCaller(ctx, l); err != nil {
		return "", err
	}
	if err := l.choosePlace(ctx); err != nil {
		return "", err
	}
	if err := l.chooseModel(); err != nil {
		return "", err
	}
	if l.prov, l.workdir, l.mode, err = m.checkCreateIn(&l.req, l.dest.pending); err != nil {
		if in.Effort != "" && strings.Contains(err.Error(), "effort") {
			return "", fmt.Errorf("%w; uam op models lists each model's efforts", err)
		}
		return "", err
	}
	if err := m.allowSpawn(ctx, l); err != nil {
		return "", err
	}
	if l.req.id, err = newUUID(); err != nil {
		return "", fmt.Errorf("generate task id: %w", err)
	}
	if err := m.reserveSpawn(ctx, l); err != nil {
		return "", err
	}
	done := make(chan error)
	returned := make(chan struct{})
	defer close(returned)
	go m.createSpawn(l, done, returned)
	return m.awaitSpawn(ctx, l, done)
}

// spawnArgs reads the arguments of a uam_create_task call of the Task taskID,
// and refuses what needs no look at the Threads.
func spawnArgs(taskID string, call agentapi.HostToolCall) (createTaskArgs, error) {
	var in createTaskArgs
	if call.TaskID != taskID {
		return in, errors.New("the call does not belong to this thread")
	}
	if err := decodeToolArgs(call.Arguments, &in); err != nil {
		return in, err
	}
	if err := checkSpawnPrompt(in.Prompt); err != nil {
		return in, err
	}
	if in.Project == "" && in.Path == "" {
		return in, errors.New("give a project or a path")
	}
	if in.Project != "" && in.Path != "" {
		return in, errors.New("give project or path, not both")
	}
	return in, nil
}

// readSpawnCaller checks that the caller may start a Thread, and reads what
// this one takes from it: the mode, the Project, the branch or the folder they
// share, and the models.
func (m *Manager) readSpawnCaller(ctx context.Context, l *spawnLaunch) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	caller, _, err := m.projectToolCallerLocked(ctx, l.call, true)
	if err != nil {
		return err
	}
	l.caller = caller
	allowAll := caller.allowAllOwnerAgent(l.call.AgentID)
	if allowAll {
		l.req.Mode, l.req.creatorLeftYolo = string(store.ModeYolo), caller.modeChange.leftYolo
	}
	if pending := l.dest.pending; pending != nil {
		if !allowAll || caller.modeChange.leftYolo != l.dest.leftYolo {
			return errors.New("the thread left Allow all before the project was added")
		}
		l.projectName, l.projectDir = pending.Name, pending.Dir
	} else if l.req.ProjectID, l.projectName, err = m.spawnProjectLocked(cmp.Or(l.dest.id, l.in.Project)); err != nil {
		return err
	}
	l.otherProject = caller.projectID != l.req.ProjectID
	// A caller on a branch uam made shares it with its child: the child
	// starts from it and the caller merges the child's branch back.
	if place := caller.folder.place; !l.otherProject && place != nil && (place.Mode == placeWorktree || place.Mode == placeBranch && caller.folder.branch == place.Branch) {
		l.callerBranch = place.Branch
	}
	if p := m.projects[l.req.ProjectID]; p != nil {
		l.projectDir, l.scratch = p.Dir, p.Scratch
	}
	if l.scratch && !l.otherProject {
		l.req.sameWorkdir = caller.workdir // a No Project caller shares its folder
	}
	l.req.Provider, l.models.preset = m.newTaskSelectionLocked()
	l.models.wanted = m.settings.TaskDefaults.Model
	l.models.enabled = m.enabledModelsLocked(l.req.Provider)
	if caller.provider == l.req.Provider {
		l.models.creator, l.models.creatorEffort = caller.model, caller.effort
	}
	return nil
}

// choosePlace decides whether the Thread gets a worktree, and names the folder
// of in.Path in its first message.
func (l *spawnLaunch) choosePlace(ctx context.Context) error {
	// A Thread in its creator's Project gets its own worktree unless the
	// call says not to; one in another Project runs in that Project's folder
	// unless the call asks for one, so its change lands where that Project
	// is used. A Project outside git cannot have one, so without a word it
	// runs in the folder. No Project never has one.
	asked := l.in.Worktree
	if l.scratch && asked != nil && *asked {
		return errors.New("a thread in No Project cannot have a worktree")
	}
	l.worktree = !l.scratch && (asked == nil && !l.otherProject && inGitRepo(ctx, l.projectDir) || asked != nil && *asked)
	if l.in.Base != "" && !l.worktree {
		return errors.New("base is only for a worktree")
	}
	if l.worktree {
		l.req.Place = &PlaceRequest{Mode: placeWorktree, Base: cmp.Or(l.in.Base, l.callerBranch), here: !l.otherProject}
	}
	folder := l.dest.folder
	switch {
	case folder != "" && l.worktree:
		// The worktree has its own copy of the Project's folder: name the subfolder within it.
		rel, err := filepath.Rel(l.projectDir, folder)
		if err != nil || strings.HasPrefix(rel, "..") {
			rel = folder
		}
		l.req.Prompt = "Work in the subfolder " + filepath.ToSlash(rel) + " of your folder.\n\n" + l.req.Prompt
	case folder != "":
		l.req.Prompt = "Work in the folder " + folder + ".\n\n" + l.req.Prompt
	}
	return nil
}

// chooseModel sets the Thread's model and effort. A Thread the agent names no
// model for, or its creator's own model, runs on its creator's model and
// effort while the owner still shows that model; else on the New threads
// default, as one the owner starts, and modelNote says so.
func (l *spawnLaunch) chooseModel() error {
	in, models := l.in, l.models
	enabled := func(id string) bool {
		return slices.ContainsFunc(models.enabled, func(mo agentapi.Model) bool { return mo.ID == id })
	}
	if in.Model != "" && !enabled(in.Model) {
		ids := make([]string, len(models.enabled))
		for i, mo := range models.enabled {
			ids[i] = mo.ID
		}
		return fmt.Errorf("model %q is not one the owner enabled; enabled: %s", in.Model, strings.Join(ids, ", "))
	}
	// Naming the creator's own model counts as not naming one: its effort comes along too.
	inherited := (in.Model == "" || in.Model == models.creator) && models.creator != "" && enabled(models.creator)
	if inherited {
		l.req.Model = models.creator
		if in.Effort == "" {
			l.req.Effort = models.creatorEffort
		}
	}
	if l.req.Model == "" {
		l.req.Model = models.preset
	}
	// The creator's model, or a default, that the owner hid or the provider
	// no longer offers is named, never swapped for another model unsaid.
	switch {
	case inherited && in.Effort != "":
		l.modelNote = "It runs on this thread's model. "
	case inherited:
		l.modelNote = "It runs on this thread's model and effort. "
	case in.Model == "" && models.creator != "":
		l.modelNote = fmt.Sprintf("This thread's model, %s, is hidden in Settings or not offered, so it runs on %s. ", models.creator, cmp.Or(l.req.Model, "the provider's default model"))
	case in.Model == "" && models.wanted != "" && l.req.Model != models.wanted:
		l.modelNote = fmt.Sprintf("The default model for new threads, %s, is hidden in Settings or not offered, so it runs on %s. ", models.wanted, cmp.Or(l.req.Model, "the provider's default model"))
	}
	return nil
}

// allowSpawn asks the owner whether the Thread may start, unless Allow all and
// Settings let this caller start it by itself.
func (m *Manager) allowSpawn(ctx context.Context, l *spawnLaunch) error {
	m.mu.Lock()
	// The budget may have been set, or reached, while git was asked.
	budgeted, err := spawnBudget(l.caller)
	if err != nil {
		m.mu.Unlock()
		return err
	}
	l.budgeted = budgeted
	// An Add project confirmation promises a separate launch decision.
	l.skipCard = m.launchesFreeLocked(l.caller) && !l.dest.asked && !budgeted && l.mode == store.ModeYolo && l.caller.allowAllOwnerAgent(l.call.AgentID) && l.caller.modeChange.leftYolo == l.req.creatorLeftYolo
	modelName := cmp.Or(m.modelLocked(l.req.Provider, l.req.Model).Name, l.req.Model, "the provider's default model")
	m.mu.Unlock()
	if l.skipCard {
		return nil
	}
	start := launchStart
	if budgeted {
		start = launchOutside
	}
	// A Thread in another Project, excluding No Project.
	crossProject := l.otherProject && !l.scratch
	return m.confirmLaunch(ctx, l.call.TaskID, l.call.CallID, start, l.cardText(modelName), crossProject)
}

// cardText is what the launch card asks: where the Thread runs, in which mode,
// on which model, and its first message.
func (l *spawnLaunch) cardText(modelName string) string {
	mode := "Safe mode"
	if l.req.Mode == string(store.ModeYolo) {
		mode = "Allow all mode, taken from this thread. UAM approves eligible requests within the new thread's scope"
	}
	// The folder tells apart Projects of the same name.
	where := fmt.Sprintf("project %q (%s)", l.projectName, homeShort(l.projectDir))
	if l.dest.pending != nil {
		where += ", adding the project and creating its folder if missing"
	}
	if l.otherProject {
		where += ", not this thread's project"
	}
	switch {
	case l.worktree:
		where += ", in a new worktree"
	case l.req.sameWorkdir != "":
		where += ", in this thread's folder"
	case l.scratch:
		where += ", in a new folder of its own"
	default:
		where += ", in the shared Project folder"
	}
	outside := ""
	if l.budgeted {
		outside = "This thread has a budget; the new thread starts without a limit, outside it. "
	}
	return fmt.Sprintf("Start a new thread in %s, in %s, on %s? %s%sIts first message: %s",
		where, mode, modelName, outside, l.modelNote, clipRunes(strings.Join(strings.Fields(l.req.Prompt), " "), maxLaunchPrompt))
}

// checkLaunchLocked looks again at what the owner may have changed since. The
// budget may have been set, or reached, while the card waited: the owner's
// Start thread was for a thread with no budget to spend outside. The caller
// holds mu.
func (m *Manager) checkLaunchLocked(ctx context.Context, l *spawnLaunch) error {
	current, late, err := m.launchCallerLocked(ctx, l.call)
	switch {
	case err != nil:
		return err
	case late && !l.budgeted:
		return errors.New("this thread got a budget meanwhile, and a new thread would spend outside it: do this work in this thread, with subagents (the task tool), which count toward the budget")
	case l.skipCard && !m.launchesFreeLocked(current),
		(l.skipCard || l.dest.pending != nil) && (!current.allowAllOwnerAgent(l.call.AgentID) || current.modeChange.leftYolo != l.req.creatorLeftYolo):
		return errors.New("what this thread may start changed meanwhile. If the thread is still needed, call uam_create_task again: the owner is asked then")
	}
	return nil
}

// reserveSpawn takes a place under the caller's cap for the Thread, and adds
// the Project that waited for the launch. The place is taken before anything
// is made, so a call past the cap makes nothing. The create counts in m.wg
// from here on: the caller starts createSpawn.
func (m *Manager) reserveSpawn(ctx context.Context, l *spawnLaunch) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	l.others, l.wait = m.spawnsLocked(l.call.TaskID), m.spawnWait
	if err := m.checkLaunchLocked(ctx, l); err != nil {
		return err
	}
	if l.others >= maxSpawns {
		return spawnCapError(l.others)
	}
	if m.spawns == nil {
		m.spawns = map[string]*pendingSpawn{}
	}
	m.spawns[l.req.id] = &pendingSpawn{creator: l.call.TaskID}
	if l.dest.pending != nil {
		m.mu.Unlock()
		id, err := m.registerAgentProject(l.projectDir, l.projectName)
		m.mu.Lock()
		l.req.ProjectID = id
		if err == nil {
			err = m.checkLaunchLocked(ctx, l)
		}
		if err != nil {
			delete(m.spawns, l.req.id)
			return err
		}
	}
	if l.worktree {
		l.call.ReportProgress("Creating the worktree and starting the thread")
	} else {
		l.call.ReportProgress("Starting the thread")
	}
	m.wg.Add(1)
	return nil
}

// createSpawn creates the Thread that reserveSpawn made a place for, and gives
// the outcome to done. Once the call has returned, a failure goes to the
// creator as a note.
func (m *Manager) createSpawn(l *spawnLaunch, done chan<- error, returned <-chan struct{}) {
	defer log.Recover("create task", &m.mu)
	defer m.wg.Done()
	change, err := m.awaitChange()
	if err == nil {
		defer change()
		// A backup can have held it for long, and the call has then returned.
		m.mu.Lock()
		err = m.checkLaunchLocked(m.ctx, l)
		m.mu.Unlock()
	}
	if err == nil {
		_, err = m.createChecked(l.req, l.prov, l.workdir, l.mode)
	}
	m.mu.Lock()
	delete(m.spawns, l.req.id)
	m.mu.Unlock()
	if err != nil {
		log.Warn("uam_create_task did not create its task", "thread", l.call.TaskID, "child", l.req.id, "error", err)
	}
	select {
	case done <- err:
	case <-returned:
		if err != nil {
			m.tellSpawnFailed(l, err)
		}
	}
}

// tellSpawnFailed notes for the creator, if it is still active, that its Thread
// was not created.
func (m *Manager) tellSpawnFailed(l *spawnLaunch, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if parent := m.sessions[l.call.TaskID]; parent != nil && !parent.removed && parent.stage == StageActive {
		m.addChildNoteLocked(parent, store.WebChildNote{Key: l.req.id, Text: fmt.Sprintf("uam thread: the thread %s you started was not created: %s.", l.req.id, shortError(err)), Wake: l.in.Wake, Thread: l.req.id, End: "not created"})
		m.wakeCreatorLocked(parent)
	}
}

// awaitSpawn waits up to l.wait for the create to end, and returns what the
// agent is told: the Thread runs, or it still opens.
func (m *Manager) awaitSpawn(ctx context.Context, l *spawnLaunch, done <-chan error) (string, error) {
	task, tail := l.startedThread(), l.afterStart()
	timer := time.NewTimer(l.wait)
	defer timer.Stop()
	select {
	case err := <-done:
		if err != nil {
			return "", fmt.Errorf("the thread was not created: %w", err)
		}
		m.mu.Lock()
		if s := m.sessions[l.req.id]; s != nil && m.waitsLocked(s) {
			tail = "It waits to start until fewer threads work. " + tail
		}
		m.mu.Unlock()
		return fmt.Sprintf("Started %s in project %q (%s), with your prompt as its first message. %s", task, l.projectName, l.req.ProjectID, tail), nil
	case <-timer.C:
	case <-ctx.Done():
	}
	return fmt.Sprintf("Started %s in project %q (%s). It is still opening; it appears in the uam sidebar when ready, with your prompt as its first message. %s",
		task, l.projectName, l.req.ProjectID, tail), nil
}

// startedThread names the Thread for the agent, with its model and where it
// runs.
func (l *spawnLaunch) startedThread() string {
	task := fmt.Sprintf("thread %s", l.req.id)
	if l.req.Name != "" {
		task = fmt.Sprintf("thread %s %q", l.req.id, l.req.Name)
	}
	if l.req.Model != "" {
		task += " on " + l.req.Model
		if l.req.Effort != "" {
			task += " (" + l.req.Effort + " effort)"
		}
	}
	switch {
	case l.worktree:
		task += " in a new worktree"
		if l.in.Base != "" {
			task += " from " + l.in.Base
		}
	case l.in.Worktree == nil && l.otherProject:
		task += " in the project's own folder (another project; pass worktree true for a worktree)"
	case l.in.Worktree == nil:
		task += " in the project's folder (not a git repository, so no worktree)"
	default:
		task += " in the project's folder"
	}
	return task
}

// afterStart tells the agent what it hears of the Thread, how many more it can
// start, and what to do with the Thread's branch.
func (l *spawnLaunch) afterStart() string {
	tail := l.modelNote + fmt.Sprintf("It starts in %s mode and runs on its own: the owner sees it in the uam sidebar. When its turn ends, or it waits for the owner, you get a 'uam thread:' note. "+
		"You can start %d more.", l.req.Mode, maxSpawns-l.others-1)
	if l.in.Wake {
		tail += " When it ends a turn while you are not running, uam starts a turn here with its note (not when the owner stopped it)."
	}
	if l.worktree && l.callerBranch != "" && l.req.Place.Base == l.callerBranch {
		tail += fmt.Sprintf(" Its branch starts from yours (%s) and it does not push: verify its work. Merge or push only as authorized by the owner.", l.callerBranch)
	}
	return tail
}

// projectToolCallerLocked checks authority and limits before adding a
// Project or launching a Thread, including after an approval. The caller holds mu.
func (m *Manager) projectToolCallerLocked(ctx context.Context, call agentapi.HostToolCall, launch bool) (*webSession, bool, error) {
	caller, err := m.ownerCallerLocked(ctx, call)
	if err != nil {
		return nil, false, err
	}
	if !launch {
		if caller.budget.limit.Reached {
			return nil, false, errors.New("this thread reached its budget before the project was added")
		}
		return caller, false, nil
	}
	if n := m.spawnsLocked(call.TaskID); n >= maxSpawns {
		return nil, false, spawnCapError(n)
	}
	return m.launchCallerLocked(ctx, call)
}

// launchCallerLocked is projectToolCallerLocked for a launch that has its
// place under the cap. The caller holds mu.
func (m *Manager) launchCallerLocked(ctx context.Context, call agentapi.HostToolCall) (*webSession, bool, error) {
	caller, err := m.ownerCallerLocked(ctx, call)
	if err != nil {
		return nil, false, err
	}
	budgeted, err := spawnBudget(caller)
	if err != nil {
		return nil, false, err
	}
	return caller, budgeted, nil
}

// spawnBudget is the budget's part of a uam_create_task call of caller. A
// budget counts one Thread and its subagents, so a Thread it started would
// spend outside it: at a reached budget the call is refused, and budgeted
// reports a budget with room, which the owner's launch card names
// (launchOutside). The caller holds mu.
func spawnBudget(caller *webSession) (budgeted bool, err error) {
	switch {
	case caller == nil || !caller.budget.limit.Reached && caller.budget.limit.Credits == 0 && caller.budget.limit.QuotaPercent == 0:
		return false, nil
	case caller.budget.limit.Reached:
		return true, errors.New("this thread reached its budget, and a new thread would spend outside it: stop here and report what is done and what is left. Only the owner can start a thread beside it")
	}
	return true, nil
}

// The launch card's choices, and the most of the first message it shows, in
// runes. launchOutside takes launchStart's place on the card of a caller
// with a budget. launchDecline takes launchSubagents' place on the card of
// a Thread in another Project, whose work subagents here may not do.
const (
	launchStart     = "Start thread"
	launchOutside   = "Start thread outside this thread's budget"
	launchSubagents = "Use subagents instead"
	launchDecline   = "Decline"
	maxLaunchPrompt = 300
)

// confirmLaunch shows the owner the Thread a uam_create_task call of taskID
// would start, text, and waits for their answer when required. Only start
// (launchStart, or launchOutside for a caller with a budget) starts it, and
// it holds for this call alone. Only an explicit choice of launchSubagents
// directs the caller to delegate locally. A rejection authorizes nothing.
func (m *Manager) confirmLaunch(ctx context.Context, taskID, callID, start, text string, crossProject bool) error {
	refuse := launchSubagents
	if crossProject {
		refuse = launchDecline
	}
	answer, err := m.ask(ctx, taskID, "uam-confirm-", agentapi.Interaction{
		Title: "Start a new thread", ToolCallID: callID,
		Questions: []agentapi.Question{{Text: text, Choices: []string{refuse, start}}},
	})
	if err != nil {
		return err
	}
	if !answer.Reject && len(answer.Answers) == 1 && slices.Equal(answer.Answers[0], []string{start}) {
		return nil
	}
	if answer.Reject || !crossProject && (len(answer.Answers) != 1 || !slices.Equal(answer.Answers[0], []string{launchSubagents})) {
		return errors.New("the owner declined the launch. Do not retry or delegate this work another way")
	}
	if crossProject {
		return errors.New("the owner declined starting a thread in the other project: do not make this change yourself, in this thread or with subagents, and do not call uam_create_task again for it; say in your reply that it was not done")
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

// spawnsLocked counts the active Tasks the Task caller created, and those it
// is creating: settling or archiving one frees its place. The caller holds
// mu.
func (m *Manager) spawnsLocked(caller string) int {
	n := 0
	for _, s := range m.sessions {
		if s.origin.spawnedBy == caller && s.stage == StageActive && !s.removed {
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
