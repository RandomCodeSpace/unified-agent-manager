import type { Unavailable } from './types-workspace.ts';

export type SessionState =
  | 'idle'
  | 'starting'
  | 'working'
  | 'awaiting_permission'
  | 'awaiting_answer'
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'interrupted'
  | 'closed';

/** States in which the provider still holds the turn. */
export const LIVE: readonly SessionState[] = ['starting', 'working', 'awaiting_permission', 'awaiting_answer'];
/** States in which the provider is waiting for the user. */
export const ATTENTION: readonly SessionState[] = ['awaiting_permission', 'awaiting_answer'];

export interface Capabilities {
  cancel: boolean;
  permissions: boolean;
  directory_grants?: boolean;
  questions: boolean;
  plan?: boolean;
  session_diff: boolean;
  history: boolean;
  /** Recorded owner-turn prefixes can be copied natively, without resending prompts. */
  fork?: boolean;
  /** An open conversation's recorded suffix can be rewound natively, with a preview first. */
  rewind?: boolean;
  context_size: boolean;
  /** An already-open conversation can report native context categories and sources on demand. */
  context_breakdown?: boolean;
  execution_modes?: boolean;
  /** The provider reports account quota and per-Task AI units (#188); the second parity exception. */
  usage: boolean;
  /** Readonly native per-Task metrics, separate from account quotas and recorded AI units. */
  usage_metrics?: boolean;
  /** An open conversation answers a transient aside question; nothing is saved to the transcript. */
  aside?: boolean;
  /** Tasks may opt into the provider's assisted review of permission requests (`mode: 'assisted'`). */
  assisted_permissions?: boolean;
  /** Why Assisted is not offered now: the runtime refused the mode or its policy does not enable it (until it restarts or updates), or the reviewer model is missing. */
  assisted_unavailable?: string;
  /** The decision model suggested replies and CI failure kinds ask; absent while unknown, unavailable, or from an older service. */
  decision_model?: string;
  /** Why the decision API cannot run; absent while unknown, available, or from an older service. */
  decision_unavailable?: string;
  /** The decision models the account offers, the default marked; absent while unknown or unavailable. */
  decision_models?: { id: string; name: string; default?: boolean }[];
  /** A chosen model can title the provider's new Tasks (#183). */
  titles: boolean;
  /** The provider can run Utility AI jobs with host tools. */
  host_tools?: boolean;
  import: boolean;
  /** The provider's runtime sign-in is shown and changed in Settings (`api.account`). */
  account?: boolean;
  /** The runtime can sign in with a GitHub device code (`api.startDeviceSignIn`). */
  device_sign_in?: boolean;
  /** The provider's MCP servers can be listed and managed (a Task's MCP servers). */
  mcp?: boolean;
  /** The runtime's CLI version shows in Settings, which can update it (`api.providerCli`). */
  cli_update?: boolean;
  /** A Task can run as one of the Project's custom agents (`api.taskAgents`, `SessionSummary.agent`). */
  custom_agents?: boolean;
}

/** What a model accepts as uploads; absent on the model means it reports nothing and is not gated. */
export interface Media {
  images: boolean;
  pdf: boolean;
  types?: string[];
}

export type CostTier = 'low' | 'medium' | 'high' | 'very_high';

/** One context tier's token prices in AI Credits per `Prices.batch_size` tokens; an absent price was not reported. */
export interface TierPrices {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
  /** The tier's prompt budget; the long-context prices apply past it. */
  max_prompt_tokens?: number;
}

export interface Prices extends TierPrices {
  /** Tokens per priced batch (1,000,000 for Copilot); absent means 1,000,000. */
  batch_size?: number;
  long_context?: TierPrices;
}

/** One selectable model of the signed-in account. */
export interface Model {
  id: string;
  name: string;
  efforts: string[];
  /** Efforts the account cannot select now, each with the provider's reason (a Fusion level the plan lacks). */
  unavailable_efforts?: { effort: string; reason?: string }[];
  /** The effort of a Thread that names none; absent when the provider does not say. */
  default_effort?: string;
  context_sizes: { id: string; tokens: number }[];
  media?: Media;
  /** The provider's relative cost of the model; absent when it reports none. */
  cost_tier?: CostTier;
  /** Whole-number discount on usage billed through this model (Copilot's `auto`). */
  discount_percent?: number;
  /** A Fusion level promotion replaces the base discount during its UTC window. */
  fusion_promos?: {
    effort: string;
    default?: boolean;
    discount_percent: number;
    starts_at?: string;
    ends_at?: string;
  }[];
  /** Token prices; absent when the provider reports none (`auto`). */
  prices?: Prices;
}

/** The latest live context report: `prompt` and `cached` come from the latest main-agent call and may lag `used`. */
export interface ContextUsage {
  used: number;
  limit: number;
  prompt?: number;
  cached?: number;
  /** When the prompt cache the latest main-agent call left expires; absent when that is not known. */
  cache_expires_at?: string;
}

/** Native occupied counts and capacity; buffer overlaps the output and compaction reservations. */
export interface ContextInfo {
  model: string;
  total_tokens: number;
  limit: number;
  prompt_token_limit: number;
  compaction_threshold: number;
  buffer_tokens: number;
  system_tokens: number;
  conversation_tokens: number;
  tool_definition_tokens: number;
  mcp_tools_tokens: number;
}

export interface ContextAttribution extends Pick<
  ContextInfo,
  'model' | 'total_tokens' | 'limit' | 'prompt_token_limit' | 'compaction_threshold' | 'buffer_tokens'
> {
  model_source: string;
  compactions: number;
  categories: {
    system_prompt: number;
    custom_instructions: number;
    system_tools: number;
    mcp_tools: number;
    messages: number;
    free_space: number;
    buffer: number;
  };
  /** A parent's count includes its children; entries are not additive totals. */
  entries: { id: string; kind: string; label: string; parent_id?: string; tokens: number }[];
  truncated?: boolean;
}

