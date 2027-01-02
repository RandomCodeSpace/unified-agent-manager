import type {
  Ask,
  ChildThread,
  ForkWake,
  Interaction,
  PlanReview,
  QueuedPrompt,
  RewindStatus,
  Submission,
  Todo,
  TodoCounts,
  TurnPeer,
  TurnTiming,
} from './types-interactions.ts';
import type {
  Attachment,
  Capabilities,
  ContextUsage,
  ExecutionState,
  PermissionMode,
  SessionState,
} from './types-platform.ts';
import type { DiffStat, GitPending, McpStatusSnapshot, IssueRef } from './types-workspace.ts';

/** A Thread's handoff at its budget (SessionSummary.handoff). */
export interface Handoff {
  at: string;
  reply_id?: string;
  no_reply?: string;
  facts: string;
}

/** What a Thread used of one model, main agent and subagents together; `ai_units` absent while it reports none. */
export interface ModelUsage {
  model: string;
  ai_units?: number;
  requests?: number;
}

/**
 * Why a Thread waits to start: `limit` Threads work, as many as Settings allows; it starts after another Thread
 * (`thread`, with its `title` and how it `ended` when that cannot let it start); its provider is signed out
 * (`account`); or a planned restart of UAM comes first.
 */
export interface WaitingToStart {
  reason: 'limit' | 'thread' | 'account' | 'restart';
  limit?: number;
  thread?: string;
  title?: string;
  ended?: 'failed' | 'stopped' | 'interrupted' | 'archived' | 'deleted';
  /** The retry of the failed turn waits (`retry`), not the queue's first message. */
  retry?: boolean;
}

/** The owner's Windows computer that a Thread used last, and how many commands it ran there. */
export interface ThreadComputer {
  name: string;
  commands: number;
}

/** A Thread's Ship (ship.go): its work on the way to a merged pull or merge request, until it is merged, closed or stopped. */
export interface Ship {
  state: 'opening' | 'checks' | 'fixing' | 'conflict' | 'waiting' | 'ready' | 'merging' | 'merged' | 'needs_you';
  /** What a `waiting` one waits for (`approval`, `draft`, `discussions`, `policy`), why a `needs_you` one is stuck, what `fixing` works on besides the checks (`discussions`, `commits`, `files`, `review`), `review` for `checks` while a second model reviews, or `refused` for a merge that is tried again. */
  reason?: string;
  /** The round a `fixing` or `conflict` one is in. */
  round?: number;
  of?: number;
  /** Your Stop, the Thread's budget or its paused queue holds it. */
  held?: 'stopped' | 'budget' | 'queue';
  /** "merge request !5" or "pull request #12" and its address, once open. */
  ref?: string;
  url?: string;
  /** The branch it merges into. */
  base: string;
  /** Absent when you chose to open the request only. */
  merge?: boolean;
  /** Commits on the request that are not the Thread's: a new Ship accepts them. */
  theirs?: number;
  /** The commit whose faults, found by a second model, the Ship needs you for: a new Ship that names it accepts them. */
  accept_review?: string;
  /** With `accept_review`: no fault is known, the review was not done, and a new Ship that names it merges without one. */
  unreviewed?: boolean;
}

