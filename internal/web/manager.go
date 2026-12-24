// To find a fault, read these files in this order. The log names the Thread, the
// request and the reason at each step.
//
// A message was sent twice:
//   - queue_drain.go: drain takes it from the queue
//   - send_now.go: so do sendNow and steerQueued, for the running turn
//   - send.go: send gives it to the provider
//   - prompt_outcome.go: reservePrompt and recordSubmission, what is known of it
//   - sent_prompt.go: what a start does with one that was on its way
//   - commands.go: sends.ledgerLocked, which answers a request that comes again
//
// A worktree or branch was not deleted:
//   - worktree_cleanup.go: removeThreadWorktree, as its Thread is put away
//   - branch_sweep.go: mergedWork and takeWorktree, then and each hour
//   - branch_merged.go: branchProof, whether the work is merged
//
// An approval did not come to the page:
//   - pre_tool_use.go: what is refused, or made to ask, before a request
//   - interactions.go: upsertInteractionLocked takes the provider's request
//   - mode.go: decideLocked, whether UAM answers it (ship_rules.go for a
//     Ship)
//   - session.go: public and asks.pendingKinds, what the page gets
package web

import (
	"context"
	"crypto/rand"
	"os"
	"path/filepath"
	"regexp"
	"sync"
	"sync/atomic"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Provider call bounds. Each derives from the service context, never from an
// HTTP request, so a browser leaving never aborts provider work.
const (
	checkTimeout   = 15 * time.Second
	openTimeout    = 2 * time.Minute
	sendTimeout    = 2 * time.Minute
	controlTimeout = 30 * time.Second
	// viewWait bounds how long a page load waits for a lazy open before it
	// shows the session as starting; the open itself continues.
	viewWait = 15 * time.Second
)

const (
	maxPromptBytes  = MaxPromptBytes
	maxNameRunes    = 120
	maxDetailRunes  = 300
	maxSubmissions  = 64
	maxQueue        = 20
	recentWorkdirsN = 10
	// modelsMaxAge is how long a model catalog is used before /api/meta
	// reloads it; entitlements can change while the service runs.
	modelsMaxAge = 5 * time.Minute
	// maxHistoryReads bounds the read-only transcript loads running at once.
	maxHistoryReads = 2
	// historyIdle is how long a transcript read without opening the
	// conversation stays in memory after a viewer last asked for it;
	// historyRetry is how soon a failed read is tried again.
	historyIdle  = 10 * time.Minute
	historyRetry = time.Minute
	historySweep = time.Minute
)

// stopOpWait bounds how long Stop waits for another operation on the Thread.
// A var for tests.
var stopOpWait = 3 * time.Second

// lockWithin takes mu if it can within d, and reports whether it did.
func lockWithin(mu *sync.Mutex, d time.Duration) bool {
	deadline := time.Now().Add(d)
	for !mu.TryLock() {
		if time.Now().After(deadline) {
			return false
		}
		time.Sleep(5 * time.Millisecond)
	}
	return true
}

// idleClose is how long an open conversation stays open with nothing
// running and no viewer before the sweep closes it; a var for tests.
var idleClose = 15 * time.Minute

// Manager owns every web session, its provider conversation, and the event
// fan-out to browsers.
//
// Two locks per session keep provider callbacks non-blocking: session.op
// serializes operations that call the provider (open, send, close) and may be
// held across those calls, while Manager.mu guards all observable state and is
// only ever held for short, allocation-bounded sections. Provider events take
// only Manager.mu, so a slow provider call or an absent browser never delays
// event processing.
type Manager struct {
	store     *store.Store
	providers map[string]agentapi.Provider
	order     []string
	// features are the parts in packages of their own (features.go); set by
	// NewManager and never changed.
	features features

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	// persistMu orders sessions.json writes: each write snapshots state after
	// taking it, so a later write never carries older state. A write appends
	// the queued turn records outside mu and then takes them from the queues'
	// front, so anything else that removes queued records (a rewind) holds
	// persistMu too. It is taken before mu, never while holding it.
	persistMu sync.Mutex
	wake      chan struct{}
	// threadLog writes the log's lines about the Threads, and causes keeps a
	// job that repeats from logging one cause again and again (thread_log.go).
	threadLog threadLog
	causes    causes
	// summaryJSON caches the snapshots' summary encodings (summary.go).
	summaryJSON summaryJSON
	// turnFiles caches the turn evidence's files (turn_evidence.go).
	turnFiles turnFilesCache
	// referenceScans bounds concurrent reference scans (references.go).
	referenceScans chan struct{}
	// fileLists holds each folder's files while they answer the names of
	// replies, by resolved path; under mu (file_lists.go).
	fileLists map[string]*fileList
	// fileListReads bounds the folders read for them at once.
	fileListReads chan struct{}
	// fileListAge is how long such a list answers new questions.
	fileListAge time.Duration

	// timeSplits caches each journal's model/local time split.
	timeSplits timeSplitCache
	// projectMu serializes Project changes, Task creation's final write and
	// Project removal, each of which checks and then writes the store. It is
	// taken before any session.op and never while holding mu.
	projectMu sync.Mutex
	// registerMu keeps shutdown out of the interval between saving a new
	// Thread and listing it. Unlike projectMu it never waits on a Thread's op.
	registerMu sync.Mutex
	// madeMu guards made, the branches uam made (madeBranch). No other lock
	// is taken while holding it.
	madeMu sync.Mutex
	made   map[string][]string
	// remotes are the branches uam deleted whose copy on origin is still to go
	// (branch_remote.go), saved with made; remotesSeen are those looked at in
	// this run, by repository and name.
	remotes     []store.WebRemoteBranch
	remotesSeen map[string]bool
	// remoteNotice is guarded by mu (remote_notice.go).
	remoteNotice remoteNotice
	// madeUnsaved is set while the last save of made failed: the hourly sweep
	// saves it again (forgetBranch).
	madeUnsaved bool
	// branchMu orders Project branch reads, so an older read never replaces
	// a newer one. It is never taken while holding mu.
	branchMu sync.Mutex
	// branchReadHook, when set (under mu), runs after refreshBranches read
	// git and before it applies the reads; tests interleave a switch there.
	branchReadHook func()
	// shipRuleHook, when set (under mu), runs before a Ship's limits read the
	// disk for a permission request; tests make the disk slow there.
	shipRuleHook func()
	// shipRuleWait is how long that read may take before the owner is asked.
	shipRuleWait time.Duration
	// pendingMu orders unsaved git work reads the same way (git_pending.go).
	pendingMu sync.Mutex
	// settingsMu orders settings changes, so the stored and published
	// settings match. It is never taken while holding mu.
	settingsMu sync.Mutex
	// recent shares RecentWorkdirs' store reads between concurrent callers.
	recent sharedReads[[]string]

	// imageJobs feeds the one goroutine that stores tool images, so Emit
	// never writes a file. imageWG counts the jobs not yet finished; tests
	// wait on it. storeImageHook, when set, runs before each job is stored.
	imageJobs      chan imageJob
	imageWG        sync.WaitGroup
	storeImageHook func()
	// signIns holds the MCP sign-ins waiting for a pasted callback address.
	signIns mcpSignIns
	// devices holds each provider's device sign-in in progress, or its last outcome.
	devices deviceSignIns
	// cli holds each provider CLI's releases last read and its update.
	cli cliUpdates
	// cliKick wakes a pending CLI restart when a Task changes.
	cliKick chan struct{}
	// glab owns background origin/auth refreshes outside the Manager lock.
	glab   glabGovernor
	gitlab gitLabMonitor
	gh     ghCLI
	ci     ciState
	review reviewState
	// specKitDirs holds a chan struct{} for each folder Spec Kit was prepared in
	// (spec_kit.go).
	specKitDirs sync.Map
	// openIssues keeps the lists the new thread page shows (open_issues.go).
	openIssues openIssuesCache

	// queueSaved tells, with mu, that a removal from a queue was saved or taken
	// back (awaitQueueLocked).
	queueSaved *sync.Cond

	mu       sync.Mutex
	infos    map[string]ProviderInfo
	modelsAt map[string]time.Time
	fetching map[string]bool
	// asking holds the providers askAgain asks until they answer.
	asking   map[string]bool
	projects map[string]*Project
	settings Settings
	// links holds the account each provider is linked to (store
	// WebAccountLinks); accountAt when each provider's account was last read.
	links     map[string]store.AccountLink
	accountAt map[string]time.Time
	sessions  map[string]*webSession
	dirty     map[string]struct{}
	// lazyFlush is true while a flush waits for lazyFlushDelay (flushLaterLocked).
	lazyFlush bool
	creating  map[string]chan struct{}
	epoch     string
	seq       uint64
	// lineOpen is set once Start loaded everything and saved it: before it uam
	// sends nothing by itself, as a restart would send it again (openLine).
	lineOpen bool
	// lineUsed is set where a prompt gets its Waits mark or a Thread its
	// limit.startAfter, and cleared by a look at the line that finds neither.
	// lineLooking is set during a look and lineAgain when it needs another
	// one; lineLooks counts them, for tests.
	lineUsed, lineLooking, lineAgain bool
	lineLooks                        int
	subs                             map[*Subscriber]struct{}
	// sessionSubs indexes subs by the session they follow (addSubLocked).
	sessionSubs map[string]map[*Subscriber]struct{}
	closed      bool
	now         func() time.Time
	// pick returns a random int in [0, n) for badge choices; tests replace
	// it before Start.
	pick func(n int) int
	// push keeps the Web Push keys and subscriptions (notify.go).
	push pushStore
	// branchAt is when each Project's branch was last read.
	branchAt map[string]time.Time
	// branchRefreshing is set while a subscription's background branch read
	// runs (refreshBranchesLaterLocked).
	branchRefreshing bool
	// worktreeRoot, when set, replaces ~/.uam/worktrees as the default
	// worktrees folder (defaultWorktreesDir).
	worktreeRoot string
	// copilotHome and homeDir override COPILOT_HOME and os.UserHomeDir
	// for tests without mutating process environment variables.
	copilotHome string
	homeDir     string
	// oldWorktreeRoots are the folders earlier versions put new worktrees in
	// (worktreeRoots); set at start.
	oldWorktreeRoots []string
	// checkouts caches each working directory's Git checkout by workdir;
	// under checkoutsMu, never mu, since filling it runs git (checkout.go).
	checkoutsMu sync.Mutex
	checkouts   map[string]checkoutLocation
	// worktrees is the removal, recreation and size bookkeeping of Thread
	// worktrees (worktree_cleanup.go).
	worktrees worktreeState
	// gitWrites holds each git write action running, by the real path of its
	// repository, closed when it ends (git_actions.go). A turn starting there
	// waits for it.
	gitWrites map[string]chan struct{}
	// pendingTop is the real path of the repository holding each Task
	// directory read, "" outside one; gitPending is each repository's
	// unsaved work as last read (git_pending.go).
	pendingTop map[string]string
	gitPending map[string]*GitPending
	// quota is each usage provider's quota cache; quotaPolled is when the
	// latest read began.
	quota       map[string]*quotaCache
	quotaPolled time.Time
	// utilityLive counts the Utility calls in flight; modelCallsTimer is the
	// pending model_calls frame (phase.go).
	utilityLive     int
	modelCallsTimer *time.Timer
	// saveError is why the latest flush failed, "" once one succeeds; the
	// snapshot and save_status frames carry it to the browser.
	saveError string
	// diskLow is the disk that is nearly full, nil while there is space, and
	// disk what its check remembers (disk_low.go).
	diskLow *DiskLow
	disk    diskWatch
	// nextRuns are the routines' coming runs (next_runs.go).
	nextRuns []NextRun
	// quotaKick asks the usage loop for a read; quotaTick is how often the
	// loop checks for a due one (tests set it before Start).
	quotaKick chan struct{}
	quotaTick time.Duration
	// titles counts the Utility jobs (titles, suggested replies, turn
	// outcomes and commit drafts), which Shutdown waits for
	// before providers stop: a job deletes its throwaway conversation on the
	// way out.
	// titleSlots bounds provider calls shared by titles, suggested replies and
	// turn outcomes.
	titles     sync.WaitGroup
	titleSlots chan struct{}
	// settleCheckedAt is when the settle check last ran; settleClaims
	// numbers its claims on Threads (settle_suggestion.go).
	settleCheckedAt time.Time
	settleClaims    uint64
	// reads holds a slot for each read-only transcript load in progress.
	reads chan struct{}
	// archive caches windows of records read past the retained transcript.
	archive archiveCache
	// Active Server registries; publication/removal is ordered by mu.
	fileGrants map[*tempGrants]struct{}
	// secretRuns counts the uam_run_with_secret calls in progress; Shutdown
	// stops them and waits, so no command keeps the value after the service.
	secretRuns sync.WaitGroup
	// utilityWhy is each provider's last logged reason its Utility model is
	// not the one the owner chose (utilityModelLocked). Guarded by mu.
	utilityWhy map[string]string
	// hostTools, when set, returns the host tools the conversation of a Task
	// registers, spawned when uam_create_task or a routine's run created the
	// Task, and the CallTool bound to that Task. It runs with mu held, so it
	// takes no lock. NewManager sets it to uam_create_task, uam_chart and the others
	// (host_calls.go).
	hostTools func(taskID string, spawned bool) ([]agentapi.HostTool, func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult)
	// skillDirs hold the built-in skills every Task's conversation loads
	// (skills.go); Start installs them.
	skillDirs []string
	// calls are each Task's host tool calls in progress, which settling or
	// archiving the Task cancels and waits for (host_calls.go). Guarded by
	// mu.
	calls map[string]map[*taskCall]struct{}
	// spawns maps each Task uam_create_task is creating to the Task that
	// called it, until the create ends, and spawnWait bounds how long the
	// call waits for it: viewWait, which tests shorten (create_task.go).
	// Guarded by mu.
	spawns    map[string]*pendingSpawn
	spawnWait time.Duration
	// declined are the pairs of Threads whose messages the owner of an
	// earlier uam declined, keyed by pair ID, and declinedDirty is set when
	// flush must write them (messages.go). Guarded by mu.
	declined      map[string]store.WebMessagePair
	declinedDirty bool
	// utility is the Utility log and today's count of Utility calls
	// (utility.go). suggestPauseLogged is set once a paused suggestion
	// call is logged: every look at a Thread asks again while the pause
	// lasts, and only the first is a log line (assist.go).
	utility            utilityLog
	counts             uamCounts   // uam's own action counts (uam_counts.go)
	statsScan          statsScan   // the background session-stats scan (session_stats.go)
	health             modelHealth // each model's recent calls (model_health.go)
	suggestPauseLogged atomic.Bool
	tokens             tokenLedger   // guarded by mu; persisted by the existing flush loop
	harness            *harnessUsage // optional local harness collector; snapshots guarded by mu
	usageHome          string        // set by RunDaemon before Start; empty disables local discovery
	// How an agent reaches this service (own_api.go), under mu: its port and
	// public hosts, and what the reviewer of Assisted is told about them.
	ownAddress    *regexp.Regexp
	assistedRules string
	address       DaemonState // guarded by mu; where a browser opens this service
	// routines is the routine scheduler (routines.go).
	routines routineState
	// backups is the backup or restore under way and the passphrase tries
	// left (backups.go); under mu.
	backups backupState
	// binary follows the uam binary on disk for a restart onto a new one
	// (restart.go); nil when the service cannot restart itself. RunDaemon
	// sets it before Start.
	binary *binaryWatch
	// bootService tells how uam starts at boot (health.go); nil when the
	// service's command line cannot tell. RunDaemon sets it before Start.
	bootService func(context.Context) BootService
}

func (m *Manager) userHomeDir() (string, error) {
	if m.homeDir != "" {
		return m.homeDir, nil
	}
	return os.UserHomeDir()
}

// NewManager builds a manager for providers. Start must run before use.
func NewManager(st *store.Store, providers []agentapi.Provider) *Manager {
	ctx, cancel := context.WithCancel(context.Background())
	m := &Manager{
		store:          st,
		epoch:          rand.Text(),
		providers:      map[string]agentapi.Provider{},
		links:          map[string]store.AccountLink{},
		accountAt:      map[string]time.Time{},
		ctx:            ctx,
		cancel:         cancel,
		wake:           make(chan struct{}, 1),
		review:         reviewState{wake: make(chan struct{}, 1), first: gitHubFirstPass, every: time.Minute},
		referenceScans: make(chan struct{}, referenceScanLimit),
		fileListReads:  make(chan struct{}, maxFileListReads),
		fileListAge:    fileListAge,
		infos:          map[string]ProviderInfo{},
		modelsAt:       map[string]time.Time{},
		fetching:       map[string]bool{},
		asking:         map[string]bool{},
		projects:       map[string]*Project{},
		sessions:       map[string]*webSession{},
		dirty:          map[string]struct{}{},
		creating:       map[string]chan struct{}{},
		subs:           map[*Subscriber]struct{}{},
		now:            time.Now,
		disk:           diskWatch{read: readFolderDisk, first: diskFirst},
		pick:           randomPick,
		branchAt:       map[string]time.Time{},
		quota:          map[string]*quotaCache{},
		quotaKick:      make(chan struct{}, 1),
		cliKick:        make(chan struct{}, 1),
		quotaTick:      quotaCheck,
		spawnWait:      viewWait,
		shipRuleWait:   10 * time.Second,

		titleSlots: make(chan struct{}, maxTitleJobs),
		imageJobs:  make(chan imageJob, maxImageJobs),
		reads:      make(chan struct{}, maxHistoryReads),
	}
	m.queueSaved = sync.NewCond(&m.mu)
	m.glab.api = newGitLabClient(m.gitLabHostSettings)
	m.glab.api.count = m.count
	m.gitlab.wake = make(chan struct{}, 1)
	for _, p := range providers {
		if p == nil {
			continue
		}
		if _, dup := m.providers[p.Name()]; dup {
			continue
		}
		m.providers[p.Name()] = p
		m.order = append(m.order, p.Name())
	}
	m.hostTools = m.taskToolsLocked
	m.features = newFeatures(core{m})
	if st != nil {
		m.push.path = filepath.Join(filepath.Dir(st.Path()), pushFileName)
	}
	return m
}

var knownStates = map[string]bool{
	StateIdle: true, StateStarting: true, StateWorking: true, StateAwaitingPermission: true,
	StateAwaitingAnswer: true, StateCompleted: true, StateCancelled: true, StateFailed: true,
	StateInterrupted: true, StateClosed: true,
}

const interruptedDetail = "the uam web service stopped while this turn was running"

// restartedDetail ends a routine run whose turn a restart interrupted.
const restartedDetail = "service restarted"

// supervise runs one of the Manager's loops until the Manager stops,
// running it again after a panic so saves, routines and the rest never stop
// for the life of the service.
func (m *Manager) supervise(what string, loop func()) {
	defer m.wg.Done()
	log.Supervise(m.ctx, what, loop, &m.mu)
}

var errShuttingDown = feature.ErrShuttingDown

func (m *Manager) isClosed() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.closed
}