/** The largest messages in context, most expensive first; ids are stable only within one read. */
export interface ContextHeaviest {
  total_tokens: number;
  messages: { id: string; role: string; label: string; tokens: number }[];
}

/** Read only for the current reader, never attached to Task stream or history state. */
export interface ContextBreakdown {
  info?: ContextInfo;
  attribution?: ContextAttribution;
  prefix?: ContextPrefix;
}

/**
 * What fills the prompt prefix. A null list is a half the runtime cannot report; servers and their tools come most
 * expensive first, instruction files in the runtime's merge order.
 */
export interface ContextPrefix {
  mcp_servers: { name: string; tokens: number; tools: { name: string; tokens: number; deferred?: boolean }[] }[] | null;
  instructions: { label: string; path: string; location: string; chars: number; conditional?: boolean }[] | null;
  truncated?: boolean;
}

/** One account quota of a provider with the `usage` capability. */
export interface Quota {
  provider: string;
  type: string;
  used: number;
  entitlement: number;
  unlimited: boolean;
  remaining_percent: number;
  overage: number;
  /** Present only while it lies in the future. */
  reset_at?: string;
  /** What used and entitlement count; absent when the provider has not said. */
  unit?: 'ai_credits' | 'requests';
  /** The account's plan tier as the provider names it, e.g. Copilot's "pro_plus". */
  plan?: string;
}

/** Input includes cache reads and writes. Total is the collector-normalized token count. */
export interface TokenCounts {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  total: number;
}

/** One aside answer; never part of the transcript. `aside` is its record once kept with the Task. */
export interface AsideAnswer {
  text: string;
  truncated?: boolean;
  aside?: Aside;
}

/** An answered aside kept with its Task (`GET /api/sessions/{id}/asides`, the `aside` event); never sent to the agent. */
export interface Aside {
  id: string;
  /** What the owner asked, without the earlier asides a follow-up carries. */
  question: string;
  answer: string;
  truncated?: boolean;
  asked_at: string;
  answered_at: string;
  /** The agent was working on a turn when it was asked. */
  working?: boolean;
  /** The turn it belongs to: the latest message the owner sent (not a steer) when it was asked; absent before any. */
  turn?: string;
}

export type TokenPeriodKey = 'today' | '7d' | '30d' | 'lifetime';
/** Transient native snapshot: model and agent projections overlap and are never added. */
export interface TaskUsageMetrics {
  started_at: string;
  current_model?: string;
  user_requests: number;
  premium_request_cost: number;
  api_duration_ms: number;
  ai_units?: number;
  last_input: number;
  last_output: number;
  code_changes: { files: number; added: number; removed: number };
  token_details: UsageTokenDetail[];
  models: UsageMetricModel[];
  agents: UsageMetricAgent[];
  truncated?: boolean;
}
export interface UsageTokenDetail {
  type: string;
  tokens: number;
}
/**
 * GET /api/sessions/{id}/time-split: where a Thread's time went, from its Copilot session journal (ms). Model time is
 * the sum of the model calls' own durations, subagents included; null when the CLI did not record them. Local time is
 * the wall time tools and scripts ran (parallel runs once), without waiting on the owner and without model time.
 * Waiting is reported apart and is in neither. `tools` is each tool's own run time without waiting, longest first;
 * its rows may add up to more than `local_ms`.
 */
export interface TimeSplit {
  model_ms: number | null;
  model_calls: number;
  local_ms: number;
  local_runs: number;
  waiting_ms: number;
  /** Permission requests, questions and elicitations, answered at once or not. */
  waits: number;
  tools: { name: string; ms: number; runs: number }[];
  /** The tokens the journal's usage records report, main agent and subagents; absent when none does, a count absent when no record has it. */
  tokens?: { input?: number; output?: number; cache_read?: number; reasoning?: number };
}
export interface UsageMetricModel {
  model: string;
  requests: number;
  premium_request_cost: number;
  ai_units?: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  reasoning?: number;
  cache_expires_at?: string;
  token_details: UsageTokenDetail[];
}
export interface UsageMetricAgent {
  id: string;
  name?: string;
  display_name?: string;
  api_duration_ms: number;
  ai_units: number;
  models: UsageMetricModel[];
}

export interface TokenUsageReport {
  since: string;
  today: string;
  collection?: {
    status: 'starting' | 'ready' | 'partial' | 'unavailable';
    updated_at?: string;
    copilot_since: string;
  };
  periods: Record<
    TokenPeriodKey,
    {
      models: (TokenCounts & { provider: string; model: string; cost_usd: number | null; cost_partial?: boolean })[];
      total: TokenCounts;
      cost_usd: number | null;
      unpriced_models: number;
    }
  >;
}

export interface TokenPrice {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
}

export interface TokenPriceCatalog {
  commit: string;
  models: {
    provider: string;
    model: string;
    rates: TokenPrice | null;
    /** `provider`: what the provider itself bills for the model. */
    source: 'provider' | 'manual' | 'bundled' | 'unpriced';
  }[];
}

/** `GET /api/usage`, the `usage` frame and the snapshot's `usage`: the last quota read that succeeded. */
export interface AccountUsage {
  quotas: Quota[];
  /** The latest read failed; the quotas are the previous ones. */
  stale: boolean;
  updated_at?: string;
}

/** A command the Task can run from the composer (`/name`). */
export interface Command {
  name: string;
  description: string;
  kind: 'skill' | 'command';
  input_hint: string;
  aliases?: string[];
  allow_during_turn?: boolean;
  disabled_reason?: string;
  input_choices?: { name: string; description: string }[];
  input_required?: boolean;
}

export type CommandResult =
  | { kind: 'text'; text: string; markdown?: boolean; prefill_input?: string }
  | { kind: 'select'; title: string; command: string; options: { name: string; description: string; group?: string }[] }
  | { kind: 'action'; action: 'model' | 'permissions' | 'context' | 'usage' | 'rename' }
  | { kind: 'completed'; text?: string };