export interface SessionSummary {
  id: string;
  project_id: string;
  provider: string;
  /** User-given name; empty means "display the provider title". */
  name: string;
  /** Provider-generated conversation title; empty until it arrives. */
  title: string;
  /** Set while a title is being made or waits for the first reply; absent from older servers. */
  title_pending?: boolean;
  /** Title jobs started for the Thread since the service started; Regenerate title's reply carries the one it started. */
  title_job?: number;
  /** The last title job that ended kept the title: no model gave one, or a rename made meanwhile won. */
  title_kept?: boolean;
  workdir: string;
  /** `workdir` with symbolic links resolved, when that differs. */
  real_workdir?: string;
  /** The branch checked out in the Thread's working folder; absent on a detached head and from older servers (the Project's branch stands in). */
  branch?: string;
  /** The Project's branch link filled with `branch_link_branch`: `branch` once origin has it, else origin's default branch. Both absent without a link, a branch, or until the Thread was opened. */
  branch_link_url?: string;
  branch_link_branch?: string;
  /** The Thread's own worktree when it runs in one; absent when it runs in the Project folder. */
  worktree?: {
    path: string;
    branch: string;
    /** The branch is an existing one the owner chose, not one made for the Thread. */ existing?: boolean;
    /** The branch it started from, when known. */ base?: string;
    /** Bytes on disk, once measured in the background. */ size_bytes?: number;
  };
  /** Work in the Thread's working tree saved nowhere else, shared by every Thread in its repository: changed tracked files and commits on no remote; absent outside a repository or before the first read. */
  git_pending?: GitPending;
  conversation_id: string;
  /** Selected model; empty means the provider default (and cannot be set back to empty). */
  model: string;
  /** Model reported by the latest turn; live only, empty when unknown. */
  last_model: string;
  subagents_running: number;
  /** Background shell tasks of the open conversation that have not finished. */
  background_tasks_running: number;
  effort: string;
  context_size: string;
  /** The custom agent's ID, selected on every open before anything is sent; absent means the provider's default agent. */
  /** The Thread's output style (`output-style-v1`), pinned when it started: a library name or `PROVIDER_STYLE`; absent for Threads from before styles. On create, absent uses the Project's, else the default. */
  output_style?: string;
  /** The only skills the Thread is offered besides uam's own (`thread-skills-v1`), pinned when it started; absent offers every skill. On create, absent uses the Project's list. */
  skills?: string[];
  agent?: string;
  context?: ContextUsage;
  /** AI units the conversation used so far, once the provider reports them; never zero. */
  usage?: { ai_units: number };
  /**
   * What the conversation used by model brand, one row per brand named by its model with the most use: most AI units
   * first, then most requests, at most 8. Models that report no AI units count too, while `usage` stays absent. Absent
   * while none is reported.
   */
  models_used?: ModelUsage[];
  /**
   * The owner's spending limit (Thread details, Usage): `credits` more AI units from when it was set, `spent` of them so far,
   * and the account quota used up to `quota_percent` (`quota_used` now, while known). Once `reached`, a running turn
   * wraps up (`wrapping_up`: tools denied, the agent writes a handoff), and uam refuses sends until the budget changes.
   */
  budget?: {
    credits?: number;
    spent: number;
    left?: number;
    quota_percent?: number;
    quota_used?: number;
    reached?: boolean;
    wrapping_up?: boolean;
  };
  /** What the Thread left at its budget: `reply_id` is the agent's handoff reply (`no_reply` says why there is none), `facts` uam's Markdown. Gone once the Thread works again. */
  handoff?: Handoff;
  mode: PermissionMode;
  /** A failed change left the runtime's permission mode unread: `mode` is not a fact, and nothing is allowed automatically. */
  mode_unknown?: boolean;
  execution: ExecutionState | null;
  /** The provider's sandbox for the open or last open conversation; absent while unknown. `source` is the provider's attribution, such as `user_enabled`. */
  sandbox?: { enabled: boolean; off_for_thread?: boolean; source?: string };
  stage?: 'active' | 'settled' | 'archived';
  /** When the Task was settled (cleared by Reopen) and archived; absent otherwise and from older records. */
  settled_at?: string;
  archived_at?: string;
  /** Why the service settled the Task: `auto` after 7 quiet days, `merged` once its branch was merged into the default branch, `reviewed` once you reviewed it after it was judged done; absent when you settled it, and once reopened. */
  settled_by?: 'auto' | 'merged' | 'reviewed';
  /** The Task whose agent started this one with uam_create_task; absent otherwise. */
  spawned_by?: string;
  /** Threads started or forked together share an ID. An absent name uses the automatic group title. */
  thread_group?: { id: string; name?: string };
  /** The routine whose run started this Task; absent otherwise. */
  routine_id?: string;
  /** Shown in the sidebar's Pinned section; only an active Thread is pinned, and settling or archiving unpins it. */
  pinned?: boolean;
  /** The owner turned the settle suggestion off for this Thread: the settle check skips it. */
  no_settle_suggestion?: boolean;
  /** The Thread's Ship, kept once merged; absent without one. */
  ship?: Ship;
  /** The branch a Ship would merge into; absent when the Thread cannot ship (the `ship` setting is off, no branch of its own, or the Thread that started it merges it). */
  ship_base?: string;
  /** This Task's own changes (the Changes "This task" scope) once known; absent while it has none. */
  diff?: DiffStat;
  /** The Task whose last message this one runs again (Run again, with the same model or with another); absent otherwise. */
  rerun_of?: string;
  /** The issue on GitHub or GitLab the Task started from. */
  issue?: IssueRef;
  /** Native recorded-history lineage, separate from a last-message rerun. */
  fork_of?: string;
  fork_user_item_id?: string;
  /** Set on a branch that has had no turn of its own: closed only until its first message. */
  not_started?: boolean;
  /** A native rewind that holds the Task until it is reconciled; absent otherwise. */
  rewind?: RewindStatus;
  /** The last completed turn in one line ("Fixed the flaky test; 3 files changed; tests pass"); absent while a turn runs or when there is nothing to say. */
  outcome?: string;
  /** Its last turn ended while no visible page showed it, and none has since: the unread mark, the same in every browser. */
  unread?: boolean;
  /** The branch's GitLab merge request as the service last read it, an open one first; `state` is GitLab's ("opened", "merged", "closed"). */
  merge_request?: { iid: number; state: string; draft?: boolean };
  /** Why the Thread can be settled, in a line: set while its last turn was judged finished and nothing of it runs, waits or is unsaved. It only suggests; absent otherwise. */
  settle_suggestion?: string;
  /** The settle check of the last completed turn: the decision model's pick (`done`, `asks`, `unfinished`, `failed`; absent for no clear answer) and when. Absent while the turn is not checked. */
  settle_check?: { choice?: string; at?: string };
  /** Set while the conversation is being compacted (/compact or the provider's automatic compaction); absent otherwise. */
  compacting?: boolean;
  /** Set while the provider's automatic compaction runs beside the turn, which goes on meanwhile: the Task works, not compacts; absent otherwise. */
  compacting_background?: boolean;
  /** The open conversation's compaction threshold in percent: Settings' value when it opened; absent while none is open. */
  compact_threshold?: number;
  /** When the Thread's prompt cache expires, from which a message may be sent with `compact_first`; absent while that is not on offer (a turn runs, messages wait, the context is small or the expiry is not known). */
  compact_first_at?: string;
  /** When the Project's setup command started in the Thread's new worktree, while it runs (`worktree-setup-v1`): the state is `starting` and the first message waits in the queue. Absent otherwise. */
  setup_started_at?: string;
  /** That setup puts Spec Kit in the Thread's folder. */
  setup_spec_kit?: boolean;
  /** Why the last turn was cancelled, while the Task is (lib/stop): your Stop, a routine's time limit, autopilot's credit limit, a remote command or an MCP server; absent otherwise, also when the provider gave no reason. */
  stop_reason?: 'owner' | 'time_limit' | 'credit_limit' | 'budget' | 'remote' | 'mcp' | 'thread';
  /** Why the last turn failed, while the Task is Failed (lib/failure): the provider's category for the error in `state_detail`, `other` for one it does not name; absent when the failure has none. */
  failure_kind?:
    | 'authentication'
    | 'authorization'
    | 'policy'
    | 'quota'
    | 'rate_limit'
    | 'context_limit'
    | 'query'
    | 'other';
  /** The continuation UAM sends the failed turn at `at`, the `attempt`-th of `of` in a row (`failure-retry-v1`); absent when none is pending. `held`: the queue was paused before that turn, and stays paused after the continuation. */
  retry?: { at: string; attempt: number; of: number; held?: boolean };
  queued: number;
  /** The queue waits for the owner to resume or clear it; never set with an empty queue. */
  queue_paused: boolean;
  /** The queue's head is on its way to the agent: it has left `queued`, and its turn has not started. */
  sending?: boolean;
  /** Why the Thread waits to start its next turn; absent while it does not. */
  waiting?: WaitingToStart;
  /** The owner's Windows computer; absent until the Thread ran a command there. */
  computer?: ThreadComputer;
  state: SessionState;
  state_detail: string;
  /** When uam's own stop interrupted the turn, while the Thread stays interrupted; absent otherwise, also after a crash. */
  interrupted_at?: string;
  open: boolean;
  pending: number;
  /** Pages the Thread published with `uam_publish`. */
  artifacts?: number;
  /** Changes whenever the Thread's published pages change, a version added or deleted included; absent until one does. */
  artifacts_revision?: number;
  /** The request the Task waits on, for the Task list's status line and notices; absent when nothing waits, and from older servers. */
  ask?: Ask;
  /** The request the owner denied when that denial ended the last turn with no reply; absent otherwise. */
  denied?: string;
  /** When the owner last cleared the session grants; grants given before it no longer hold. */
  grants_cleared_at?: string;
  /** When the provider last reported anything for the open conversation, to the minute; absent until it does. */
  event_at?: string;
  created_at: string;
  updated_at: string;
  /** When the owner last sent, answered, resumed or moved something here: the list's order. Absent from an older instance. */
  owner_at?: string;
  capabilities: Capabilities;
}

