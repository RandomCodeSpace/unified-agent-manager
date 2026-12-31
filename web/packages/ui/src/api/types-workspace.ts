import type { Attachment, Badge } from './types-platform.ts';

export interface ConfigurationDefinition {
  id: string;
  name: string;
  display_name?: string;
  description?: string;
  source: string;
  path?: string;
  enabled?: boolean;
  user_invocable?: boolean;
  /** Set on an agent the model may not start as a subagent. */
  disable_model_invocation?: boolean;
}

/** A suggested branch link: `source` says whether it was built from the GitLab project's web address glab read (`gitlab_url`) or from the origin remote; an older server sends neither. */
export interface BranchLinkDetection {
  branch_link: string;
  source?: 'gitlab' | 'remote';
  gitlab_url?: string;
}

/**
 * An option the service says cannot work, so it is not shown: for a Project a new `branch` in its folder, a `switch` of
 * the folder to an existing branch, a new `worktree`, one started from origin's copy (`worktree_remote`) and Edit
 * project's Detect from git remote (`detect_link`); for a branch a `switch` to it and a `worktree` on it; for a listed
 * worktree its `remove`. The service still refuses each one itself.
 */
export type Unavailable = 'branch' | 'switch' | 'worktree' | 'worktree_remote' | 'detect_link' | 'remove';

/** Whether `what` offers `option`. A service that names nothing as unavailable (an older one too) offers everything. */
export const offers = (what: { unavailable?: Unavailable[] } | undefined, option: Unavailable) =>
  !what?.unavailable?.includes(option);

export interface Project {
  id: string;
  name: string;
  dir: string;
  created_at: string;
  badge: Badge;
  /** Current git branch of the directory; absent unless it is a checkout on a named branch. May change between `project` frames. */
  branch?: string;
  /** Why the directory has no Changes or Files views: git is not installed, or the directory is in no Git repository. Absent in a repository and when git cannot tell. */
  no_git?: 'not_installed' | 'not_repository';
  /** The default branch of the directory's origin, from its local refs; absent without an origin, when git cannot tell, and from older servers. */
  default_branch?: string;
  /** Copilot's worktreeBaseRef is `defaultBranch`: a routine's new worktree given no base starts from `default_branch` too. Absent otherwise and from older servers. */
  worktree_from_default?: boolean;
  /** Copilot's worktreeBaseRef is `head`: a new worktree given no base starts from what the folder has checked out. Absent otherwise. */
  worktree_from_head?: boolean;
  /** The options that cannot work here, which are then not shown (`offers`); absent when all can be tried, and from older servers. */
  unavailable?: Unavailable[];
  /** An https address with `{branch}` where the branch name goes, detected from origin or set in Edit project; '' once cleared (no link), absent until detected. */
  branch_link?: string;
  /** The Project's page on the web (https), from its branch link, else its origin remote; absent when the server knows neither, and from older servers. */
  web_url?: string;
  /** The output style its Threads use (`output-style-v1`): a library name or `PROVIDER_STYLE`; absent uses the default. */
  output_style?: string;
  /** The skills its new Threads are offered (`thread-skills-v1`), besides uam's own; absent offers every skill. */
  skills?: string[];
  /** What the names of its new Thread branches start with (`branch-prefix-v1`); absent uses `Settings.branch_prefix`. */
  branch_prefix?: string;
  /** The check gate's command the owner set (`check-gate-v1`); absent uses the one found in the Thread's folder (`CheckCommandFound`). */
  check_command?: string;
  /** The command the owner set to run once in each new worktree before its first message (`worktree-setup-v1`); absent runs none. */
  setup_command?: string;
  /** No Project: each Thread runs in a new folder of its own under `dir` and is deleted with it. It cannot be renamed or removed; absent elsewhere. */
  scratch?: boolean;
}

/** A skill a Thread's skill list can name (`thread-skills-v1`). */
export interface SkillOption {
  name: string;
  description?: string;
}

/** One published snapshot of an artifact; `entry` is its page, `call_id` the `uam_publish` call that made it. */
export interface ArtifactVersion {
  version: number;
  at: string;
  entry: string;
  files: number;
  bytes: number;
  call_id?: string;
}
/** A page a Thread published with `uam_publish`, its versions oldest first. */
export interface Artifact {
  id: string;
  title: string;
  source: string;
  versions: ArtifactVersion[];
}