export interface ExecutionState {
  known: boolean;
  mode?: 'interactive' | 'plan' | 'autopilot';
  /** Client only: `known` is false because this page lost its connection, not because the service lost the mode. */
  disconnected?: boolean;
  objective?: {
    id: number;
    objective: string;
    status: 'active' | 'paused' | 'completed';
    turn_count: number;
    pause_reason?: string;
    completion_summary?: string;
    credits_used?: number;
    credit_limit?: number;
  };
}

export interface FileEntry {
  path: string;
  type: 'file' | 'directory';
  /** Tree listings only: a file's git status as Changes names it (`modified`, `untracked`, `deleted`, ...), or `changed` for a folder holding changed files. */
  status?: string;
  /** Tree listings only: a file's bytes; absent from older services and for an empty file. */
  size?: number;
}

export interface FileList {
  files: FileEntry[];
  /** Why the list is empty or short (not a git tree, too many files); empty otherwise. */
  reason: string;
  /** The folder is the Project's, not the Thread's. */
  from_project?: FromProject;
}

/** Why the Project's folder answers for a Thread in a worktree: the worktree is gone, or does not have the file. */
export type FromProject = 'removed' | 'missing';

/** One folder in a `GET /api/fs/dirs` listing. `name` is sanitised for display; `path` is exact and is what navigation sends back. */
export interface DirEntry {
  name: string;
  path: string;
  /** Holds `.git` (a directory or, in a linked worktree, a file). */
  git: boolean;
  /** The name starts with `.`; the server lists these and the picker filters them. */
  hidden: boolean;
  /** A symbolic link to a directory. */
  link: boolean;
}

export interface DirList {
  path: string;
  /** Absent at `/`. */
  parent?: string;
  entries: DirEntry[];
  /** More than 1,000 folders; only the first 1,000 are listed. */
  truncated: boolean;
}

/** An upload of this Task. Without `id` there is no stored copy (a provider record only). */
export interface Attachment {
  id?: string;
  name: string;
  mime: string;
  size?: number;
  /** A document the provider did not pass to the model as a document: the agent read it from disk with its own tools. */
  not_native?: boolean;
}

export interface ProviderInfo {
  name: string;
  display_name: string;
  available: boolean;
  reason: string;
  /** Unavailable because the provider's runtime is signed out; `reason` then says to sign in in Settings. */
  signed_out?: boolean;
  /** Unavailable because the runtime is signed in as another account than the one this server is linked to; `reason` names both. */
  account_mismatch?: boolean;
  capabilities: Capabilities;
  /** Selectable models; empty means "provider default only". */
  models: Model[];
  /** The cheapest priced model not hidden in Settings, the Utility model while `title_model` names none; omitted when none is priced. */
  cheapest_model?: string;
  /** Which model Background AI uses and why, when it is not the chosen Utility model or, with Cheapest, the cheapest with no model hidden; omitted otherwise. */
  utility_note?: string;
  /** The CLI release Settings can update to (`ProviderCLI.latest` while `update_available`); omitted otherwise. */
  cli_update?: string;
  /** Unavailable because the installed CLI is older than the oldest release this UAM drives: an update is required. */
  cli_too_old?: boolean;
  /** Not known yet: its CLI did not answer in time, and the service asks it again by itself; `reason` says so. A `providers` frame follows. */
  starting?: boolean;
  /** Signed out because GitHub refuses the sign-in the runtime still reports (revoked or expired). */
  sign_in_rejected?: boolean;
}

/** A provider runtime's sign-in, shared by every Task on the server; it never carries a credential. */
export interface ProviderAccount {
  signed_in: boolean;
  login?: string;
  host?: string;
  /** How a signed-in runtime gets its credential. */
  source?: 'stored' | 'env' | 'gh-cli' | 'other';
  /** The service environment variable whose token takes precedence over a sign-in made here; never its value. */
  env_var?: string;
  message?: string;
  /** False after a sign-in the runtime could not store: it lasts until the service restarts. */
  stored?: boolean;
  /** GitHub's reason for refusing the sign-in the runtime still reports (revoked or expired); absent while accepted. */
  rejected?: string;
  /** The one account this server is linked to; absent until the first sign-in links one. */
  linked?: { login: string; host?: string; linked_at: string };
}

/**
 * A device-code sign-in, one per server: `waiting` carries the page and the code to enter there, `signed_in` the
 * account, `failed` the reason. `idle` means none has started.
 */
export interface DeviceSignIn {
  state: 'idle' | 'starting' | 'waiting' | 'signed_in' | 'failed' | 'canceled';
  verification_uri?: string;
  user_code?: string;
  error?: string;
  account?: ProviderAccount;
}

/**
 * The provider's CLI on the server, one per server: the installed version, the newest stable release and the update
 * job. The server picks the update's target; `state` is `idle` until an update has started.
 */
export interface ProviderCLI {
  /** The version installed, e.g. "1.0.89"; may carry a prerelease suffix ("1.0.93-1"). */
  installed?: string;
  /** After an update, the older version the runtime still runs until no Copilot Task works or waits and it restarts. */
  running?: string;
  /** The newest stable release. */
  latest?: string;
  /** `latest` is newer than `installed`, not `incompatible`, and nothing is `manual`. */
  update_available: boolean;
  /** Why UAM cannot update the CLI here. */
  manual?: string;
  /** Set when `installed` is older: the oldest release this UAM drives. The CLI cannot start until it is updated. */
  minimum?: string;
  /** The newest release the SDK refused; never offered as an update. */
  incompatible?: string;
  /** RFC 3339 time of the last successful check. */
  checked_at?: string;
  /** Why the last check failed. */
  check_error?: string;
  state: 'idle' | 'updating' | 'updated' | 'failed';
  /** The version being installed (`updating`), or the last one installed (`updated`, `failed`). */
  target?: string;
  /** Why the update failed (`failed`). */
  error?: string;
  /** Turns the running CLI's model requests stalled twice in since it started: a restart is due. */
  stalled?: number;
}

/** What a runtime restart reports (`api.restartProviderCli`). */
export interface CLIRestart {
  /** Threads that were working or waiting on the runtime when it stopped. */
  interrupted: number;
}