export type ItemKind = 'user' | 'assistant' | 'reasoning' | 'tool' | 'notice';
/** `stopped`: the call was open when its turn was stopped, and reported no result. */
export type ToolStatus = 'pending' | 'running' | 'completed' | 'failed' | 'stopped';

/** Display metadata from a successful local file declaration; opening still checks the file. */
export interface FileDeclaration {
  artifact_id: string;
  path: string;
  title?: string;
  type_hint?: string;
}

export interface NativeFileEdit {
  path: string;
  kind: string;
  additions?: number;
  deletions?: number;
  /** Counts are known only for available native textual patches. */
  diff_status: string;
}
export interface ItemDiffData {
  session_id: string;
  epoch: string;
  agent_id: string;
  item_id: string;
  event_id: string;
  path: string;
  status: string;
  patch?: string;
}

/** One line of a running shell call's output; `err` marks stderr. */
export interface OutputLine {
  text: string;
  err?: boolean;
}

export interface ToolCall {
  name: string;
  title?: string;
  status: ToolStatus;
  edit_event_id?: string;
  file_edits?: NativeFileEdit[];
  file_edits_truncated?: boolean;
  input?: string;
  output?: string;
  /** A shell command's exit code, when the provider reports it. */
  exit_code?: number;
  /** The shell a command started or a follow-up (read_bash, stop_bash) names. */
  shell_id?: string;
  /** Latest human status of a running call, at most 512 UTF-8 bytes; absent once it ends. */
  progress?: string;
  /** Exact local tool metadata; eligibility only, never proof that a file exists. */
  file_paths?: string[];
  declaration?: FileDeclaration;
  display_arg?: string;
  path?: string;
  has_input?: boolean;
  has_output?: boolean;
  /** Parsed counts from a completed check command with complete output. */
  tests?: { passed: number; failed: number };
  /** What a command runs its tests with ("go test", "pytest"), as the service read it; absent for one that runs none. */
  test_tool?: string;
  /** A running shell call's newest output lines, oldest first, at most 10; absent once it ends. */
  tail?: OutputLine[];
  /** Recorded: its permission was denied because nobody could be asked; it stays failed. */
  unasked?: boolean;
  /** The Thread's budget denied it: it never ran, so it did not fail. */
  budget_stopped?: boolean;
}