/** A chart an agent drew with `uam_chart`: what it shows, where its rows came from, and the rows column-wise. */
export interface Chart {
  title: string;
  kind: 'line' | 'bar' | 'echarts';
  /** A validated JSON chart specification; advanced charts do not have tabular rows. */
  options?: import('@nodaic/graph/charts').ChartOption;
  x_label?: string;
  y_label?: string;
  /** The shell command that printed the rows of a chart from an earlier version; absent for rows the agent passed. */
  command?: string;
  format?: string;
  x: string;
  y: string[];
  labels: string[];
  series: { name: string; values: number[] }[];
  /** When the rows were read. */
  at: string;
}

/**
 * Where a new Thread runs: the Project's current branch, a new `uam/…` branch in its folder, an existing `branch` the folder
 * switches to (`switch`, `branch-switch-v1`; with `remote`, a remote branch a new local branch tracks), or a new worktree
 * from `base` (HEAD when absent; with `remote`, origin's copy of that branch, fetched first).
 */
export interface ThreadPlace {
  mode: 'current' | 'branch' | 'switch' | 'worktree';
  /** A new worktree's new branch starts here. */
  base?: string;
  /** The existing branch a switch or a new worktree checks out ("origin/x" with `remote`). */
  branch?: string;
  remote?: boolean;
  /** The Thread's first message, sent with a new Thread's place: the service names the new branch from it. */
  about?: string;
}

/** GET /api/projects/{id}/branches. */
export interface BranchList {
  branches: { name: string; remote: boolean; updated_at?: string; unavailable?: Unavailable[] }[];
  /** Why the list is empty or cut short. */
  reason?: string;
  /** What keeps the Project folder on its branch now: the first Thread there that has not finished, and its changed tracked files. */
  busy?: { id: string; name: string };
  uncommitted: number;
}

/** `task`: files this Task's agent edited; `turn`: those of its latest turn; `workspace`: every uncommitted change; `session`: the provider's own record. */
export type Scope = 'task' | 'turn' | 'workspace' | 'session';

/** A repository's unsaved git work: changed tracked files (untracked left out), and commits on no remote. */
export interface GitPending {
  uncommitted: number;
  unpushed: number;
}

/** A file that is in no commit. `status` as in the list of changes, or `ignored` for a file or a folder (it ends with a slash) that Git leaves out. */
export interface UncommittedFile {
  path: string;
  old_path?: string;
  status: string;
}

/** The files that are in no commit, new ones included: how many there are, and the first 200 of them. */
export interface Uncommitted {
  total: number;
  files: UncommittedFile[];
  /** The service could not read all of them: there are at least `total`. */
  incomplete?: boolean;
}

export interface DiffStat {
  files: number;
  additions: number;
  deletions: number;
}

export interface ChangeFile {
  /** Native patches can omit textual counts (binary or truncated). */
  counts_unknown?: boolean;
  binary?: boolean;
  truncated?: boolean;
  old_path?: string;
  path: string;
  status: string;
  additions: number;
  deletions: number;
  /** Changes whenever the file's content or its mode does; absent where the scope cannot tell. */
  digest?: string;
  /** On the task and turn scopes: all of the file's change since the Thread started is in commits, or only part of it; absent when none is. */
  committed?: 'committed' | 'partly';
  /** On the task scope: only the provider's session tracking lists this file (a shell write, say), no edit tool touched it. */
  session_tracked?: boolean;
  /** On the task and turn scopes: the service refuses to revert this file, in no commit and not created by the Thread. */
  no_revert?: boolean;
  /** A revert of this file can be undone. One without it (too large to keep, or an older service) needs a question first. */
  undoable?: boolean;
  /** On the task and turn scopes: the file differs in white space alone. */
  only_whitespace?: boolean;
}

/** What a revert answers; `undo` names it for `undoRevert`, and is absent for one that cannot be undone. */
export interface Reverted {
  ok: boolean;
  undo?: string;
}