/** Refusal code of a create or send while the Task's provider is signed out. */
export const SIGNED_OUT = 'provider_signed_out';

/** Refusal code of a sign-in as another account than the linked one, and of a create or send while the runtime is signed in as one. */
export const ACCOUNT_NOT_LINKED = 'account_not_linked';

/** One named response style; `text` replaces the provider's own style instructions. */
export interface OutputStyle {
  name: string;
  text: string;
}

/** The name a Thread or Project picks for the provider's own style; absent (or '') inherits instead. */
export const PROVIDER_STYLE = 'Copilot';
export const PROVIDER_LABEL = "Copilot's own";

/** One busy Thread that holds back a service restart until idle, or that a forced restart stops. */
export interface BusyThread {
  id: string;
  title: string;
  state: string;
}

/**
 * The UAM the service runs and the one installed at its binary's path (`go install`, `make install`, a package
 * manager). A restart runs the installed binary (even the same version), waiting until idle unless forced with `now`.
 */
export interface ServiceStatus {
  running: string;
  /** The version at the binary's path; absent while it cannot be read (`error` says why). */
  installed?: string;
  restart: 'none' | 'available' | 'pending' | 'restarting';
  error?: string;
  /** When this service process started; a change means a restart happened even onto the same version. */
  started_at?: string;
  /** Busy Threads a restart waits for or stops (bounded); `busy_total` holds the full count when > 0. */
  busy?: BusyThread[];
  busy_total?: number;
  /** A backup or a restore runs, which a restart waits for unless it is forced. */
  backup?: boolean;
}

/** A disk UAM writes to that is nearly full: what UAM keeps on it, and `broken` once saving is about to fail. */
export interface DiskLow {
  of: 'settings' | 'worktrees' | 'settings and worktrees';
  state: 'look' | 'broken';
  free_bytes: number;
}

export interface DiskInfo {
  free_bytes: number;
  total_bytes: number;
  low: boolean;
}

export interface Meta {
  /** Output styles built into uam (`output-style-v1`), read only and offered next to `Settings.output_styles`. */
  output_styles?: OutputStyle[];
  version: string;
  providers: ProviderInfo[];
  recent_workdirs: string[];
  /** Syntax-only temporary-file eligibility; availability is checked only on Open. */
  temp_root?: string;
  temp_root_aliases?: string[];
  /** The UAM installed at the service's binary path and the restart onto it, as last read; absent on a service that cannot restart itself. */
  service?: ServiceStatus;
  /** The disk holding the folder new worktrees go in; `low` below 10% free. Absent from older servers. */
  disk?: DiskInfo;
  /** When the service started: a change means it restarted. Absent from older servers. */
  started?: string;
  /** How far the clock of the service is ahead of UTC, in minutes: routines run by it. */
  utc_offset: number;
}

/** One worktree folder uam made and the Thread it was made for, while one still has it. */
export interface WorktreeEntry {
  path: string;
  branch?: string;
  project_id?: string;
  task_id?: string;
  thread?: string;
  stage?: 'active' | 'settled' | 'archived';
  /** Absent until measured in the background; `size_partial` says the walk stopped early (at least this much). */
  size_bytes?: number;
  size_partial?: boolean;
  /** Changed files, untracked ones included, that removing it loses; commits on no remote. */
  uncommitted: number;
  /** The service could not read all of those files: there are at least `uncommitted`. */
  incomplete?: boolean;
  unpushed: number;
  /** `remove` while Remove would be refused whatever is confirmed: its Thread is working, it is off its Thread's branch, git has it locked, or it is no longer a git worktree. */
  unavailable?: Unavailable[];
  /** Why the clean-up leaves it, once no active Thread has it, and the open request it waits for. */
  kept?: string;
  url?: string;
}

/** A branch uam made that no listed worktree has checked out, and why it is still here (`kept`). */
export interface KeptBranch {
  project_id: string;
  task_id?: string;
  thread?: string;
  stage?: 'active' | 'settled' | 'archived';
  branch: string;
  /** Its commit; deleting it needs the one that was shown. */
  tip: string;
  kept: string;
  url?: string;
  /** Commits on no other branch, tag or remote: what deleting it loses. */
  commits: number;
  /** A copy is on origin, which stays. */
  pushed?: boolean;
  /** `remove` while the service would refuse it: a Thread, a folder or a branch request has it. */
  unavailable?: Unavailable[];
}

/** POST /api/worktrees/clean: what it removed, and the branches of finished work that stay. */
export interface CleanResult {
  worktrees: number;
  branches: number;
  stay: number;
  /** The copies on origin whose deletion starts now, in the background. */
  remote?: number;
}

/** The copies on origin of the branches UAM deleted: how many it deleted, and those that stay there. */
export interface RemoteBranches {
  deleted: number;
  refused?: RefusedBranch[];
}

export interface RefusedBranch {
  branch: string;
  /** Why it stays: what UAM, origin or its host says. */
  reason: string;
}

/** A worktree removed on its own when its Thread settled, was archived or deleted. */
export interface RemovedWorktree {
  path: string;
  branch: string;
  /** The branch was removed too: its work was merged into the default branch. */
  branch_removed?: boolean;
  project_id?: string;
  task_id?: string;
  thread?: string;
  size_bytes?: number;
  at: string;
}

/** A backup file kept on the server: made here (`export`, or uploaded) or made before an import (`automatic`). */
export interface BackupItem {
  id: string;
  kind: 'export' | 'automatic';
  name: string;
  size: number;
  made_at: string;
  secrets: 'none' | 'encrypted';
  usage_detail: boolean;
}

/**
 * The backup or restore running in the background, with its progress. Phases: export `collect`, `write`, `compress`;
 * restore `backup_first`, `verify`, `stage`, `restart` (kept until UAM restarts). A failure stays as `failed`, with
 * `note` saying why, until `DELETE /api/backups/running` dismisses it.
 */