/** An image a tool's result returned, stored with the Task; served by the attachment route. */
export interface ToolImage {
  id: string;
  mime: string;
  size: number;
  name?: string;
}

export interface TaskCompletion {
  decision: 'accepted' | 'rejected' | 'blocked' | 'unknown';
  /** Exact ordinary user-message ID; absent when correlation is unresolved. */
  user_item_id?: string;
  summary?: string;
  reason?: string;
  blocker?: { kind: string; reason: string; resumable: boolean };
}

export interface Item {
  plan?: PlanReview;
  /** Set on the notice that a subagent ended, where the agent that started it took the news; `text` is its last message. */
  subagent_end?: { id: string; name?: string; failed?: boolean };
  /** A message to or from a subagent. The main agent of this Thread is the sender when `thread` is true. */
  subagent_message?: { id: string; thread?: boolean };
  /** Set on the notice that UAM kept the prompt cache active while the agent waited for its subagents: nothing of the agent's. */
  kept_cache?: boolean;
  compact?: { has_reasoning: boolean; has_text: boolean };
  id: string;
  kind: ItemKind;
  delivery?: 'steer' | 'autopilot';
  /** A local steer receipt; absent after the provider records its user message. */
  steer_status?: 'accepted' | 'not_delivered';
  text?: string;
  /** Text still arriving in deltas; the provider's whole item replaces it. */
  partial?: boolean;
  tool?: ToolCall;
  completion?: TaskCompletion;
  /** When it began: a tool call's start, a thought's model call start. */
  time: string;
  /** When a tool call or thought finished, from the provider's record; absent while it runs or when unknown. */
  ended_at?: string;
  /** Subagent instance that produced the item; absent for the main agent. */
  agent_id?: string;
  /** Uploads a user item carried; never their bytes. */
  attachments?: Attachment[];
  /** Images a tool item's result returned, in the provider's order. */
  images?: ToolImage[];
  /** Why some of a tool item's images were left out. */
  images_note?: string;
  /** The service holds this item's texts shortened; its body (the item route, detail `body` frames) is whole. */
  clipped?: boolean;
}

