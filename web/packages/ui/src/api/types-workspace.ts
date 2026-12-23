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
  /** Set on an agent the model may not start as a subagent; such an agent is no step agent. */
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
  /** How many charts are pinned to the Project; absent when none. */
  charts?: number;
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
  /** The step agents this Project sets apart from `Settings.sdd_step_agent_map`, by step key; '' is Copilot decides. A step not listed follows Settings. */
  step_agents?: Record<string, string>;
  /** The specs repo its new specs go to (`Settings.sdd_specs_repo`): a git checkout's folder and this Project's folder in it; absent keeps them in `dir`. */
  specs_repo?: SpecsRepoChoice;
  /** UAM removed the specs repo choice as invalid: "Specs repo setting was invalid and was removed". */
  specs_repo_note?: string;
}

/** A Project's place in a specs repo: the repo's absolute folder and the one folder name in it for this Project. */
export interface SpecsRepoChoice {
  dir: string;
  folder: string;
}

/** A folder the specs repo chooser lists (`GET /api/specs-repos`): `project` names the UAM Project it is, is in or holds, which cannot be one; `used_by` the Projects whose specs repo it is. */
export interface SpecsRepoFolder {
  name: string;
  path: string;
  git: boolean;
  branch?: string;
  project?: string;
  /** Why this git repo cannot be a specs repo, such as the Copilot home folder. */
  problem?: string;
  used_by: string[];
}

/** One component of a surface: its `id`, its catalog name and the catalog's props for it. */
export interface SurfaceComponent {
  id: string;
  component: string;
  [prop: string]: unknown;
}
/** A surface an agent drew with `uam_surface` (A2UI v1.0); `version` goes up with every applied message, and a surface the agent deleted answers `deleted`. */
export interface Surface {
  surface_id: string;
  call_id: string;
  catalog_id: string;
  version: number;
  deleted: boolean;
  components: SurfaceComponent[];
  data_model: Record<string, unknown>;
}
/**
 * A Button's press: `version` is the card version shown (the server refuses any other with 409), `base_path` the
 * template item it was pressed in ("" outside a template), and `request_id` stays the same when the press is retried,
 * so a retry after a lost answer is queued once.
 */
export interface SurfaceAction {
  surface_id: string;
  name: string;
  source_component_id: string;
  context: Record<string, unknown>;
  base_path: string;
  request_id: string;
  version: number;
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
  options?: import('echarts').EChartsOption;
  x_label?: string;
  y_label?: string;
  /** The shell command that printed the rows, run in the Project directory; absent for rows the agent passed. */
  command?: string;
  format?: 'csv' | 'json';
  x: string;
  y: string[];
  labels: string[];
  series: { name: string; values: number[] }[];
  /** When the rows were read. */
  at: string;
  /** The Project's pinned copy of this chart, if any. */
  pinned_id?: string;
}