export interface Changes {
  scope: Scope;
  label: string;
  supported: boolean;
  reason: string;
  files: ChangeFile[];
  /** The Thread's folder inside the repository ("sub/") on the git scopes: `files` are repository paths. */
  prefix?: string;
  /** The commits holding the task or turn scope's committed files, newest first; `files` counts the Thread's files each touched. */
  commits?: { hash: string; subject: string; files: number }[];
  /** File counts of the task, turn and workspace scopes; set on those scopes. */
  counts?: { task: number; turn: number; workspace: number };
  /** On the task scope: the other changed files in the Thread's folder, attributed to no Thread. */
  others?: ChangeFile[];
  /** Git says the Thread's folder is in no repository. */
  no_git?: 'not_repository';
}

/** Threads whose conversation holds the search words, best first (GET /api/search): the Copilot CLI's own index. */
export interface SearchResults {
  available: boolean;
  reason?: string;
  hits: { thread_id: string; snippet: { text: string; match?: boolean }[]; turn?: SearchTurn }[];
}

/** The turn a search hit is in: how its message starts and when it ended. Absent for a passage of a compaction, or when the index does not tell. */
export interface SearchTurn {
  message: string;
  ended_at: string;
}

/** One command of a turn that ran checks, as the service read it (GET /api/sessions/{id}/evidence). */
export interface EvidenceCheck {
  item_id: string;
  kinds: CheckKind[];
  command: string;
  /** The worst of its checks: a failing run is never shown as passed. */
  outcome: 'pass' | 'fail' | 'unclear' | 'running';
  exit?: number;
  /** What its output counted ("2 packages ok"). */
  counts?: string;
  took_ms?: number;
  /** Why the outcome is unclear, or how it passed. */
  note?: string;
  has_output: boolean;
  /** The subagent that ran it (absent for the main agent), and its name when known. */
  agent_id?: string;
  agent_name?: string;
}

export type CheckKind = 'test' | 'build' | 'lint' | 'vet' | 'typecheck';

/** A sentence of the final message that claims what evidence should back. */
export interface EvidenceClaim {
  text: string;
  verified: boolean;
  /** What backs it, or "Not verified · why". */
  detail: string;
}

/**
 * The evidence of a Task's latest turn, read by the service from the whole turn (the finish
 * card), and what changed since a look ("Since you left"); the outcome line reads the same.
 */
export interface TurnEvidence {
  checks: EvidenceCheck[];
  claims: EvidenceClaim[];
  /** The files the turn's edit tools changed, relative to the repository as Changes lists them; counts when Changes lists them. */
  files: { path: string; additions?: number; deletions?: number }[];
  /** The turn's record proves a claim of its last reply wrong (`TurnReceipts`). */
  contradicted?: boolean;
  since?: { text: string; ids: string[] };
}

/** One claim of a reply that the transcript marks, with what the turn's record says of it. */
export interface Receipt {
  kind: 'path' | 'command' | 'tests';
  /** What the reply said, as written. */
  claim: string;
  note: string;
  /** The call that is the evidence, when one is. */
  item_id?: string;
  /** The subagent whose call it is, when not the main agent's. */
  agent_id?: string;
  agent_name?: string;
}

/** The claims of one reply its turn's record proves wrong, and the ones it does not show (GET /api/sessions/{id}/receipts). */
export interface TurnReceipts {
  contradicted: Receipt[];
  unrecorded: Receipt[];
}

export interface FileDiff {
  counts_unknown?: boolean;
  binary?: boolean;
  truncated?: boolean;
  old_path?: string;
  path: string;
  status?: string;
  additions: number;
  deletions: number;
  before?: string;
  after?: string;
  patch?: string;
}

export interface McpTool {
  name: string;
  description?: string;
}

/** One MCP server as a Task's conversation sees it. */
export interface McpServerStatus {
  name: string;
  status: 'connected' | 'failed' | 'needs-auth' | 'pending' | 'disabled' | 'stopped' | 'not_configured' | (string & {});
  error?: string;
  source?: string;
  /** A remote server, which may need a sign-in. */
  remote?: boolean;
  /** A server that uses a sign-in, so it may be signed in again. */
  sign_in?: boolean;
  needs_reconnect?: boolean;
}

export interface McpStatus extends McpServerStatus {
  tools?: McpTool[];
}

export interface McpStatusSnapshot {
  /** Typed status capability, independent of whether an event was observed. */
  supported: boolean;
  /** A full initial snapshot is available. */
  ready: boolean;
  servers: McpServerStatus[];
  truncated?: boolean;
}