/** `idle` is not terminal: the subagent finished and the main agent may resume it. */
export type SubagentStatus = 'running' | 'idle' | 'completed' | 'failed' | 'cancelled';

/** An outline entry: a user message (its first line) or a subagent's tool call (its name; its status when it is an item held here). */
export type OutlineItem = Pick<Item, 'id' | 'kind' | 'time' | 'text' | 'delivery'> & {
  tool?: { name: string; status?: ToolStatus };
};

/** A model call the provider is retrying: how many times so far, its reason code, and the failed attempt's HTTP status or a network failure. */
export interface Retry {
  count: number;
  reason?: string;
  status?: number;
  network?: boolean;
  at: string;
}

export interface Subagent {
  preview?: string;
  result_summary?: string;
  id: string;
  /** Item id of the `task` tool call that started this subagent (a tool item's id is the provider tool call id). */
  parent_tool_call_id?: string;
  /** The subagent that spawned this one, when not the main agent: `parent_tool_call_id` is then in that subagent's transcript. */
  parent_agent_id?: string;
  name: string;
  /** The Utility model's 2–3 word name from its prompt; `name` stays the agent's own. */
  label?: string;
  description?: string;
  /** The kind of agent the provider spawned (Copilot's agent name: explore, task, general-purpose); absent when it reports none. */
  type?: string;
  /** Launched in the background: its `task` call's output only acknowledges the launch, and its result is its own last message. */
  background?: boolean;
  /** Failed and cancelled are final; completed turns idle only on the provider's report. Close, runtime exit and service stop mark running ones cancelled and idle ones completed. */
  status: SubagentStatus;
  error?: string;
  started_at?: string;
  ended_at?: string;
  /** Model id and effort level the subagent runs with, when the provider reports them. */
  model?: string;
  effort?: string;
  /** The permission of the thread while it last worked; absent when that was not recorded. */
  mode?: PermissionMode;
  /**
   * Its periods of work, oldest first, when the provider tracks them: a reused subagent keeps its id and
   * gains a run each time the main agent (`agent`) or a UAM follow-up (`user`) starts it again; the first
   * run is `spawn`. The latest run carries `status` and `ended_at`; an ended run keeps the status it ended
   * with. At most 50: the first and the newest. `started_at` is absent when it was not recorded.
   */
  runs?: { started_at?: string; ended_at?: string; status: SubagentStatus; trigger: 'spawn' | 'agent' | 'user' }[];
  /** Input and output tokens it consumed over all runs: live while it runs, the provider's total once it ends. */
  tokens?: number;
  /** Tool calls it made over all runs: live while it runs, the provider's total once it ends. */
  tool_calls?: number;
  /** Set while it runs and its current model call is being retried; live only. */
  retry?: Retry;
}

/**
 * The open conversation's todo list, which the agents keep in Copilot's session `todos` table:
 * `known` is false while it could not be read or no conversation is open; `touched` once the
 * running turn changed it (the last turn's answer between turns); at most 100 rows in the
 * provider's order, the latest open ones then the latest done, `omitted` the rest; `counts` over all; `now` the id of the row the work is at.
 */
export interface TodoView {
  known: boolean;
  touched: boolean;
  todos: Todo[];
  omitted?: number;
  counts: TodoCounts;
  now?: string;
}

/** A turn's todo list as uam kept it when the turn ended: the rows it added or changed, open work first, at most 50 (`counts.omitted` past them), each with the name its subagent had then. */
export interface TurnTodos {
  timing_id: string;
  ended_at: string;
  intent?: string;
  /** The first line of the owner prompt behind the turn, for a reader whose loaded history no longer holds it. */
  prompt?: string;
  todos: (Todo & { agent?: string })[];
  counts: TodoCounts;
}

/** Every todo list uam kept for a Thread: `live`, the open conversation's list, else the last one uam wrote when a turn ended, else null; `turns`, the last record of each held turn that changed the list, in the turns' order. */
export interface TodoHistory {
  live: TodoView | null;
  turns: TurnTodos[];
}

