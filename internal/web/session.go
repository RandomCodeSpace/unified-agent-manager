package web

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

type webSession struct {
	previews map[string]*subagentPreviewState
	outputs  map[string]*toolOutputState
	itemSeq  map[string]uint64

	// op serializes provider-facing operations on this session. It is never
	// taken while holding Manager.mu.
	op sync.Mutex

	// No Project reruns and child Threads share the source's folder.
	// Each holds a read lock through registration. Delete needs it exclusively.
	scratchUse sync.RWMutex

	// Everything below is guarded by Manager.mu.
	id          string
	projectID   string
	provider    string
	model       string
	effort      string
	contextSize string
	agent       string    // custom agent ID; "" is the provider's default
	style       string    // the Thread's output style name; "" is its Project's
	directories []string  // Immutable owner grants, saved independently of turn state.
	skillChoice *[]string // the Thread's pinned skill list; nil offers every skill
	// openStyle is the style text the open conversation was given.
	openStyle string
	context   *agentapi.Context
	usage     *agentapi.Usage
	// modelsUsed is the conversation's use by brand (summaryModels); it is
	// replaced, never changed in place.
	modelsUsed *[]agentapi.ModelUsage
	name       string
	title      string
	lastModel  string
	// renames counts Rename calls, so a title job knows when a rename came
	// while it ran.
	renames uint64
	// titleWait is the title the first message waits for while its turn
	// runs, to be made from the agent's reply; not persisted.
	titleWait *titlePlan
	// titling is set while a title job is queued or running; not persisted.
	titling bool
	// titleJob counts the title jobs started for the Thread, and titleKept
	// is set when the last one that ended kept the title; not persisted.
	titleJob  int
	titleKept bool
	// titleFallback is set while title is the deterministic fallback, made
	// from the first message or reply, which a model's title replaces; not
	// persisted.
	titleFallback bool
	// retitleReplies counts the turns that ended with a new reply since the
	// last automatic title check, and retitleReply is the last one counted
	// (retitle.go); compactionSummary is the summary of the latest
	// compaction. None is persisted.
	retitleReplies    int
	retitleReply      string
	compactionSummary string
	// compacting is set while the open conversation compacts, and
	// compactingBackground while it compacts beside the running turn; not
	// persisted.
	compacting, compactingBackground bool
	// asking is set while an aside question waits for its answer (aside.go);
	// not persisted.
	asking bool
	// compactAt is the compaction threshold, in percent, the conversation
	// was last opened with; not persisted.
	compactAt int
	// leavingAssisted is set while the runtime leaves assisted mode: its
	// approving reviews no longer allow requests; not persisted.
	leavingAssisted bool
	// modeUnknown is set when a failed mode change left the runtime's mode
	// unreadable: nothing is allowed automatically until a change or an open
	// sets it again; not persisted.
	modeUnknown bool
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
	base        string
	detail      string
	// checkout is workdir's Git checkout once located (checkout.go); under mu.
	checkout checkoutLocation
	// place is the branch or worktree the Thread started in, nil on the
	// Project's current branch; branch is the branch checked out in workdir,
	// as last read (refreshBranches), not persisted.
	place  *store.WebPlace
	branch string
	// linkOpens is the branch the Thread's branch link opens, as read for
	// branch linkFor when the Thread was last opened (checkBranchLink).
	linkFor, linkOpens string
	// removed is set once the session was deleted; operations waiting on op
	// must not act on it.
	removed bool
	// sendUndone is set while a failed send that started no turn puts the
	// state back: no turn ended (childEndLocked). Under mu.
	sendUndone bool
	// turnRan is set while a turn that ran has no end yet on the card of
	// the Thread that started this one (childEndLocked). Under mu.
	turnRan bool
	// waitingOn is the request the creator was last told this Thread waits
	// on for the owner (childWaitingLocked). Under mu.
	waitingOn string
	// stage is StageActive, StageSettled or StageArchived.
	stage                 string
	settledAt, archivedAt time.Time
	// settledBy is settledByAuto when the quiet-Task sweep settled it,
	// settledByMerged when the merged-work sweep did, settledByReviewed when
	// the former done check's sweep did, "" when the owner did or it is not
	// settled.
	settledBy string
	// reopening is set while a prompt that makes a settled Thread active again
	// may still fail (settleAgainLocked). Under mu.
	reopening *settledAs
	// turnSeq increments whenever base changes, so a failed Send only
	// restores the previous state when nothing else changed it meanwhile.
	turnSeq           uint64
	turnTimings       []TurnTiming
	turnChanges       []TurnChanges
	activeTiming      int
	pendingTimingUser string
	timingRevision    uint64

	conv agentapi.Conversation
	// gen identifies the current conversation; events from an older one are
	// ignored.
	gen uint64
	// autopilotGen is the gen of the conversation in which a launch turned
	// autopilot on (startAutopilotLocked).
	autopilotGen uint64
	opening      chan struct{}
	// activeAt is when the open conversation last had an event, work or a
	// viewer; zero until the idle sweep first sees it.
	activeAt time.Time

	items     []agentapi.Item
	itemIdx   map[string]int
	itemBytes int
	truncated bool
	// Delta text grows in place; Item.Text remains an immutable string for snapshots.
	textBuffers map[string]*strings.Builder
	// archiveGone is set once the record cannot page back from the oldest
	// retained items. subagentsArchived marks a record read without its
	// subagents' items, which pages read when a subagent is opened;
	// subagentTails keeps what their list entries show.
	archiveGone       bool
	subagentsArchived bool
	subagentTails     map[string]subagentTail

	interactions []*interaction
	ixIdx        map[string]*interaction
	// grantsClearedAt is when the owner last cleared the session grants
	// (ClearSessionGrants); not persisted.
	grantsClearedAt time.Time
	// askedCalls are the tool calls preToolUse made ask; their requests
	// wait for the owner until answered; not persisted.
	askedCalls []string
	// Owner decisions are local to this turn, never persisted or inherited.
	approval          *ownerApproval
	declinedApprovals map[string]bool
	// secretRun stops the uam_run_with_secret call that waits for the owner or
	// runs its command; nil when there is none.
	secretRun context.CancelCauseFunc
	// ask is the summary's Ask, kept while unchanged (pendingAsk).
	ask *Ask
	// askCommand is the command of the permission ask stands for; its notice
	// names the first words.
	askCommand string
	// budgetView is the summary's Budget, kept while unchanged
	// (budgetViewLocked).
	budgetView *BudgetView
	// planPath is the exact native scratch file, used only for edit attribution.
	planPath    string
	planVersion uint64
	// eventAt is the last provider event, to the minute.
	eventAt time.Time
	// unseenEnd is set when the Task's turn ended while no visible page
	// showed it, until one does (noteEndLocked). It survives a restart.
	unseenEnd bool
	// mergeRequest is the branch's merge request as last read
	// (noteGitLabState); not persisted.
	mergeRequest MergeRequestState
	// finishedHold is the Finished notice that waits for a turn Copilot may
	// start once the last background task ended (notify.go); nil otherwise.
	finishedHold *time.Timer
	// interruptedAt is when uam's own stop interrupted the turn, while the
	// state it set stands; zero otherwise. It survives a restart.
	interruptedAt time.Time
	resumeTurn    string // saved until its continuation is sent (markResumeLocked)
	// work is the running background work, kept while unchanged
	// (runningWork), and stoppedWork what uam's stop ended of it, saved
	// until the agent has the prompt that names it.
	work, stoppedWork *store.WebWork
	// reasked is set once a startup asked the agent to ask its unanswered
	// question again, until another prompt or the owner's answer: a later
	// startup leaves that question waiting (resume.go). It survives a
	// restart.
	reasked bool

	subagents []*agentapi.Subagent
	subIdx    map[string]*agentapi.Subagent
	// subagentsOlder is set once held subagent records were forgotten.
	// Every subagent recorded after subagents[subagentHead] is held; the
	// ones before it that are not are paged from the record.
	subagentsOlder   bool
	subagentHead     int
	stoppedSubagents map[string]bool // accepted stops awaiting the provider event
	backgroundTasks  *agentapi.BackgroundTasks
	execution        *agentapi.ExecutionState
	// executionMode is the mode the conversation last reported as known;
	// persisted, and shown while no conversation is open (shownExecution).
	executionMode string
	// leaveAutopilot is set by Reopen and Unarchive and cleared by the next
	// open, which starts the conversation interactive (R-052); persisted.
	leaveAutopilot bool
	// applyMCP is set by ReconnectTaskMCP and cleared by the next open, which
	// turns the provider's built-in MCP servers back to their saved settings.
	applyMCP bool
	// changesOwned is set once ownStoredTurnChangesLocked ran this service run.
	changesOwned bool
	sandbox      *agentapi.SandboxState
	// schedules is the open conversation's native schedule display
	// metadata; replaced whole, never persisted.
	schedules   *agentapi.ScheduleSnapshot
	mcpStatus   *agentapi.MCPStatusSnapshot
	mcpRevision uint64
	// skills lists the skills the Task's agents loaded, first loaded first;
	// skillLoads holds the loads counted, by agent and provider event ID.
	skills     []LoadedSkill
	skillLoads map[[2]string]struct{}

	// sent is the owner's message on its way to the provider, and
	// unconfirmed the one uam was sending as it last stopped, until the
	// start's check ended (sent_prompt.go).
	sent, unconfirmed *sentPrompt
	// handed is the last message handed to the provider, for as long as its
	// outcome may not be known (arrivedLocked). It is not saved.
	handed *sentPrompt
	// steered are the owner's messages the running turn took from the queue
	// (sendNow) and no record of the conversation holds yet.
	steered            []*sentPrompt
	commandSubmissions []Submission
	commandLedger      string
	stopSeq            uint64
	stopReason         string // what asked to stop the turn when not the owner; the cancelled state's detail
	stopBy             string // the stop reason of uam's stop request (stopOwner, stopTimeLimit); "" when none
	submissions        []Submission
	last               *Submission
	createReq          string
	fork               *store.ForkLineage
	// rewind is the latest native rewind receipt (rewind.go).
	rewind *store.WebRewind
	// stopCode is why the last turn was cancelled (SessionSummary.StopReason),
	// until the next turn starts.
	stopCode string
	// ownerStop is the stopSeq of the owner's Stop that still holds the
	// Thread, 0 when none does: until an owner action lifts it (a message, a
	// command that prompts, an approved request, Resume) no turn may start.
	// An action taken before a newer Stop compares its own stopSeq against
	// it and is not sent. Saved (store.WebState.OwnerStop). stopLifts counts
	// the owner actions that lifted it or found none.
	ownerStop, stopLifts uint64
	// provTurn counts the turns the provider reported starting, provRunning
	// is set while one runs in conversation provGen, and stopTurn is the
	// last one the owner's Stop covers: a later one, while ownerStop holds,
	// started without the owner.
	provTurn, provGen, stopTurn uint64
	provRunning                 bool
	// sending is set while a prompt is with the provider: the turn that
	// starts then is that prompt's.
	sending bool
	// failKind is the provider's category for the error in detail
	// (SessionSummary.FailureKind); "" when the state has none.
	failKind agentapi.ErrorKind
	// turnActivity is the running turn's live activity (turn_activity.go);
	// not persisted.
	turnActivity TurnActivity
	// workPhase is the provider's latest phase, of the running turn or, between
	// turns, of the subagents that outlived it and compaction, which
	// turnActivity shows with the owner's pending requests (phase.go).
	workPhase *agentapi.Phase
	// todoBase is the todo list as the running or last turn found it.
	todoBase TodoView
	// promptTodoBase is the list as the last ended turn with an owner
	// prompt found it; nil before one ends. The turns the provider begins
	// on its own after it keep their list against it (turn_todos.go).
	promptTodoBase *TodoView
	// turnIntent is the running turn's last intent, for its todo snapshot.
	turnIntent string
	// turnTodos are the todo snapshots of ended turns that flush has yet to
	// append to the Task's turn-todos.jsonl (turn_todos.go).
	turnTodos []TurnTodos
	// planRecords are the plan review snapshots and aliases flush has yet
	// to append to the Task's plan-reviews.jsonl (plan.go).
	planRecords []planReviewRecord

	// queue holds prompts waiting for the running turn, oldest first. The
	// owner's prompts are saved with the Task (savedQueue) and come back
	// paused after a restart; another Thread's message is not.
	queue []QueuedPrompt
	// queueSaves counts the removals from the queue that are being saved: until
	// they are, each can still put its prompt back (queued, awaitQueueLocked).
	queueSaves int
	// queueSending is the head removed for a send whose outcome is pending.
	queueSending *QueuedPrompt
	// queuePaused keeps the queue from draining after a turn that did not
	// complete or a prompt that was not accepted, until the user resumes or
	// clears it. It is never set with an empty queue.
	queuePaused bool
	// starting is set while a send that is not the drain's starts a turn, or
	// the drain compacts first: the Thread has its place in the limit
	// (takesPlace). refused is set once the provider refused the queue's
	// head as busy: the end of the provider's turn drains the queue.
	starting, refused bool
	// placed is set once the setup of its worktree ended, which the Thread
	// had its place for: the turn that follows has it too.
	placed bool
	// startAfter is the Thread this one's first turn waits for, nil for
	// none; replaced, never changed in place (thread_limit.go).
	startAfter *store.WebStartAfter
	// shownWaiting is the published summary's Waiting: what it follows can
	// change with no change of the Thread itself (startWaitingLocked).
	shownWaiting WaitingToStart
	// queueChanged tells changedLocked to publish the queue.
	queueChanged bool
	// heldFor is the head of the queue and why it waits, as last logged
	// (logHeldLocked).
	heldFor string

	// uploads are the Task's stored attachments and tool images by ID.
	uploads map[string]*upload
	// artifacts counts the pages the Thread published (artifacts.go);
	// artifactsRevision counts their changes since uam started.
	artifacts, artifactsRevision int
	// artifactMu serializes publishing, deleting and copying the Thread's
	// artifacts. It is taken before Manager.mu.
	artifactMu sync.Mutex
	// imageMu serializes storing tool images, so an image the live stream
	// and the history both carry is stored once. It is taken before
	// Manager.mu, never while holding it.
	imageMu sync.Mutex

	// history is HistoryLoaded once items and subagents hold the
	// conversation's record, HistoryLoading while it is read, and
	// HistoryUnavailable, with historyReason, when it could not be; "" until
	// a viewer asks. historyRead marks a record read without opening the
	// conversation: only such a record is dropped when idle. historyUsed is
	// when a viewer last asked for it, historyFailed when a read last failed.
	// historyLogged is the failure last warned about: the same one again,
	// as every look at a gone conversation, is a debug line.
	history, historyReason     string
	historyLogged              string
	historyRead                bool
	historyRecordFailed        bool // the latest live record read failed
	historyCancel              context.CancelFunc
	historyDone                <-chan struct{}
	historyGen                 uint64
	historyBytes               int
	historyUsed, historyFailed time.Time
	// references caches resolved replies' references (references.go); not
	// persisted.
	references     map[string]referencesCache
	referencesUsed uint64
	// itemsGen changes with every change to the retained items.
	itemsGen uint64
	// terminalID preserves links imported before terminal support was retired.
	// It still requires the provider's external-holder check before sending.
	terminalID string
	imported   bool
	// spawnedBy is the Task whose uam_create_task call created this one. It
	// never changes, and such a Task does not get the tool itself.
	spawnedBy         string
	autoInvestigation bool
	// modeInherited is set while such a Task still has the yolo mode it took
	// from its creator: a creator that leaves yolo takes it to safe
	// (safeChildrenLocked). The owner setting this Task's mode clears it.
	modeInherited bool
	// leftYolo counts the times this Task left yolo, and creatorLeftYolo is
	// its creator's count when a Task being created took the creator's yolo:
	// a count that moved before the Task is listed means the creator left
	// yolo meanwhile, even if it is back in it (register).
	leftYolo, creatorLeftYolo int
	// wakeCreator is set when that call asked for a turn in its creator to
	// deliver this Task's end notes when the creator is not running.
	wakeCreator bool
	// childHandoffSeq orders async hand-off git checks for this child so an
	// older end never overwrites a newer one; childMerge caches the latest
	// merge check for sibling merge ordering. Neither is persisted. Under mu.
	childHandoffSeq uint64
	childMerge      *childMergeState
	// branchNote is a pending uam place: note delivered before the next turn
	// after this Thread's shared folder switched branch; not persisted.
	branchNote string
	// branchNoteFor is the branch branchNote says the folder is on ("" for
	// noBranchNote); toldBranch is the one the agent's instructions or last
	// delivered note named. Neither is persisted.
	branchNoteFor, toldBranch string
	// restartNote goes to the agent with the message uam sends again after a
	// restart (interruptedTurn.note); not persisted.
	restartNote string
	// branchSeq counts this Thread's branch switches; a branch read taken
	// before the latest one is not applied.
	branchSeq uint64
	// childNotes are the pending end notes of the Tasks this one created, and their
	// questions to the owner, waiting for its agent's next tool call or turn
	// (create_task.go).
	childNotes []store.WebChildNote
	// childThreads is what this Thread's page shows of each Thread it
	// started: the log childEventLocked keeps.
	childThreads []store.WebChildThread
	// gate is the check gate's running check, and gateRounds the failures
	// it sent back since the owner's last message (check_gate.go).
	gate       *checkGateRun
	gateRounds int
	// setup is the setup command running in the Thread's new worktree
	// (worktree_setup.go); the Thread is starting while it does.
	setup *worktreeSetup
	// retry is the pending continuation of the failed turn, retryTimer
	// sends it, and retries counts those sent in a row (failure_retry.go).
	retry      *FailureRetry
	retryTimer *time.Timer
	// retryDue is set while retry is due and waits for a place
	// (thread_limit.go).
	retryDue bool
	// gaveUp is set while uam reports that it ended the wait itself
	// (giveUpRetryLocked).
	gaveUp  bool
	retries int
	// wokeArm names the started Threads a wake turn's send delivers the
	// notes of, until that turn starts (turn_timing.go).
	wokeArm []store.TurnWoke
	// ciArm is the failed pipeline a ci send is starting a turn with, until
	// that turn starts; ciLoop is what the loop remembers (ci_loop.go).
	ciArm  *store.TurnCI
	ciLoop *store.WebCILoop
	// promptArm names the prompt uam sends on its own (turnInput.uamPrompt)
	// a send is starting a turn with, until that turn starts.
	promptArm string
	// review is what the review loop remembers (review_loop.go).
	review *store.WebReviewLoop
	// ship is the owner's Ship (ship.go), nil without one. shipReadAt is when
	// its request was last read, shipErrs counts the reads that failed in a
	// row, and shipHoldUntil is when the next one may go after a failure.
	ship      *store.WebShip
	shipClick *shipClick // being saved; nil for none
	// shipAsks is the Ship whose message is on its way to the queue; nil for
	// none. Nothing acts on it before the agent has that (idleBlockedLocked).
	shipAsks                  *store.WebShip
	shipErrs                  int
	shipReadAt, shipHoldUntil time.Time
	// shipReview is the last review of a Ship's request (ship_review.go), and
	// shipReviewRun the one that runs now, nil when none does.
	shipReview    *store.WebShipReview
	shipReviewRun *shipReviewRun
	// shipAsked has the request read at the next pass, shipClicked as the owner's
	// own question, and shipWatch plans the reads of one on GitLab
	// (gitlab_requests.go). gitLabReviewed is what the review loop read of it.
	shipAsked, shipClicked bool
	shipWatch              gitLabWatch
	gitLabReviewed         gitLabReviewed
	// shipDropped is the request ID of a stopped Ship's message that was on
	// its way: it is not sent (send).
	shipDropped string
	// wokeTook is set once the wake turn's prompt delivered its notes, and the
	// turn names their Threads (takeChildNotes).
	wokeTook bool
	// peerArm is the peer message a send is starting a turn with, and
	// peerTurn the one the running turn answers, once the turn starts
	// (messages.go).
	peerArm, peerTurn *store.TurnPeer
	// peerSteered are the messages uam steered into the running turn that
	// await a uam_send reply_to reply; the turn's end stops them.
	peerSteered []*store.TurnPeer
	// peerLed is set while another Thread has a say in s's work: its message
	// or its end started the last turn or joined it. The owner's next turn
	// ends that; a reply to the message does not.
	peerLed      bool
	steeredPeers []store.SteeredPeer
	// routineID is the routine whose run created this Task. It never
	// changes, and such a Task does not get uam_create_task either.
	routineID string
	// pinned keeps the active Task in the sidebar's Pinned section. Setting
	// it is not activity, so it is not part of persistKey.
	pinned bool
	// noSettle keeps the settle check and its suggestion off the Task, as
	// the owner asked; like pinned, it is not activity.
	noSettle bool

	// budget is the owner's spending limit (budget.go). budgetWarned is set
	// once the agent was told to wrap up, budgetStopping while uam's stop
	// for it is on its way. wrap is the wrap-up at the limit, and handoff
	// what it left.
	budget                       store.Budget
	budgetWarned, budgetStopping bool
	// accountTold is the account state (accountFact) the agent was last
	// told, so each is said once.
	accountTold string
	wrap        *budgetWrap
	handoff     *store.WebHandoff
	// decideTold records the last Allow all prompt note.
	decideTold bool

	// memoryNotes are the notes uam re-pins after a compaction (memory.go);
	// memoryThrough is the newest item the last note job read, memoryRun
	// the job in flight (closed when it ends) and memoryPin what the main
	// agent's next tool call carries.
	memoryNotes   []store.WebMemoryNote
	memoryThrough time.Time
	memoryRun     chan struct{}
	memoryPin     string

	// subagentLabels are the subagent names an earlier uam saved, by agent
	// ID (subagent_labels.go).
	subagentLabels map[string]string

	// outbox are the messages this Thread's agent sent to other Threads
	// (messages.go).
	outbox []store.WebPeerMessage
	// endOwed is set when the Thread ended its turn to wait for its creator's
	// answer: the creator was not told (childEndLocked). It is saved.
	endOwed bool

	// edits maps each file the Task's edit tools touched, as the tool gave
	// its path, to when it was last touched, and turnStart is when the
	// latest ordinary prompt to the main agent began (task_changes.go).
	// Both outlive trimmed and evicted transcripts. editsKnown is set once
	// the whole record passed through them. diff is the cached task-scope
	// total; diffRunning and diffDirty schedule its recount.
	// reads are the files the reads of the turn readsTurn found (repeat_hints.go).
	readsTurn  time.Time
	reads      map[[2]string]os.FileInfo // agent ID, arguments
	trailTurn  time.Time
	trailPaths map[[2]string]bool // agent ID ("" is the main agent), path
	edits      map[string]time.Time
	// created are the paths among edits that a call of the Task created,
	// as the tool gave them: the only files a revert may remove.
	created   map[string]bool
	turnStart time.Time
	// originArm is the origin of the turn a send is starting, until it
	// opens, and turnOrigin that of the last opened turn (turnOwner, turnShip
	// or turnOther).
	originArm, turnOrigin int
	// stopOpen ends the open under way, with the reason.
	stopOpen context.CancelCauseFunc
	// resuming is this Thread's interrupted turn, from the start until its
	// continuation is sent or dropped.
	resuming *interruptedTurn
	// activity is what the turn evidence keeps of the main agent's items,
	// by ID (turn_evidence.go). Closed and staged Tasks retain these bounded
	// facts without item bodies; other evicted transcripts rebuild them.
	activity      map[string]activity
	editsKnown    bool
	diff          *DiffStat
	diffUnsaved   int // diff's files not all committed (taskListing.unsaved)
	nativeChanges bool
	// An on-demand native read started before later activity cannot restore
	// the now-unknown total after that activity invalidates it.
	nativeDiffRevision uint64
	// nativePaths are the files the latest native read listed: with edits,
	// the Thread's own files the Settle guard checks (git_pending.go). They
	// persist, with when a read first listed them, for a closed Thread.
	nativePaths            []string
	nativePathsAt          time.Time
	diffRunning, diffDirty bool
	// filesAt is when files last changed or may have: a tool or a turn ended.
	filesAt time.Time
	// idleToolEdits counts tool results that landed while no turn ran: a
	// turn's native capture still in flight reads again after them
	// (turn_changes.go).
	idleToolEdits uint64

	// rerunOf is the Task whose last message this one ran again (assist.go).
	rerunOf string
	// issue is the open issue the owner started this Task from (open_issues.go).
	issue store.WebIssue
	// outcome is the last completed turn's outcome line.
	outcome string
	// outcomeVerb is the phrase outcome starts with, nil unless this run
	// wrote the line: native turn changes that land later recount its files.
	outcomeVerb *string
	// suggestions are the replies suggested for the transcript's last item;
	// suggesting is the call in flight for them.
	suggestions *store.WebSuggestions
	suggesting  *suggestionRun
	// settleVerdict is the decision model's verdict on the last completed
	// turn (settle_suggestion.go); one with no choice marks a turn checked
	// without one. settleChecking is the claim of the check in flight, 0 for
	// none.
	settleVerdict  *store.WebSettleVerdict
	settleChecking uint64

	persisted persistKey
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
		createdAt: created, updatedAt: created, base: StateIdle, mode: store.ModeSafe, activeTiming: -1,
		itemIdx: map[string]int{}, ixIdx: map[string]*interaction{}, subIdx: map[string]*agentapi.Subagent{},
	}
}