export interface McpTaskStatus {
  servers: McpStatus[];
  /** Absent from older services. */
  mcp_status?: McpStatusSnapshot;
}

/** A started MCP sign-in: the browser page (none when kept credentials sufficed) and how its callback completes. */
export interface McpSignIn {
  url?: string;
  relay?: boolean;
  /** The browser completes directly at the configured HTTPS service origin. */
  callback?: boolean;
}

/** When a routine runs, in the service's local time: `time` is HH:MM, `weekday` 0 (Sunday) to 6, `date` YYYY-MM-DD. The event kinds (`routine_events` in Settings) fire on the Project repository's events, checked every 5 minutes: an open issue gets `label`, a pull or merge request opens, a pipeline fails on the default branch. */
export type RoutineSchedule =
  | { kind: 'daily' | 'weekdays'; time: string }
  | { kind: 'weekly'; time: string; weekday: number }
  | { kind: 'hours'; hours: number }
  | { kind: 'once'; date: string; time: string }
  | { kind: 'issue_label'; label: string }
  | { kind: 'request_opened' | 'pipeline_failed' };

export type RoutineOutcome = 'running' | 'finished' | 'failed' | 'cancelled' | 'time_limit' | 'skipped';

/** One firing of a routine: the schedule's, one missed while the service was down, Run now, or a repository event (`event`: its reference such as "issue #12", title and web address). */
export interface RoutineRun {
  id: string;
  at: string;
  trigger: 'schedule' | 'missed' | 'manual' | 'event';
  event?: { ref: string; title?: string; url?: string };
  task_id?: string;
  outcome: RoutineOutcome;
  reason?: string;
  ended_at?: string;
}

/** A routine's coming run at a time, soonest first and at most three of each Project: the event stream carries them, for Home. */
export interface NextRun {
  routine_id: string;
  project_id: string;
  name: string;
  at: string;
}

export interface RoutineInput {
  name: string;
  prompt: string;
  model: string;
  schedule: RoutineSchedule;
  enabled: boolean;
  mode: 'safe' | 'yolo';
  /** Each run's Task turns autopilot on before its first message. */
  autopilot: boolean;
  /** Whether a run can start subagents; absent from older servers, where it always can. */
  subagents?: boolean;
  /** Whether a run can use the owner's own computer, and their browser, while the feature is on in Settings too; absent from older servers, where Settings alone decide. */
  my_computer?: boolean;
  my_browser?: boolean;
  max_runs_per_day: number;
  max_minutes: number;
  /** Where each run's Thread works (`routine-place-v1`): the Project folder when absent or `current`, or `worktree`, a new worktree for every run from `base`. */
  place?: ThreadPlace;
  /** The budget each run's Thread starts with (`routine-budget-v1`), as a Thread's: AI credits and the account quota used, in percent. A limit an edit leaves out is kept; zero removes it. */
  budget?: { credits?: number; quota_percent?: number };
}

/** Recurring work in a Project: each run starts a Task. `next_run` is absent while paused; `runs` is newest first. `done_run` is the run that used up a one-time routine, which is then off. */
export interface Routine extends RoutineInput {
  id: string;
  project_id: string;
  provider: string;
  created_at: string;
  next_run?: string;
  done_run?: string;
  runs: RoutineRun[];
}

export interface Upload {
  done: Promise<Attachment & { id: string }>;
  abort: () => void;
}

/** A read-only check using the selected UAM server's GitLab credentials. Omitted token details are unknown. */
export interface GitLabStatus {
  /** Only whether the glab CLI is on the server's PATH; GitLab works without it. */
  installed: boolean;
  /** The credential source the check signed in with. */
  auth_source?: 'pat' | 'env' | 'gcm' | 'glab' | 'none';
  checked_at: string;
  hostname?: string;
  authenticated: boolean;
  username?: string;
  name?: string;
  message?: string;
  token?: { scopes?: string[]; expires_at: string | null };
  project?: { path: string; readable: boolean; access_level?: number };
}

/** Only the latest tracked UAM commit on this Task's current branch can offer investigation. */
/** A GitLab item somebody pointed at; `state` is GitLab's word, `title` also a job's name or a pipeline's branch. */
export interface GitLabItemState {
  state: string;
  draft?: boolean;
  title?: string;
}

