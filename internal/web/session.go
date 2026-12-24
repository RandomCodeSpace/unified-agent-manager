package web

import (
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// webSession is the record of one Thread. Its own fields say what the Thread
// is; what belongs to one subject is a part, with its type and its comment in
// the file of that subject:
//
//	queue       queue.go              the messages that wait
//	limit       thread_limit.go       its place among the Threads that work
//	sends       sent_prompt.go        the messages on their way to the agent
//	nextTurn    turn_timing.go        what the turn that a send starts will be
//	turn        turn_timing.go        the running or last turn
//	todos       turn_todos.go         the todo lists of its turns
//	stop        cancel.go             who stopped it, and what that holds back
//	asks        answer.go             what waits for the owner
//	modeChange  mode.go               how its permission mode came to be
//	execution   autopilot.go          interactive, plan or autopilot
//	items       items.go              the transcript that is held
//	history     history.go            how far the transcript was read
//	subagents   subagents.go          its subagents and background tasks
//	folder      worktrees.go          its worktree, branch and merge request
//	files       task_changes.go       the files it changed
//	hints       repeat_hints.go       what the hints to the agent know
//	origin      create.go             where it came from
//	family      create_task.go        its creator, and the Threads it started
//	peers       messages.go           the messages between Threads
//	resume      resume.go             what a restart of uam cut
//	retry       failure_retry.go      the next try of a failed turn
//	loops       ci_loop.go            the check gate, the CI and the review loop
//	ship        ship.go               the owner's Ship
//	budget      budget.go             its spending limit and wrap-up
//	usage       usage.go              what it used
//	compaction  compact_first.go      the compaction of its conversation
//	settle      settle_suggestion.go  when and why it settled, or may
//	titles      titles.go             how it gets its title
//	assist      assist.go             the outcome line and the suggested reply
//	memory      memory.go             the notes that outlive a compaction
//	plan        plan.go               the file and the reviews of its plan
//	skills      skills_loaded.go      the skills it may load and those it did
//	mcp         mcp_status.go         its MCP servers
type webSession struct {
	// op serializes provider-facing operations on this session. It is never
	// taken while holding Manager.mu.
	op sync.Mutex

	// No Project reruns and child Threads share the source's folder.
	// Each holds a read lock through registration. Delete needs it exclusively.
	scratchUse sync.RWMutex

	// imageMu serializes storing tool images, so an image the live stream
	// and the history both carry is stored once. It is taken before
	// Manager.mu, never while holding it.
	imageMu sync.Mutex

	// artifactMu serializes publishing, deleting and copying the Thread's
	// artifacts. It is taken before Manager.mu.
	artifactMu sync.Mutex

	// Everything below is guarded by Manager.mu, also in the parts.
	id          string
	projectID   string
	provider    string
	model       string
	effort      string
	contextSize string
	agent       string   // custom agent ID; "" is the provider's default
	style       string   // the Thread's output style name; "" is its Project's
	directories []string // Immutable owner grants, saved independently of turn state.
	// openStyle is the style text the open conversation was given.
	openStyle string
	name      string
	title     string
	// mode is safe, yolo or assisted: a yolo Task's permission requests are
	// allowed once without asking; an assisted Task's are when the
	// provider's assisted review by assistedApprovalModel approves them.
	mode    store.Mode
	workdir string
	// realWorkdir is workdir with symbolic links resolved, or "" when the same.
	realWorkdir string
	convID      string
	createdAt   time.Time
	updatedAt   time.Time
	// base is the state of the turn or the conversation, which state joins
	// with what waits for the owner. detail says more of it, and failKind is
	// the provider's category for the error in detail
	// (SessionSummary.FailureKind); "" when the state has none.
	base     string
	detail   string
	failKind agentapi.ErrorKind
	// stage is StageActive, StageSettled or StageArchived.
	stage      string
	archivedAt time.Time
	// pinned keeps the active Task in the sidebar's Pinned section. Setting
	// it is not activity, so it is not part of persistKey.
	pinned bool
	// removed is set once the session was deleted; operations waiting on op
	// must not act on it.
	removed bool

	conv agentapi.Conversation
	// gen identifies the current conversation; events from an older one are
	// ignored.
	gen     uint64
	opening chan struct{}
	// activeAt is when the open conversation last had an event, work or a
	// viewer; zero until the idle sweep first sees it.
	activeAt time.Time
	// eventAt is the last provider event, to the minute.
	eventAt time.Time
	sandbox *agentapi.SandboxState
	// schedules is the open conversation's native schedule display
	// metadata; replaced whole, never persisted.
	schedules *agentapi.ScheduleSnapshot
	// asking is set while an aside question waits for its answer (aside.go);
	// not persisted.
	asking bool
	// rewind is the latest native rewind receipt (rewind.go).
	rewind *store.WebRewind
	// decideTold records the last Allow all prompt note.
	decideTold bool
	// uploads are the Task's stored attachments and tool images by ID.
	uploads map[string]*upload
	// artifacts counts the pages the Thread published (artifacts.go);
	// artifactsRevision counts their changes since uam started.
	artifacts, artifactsRevision int
	// unseenEnd is set when the Task's turn ended while no visible page
	// showed it, until one does (noteEndLocked). It survives a restart.
	unseenEnd bool
	// finishedHold is the Finished notice that waits for a turn Copilot may
	// start once the last background task ended (notify.go); nil otherwise.
	finishedHold *time.Timer

	persisted persistKey

	queue      threadQueue
	limit      threadLimit
	sends      threadSends
	nextTurn   threadNextTurn
	turn       threadTurn
	todos      threadTodos
	stop       threadStop
	asks       threadAsks
	modeChange threadModeChange
	execution  threadExecution
	items      threadItems
	history    threadHistory
	subagents  threadSubagents
	folder     threadFolder
	files      threadChangedFiles
	hints      threadHints
	origin     threadOrigin
	family     threadFamily
	peers      threadPeers
	resume     threadResume
	retry      threadRetry
	loops      threadLoops
	ship       threadShip
	budget     threadBudget
	usage      threadUsage
	compaction threadCompaction
	settle     threadSettle
	titles     threadTitles
	assist     threadAssist
	memory     threadMemory
	plan       threadPlan
	skills     threadSkills
	mcp        threadMCP
}

type interaction struct {
	agentapi.Interaction
	// answering is set while this service's answer is with the provider, so
	// a concurrent second answer is refused instead of racing it.
	answering bool
	// yolo is set once yolo mode, or an approving assisted review when
	// assisted is also set, claimed the interaction; it no longer waits for
	// the user.
	yolo, assisted bool
	// switched is set on a request yolo mode claimed because the owner
	// switched the Thread to Allow all while it waited.
	switched    bool
	autoRetried bool
	// shipped is set when the owner's Ship allowed it, and ship is what its
	// limits say of the command (ship.go).
	shipped bool
	ship    *shipVerdict
	// ownerDenied is set while the owner's Deny of this permission request is
	// given, and stays once it is.
	ownerDenied bool
	// told is set once the creator of a started Thread was told the owner
	// has this request (childAskLocked).
	told bool
	// gate is what decided on this permission request: why the owner is asked,
	// or what allowed it (decideLocked).
	gate string
	// reply is set on a question uam itself asks (owner_confirm.go): the
	// answer goes to it instead of the provider, and expiry closes it.
	reply chan agentapi.Answer
}

// claimed reports whether ix does not wait for the user although it is
// pending: uam answers it (yolo), or still finds out whether a Ship allows it.
func (ix *interaction) claimed() bool {
	return ix.yolo || ix.judged()
}

// public is ix as a browser sees it: Auto says uam is answering it.
func (ix *interaction) public() agentapi.Interaction {
	out := ix.Interaction
	out.Auto = ix.claimed() && ix.State == agentapi.InteractionPending
	return out
}

// persistKey is the durable part of a session; sessions.json is written only
// when it changes, never per streamed token.
type persistKey struct {
	timingRevision                                                                                                   uint64
	commandResult                                                                                                    *agentapi.CommandResult
	turn, detail, name, convID, reqID, reqStatus, commandLedger, projectID, model, effort, contextSize, title, stage string
	mode                                                                                                             store.Mode
	modeInherited                                                                                                    bool
	settledAt, archivedAt                                                                                            time.Time
	settledBy                                                                                                        string
	reqError                                                                                                         string
	outcome                                                                                                          string
	stopReason                                                                                                       string
	failKind                                                                                                         agentapi.ErrorKind
	retry                                                                                                            *FailureRetry // never changed once set
	budget                                                                                                           store.Budget
	handoff                                                                                                          store.WebHandoff
	agent                                                                                                            string
	style                                                                                                            string
	skills                                                                                                           string // skillsKey
	place                                                                                                            store.WebPlace
	work                                                                                                             *store.WebWork // runningWork
}

// activity is k without what the Task did not do: its settings, the outcome
// line, which only follows the turn state, the branch taking the title, and
// a subagent starting or ending.
func (k persistKey) activity() persistKey {
	k.model, k.effort, k.contextSize, k.agent, k.style, k.skills = "", "", "", "", "", ""
	k.mode, k.modeInherited, k.budget = "", false, store.Budget{}
	k.outcome, k.place, k.work = "", store.WebPlace{}, nil
	return k
}

func newSession(id, provider, name, workdir, convID string, created time.Time) *webSession {
	real, err := filepath.EvalSymlinks(workdir)
	if err != nil || real == filepath.Clean(workdir) {
		real = ""
	}
	return &webSession{
		id: id, provider: provider, name: name, workdir: workdir, realWorkdir: real, convID: convID,
		createdAt: created, updatedAt: created, base: StateIdle, mode: store.ModeSafe, turn: threadTurn{activeTiming: -1},
		items: threadItems{index: map[string]int{}}, asks: threadAsks{index: map[string]*interaction{}}, subagents: threadSubagents{index: map[string]*agentapi.Subagent{}},
	}
}

// stopping reports whether a turn the owner's Stop covers still runs: the
// one it was for, or one stopped for starting under it. What the owner
// answers or resumes meanwhile does not lift the Stop.
func (s *webSession) stopping() bool {
	return s.stop.ownerSeq != 0 && s.turn.provRunning && s.turn.provGen == s.gen && s.turn.provCount <= s.stop.turn
}

func (s *webSession) setBase(state, detail string) {
	s.base = state
	s.detail = detail
	s.failKind = "" // it describes the detail just replaced
	s.resume.interruptedAt = time.Time{}
	s.turn.seq++
	s.withdrawApprovalLocked()
	s.asks.declined = nil
}

// openCompactAt is the open conversation's compaction threshold in
// percent; 0 while none is open.
func (s *webSession) openCompactAt() int {
	if s.conv == nil {
		return 0
	}
	return s.compaction.at
}

func (s *webSession) pendingKinds() (permissions, questions int) {
	for _, ix := range s.asks.all {
		if ix.State != agentapi.InteractionPending || ix.claimed() {
			continue
		}
		if ix.Kind == agentapi.InteractionPermission {
			permissions++
		} else {
			questions++
		}
	}
	return permissions, questions
}

// state derives the reported state: opening or setting up the worktree wins,
// then pending permission, then pending question, then the turn/lifecycle
// state.
func (s *webSession) state() string {
	if s.opening != nil || s.folder.setup != nil {
		return StateStarting
	}
	permissions, questions := s.pendingKinds()
	switch {
	case permissions > 0:
		return StateAwaitingPermission
	case questions > 0:
		return StateAwaitingAnswer
	default:
		return s.base
	}
}

// What a Thread does once its budget is reached, as the log says it.
const (
	budgetWraps = "the agent writes a handoff"
	budgetStops = "its work is stopped"
	budgetWaits = "no new turn starts"
)

// atBudgetLocked is what s does at its budget. The caller holds mu.
func (s *webSession) atBudgetLocked() string {
	running := busy(s.state())
	switch {
	case s.conv == nil:
		return budgetWaits
	case running && s.budget.handoff == nil:
		return budgetWraps
	// A turn after the handoff (only an uncertain send starts one) stops.
	case running || s.runningSubagents() > 0 || s.runningBackgroundTasks() > 0 || s.execution.state != nil && s.execution.state.Mode == "autopilot":
		return budgetStops
	}
	return budgetWaits
}

func (s *webSession) durableState() string {
	state := s.state()
	if state == StateStarting {
		return s.base
	}
	return state
}

func (s *webSession) key() persistKey {
	k := persistKey{timingRevision: s.turn.timingRevision, turn: s.durableState(), detail: s.detail, name: s.name, convID: s.convID, projectID: s.projectID, model: s.model, effort: s.effort, contextSize: s.contextSize, agent: s.agent, style: s.style, skills: skillsKey(s.skills.choice), title: s.title, mode: s.mode, modeInherited: s.modeChange.inherited,
		stage: s.stage, settledAt: s.settle.at, archivedAt: s.archivedAt, settledBy: s.settle.by, outcome: s.assist.outcome, stopReason: s.stop.code, failKind: s.failKind, retry: s.retry.pending, budget: s.budget.limit}
	if s.budget.handoff != nil {
		k.handoff = *s.budget.handoff
	}
	if s.sends.last != nil {
		k.reqID, k.reqStatus, k.reqError = s.sends.last.RequestID, s.sends.last.Status, s.sends.last.Error
		k.commandResult = s.sends.last.CommandResult
	}
	k.commandLedger, k.work = s.sends.savedLedger, s.runningWork()
	if s.folder.place != nil {
		k.place = *s.folder.place
	}
	return k
}

// nativePathsRecord is s's native paths as stored; nil before a read. The
// caller holds mu.
func nativePathsRecord(s *webSession) *store.WebNativePaths {
	if s.files.nativePaths == nil {
		return nil
	}
	return &store.WebNativePaths{Paths: slices.Clone(s.files.nativePaths), At: s.files.nativePathsAt}
}

func busy(state string) bool {
	switch state {
	case StateWorking, StateAwaitingPermission, StateAwaitingAnswer, StateStarting:
		return true
	}
	return false
}

func newUUID() (string, error) { return feature.NewUUID() }