// stopping reports whether a turn the owner's Stop covers still runs: the
// one it was for, or one stopped for starting under it. What the owner
// answers or resumes meanwhile does not lift the Stop.
func (s *webSession) stopping() bool {
	return s.ownerStop != 0 && s.provRunning && s.provGen == s.gen && s.provTurn <= s.stopTurn
}

func (s *webSession) setBase(state, detail string) {
	s.base = state
	s.detail = detail
	s.failKind = "" // it describes the detail just replaced
	s.interruptedAt = time.Time{}
	s.turnSeq++
	s.withdrawApprovalLocked()
	s.declinedApprovals = nil
}

// openCompactAt is the open conversation's compaction threshold in
// percent; 0 while none is open.
func (s *webSession) openCompactAt() int {
	if s.conv == nil {
		return 0
	}
	return s.compactAt
}

func (s *webSession) pendingKinds() (permissions, questions int) {
	for _, ix := range s.interactions {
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
	if s.opening != nil || s.setup != nil {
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
	case running && s.handoff == nil:
		return budgetWraps
	// A turn after the handoff (only an uncertain send starts one) stops.
	case running || s.runningSubagents() > 0 || s.runningBackgroundTasks() > 0 || s.execution != nil && s.execution.Mode == "autopilot":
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
	k := persistKey{timingRevision: s.timingRevision, turn: s.durableState(), detail: s.detail, name: s.name, convID: s.convID, projectID: s.projectID, model: s.model, effort: s.effort, contextSize: s.contextSize, agent: s.agent, style: s.style, skills: skillsKey(s.skillChoice), title: s.title, mode: s.mode, modeInherited: s.modeInherited,
		stage: s.stage, settledAt: s.settledAt, archivedAt: s.archivedAt, settledBy: s.settledBy, outcome: s.outcome, stopReason: s.stopCode, failKind: s.failKind, retry: s.retry, budget: s.budget}
	if s.handoff != nil {
		k.handoff = *s.handoff
	}
	if s.last != nil {
		k.reqID, k.reqStatus, k.reqError = s.last.RequestID, s.last.Status, s.last.Error
		k.commandResult = s.last.CommandResult
	}
	k.commandLedger, k.work = s.commandLedger, s.runningWork()
	if s.place != nil {
		k.place = *s.place
	}
	return k
}

// nativePathsRecord is s's native paths as stored; nil before a read. The
// caller holds mu.
func nativePathsRecord(s *webSession) *store.WebNativePaths {
	if s.nativePaths == nil {
		return nil
	}
	return &store.WebNativePaths{Paths: slices.Clone(s.nativePaths), At: s.nativePathsAt}
}

func busy(state string) bool {
	switch state {
	case StateWorking, StateAwaitingPermission, StateAwaitingAnswer, StateStarting:
		return true
	}
	return false
}

func newUUID() (string, error) { return feature.NewUUID() }