export interface GitLabPipelineState {
  supported: boolean;
  message?: string;
  /** The failed pipeline opens its investigation by itself; false for a runner-only failure, which offers Investigate. */
  auto_investigate: boolean;
  /** `source: 'head'`: the branch's latest commit, found for a branch UAM did not commit (its `task_id` is the Thread itself). */
  commit?: { sha: string; branch: string; task_id: string; task_name: string; created_at: string; source?: 'head' };
  pipeline?: {
    id: number;
    status: string;
    sha: string;
    ref: string;
    web_url: string;
    duration?: number;
    created_at: string;
    updated_at: string;
  };
  merge_requests?: { iid: number; title: string; state: string; draft: boolean; web_url: string }[];
  /** A failed job's `failure_kind` ("Tests failed") and `failure_detail` ("2 tests"). */
  jobs?: {
    id: number;
    name: string;
    stage: string;
    status: string;
    allow_failure: boolean;
    web_url: string;
    duration?: number;
    failure_kind?: string;
    failure_detail?: string;
  }[];
  investigation_task_id?: string;
  can_investigate: boolean;
  reason?: string;
  checked_at?: string;
  /** When UAM asks this GitLab by itself again; absent while it does not wait. */
  waits_until?: string;
  error?: string;
  /** The Thread's signed-in GitLab project: its items in the conversation link to it. */
  origin?: { host: string; path: string; web_url: string };
}

/** A numbered item a reply cites ("issue 4", "#4"), resolved to where the Thread itself defined it. */
export interface Reference {
  label: string;
  noun: string;
  number: string;
  status: 'resolved' | 'ambiguous' | 'unresolved';
  title?: string;
  /** The state the Thread recorded for it; empty when none was recorded. */
  state: string;
  /** The state word the reply itself attached to it; empty when none. */
  claimed: string;
  source?: { item_id: string; time: string };
  /** An ambiguous number's matches. */
  candidates?: { title: string; noun: string; item_id: string }[];
}

/** The check command found in a Project's folder (`GET /api/check-commands`), and the file that names it. */
export interface CheckCommandFound {
  command: string;
  found_in: string;
}

/** The issue on GitHub or GitLab a Thread works on: its number in its project and its web address. `project` is that project when it is another one on GitLab than the Thread's own. */
export interface IssueRef {
  iid: number;
  url: string;
  project?: string;
}

/** GET /api/projects/{id}/issues, newest activity first. No `host` while the switch is off or the Project has neither remote. */
export interface OpenIssues {
  host?: 'github' | 'gitlab';
  issues: OpenIssue[];
}

/** One open issue. Its words come from the host. `project` is its own project on GitLab, in a list of more than one project; `other` when that is not the Project's own. */
export interface OpenIssue {
  number: number;
  title: string;
  url: string;
  labels?: string[];
  updated_at?: string;
  project?: string;
  other?: boolean;
}

/** GET /api/projects/{id}/issues/find: the one issue a link names. `not_mine` when it is not assigned to the account. */
export interface FoundIssue {
  issue: OpenIssue;
  not_mine?: boolean;
}

/** What a Thread that works on an issue starts with, as the service wrote it from the issue and the owner's instruction. */
export interface IssueStart {
  name: string;
  issue: IssueRef;
  /** The first message: the instruction, then the issue quoted as data. */
  text: string;
}

/** The feature that a Thread builds with Spec Kit: the last `specs/<folder>/` in which it wrote a file. */
export interface SpecFeature {
  name: string;
  /** The feature's folder in the Thread's folder, "specs/001-csv-export". */
  folder: string;
  /** Its documents that somebody has written, `spec.md`, `plan.md` and `tasks.md` first. */
  files: string[];
  tasks?: { done: number; total: number };
  /** The Thread wrote the tasks, and some are open: Build it can go on. */
  build?: boolean;
}

/** What a Thread builds with Spec Kit in its first message: all steps in one turn, or the documents only. */
export type SpecKitChoice = 'all' | 'plan';

/** GET /api/spec-kit: whether the service finds `specify`, and whether the Project's folder has Spec Kit for Copilot. */
export interface SpecKitStatus {
  specify: boolean;
  ready: boolean;
}