/**
 * How Copilot Fusion runs a turn (live on the turn's activity until it completes; recorded ones from `fusionTurns`):
 * its ID and when it routed, its level, its pattern (`single`, `cascade`, `critique`) and the reason it gives
 * (`hint`), the models it picked, and its phases in plan order. A phase is `planned` until it starts (`conditional`
 * when it runs only if needed); `verdict`, `note` and `defect` are a reviewer's assessment, feedback and what it
 * found wrong, or `note` a failure's reason; `tokens` are input plus output. A recorded phase's start is its end
 * less its duration.
 */
export interface Fusion {
  id?: string;
  started_at?: string;
  level?: string;
  pattern: string;
  hint?: string;
  models?: string[];
  phases: FusionPhase[];
}
export interface FusionPhase {
  id?: string;
  kind: string;
  role?: string;
  model?: string;
  effort?: string;
  status: string;
  conditional?: boolean;
  started_at?: string;
  ended_at?: string;
  tokens?: number;
  nano_aiu?: number;
  verdict?: string;
  note?: string;
  defect?: string;
}

/**
 * What the running turn, or between turns a subagent that outlived it or compaction, waits on now, from Copilot's
 * events: the owner (`waiting`, a request is pending), the model (`model`, a call in flight, the main agent's, its
 * compaction or a subagent's) or a tool running with no model call (`local`), the first that holds; absent when none
 * does. `by` is `compaction` while the call shown compacts the conversation, `subagent` between turns for a
 * subagent's call or tool. `since` is when the request, the oldest call or the tool started; `detail` is the local
 * tool's short argument, a subagent's description for its call, or what the owner is asked ("approve bash", "answer
 * question", "review plan"); `calls` counts the model calls in flight in any phase, compaction included,
 * `subagents` how many are subagents'.
 */
export interface Phase {
  kind: 'model' | 'local' | 'waiting';
  by?: 'subagent' | 'compaction';
  since: string;
  model?: string;
  tool?: string;
  detail?: string;
  calls?: number;
  subagents?: number;
}

/** The running turn's live activity: what the main agent says it is doing (`assistant.intent`), a model call being retried, the todo list and the phase; never persisted. */
export interface TurnActivity {
  plan?: boolean;
  intent?: string;
  retry?: Retry;
  todos: TodoView;
  phase?: Phase;
  fusion?: Fusion;
}

/**
 * What a Thread does now, for its row in the list: `kind`, `tool` and `detail` as in `Phase`, `by` also `subagent` while
 * only subagents call the model, and how far its todo list is.
 */
export interface Doing extends Pick<Phase, 'by' | 'tool' | 'detail'> {
  kind?: 'model' | 'local';
  todos?: TodoCounts;
}

/**
 * The snapshot's and the `model_calls` frame's counts across this service's Threads: those whose main agent has a
 * model call in flight (compaction included), the subagent calls in flight (in a turn or after it), the Background AI
 * calls in flight, and the Threads running a tool with no model call; live only. The lists name the Threads behind
 * them by ID (at most 50 each): whose main agent calls the model, which have subagent calls, which run a tool; `busy`
 * counts those Threads once each. An older service leaves them out.
 */
export interface ModelCalls {
  threads: number;
  subagents: number;
  background: number;
  local: number;
  busy: number;
  model_threads: string[];
  subagent_threads: string[];
  local_threads: string[];
}

/** Live provider-owned shells. Unknown snapshots retain the last observation only. */
export interface BackgroundTasks {
  known: boolean;
  /** `output_unreadable`: the provider keeps no output for that shell, so it has no Output; absent from older servers. */
  tasks: {
    id: string;
    description?: string;
    command: string;
    status: string;
    started_at?: string;
    ended_at?: string;
    output_unreadable?: boolean;
    /** A shell its agent waits on (a subagent's ordinary command), not a background command. */ sync?: boolean;
    /** The provider refused to stop it and still lists it as running: it is not counted as running, and has no Stop. */ stop_refused?: boolean;
  }[];
}

/**
 * One read of a background shell's output, 8 KB at most: `cursor` continues after `text`, `more`
 * says output already waits after it, and `done` that the shell ended and `text` reaches the end.
 */
export interface BackgroundOutput {
  text: string;
  cursor: string;
  more: boolean;
  done: boolean;
}