/** A chart pinned to a Project. `error` says why the latest refresh failed; the rows are then the last good ones. */
export interface PinnedChart extends Omit<Chart, 'pinned_id'> {
  id: string;
  project_id: string;
  pinned_at: string;
  error?: string;
  error_at?: string;
  /** The owner's Pin made it, so Refresh may re-run its command. An older peer never sends it. */
  by_owner?: boolean;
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
  /** Changes whenever the file's content may have; absent where the scope cannot tell. */
  digest?: string;
  /** On the task and turn scopes: all of the file's change since the Thread started is in commits, or only part of it; absent when none is. */
  committed?: 'committed' | 'partly';
  /** On the task scope: only the provider's session tracking lists this file (a shell write, say), no edit tool touched it. */
  session_tracked?: boolean;
  /** On the task and turn scopes: the service refuses to revert this file, in no commit and not created by the Thread. */
  no_revert?: boolean;
  /** On the task and turn scopes: the file differs in white space alone. */
  only_whitespace?: boolean;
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

/** A spec tool UAM can guide a Thread through: GitHub Spec Kit or OpenSpec. */
export type SpecTool = 'speckit' | 'openspec';

/**
 * Why a configured spec tool cannot run its steps in a Thread; '' when it can. `cli_outside_path` comes from the
 * check route alone: the CLI is in the login shell's PATH but not in the one UAM started with. `unsupported_version`
 * (a version UAM does not read) comes before any other, and the feature then has no `next`.
 */
export type SpecProblem =
  | ''
  | 'unsupported_version'
  | 'cli_missing'
  | 'cli_outside_path'
  | 'not_for_copilot'
  | 'store_elsewhere';

/**
 * What setting a spec tool up in the Project runs and adds: `init` for a folder without the tool (with `can_setup`),
 * `add_copilot` to add Copilot's skills to a Spec Kit set up for another agent (`can_setup` stays false).
 */
export interface SpecSetup {
  mode: 'init' | 'add_copilot';
  /** `new`: the Project has no code yet; `existing`: it has. */
  kind: 'new' | 'existing';
  command: string;
  adds: string[];
  /** The step the first turn after an init runs. */
  first_step?: string;
  /** An init's org files: one per Settings default set for the tool, in the service's order. */
  org_files?: SpecOrgFile[];
  /** The OpenSpec store an init makes of the Project's specs repo folder before it runs `command` in the Project. */
  store?: string;
}

/** A file UAM writes into the Project before an init: an org's Spec Kit constitution, extension catalogs or OpenSpec config. */
export type SpecOrgKind = 'constitution' | 'extension_catalogs' | 'openspec_config';

/**
 * One org file of a setup, from the Settings default: `source` is a path on the service's machine (`origin` `file`) or an
 * https address UAM downloads at setup (`address`). `kept`: the Project already has `target`, which UAM never replaces.
 */
export interface SpecOrgFile {
  kind: SpecOrgKind;
  label: string;
  source: string;
  origin: 'file' | 'address';
  target: string;
  state: 'add' | 'kept';
}

/** One Project's change to an org file's default at setup: another source, or skip it. A kind left out takes the default. */
export type SpecOrgChoices = Partial<Record<SpecOrgKind, { source?: string; skip?: boolean }>>;

/** One spec tool as UAM found it for the Thread's folder; `tools` lists both, Spec Kit first. */
export interface SpecToolStatus {
  tool: SpecTool;
  label: string;
  configured: boolean;
  cli: { found: boolean; path?: string };
  copilot_skills: boolean;
  problem: SpecProblem;
  /** The version the folder was set up with, '' when unknown; `supported` is the range UAM reads ("1.x"). */
  version: string;
  supported: string;
  can_setup: boolean;
  setup?: SpecSetup;
  /** The specs repo folder the tool's specs are in, such as `team-specs/ledger-app`; absent when they are in the Project's folder. */
  specs?: string;
}

/** The Thread's own answer to the offer, and the steps it ran or skipped: the record the service keeps. */
export interface SpecThread {
  mode: 'offered' | 'accepted' | 'declined';
  tool?: SpecTool;
  /** The OpenSpec change the Thread works on, when pinned. */
  change?: string;
  ran?: string[];
  skipped?: string[];
  /** The extension hook skills it loaded, each as "<step>:<when>:<skill>" (when '' for a load in a step's turn). */
  hooks?: string[];
  /** The extension skills it loaded on their own, not as a hook. */
  commands?: string[];
  /** The GitLab issue the first step started from. */
  issue?: SpecIssueRef;
  /** The owner's Hold: no step starts by itself until Resume. */
  hold?: boolean;
  /** The steps UAM started by itself, each at most once. */
  auto_sent?: string[];
  /** Critical issues the last Analyze reported, until a later step starts. */
  critical?: number;
  /** Why UAM left `next` for the owner after `after` ended. */
  wait?: SpecWait;
  /** Tasks done when UAM last looked at the next step; Implement's runs again for open tasks; whether it had the agent ask about them. */
  tasks_done?: number;
  reruns?: number;
  asked?: boolean;
  /** The step whose next step is due once the Thread is idle. */
  pending?: SpecPending;
}

/** An issue of the Project's own repository on GitHub or GitLab: its number there and its web address. */
export interface SpecIssueRef {
  iid: number;
  url: string;
}

/** GET /api/projects/{id}/issues, newest activity first. No `host` while the switch is off or the Project has neither remote. */
export interface OpenIssues {
  host?: 'github' | 'gitlab';
  issues: OpenIssue[];
}

/** One open issue of the Project's repository. Its words come from the host. */
export interface OpenIssue {
  number: number;
  title: string;
  url: string;
  labels?: string[];
  updated_at?: string;
}

/** What a Thread that works on an issue starts with, as the service wrote it from the issue and the owner's instruction. */
export interface IssueStart {
  name: string;
  issue: SpecIssueRef;
  /** The first message: the instruction, then the issue quoted as data. */
  text: string;
}

/** Whether the Project offers From issue: the SDD switch is on, its origin is GitLab, and glab is signed in for it. */
export interface SpecIssueStatus {
  available: boolean;
  /** The GitLab project's path, `group/project`. */
  project?: string;
}

/** One GitLab issue as glab read it, capped by the service. Its text is GitLab's: the turn quotes it as data. */
export interface SpecIssue extends SpecIssueRef {
  title: string;
  state: 'opened' | 'closed';
  labels: string[];
  description: string;
  /** The description was longer than the service keeps. */
  truncated?: boolean;
  project: string;
}

/**
 * A due step. `state` is `sending` while UAM sends `next`. `held` keeps it for the owner's Resume: `restart` (it was due
 * as UAM restarted), `sent` (UAM may have sent `next` before it restarted), `guard` (`reason` says what refused it).
 */
export interface SpecPending {
  after: string;
  state?: 'sending';
  next?: string;
  held?: 'restart' | 'sent' | 'guard';
  reason?: string;
}

/** `held`: a blocker, or the step already started by itself once; `question`: the Decision model waited; `error`: it could not answer. */
export interface SpecWait {
  kind: 'held' | 'question' | 'error';
  next: string;
  after?: string;
  reason?: string;
}

export type SpecStepState = 'done' | 'current' | 'running' | 'pending' | 'skipped';

export interface SpecStep {
  id: string;
  label: string;
  state: SpecStepState;
  optional?: boolean;
  /** A short line under the step ("2 open in spec.md"). */
  summary?: string;
  /** Workdir-relative paths the step wrote or reads. */
  files?: string[];
  /** Open questions (Spec Kit Clarify's `[NEEDS CLARIFICATION: …]` texts). */
  open?: string[];
  /** The extension hooks registered on the step, each skill once, and those the Thread ran; with extension steps shown. */
  hooks?: number;
  hooks_ran?: number;
}

/**
 * A Spec Kit extension hook registered on a step: `command` as Spec Kit names it ("speckit.git.commit"), `skill` the
 * skill that runs it. An optional one is only offered; the others the agent runs itself.
 */
export interface SpecHook {
  extension: string;
  command: string;
  skill: string;
  optional: boolean;
  prompt?: string;
  description?: string;
  when: 'before' | 'after';
  step: string;
}

/** An installed extension's own commands; `new_thread`: a workflow of its own, started in a new Thread. */
export interface SpecCommandSet {
  id: string;
  name: string;
  new_thread: boolean;
  commands: { command: string; skill: string; description?: string }[];
}

/**
 * The step a Thread runs next: `command` is the tool's own skill command, sent as the turn as given (OpenSpec's names
 * the change).
 */
export interface SpecNext {
  step: string;
  command: string;
  label: string;
  /** The step after an optional one (Spec Kit's Clarify and Analyze), for Skip to. */
  skip_to?: string;
}

export interface SpecTaskGroup {
  title: string;
  done: number;
  total: number;
}

export interface SpecDelta {
  capability: string;
  added: number;
  modified: number;
  removed: number;
  renamed: number;
}

/** A Spec Kit feature or an OpenSpec change, read from its files; `id` is '' before the first one. */
export interface SpecFeature {
  id: string;
  dir: string;
  current: string;
  running: boolean;
  steps: SpecStep[];
  next?: SpecNext;
  blockers?: { kind: string; count: number }[];
  tasks?: { done: number; total: number; groups?: SpecTaskGroup[] };
  /** The tasks Spec Kit's Converge appended, for Implement to do; absent when it appended none. */
  convergence?: { done: number; total: number };
  deltas?: SpecDelta[];
  complete: boolean;
  /** An OpenSpec change under changes/archive. */
  archived?: boolean;
  /**
   * The optional extension hooks at the current step boundary (after the last step done, then before the current one),
   * each skill once, leaving out those that ran there; with extension steps shown. Auto-run skips them.
   */
  offered?: SpecHook[];
  /** The hook skill the running turn loaded after its step's skill. */
  running_hook?: string;
  /** The specs repo folder the feature is in, such as `team-specs/ledger-app`; its `dir` and files are relative to it. Absent when it is in the Thread's folder. */
  specs?: string;
}

/**
 * `GET /api/sessions/{id}/spec` (a Thread) or `GET /api/projects/{id}/spec` (a new Thread's draft, with no `thread` or
 * `feature`): the spec tools found on disk and where the Thread is in one. `enabled` false: the Settings switch is off.
 */
export interface SpecState {
  enabled: boolean;
  /** The tool the Thread uses or is offered; '' when none is configured. */
  tool?: SpecTool | '';
  tools?: SpecToolStatus[];
  setup_dismissed?: boolean;
  /** A Thread's record; absent from a Project's state. */
  thread?: SpecThread;
  /** The Thread's progress; absent from a Project's state and while no tool is configured. */
  feature?: SpecFeature;
  /** The Spec Kit extensions installed in the Project; absent from an older service. */
  extensions?: { id: string; name: string }[];
  /** The hooks the Project's extensions register, and their own command sets: with extension steps shown and a Thread on Spec Kit. */
  hooks?: SpecHook[];
  command_sets?: SpecCommandSet[];
  /** The agents the last step UAM sent named (Send steps to agents); absent when it named none. */
  step_agents?: SpecStepAgents;
  /** Where the Project's new specs go when it has a specs repo; `missing` when the repo is gone or no git checkout. */
  specs_repo?: { label: string; dir: string; repo: string; missing?: boolean };
  /** In a Project's state: its folder has files of the tool that origin does not, so a new worktree would start without them. */
  local_only?: boolean;
}

/** One agent a step's turn named: `none` marks a task kind tasks.md had no tasks of, whose line was left out; `started_at` is when Copilot started it, absent before. */
export interface SpecStepAgent {
  kind: 'step' | 'test' | 'parallel';
  name: string;
  none?: boolean;
  started_at?: string;
}

/** The agents of the last step UAM sent, and whether the turn that ran it ended. */
export interface SpecStepAgents {
  step: string;
  agents: SpecStepAgent[];
  ended: boolean;
}

/** `POST /api/sessions/{id}/spec/check`'s answer: the state, and why the Thread's skills were not reloaded, if not. */
export interface SpecCheckResult extends SpecState {
  reload_error?: string;
}

/** `POST /api/projects/{id}/spec/setup`'s answer: how the init went, and the state after it. */
export interface SpecSetupResult {
  ok: boolean;
  exit_code: number;
  stderr_tail: string;
  state: SpecState;
  /** The org file that could not be fetched, checked or written (`stage`); nothing ran and nothing was written. */
  org_error?: { kind: SpecOrgKind; stage: 'fetch' | 'check' | 'write'; message: string };
}

/** A catalog listed in the SDD Extension catalogs file; `error` says why it did not load ('' when it did). */
export interface SpecExtensionCatalog {
  name: string;
  url: string;
  install_allowed: boolean;
  error: string;
}

/**
 * A Spec Kit extension built into the `specify` CLI (`source` `builtin`) or listed in an org catalog (`source` its name).
 * `installable` is false for a catalog without `install_allowed` and for an entry with no usable version.
 * `installed_in` lists the Spec Kit Projects that have it; `installed_version` is '' unless the list was read for one
 * Project that has it.
 */
export interface SpecExtension {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  category: string;
  effect: string;
  source: string;
  builtin: boolean;
  installable: boolean;
  commands: number;
  hooks: number;
  license: string;
  repository: string;
  installed_in: string[];
  installed_version: string;
}

/** A Project in the extensions list; one without Spec Kit (`speckit` false) cannot be picked. */
export interface SpecExtensionProject {
  id: string;
  name: string;
  speckit: boolean;
  installed: number;
  /** Suggestions left from the last check for this catalog content; absent while suggestions are off or before a check. */
  suggested?: number;
}

/**
 * A suggested extension: `reason` is the Utility model's (`by` `utility`) or the rules' (`by` `facts`); `facts` are the
 * Project facts that matched it, such as `.github/ISSUE_TEMPLATE`.
 */
export interface SpecSuggestion extends SpecExtension {
  reason: string;
  by: 'facts' | 'utility';
  facts: string[];
}

/**
 * `GET /api/projects/{id}/spec/suggestions`: `on` false, with empty lists, while the switch is off or the Project has no
 * Spec Kit. `note` says why the Utility model gave no reasons; `dismissed` are the ones marked "Not useful".
 */
export interface SpecSuggestions {
  on: boolean;
  /** The hash of the catalog content the list is for; a change names it. */
  catalog: string;
  checked_at?: string;
  note: string;
  catalogs: SpecExtensionCatalog[];
  suggestions: SpecSuggestion[];
  dismissed: SpecSuggestion[];
}

/**
 * `GET /api/spec/extensions`: the built-in extensions and those of the org catalogs; `found` false without `specify` or
 * with the Spec Kit and OpenSpec switch off (`note` says so, and the lists are empty).
 */
export interface SpecExtensions {
  found: boolean;
  catalogs: SpecExtensionCatalog[];
  extensions: SpecExtension[];
  projects: SpecExtensionProject[];
  /** Why the list is short or empty, '' when nothing is missing: the built-ins could not be read, or the switch is off. */
  note: string;
}

/** `POST /api/projects/{id}/spec/extensions`'s answer: how Spec Kit's command ended, and the Project's spec state after it. */
export interface SpecExtensionResult {
  ok: boolean;
  exit_code: number;
  stderr_tail: string;
  state: SpecState;
}