export interface BackupRun {
  id: string;
  kind: 'export' | 'restore';
  phase: 'collect' | 'write' | 'compress' | 'backup_first' | 'verify' | 'stage' | 'restart' | 'failed';
  done_bytes: number;
  total_bytes: number;
  note: string;
}

/** GET /api/backups, and the SSE event `backups`. */
export interface Backups {
  enabled: boolean;
  running: BackupRun | null;
  items: BackupItem[];
  estimate: { projects: number; threads: number; routines: number; bytes: number; usage_detail_bytes: number };
  /** The last restore applied, for the banner after UAM restarts. */
  last_import: { counts: { projects: number; threads: number; routines: number }; at: string } | null;
  /** When UAM last copied its own state file, which it does once a day; null before the first copy. */
  daily_copy: string | null;
}

/** The SSE event `backups`: the job's state, and the whole list when a job ends or after an upload or a delete. */
export interface BackupsEvent {
  seq: number;
  running: BackupRun | null;
  items?: BackupItem[];
}

/** One Project of a backup, and where it goes on this machine. */
export interface BackupProject {
  id: string;
  name: string;
  dir: string;
  found: boolean;
  suggestion?: { dir: string; same_remote: boolean };
  /** The Project's remote, from the manifest; optional. */
  git_remote?: string;
}

/** POST /api/backups/{id}/preview: what an import of the backup would do. */
export interface BackupPreview {
  /** An `automatic` backup takes no remap; its `projects` is empty. */
  kind: 'export' | 'automatic';
  manifest: {
    made_at: string;
    uam_version: string;
    copilot_cli_version: string;
    machine: { home: string; config_dir: string };
    secrets: 'none' | 'encrypted';
    usage_detail: boolean;
    size: number;
  };
  counts: { projects: number; threads: number; routines: number };
  versions: {
    uam: { backup: string; here: string; ok: boolean };
    copilot_cli: { backup: string; here: string; newer_in_backup: boolean };
  };
  projects: BackupProject[];
  secrets: 'none' | 'encrypted' | 'unlocked' | 'wrong_passphrase';
  tries_left: number;
  backup_first: { projects: number; threads: number; path: string };
  sign_in_after: { what: string; why: string }[];
}

/** POST /api/backups/{id}/restore: a Project folder per Project ID, or "skip". */
export interface BackupRestore {
  remap?: Record<string, string>;
  passphrase?: string;
  without_secrets?: boolean;
}

/**
 * GET /api/session-stats: the last scan of every Copilot session journal, as written to `path`. Keys are `<group>.<name>`.
 * The server scans again in the background when the last scan is over an hour old or `?scan=1` asks for one.
 */
export interface SessionStats {
  path: string;
  /** Empty until the first scan has ended. */
  stats: { key: string; value: string }[];
  /** The journal counts over the last 7 days' events (no uam or config keys). */
  recent: { key: string; value: string }[];
  /** A scan is running in the background: the counts are the last scan's until it ends. */
  scanning: boolean;
  /** Why the last background scan failed. */
  error?: string;
}

/** One line of GET /api/health. `text` is in the report too; `detail` (a path, a host, an account) is on the page only. */
export interface HealthCheck {
  name: string;
  state: 'ok' | 'look' | 'broken';
  text: string;
  detail?: string;
  /** The next step where no Settings page takes it; `page` is the id of the one that does. */
  fix?: string;
  page?: string;
}

/** GET /api/health: the checks, run for this request. */
export interface Health {
  checked_at: string;
  checks: HealthCheck[];
}

export type AlertFormat = 'json' | 'text' | 'ntfy';
export type AlertKind = 'question' | 'permission' | 'failed' | 'finished' | 'ship' | 'disk';

/** GET /api/browser: the setup of the two browsers that agents can use. To read it never makes the owner's browser ask. */
export interface BrowserStatus {
  cli: PlaywrightCli;
  /** Absent while My browser is off. */
  owner?: OwnerBrowser;
  server: ServerBrowserStatus;
}

/** `playwright-cli` on the server, which both browsers need. */
export interface PlaywrightCli {
  state: 'ready' | 'missing' | 'old' | 'broken';
  path?: string;
  version?: string;
  /** The oldest version that works. */
  minimum: string;
  /** For `missing` the folders where UAM looked, for `broken` what the program said. */
  detail?: string;
}

/** The browser on the owner's computer, behind the forwarded port. */
export interface OwnerBrowser {
  port: number;
  port_state: 'ready' | 'closed' | 'no_answer' | 'other';
  /** Whether it asks for Allow, for each thread. */
  asks: boolean;
  /** After Disconnect, it waits for Check again. */
  cut: boolean;
  /** How many threads are connected. */
  threads: number;
}

/** A command that agents run on the owner's Windows computer without a question; `exact` when a * in it is only a character. */
export interface ComputerRule {
  text: string;
  exact?: boolean;
}

/** GET /api/computer: the owner's Windows computer, as the look at its port found it now. The key is never sent back. */
export interface ComputerStatus {
  port: number;
  state: 'ready' | 'closed' | 'no_answer' | 'other' | 'no_key' | 'wrong_key';
  /** Its name, the user and the version of PowerShell; empty while it is not `ready`. */
  computer: string;
  user: string;
  powershell: string;
  has_key: boolean;
  /** Why the saved key cannot be used. */
  key_error?: string;
  rules: ComputerRule[];
}

/** PATCH /api/computer. An empty key removes the saved one. */
export interface ComputerChange {
  port?: number;
  key?: string;
  add_rule?: string;
  remove_rule?: ComputerRule;
}

/** One command that an agent asked for (GET /api/computer/history, the newest first). It has no output. */
export interface ComputerCommand {
  id: string;
  at: string;
  thread_id: string;
  /** The thread's name at that time. */
  thread: string;
  computer: string;
  command: string;
  /** `waiting`: the owner has the question; `rule`: on the list; `none`: it did not run, and the owner did not refuse it. */
  decided: 'waiting' | 'rule' | 'once' | 'refused' | 'none';
  rule?: string;
  /**
   * Absent while it runs, and when it did not run. `errors`: to its end, with errors of PowerShell; `running`: it did
   * not stop when it had to; `lost`: UAM does not know how it ended.
   */
  ended?: 'done' | 'errors' | 'failed' | 'timeout' | 'stopped' | 'running' | 'lost';
  exit: number;
  ms: number;
}