/** One event of a Terminal command's stream: it started in `cwd`, it printed `data`, or it ended and the next command starts in `cwd`. */
export type CommandRunEvent =
  | { type: 'start'; run_id: string; cwd: string }
  | { type: 'output'; stream: 'stdout' | 'stderr'; data: string }
  | {
      type: 'done';
      run_id: string;
      exit_code: number;
      duration_ms: number;
      cwd: string;
      canceled: boolean;
      error: string;
    };

/** A Terminal command to run: in `cwd` when given, else in the worktree Thread `taskId`'s folder, else in the Project's. */
export interface CommandRun {
  command: string;
  cwd?: string;
  taskId?: string;
  runId: string;
}

/** Prefixed to a background output cursor, the read skips to the newest chunk of the output. */
export const BACKGROUND_OUTPUT_LATEST = 'latest:';

/**
 * The open conversation's native schedules, display only: no prompts, and nothing UAM runs. `known`
 * false with rows is a partial list (`truncated`); without rows the list is unknown, never empty.
 */
export interface ScheduleSnapshot {
  supported: boolean;
  known: boolean;
  truncated?: boolean;
  reason?: string;
  entries: {
    id: string;
    recurring: boolean;
    self_paced?: boolean;
    interval_ms?: number;
    cron?: string;
    timezone?: string;
    next_run_at?: string;
  }[];
}

export interface Representation {
  representation?: 'compact-v1';
  epoch?: string;
  detail_stream?: boolean;
}

/** Subagents recorded before a cursor, read from Copilot's record on request, oldest first. */
export interface SubagentPage extends Representation {
  seq: number;
  subagents: Subagent[];
  /** Cursor for the ones recorded before these; empty at the first. */
  before: string;
}

export interface SubagentDetail extends Representation {
  before: string;
  /** SSE sequence captured with the transcript and metadata. */
  seq: number;
  subagent: Subagent;
  items: Item[];
}

/** A skill the Thread's agents loaded: its SKILL.md description, never its body. */
export interface LoadedSkill {
  name: string;
  description?: string;
  first_at: string;
  count: number;
}

export interface SessionDetail extends SessionSummary, Representation {
  /** Client only: how many `gitlab` events arrived for the Thread; each has its page read the pipeline again. */
  gitlab_version?: number;
  turn_timings: TurnTiming[];
  steered_peers?: { id: string; peer: TurnPeer }[];
  /** One entry per Thread this one started; absent on older instances. */
  child_threads?: ChildThread[];
  /** A branch's inherited wake turns. */
  fork_wakes?: ForkWake[];
  seq: number;
  history: 'loaded' | 'loading' | 'unavailable';
  history_reason?: string;
  /** Opaque cursor for earlier items. Empty at the beginning; absent on older servers. */
  history_before?: string;
  history_after?: string;
  /** Client-owned bounded live tail and lightweight grouping index. */
  recent_items?: Item[];
  recent_before?: string;
  history_index?: Item[];
  /** Every user message and subagent call of the transcript the server holds, in order (compact-v1), so subagents find their reply before its page is loaded. */
  outline?: OutlineItem[];
  queue: QueuedPrompt[];
  /** Main agent items only; subagent items come from the subagent route. */
  items: Item[];
  interactions: Interaction[];
  subagents: Subagent[];
  /** Cursor for older subagents only Copilot's record still lists; absent when `subagents` has them all. */
  subagents_before?: string;
  background_tasks?: BackgroundTasks;
  turn_activity?: TurnActivity;
  plan_version?: number;
  /** When the Thread's files last changed (the `files` event), or when the service started; absent from older services. */
  files_at?: string;
  /** The provider's scratch plan file, once known. */
  plan_path?: string;
  schedules?: ScheduleSnapshot | null;
  /** Live MCP state only; descriptions are fetched for an expanded server. */
  mcp_status?: McpStatusSnapshot;
  /** The skills the Thread's agents loaded, first loaded first; skill loads are not transcript items. Absent from older services. */
  skills_loaded?: LoadedSkill[];
  history_truncated: boolean;
  last_submission: Submission | null;
}

export interface HistoryPage extends Representation {
  seq: number;
  items: Item[];
  before: string;
  after?: string;
  /** Older history read back from Copilot's record: immutable, so this browser may cache it (lib/historyArchive.ts). */
  archive?: boolean;
}