/** The Chrome that UAM runs on the server, and why its last start failed. */
export interface ServerBrowserStatus {
  /** The path of the program; absent when there is none. `version` is as `Chrome 149`. */
  program?: string;
  version?: string;
  runs: boolean;
  threads: number;
  problem?: 'sandbox' | 'start';
  /** What Chrome said, for `start`. */
  detail?: string;
}

/** GET /api/alerts: the notices that also go to one web address, of which only the host is ever sent back. */
export interface Alerts {
  on: boolean;
  /** Empty without an address. */
  host: string;
  format: AlertFormat;
  notices: AlertKind[];
  /** Why the saved address cannot be used. */
  error?: string;
}

/** PATCH /api/alerts: an empty `url` removes the address and turns alerts off. */
export type AlertsChange = Partial<Pick<Alerts, 'on' | 'format' | 'notices'>> & { url?: string };

/** GET /api/worktrees: biggest first, from every folder worktrees went in. */
export interface Worktrees {
  /** The folder new worktrees go in. */
  root: string;
  /** The folder worktrees used to go in; absent from older servers. */
  default_root?: string;
  disk?: DiskInfo;
  worktrees: WorktreeEntry[];
  /** Absent without one, and from older servers. */
  branches?: KeptBranch[];
  /** Absent when there is nothing to say, and from older servers. */
  remote?: RemoteBranches;
  removed: RemovedWorktree[];
}

/** One path as the resolve route answers it. */
export interface ResolvedFile {
  path: string;
  /** `path` itself is a readable file. */
  exists: boolean;
  kind: 'file' | 'directory' | 'unavailable';
  /** The one file that a name or partial path means, when `path` itself is none. */
  target?: string;
  /** The first files that a name can mean when it means several; `more` when there are others. */
  matches?: string[];
  more?: boolean;
  /** The Task's directory was not searched for this name: `searchFiles` does. */
  search?: boolean;
  /** The file or folder is in the Project's folder, not in the Thread's. */
  from_project?: FromProject;
  /** The absolute path names the file `target` of this Project's folder. */
  project?: { id: string; name: string };
}

export interface FileGrant {
  id: string;
  url: string;
  name: string;
  mime: string;
  size: number;
  expires_at: string;
}

/** A Task's permission policy. Routines stay Safe or Yolo. */
export type PermissionMode = 'safe' | 'yolo' | 'assisted';

/** Settings a new Task starts with. `context_size` is `default` when unset; `effort` may be empty. Assisted needs `assisted-default-v1`. */
export interface TaskDefaults {
  provider: string;
  model: string;
  effort: string;
  context_size: string;
  mode: PermissionMode;
}

/** A new Task's settings: the defaults, with any permission mode chosen for this Task. */
export type TaskSettings = Omit<TaskDefaults, 'mode'> & { mode: PermissionMode };

export const BADGE_COLORS = [
  'red',
  'orange',
  'amber',
  'lime',
  'green',
  'teal',
  'cyan',
  'blue',
  'violet',
  'pink',
] as const;
export type BadgeColor = (typeof BADGE_COLORS)[number];
/** The colours a person picks from. Violet is retired: a stored violet badge still loads and draws blue. */
export const PICKED_BADGE_COLORS = BADGE_COLORS.filter((c) => c !== 'violet');

/** The file follows the project. The saved symbol is a fallback unless pinned. */
export interface Badge {
  icon?: string;
  image?: { path: string; url: string };
  pinned?: boolean;
  text: string;
  color: BadgeColor;
}

export type SendDefault = 'steer' | 'queue';

/**
 * A custom (BYOM) model, offered by Copilot as `name/model_id`. Keys may be supplied
 * directly or through `api_key_env`; saved key values never come back in responses.
 */
export interface CustomModel {
  /** Omitted for a chat model. */
  role?: 'decision' | 'chat-decision';
  /** Send decisions to /systemone independently of the chat API. */
  system_one?: boolean;
  /** Provider name: letters, digits, `.`, `_`, `-`. Models with one name share its URL and key variable. */
  name: string;
  display_name?: string;
  base_url: string;
  model_id: string;
  /** Enable image input for this model. Defaults to false. */
  vision?: boolean;
  /** Reasoning levels this chat model accepts. Omit to use only the model default. */
  efforts?: string[];
  wire_api?: 'completions' | 'responses';
  api_key_env: string;
  /** Write only. Omit to keep a saved key for the same provider connection. */
  api_key?: string;
  /** Output only: whether a saved or environment key is available. */
  key_present?: boolean;
  /** Output only: why a saved key is not available. */
  key_error?: string;
}

export type GitLabAuthSource = '' | 'auto' | 'pat' | 'env' | 'gcm' | 'glab';
/** A GitLab host's sign-in; the token itself is never sent back. */
export interface GitLabHostSetting {
  host: string;
  auth_source?: GitLabAuthSource;
  token_present: boolean;
  token_error?: string;
  /** When its sign-in was saved last; absent for one from an older version. */
  changed_at?: string;
}
/** `token` omitted or `''` keeps the saved one; `clear_token` drops it. A host left out of the list loses its token. */
export interface GitLabHostPatch {
  host: string;
  auth_source?: string;
  token?: string;
  clear_token?: boolean;
}

/** The web interface's settings, kept by the service so they apply in every browser. */
export interface Settings {
  /** Manual USD prices per million tokens, keyed by provider and exact model ID. PATCH replaces the map. */
  token_prices?: Record<string, Record<string, TokenPrice>>;
  /** What Enter does while a turn runs. */
  send_default: SendDefault;
  /** Initial project folder on this instance. Empty or absent uses the service user's home; PATCH an empty string clears it. */
  default_project_dir?: string;
  /** Model IDs not offered anywhere a model is chosen, by provider; omitted when none is hidden (#191). */
  hidden_models?: Record<string, string[]>;
  /**
   * The Utility model by provider, the model UAM uses for its own small AI jobs such as titling new Tasks: a model ID,
   * or `none` to keep the provider's own title. A provider without an entry uses its `cheapest_model` only. PATCH `''`
   * unsets.
   */
  title_model?: Record<string, string>;
  decision_model?: string;
  /** OpenAI-compatible models the owner brought; omitted when there are none. PATCH replaces the whole list. */
  custom_models?: CustomModel[];
  /** What a new Task starts with, shared by every browser; omitted until set, and the provider's own defaults apply then. */
  task_defaults?: TaskDefaults;
  /** `false` when replies to send next are not offered after a turn; absent while they are (the default). */
  suggest_replies?: boolean;
  /** `false` when Threads are not marked as ready to settle; absent while they are (the default). */
  suggest_settle?: boolean;
  /** How often, in minutes, finished Threads are checked for the settle suggestion: 5, 15, 30 or 60; omitted for the default, 15. PATCH null puts it back. */
  settle_check_minutes?: number | null;
  /** Utility model calls a day, 0 for none, null for no limit. */
  utility_daily_limit?: number | null;
  /** The share of the context, in percent (50 to 90), at which a Task's conversation starts compacting; omitted for the default, 80. PATCH null puts it back. */
  compact_threshold?: number | null;
  /** The port on the server that the owner forwards to the browser on their computer, 1024 to 65535; omitted for the default, 9222. PATCH null puts it back. */
  browser_port?: number | null;
  /** How many Threads work at the same time, 1 to 20; absent for no limit, the default. PATCH null turns it off. */
  thread_limit?: number | null;
  /** Whether a turn that edited files has its Project's check command run, a failure going back to the agent up to twice per message (`check-gate-v1`); absent while off, the default. */
  check_gate?: boolean;
  /** Whether a new Thread can build its first message with Spec Kit; absent while off, the default. */
  spec_kit?: boolean;
  /** The constitution of the company, for a project without one: an absolute path or an https address; absent for none. PATCH `''` clears it. */
  spec_kit_constitution?: string;
  /** The Spec Kit extensions that a new setup installs, by name; absent for none. */
  spec_kit_extensions?: string[];
  /** `false` when a turn that failed on a rate limit (after the reset the provider reported, at most a day, else 30 s, 2 min and 5 min) or a full context (compacted, once) is not continued by itself (`failure-retry-v1`); absent while it is, the default. */
  failure_retry?: boolean;
  /** Whether the Decision model checks a Thread's title every third turn that ends with a reply, and the Utility model retitles it when the title is out of date; absent while off, the default. Renamed, pinned and settled Threads are skipped. */
  retitle_threads?: boolean;
  /** Whether Copilot may offer to finish a rate-limited request on Fusion, which UAM always asks you about first; absent while off, the default. It changes for conversations opened or reopened afterwards. */
  auto_mode_recovery?: boolean;
  /** Whose turns, interrupted by the last service stop, UAM asks the agents to continue; absent for those of Threads in Allow all, the default. PATCH takes `'allow_all'` for it. */
  resume_turns?: 'never' | 'allow_all' | 'always';
  /** Whether agents can use the browser on the owner's computer (`uam_browser`); absent while off, the default. It changes for conversations opened or reopened afterwards; turning it off disconnects at once. */
  my_browser?: boolean;
  /** Whether that Chrome starts without its sandbox, for a server on which it cannot make one; absent while off, the default. A change ends a Chrome that runs. */
  server_browser_no_sandbox?: boolean;
  /** Whether agents can run PowerShell commands on the owner's Windows computer (`uam_powershell`); absent while off, the default. It changes for conversations opened or reopened afterwards; turning it off ends the commands at once. */
  my_computer?: boolean;
  /** Whether a Thread's failed pipeline (GitHub Actions through gh, GitLab through the GitLab monitor) is sent back to it as a uam turn, at most twice before the owner's next message; absent while off, the default. */
  ci_fix_loop?: boolean;
  /** Whether new comments of unresolved review threads on a Thread's open pull or merge request are sent back to it as a uam turn, each comment once; absent while off, the default. */
  review_feedback?: boolean;
  /** Whether Threads offer Ship, which takes one Thread's work to a merged pull or merge request; absent while off, the default. */
  ship?: boolean;
  /** Whether a model other than the Thread's looks once at the changes a Ship is about to merge; it does nothing while `ship` is off. Absent while off, the default. */
  ship_review?: boolean;
  /** Whether a Thread's pull or merge request is squash-merged once it is mergeable with its checks passed, no review thread is unresolved and the Thread is idle on its head; absent while off, the default. */
  merge_when_green?: boolean;
  /** Whether the copy on origin of a merged branch UAM made stays when UAM deletes the local one; absent while it goes too, the default. */
  keep_remote_branches?: boolean;
  /** The pages say that UAM deletes merged branches on origin too, until the owner closes it. */
  remote_notice?: boolean;
  /** Whether new Threads start in the Project folder; absent while they start in a new worktree from origin's default branch, the default. */
  threads_in_folder?: boolean;
  /** Whether routines can fire on repository events (an issue gets a label, a pull or merge request opens, a pipeline fails on the default branch), checked every 5 minutes with gh or glab; absent while off, the default. Off hides the choices and stored event routines do not fire. */
  routine_events?: boolean;
  /** Whether the new thread page lists the open issues of the Project's GitHub or GitLab repository, and on GitLab those assigned to the account; absent while off, the default. */
  open_issues?: boolean;
  /** Whether Settings → Backups makes, lists and imports backups; absent while off, the default. Off, every /api/backups route answers 404. */
  backups?: boolean;
  /** Whether Threads can message each other across Projects with `uam_send`. Absent while on, the default. A Thread gets the tool when its conversation next opens. */
  thread_messages?: boolean;
  /** Whether a Thread can be put in Autopilot (`autopilot-setting-v1`); absent while off, the default. A routine's own Autopilot choice does not depend on it. */
  autopilot?: boolean;
  /** An unbudgeted Allow all Thread starts the Threads it asks for without a confirmation. */
  allow_all_launch?: boolean;
  /** Investigate failed pipelines for commits made through UAM, starting with the Utility model. Off by default. */
  gitlab_auto_investigate?: boolean;
  /** How UAM signs in to each GitLab host; omitted when there are none. PATCH `GitLabHostPatch[]` replaces the whole list. */
  gitlab_hosts?: GitLabHostSetting[];
  /** Agents' pull and merge request instructions, which the Utility model also writes GitLab merge request descriptions with; absent for `DEFAULT_MR_PROMPT`. PATCH `''` puts the default back. */
  gitlab_mr_prompt?: string;
  /** Agents' commit message instructions (`git-rules-v1`); absent for `DEFAULT_COMMIT_PROMPT`. PATCH `''` puts the default back. */
  commit_prompt?: string;
  /** The main agent of a Thread gets `agent_prompt` in place of Copilot's own working rules; absent while off, the default. */
  own_prompt?: boolean;
  /** The instructions for the main agent while `own_prompt` is on; absent for `DEFAULT_AGENT_PROMPT`. PATCH `''` puts the default back. */
  agent_prompt?: string;
  /** The Co-authored-by trailer of agents' commits (`git-rules-v1`); an empty name lets the provider pick one. Absent while off with no name kept. */
  coauthor?: { enabled?: boolean; name?: string };
  /** The output style library (`output-style-v1`): named texts that replace the provider's own response style. PATCH replaces the list; a default no longer in it is cleared. */
  output_styles?: OutputStyle[];
  /** The default style's name; absent for the provider's own. */
  output_style?: string;
  /** What the names of new Thread branches start with (`branch-prefix-v1`): `''` for none; absent for `DEFAULT_BRANCH_PREFIX`. A prefix not ending in `/` or `-` gets a `/`. Existing branches keep their names. */
  branch_prefix?: string;
  /** Domains (host names, wildcard subdomains or IPv4 addresses, with optional port) added to the CSP of agent-made pages; omitted when empty. */
  trusted_domains?: string[];
}

export type SettingsPatch = Partial<Omit<Settings, 'gitlab_hosts' | 'remote_notice'>> & {
  gitlab_hosts?: GitLabHostPatch[];
};

/** The prefix of new Thread branches while `Settings.branch_prefix` is absent. */
export const DEFAULT_BRANCH_PREFIX = 'uam/';

/** The provider's own compaction threshold, in percent: where `Settings.compact_threshold` starts. */
export const DEFAULT_COMPACT_THRESHOLD = 80;

/** The service's built-in commit message instructions: what an empty `Settings.commit_prompt` uses. */
export const DEFAULT_COMMIT_PROMPT = `Write one line only: "type(scope): summary" (Conventional Commits). Type is feat, fix, docs, style, refactor, perf, test, build, ci, chore or revert. The scope is optional, and "!" after it marks a breaking change. Write the summary in the imperative, in plain words, at most 72 characters, with no period at the end. Add no body.`;

/** The service's built-in pull and merge request instructions: what an empty `Settings.gitlab_mr_prompt` uses. */
export const DEFAULT_MR_PROMPT = `- Write for a colleague who uses the product but does not read code, such as a product owner, a tester or a manager.
- Title: one short line that says what is better for the people who use it. Keep the style of the repository's commits (Conventional Commits when it uses them).
- Description, at most 120 words, in three short parts:
  **What was wrong** (or **What was missing**): what a person saw or could not do, with one real example.
  **What is different now**: what the person sees or can do now.
  **How to check it**: the steps to see it in the product, then one sentence about the automatic tests.
- Name things as the product shows them. Use no names of files, functions, components, libraries or tests, and no internal words.
- When people see no difference, say that first, then what the change is good for. Here the name of a library or a tool is fine.
- Add **Good to know** only for a risk, a limit, or something that people must do after the update.`;

/** Replies suggested for the transcript ending with item `item_id`; both empty when none are offered. */
export interface Suggestions {
  item_id: string;
  replies: string[];
}

/** One Utility model call (Background AI); tokens are the provider's figures unless `estimated` (4 characters a token). */
export interface UtilityCall {
  id: number;
  at: string;
  /** The server's local date, YYYY-MM-DD. */
  day: string;
  purpose: string;
  provider?: string;
  model?: string;
  /** A title older versions made with the Task's own model after the cheapest model failed. */
  session_model?: boolean;
  task_id?: string;
  project_id?: string;
  prompt_chars: number;
  reply_chars: number;
  input_tokens: number;
  output_tokens: number;
  estimated?: boolean;
  credits?: number;
  duration_ms: number;
  outcome: 'ok' | 'error' | 'skipped';
  answer?: string;
  valid?: boolean;
  retry?: boolean;
  fallback?: boolean;
  /** A historical call exempt from the daily limit. */
  uncounted?: boolean;
  /** Why it was skipped (`daily_limit`, `invalid_streak`, `off`) or failed. */
  reason?: string;
}

export interface UtilityDay {
  day: string;
  calls: number;
  errors: number;
  skipped: number;
  prompt_chars: number;
  reply_chars: number;
  input_tokens: number;
  output_tokens: number;
  estimated?: boolean;
  credits?: number;
}

/** GET /api/utility: today against the daily limit, every day kept with its totals, and a page of calls, newest first. */
export interface UtilityLog {
  /** `unlimited` is set while the limit is lifted; the day never pauses for it then. `paused_purposes` are paused until
   * `resets_at` after repeated unusable answers. */
  today: {
    day: string;
    calls: number;
    limit: number;
    unlimited?: boolean;
    paused: boolean;
    paused_purposes?: string[];
    resets_at: string;
  };
  days: UtilityDay[];
  calls: UtilityCall[];
  /** Pass as `before` for the next page; absent on the last. */
  next?: number;
}
