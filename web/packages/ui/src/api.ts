// Typed mirror of docs/reference/http-api.md plus the additions decided in
// issue #142 (projects, model catalog, titles, subagents). Field names are the
// wire names (snake_case). Paths keep the `sessions` name; the UI calls them
// Tasks.

import { visibleModels } from './lib/models';
import { foregroundRead } from './lib/reads';
import { PREVIEW_BYTES, previewMetadata, readTextPreview, type PreviewMetadata, type TextPreview } from './lib/preview';
import type { FlowGraph } from './lib/flowGraph';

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
  questions: boolean;
  plan?: boolean;
  session_diff: boolean;
  history: boolean;
  /** Recorded owner-turn prefixes can be copied natively, without resending prompts. */
  fork?: boolean;
  /** An open conversation's recorded suffix can be rewound natively, with a preview first. */
  rewind?: boolean;
  context_size?: boolean;
  /** An already-open conversation can report native context categories and sources on demand. */
  context_breakdown?: boolean;
  execution_modes?: boolean;
  /** The provider reports account quota and per-Task AI units (#188); the second parity exception. */
  usage?: boolean;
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
  /** A chosen model can title the provider's new Tasks (#183). */
  titles?: boolean;
  /** The provider can run Utility AI jobs with host tools. */
  host_tools?: boolean;
  import?: boolean;
  /** The provider's runtime sign-in is shown and changed in Settings (`api.account`). */
  account?: boolean;
  /** The runtime can sign in with a GitHub device code (`api.startDeviceSignIn`). */
  device_sign_in?: boolean;
  /** The provider's MCP servers can be listed and managed (Settings → MCP servers, a Task's MCP servers). */
  mcp?: boolean;
  /** The runtime's CLI version shows in Settings, which can update it (`api.providerCli`). */
  cli_update?: boolean;
  /** The models the provider's subagents may use can be limited (`Settings.subagent_models`). */
  subagent_models?: boolean;
  /** Its built-in GitHub MCP server is turned on and off for Tasks by `Settings.github_mcp`. */
  github_mcp?: boolean;
  /** A Task can run as one of the Project's custom agents (`api.taskAgents`, `SessionSummary.agent`). */
  custom_agents?: boolean;
}

/** What a model accepts as uploads; absent on the model means it reports nothing and is not gated. */
export interface Media {
  images: boolean;
  pdf: boolean;
  /** Most images one prompt may carry; absent or 0 means no reported limit. */
  max_images?: number;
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
  efforts?: string[];
  /** Efforts the account cannot select now, each with the provider's reason (a Fusion level the plan lacks). */
  unavailable_efforts?: { effort: string; reason?: string }[];
  context_sizes?: { id: string; tokens: number }[];
  media?: Media;
  /** The provider's relative cost of the model; absent when it reports none. */
  cost_tier?: CostTier;
  /** Whole-number discount on usage billed through this model (Copilot's `auto`). */
  discount_percent?: number;
  /** Token prices; absent when the provider reports none (`auto`). */
  prices?: Prices;
}

/** The latest live context report: `prompt` and `cached` come from the latest main-agent call and may lag `used`. */
export interface ContextUsage {
  used: number;
  limit: number;
  prompt?: number;
  cached?: number;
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

export interface ContextAttribution extends Pick<ContextInfo, 'model' | 'total_tokens' | 'limit' | 'prompt_token_limit' | 'compaction_threshold' | 'buffer_tokens'> {
  model_source: string;
  compactions: number;
  categories: { system_prompt: number; custom_instructions: number; system_tools: number; mcp_tools: number; messages: number; free_space: number; buffer: number };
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
export interface UsageTokenDetail { type: string; tokens: number }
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
  periods: Record<TokenPeriodKey, {
    models: (TokenCounts & { provider: string; model: string; cost_usd: number | null; cost_partial?: boolean })[];
    total: TokenCounts;
    cost_usd: number | null;
    unpriced_models: number;
  }>;
}

export interface TokenPrice {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
}

export interface TokenPriceCatalog {
  commit: string;
  models: { provider: string; model: string; rates: TokenPrice | null; source: 'manual' | 'bundled' | 'unpriced' }[];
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
}

export interface FileList {
  files: FileEntry[];
  /** Why the list is empty or short (not a git tree, too many files); empty otherwise. */
  reason: string;
}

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
  reason?: string;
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
  /** The one account this server is linked to; absent until the first sign-in links one. */
  linked?: { login: string; host: string; linked_at: string };
}

/**
 * A device-code sign-in, one per server: `waiting` carries the page and the code to enter there, `signed_in` the
 * account, `failed` the reason. `idle` means none has started.
 */
export interface DeviceSignIn {
  state: 'idle' | 'starting' | 'waiting' | 'signed_in' | 'failed' | 'canceled';
  verification_uri?: string;
  user_code?: string;
  /** Why a second approval is needed, with its new code (no system keychain on the server). */
  notice?: string;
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

export interface Meta {
  /** Output styles built into uam (`output-style-v1`), read only and offered next to `Settings.output_styles`. */
  output_styles?: OutputStyle[];
  instance_id?: string;
  protocol_major?: number;
  capabilities?: string[];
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
}

export interface DiskInfo {
  free_bytes: number;
  total_bytes: number;
  low: boolean;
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
  unpushed: number;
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

/**
 * GET /api/session-stats: the last scan of every Copilot session journal, as written to `path`. Keys are `<group>.<name>`.
 * The server scans again in the background when the last scan is over an hour old or `?scan=1` asks for one.
 */
export interface SessionStats {
  path: string;
  /** Empty until the first scan has ended. */
  stats: { key: string; value: string }[];
  /** The journal counts over the last 7 days' events (no uam or config keys); absent from older servers. */
  recent?: { key: string; value: string }[];
  /** A scan is running in the background: the counts are the last scan's until it ends. Absent from older servers, which scan on each request. */
  scanning?: boolean;
  /** Why the last background scan failed. */
  error?: string;
}

/** GET /api/worktrees: biggest first, from every folder worktrees went in. */
export interface Worktrees {
  /** The folder new worktrees go in. */
  root: string;
  /** The folder used without `Settings.worktrees_dir`; absent from older servers. */
  default_root?: string;
  disk?: DiskInfo;
  worktrees: WorktreeEntry[];
  removed: RemovedWorktree[];
}

/**
 * The UAM the service runs and the one installed at its binary's path (`go install`, `make install`, a package
 * manager). A different one installed offers a restart onto it, which waits until no Task works or waits.
 */
export interface ServiceStatus {
  running: string;
  /** The version at the binary's path; absent while it cannot be read (`error` says why). */
  installed?: string;
  restart: 'none' | 'available' | 'pending' | 'restarting';
  error?: string;
}

export interface FileGrant {
  id: string;
  url: string;
  name: string;
  mime: string;
  size: number;
  expires_at: string;
}

/** Settings a new Task starts with. `context_size` is `default` when unset; `effort` may be empty. Assisted needs `assisted-default-v1`. */
export interface TaskDefaults {
  provider: string;
  model: string;
  effort: string;
  context_size: string;
  mode: PermissionMode;
}

/** The service takes Assisted as the new-Thread default. */
export const ASSISTED_DEFAULT = 'assisted-default-v1';

export const BADGE_COLORS = ['red', 'orange', 'amber', 'lime', 'green', 'teal', 'cyan', 'blue', 'violet', 'pink'] as const;
export type BadgeColor = (typeof BADGE_COLORS)[number];

/** A Project's badge: two uppercase characters on one of the ten palette tones (DESIGN.md Badges). */
export interface Badge {
  text: string;
  color: BadgeColor;
}

export type SendDefault = 'steer' | 'queue';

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
   * The model IDs a provider's subagents may use, by provider, the fallback first; omitted when no provider is limited. A
   * subagent keeps its requested model if listed, else takes the Task's model if listed, else the fallback. PATCH replaces
   * each named provider's list; `[]` lifts its limit.
   */
  subagent_models?: Record<string, string[]>;
  /**
   * The Utility model by provider, the model UAM uses for its own small AI jobs such as titling new Tasks: a model ID,
   * or `none` to keep the provider's own title. A provider without an entry uses its `cheapest_model` only. PATCH `''`
   * unsets.
   */
  title_model?: Record<string, string>;
  /** OpenAI-compatible models the owner brought; omitted when there are none. PATCH replaces the whole list. */
  custom_models?: CustomModel[];
  /** What a new Task starts with, shared by every browser; omitted until set, and the provider's own defaults apply then. */
  task_defaults?: TaskDefaults;
  /** Whether a Task's header offers a shell in its Project folder; off by default. Turning it off ends every open shell. */
  terminal: boolean;
  /** `false` when replies to send next are not offered after a turn; absent while they are (the default). */
  suggest_replies?: boolean;
  /** Utility model calls a day, 0 for none; omitted for the service default (GET /api/utility reports the limit in force). */
  utility_daily_limit?: number;
  /** `true` lifts the daily limit; `utility_daily_limit` is kept for when it is turned off. Absent while off. */
  utility_unlimited?: boolean;
  /** The share of the context, in percent (50 to 90), at which a Task's conversation starts compacting; omitted for the default, 80. PATCH null puts it back. */
  compact_threshold?: number | null;
  /** Whether Tasks, open ones included, start the provider's built-in GitHub MCP server; absent while off, the default. */
  github_mcp?: boolean;
  /** Whether Threads can message each other with `uam_send`; absent while off, the default. A Thread gets the tool when its conversation next opens. */
  thread_messages?: boolean;
  /** Whether a Thread can be put in Autopilot (`autopilot-setting-v1`); absent while off, the default. A routine's own Autopilot choice does not depend on it. */
  autopilot?: boolean;
  /** `false` when the decision model no longer reviews the requests an Allow all Thread holds for the owner (`review-held-v1`); absent while it does (the default). */
  review_held?: boolean;
  /** Investigate failed pipelines for commits made through UAM, starting with the Utility model. Off by default. */
  gitlab_auto_investigate?: boolean;
  /** Agents' pull and merge request instructions, which the Utility model also writes GitLab merge request descriptions with; absent for `DEFAULT_MR_PROMPT`. PATCH `''` puts the default back. */
  gitlab_mr_prompt?: string;
  /** Agents' commit message instructions (`git-rules-v1`); absent for `DEFAULT_COMMIT_PROMPT`. PATCH `''` puts the default back. */
  commit_prompt?: string;
  /** The Co-authored-by trailer of agents' commits (`git-rules-v1`); an empty name lets the provider pick one. Absent while off with no name kept. */
  coauthor?: { enabled: boolean; name?: string };
  /** The output style library (`output-style-v1`): named texts that replace the provider's own response style. PATCH replaces the list; a default no longer in it is cleared. */
  output_styles?: OutputStyle[];
  /** The default style's name; absent for the provider's own. */
  output_style?: string;
  /** A folder servers with `worktree-folder-v1` put new Thread worktrees in; current servers only keep its worktrees listed and place new ones as the Copilot CLI does. PATCH `''` clears it; a leading `~` is the home folder. */
  worktrees_dir?: string;
  /** What the names of new Thread branches start with (`branch-prefix-v1`): `''` for none; absent for `DEFAULT_BRANCH_PREFIX`. A prefix not ending in `/` or `-` gets a `/`. Existing branches keep their names. */
  branch_prefix?: string;
}

/** The prefix of new Thread branches while `Settings.branch_prefix` is absent. */
export const DEFAULT_BRANCH_PREFIX = 'uam/';

/** The provider's own compaction threshold, in percent: where `Settings.compact_threshold` starts. */
export const DEFAULT_COMPACT_THRESHOLD = 80;

/** The service's built-in commit message instructions: what an empty `Settings.commit_prompt` uses. */
export const DEFAULT_COMMIT_PROMPT = `Follow Conventional Commits: a subject line "type(scope): summary", where type is feat, fix, docs, style, refactor, perf, test, build, ci, chore or revert and the scope is optional. Write the summary in the imperative, in plain words, at most 72 characters, with no trailing period. Add a body only when the reason is not obvious: a blank line, then a few short lines on why. Mark a breaking change with "!" after the type and a "BREAKING CHANGE:" footer.`;

/** The service's built-in pull and merge request instructions: what an empty `Settings.gitlab_mr_prompt` uses. */
export const DEFAULT_MR_PROMPT = `- Title: one short line in plain, professional words that names the outcome, in the style of the repository's commits (Conventional Commits when it uses them).
- Description: two or three short lines in plain words on what changes and why. No headings, no list of every change, no filler.`;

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
  today: { day: string; calls: number; limit: number; unlimited?: boolean; paused: boolean; paused_purposes?: string[]; resets_at: string };
  days: UtilityDay[];
  calls: UtilityCall[];
  /** Pass as `before` for the next page; absent on the last. */
  next?: number;
}

/** The service's error code, when a refusal carries one. The UI decides on the code, never on the status. */
export function errorCode(e: unknown): string | undefined {
  return e instanceof ApiError && typeof e.body.code === 'string' ? e.body.code : undefined;
}

/** A route this service does not have yet: 404 with no code. */
export function routeMissing(e: unknown): boolean {
  return isStatus(e, 404) && errorCode(e) === undefined;
}

/**
 * A custom (BYOM) model, offered by Copilot as `name/model_id`. Keys may be supplied
 * directly or through `api_key_env`; saved key values never come back in responses.
 */
export interface CustomModel {
  /** Provider name: letters, digits, `.`, `_`, `-`. Models with one name share its URL and key variable. */
  name: string;
  display_name?: string;
  base_url: string;
  model_id: string;
  /** Enable image input for this model. Defaults to false. */
  vision?: boolean;
  wire_api?: 'completions' | 'responses';
  api_key_env: string;
  /** Write only. Omit to keep a saved key for the same provider connection. */
  api_key?: string;
  /** Output only: whether a saved or environment key is available. */
  key_present?: boolean;
  /** Output only: why a saved key is not available. */
  key_error?: string;
}

export type ConfigurationKind = 'agents' | 'skills' | 'hooks' | 'instructions';
/** An AI suggestion for the guided creator. It is not saved until explicitly added. */
export interface ConfigurationDraft {
  name: string;
  description?: string;
  prompt?: string;
  model?: string;
  tools?: string[];
  disable_model_invocation?: boolean;
  user_invocable?: boolean;
  event?: string;
  bash?: string;
  powershell?: string;
  cwd?: string;
  timeout_sec?: number;
  env?: Record<string, string>;
  similar_skills?: { name: string; path: string; project_id?: string; reason: string }[];
  provider: string;
  utility_model: string;
}
export interface ConfigurationDefinition {
  id: string;
  name: string;
  display_name?: string;
  description?: string;
  source: string;
  path?: string;
  enabled?: boolean;
  user_invocable?: boolean;
}
export interface ConfigurationFile {
  name: string;
  path: string;
  /** Absent for an agent or skill listed without bodies (`configuration(id, false)`); `configurationFile` loads it. */
  content?: string;
  /** The frontmatter description of a listed agent or skill. */
  description?: string;
  revision: string;
  editable: boolean;
  disabled?: boolean;
  read_only_reason?: string;
  error?: string;
  native?: ConfigurationDefinition;
  metadata_only?: boolean;
}
export interface Configuration {
  scope: 'global' | 'project';
  discovery?: Partial<Record<ConfigurationKind, { supported: boolean; ready: boolean; warnings?: string[] }>>;
  project_id?: string;
  terminal_allowed: boolean;
  agents: ConfigurationFile[];
  skills: ConfigurationFile[];
  hooks: ConfigurationFile[];
  instructions: ConfigurationFile;
  /** Named instruction files for this scope; older services return only instructions. */
  instruction_files?: ConfigurationFile[];
  /** Different canonical files share one discovered agent or skill name. */
  conflicts?: { kind: 'agents' | 'skills'; name: string; paths: string[] }[];
  conflict_details?: { kind: 'agents' | 'skills'; path?: string; message: string }[];
  conflict_warnings?: string[];
}

/** One named response style; `text` replaces the provider's own style instructions. */
export interface OutputStyle { name: string; text: string }

/** The name a Thread or Project picks for the provider's own style; absent (or '') inherits instead. */
export const PROVIDER_STYLE = 'Copilot';

/** A suggested branch link: `source` says whether it was built from the GitLab project's web address glab read (`gitlab_url`) or from the origin remote; an older server sends neither. */
export interface BranchLinkDetection { branch_link: string; source?: 'gitlab' | 'remote'; gitlab_url?: string }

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
  /** How many charts are pinned to the Project; absent when none. */
  charts?: number;
  /** An https address with `{branch}` where the branch name goes, detected from origin or set in Edit project; '' once cleared (no link), absent until detected. */
  branch_link?: string;
  /** The output style its Threads use (`output-style-v1`): a library name or `PROVIDER_STYLE`; absent uses the default. */
  output_style?: string;
  /** The skills its new Threads are offered (`thread-skills-v1`), besides uam's own; absent offers every skill. */
  skills?: string[];
  /** What the names of its new Thread branches start with (`branch-prefix-v1`); absent uses `Settings.branch_prefix`. */
  branch_prefix?: string;
}

/** One component of a surface: its `id`, its catalog name and the catalog's props for it. */
export interface SurfaceComponent { id: string; component: string; [prop: string]: unknown }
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
export interface SurfaceAction { surface_id: string; name: string; source_component_id: string; context: Record<string, unknown>; base_path: string; request_id: string; version: number }

/** A skill a Thread's skill list can name (`thread-skills-v1`). */
export interface SkillOption { name: string; description?: string }

/** One published snapshot of an artifact; `entry` is its page, `call_id` the `uam_publish` call that made it. */
export interface ArtifactVersion { version: number; at: string; entry: string; files: number; bytes: number; call_id?: string }
/** A page a Thread published with `uam_publish`, its versions oldest first. */
export interface Artifact { id: string; title: string; source: string; versions: ArtifactVersion[] }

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

/** A Thread's handoff at its budget (SessionSummary.handoff). */
export interface Handoff {
  at: string;
  reply_id?: string;
  no_reply?: string;
  facts: string;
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
  workdir: string;
  /** `workdir` with symbolic links resolved, when that differs. */
  real_workdir?: string;
  /** The branch checked out in the Thread's working folder; absent on a detached head and from older servers (the Project's branch stands in). */
  branch?: string;
  /** The Project's branch link filled with `branch_link_branch`: `branch` once origin has it, else origin's default branch. Both absent without a link, a branch, or until the Thread was opened. */
  branch_link_url?: string;
  branch_link_branch?: string;
  /** The Thread's own worktree when it runs in one; absent when it runs in the Project folder. */
  worktree?: { path: string; branch: string; /** The branch is an existing one the owner chose, not one made for the Thread. */ existing?: boolean; /** The branch it started from, when known. */ base?: string; /** Bytes on disk, once measured in the background. */ size_bytes?: number };
  /** Work in the Thread's working tree saved nowhere else, shared by every Thread in its repository: changed tracked files and commits on no remote; absent outside a repository or before the first read. */
  git_pending?: GitPending;
  conversation_id: string;
  /** Selected model; empty means the provider default (and cannot be set back to empty). */
  model: string;
  /** Model reported by the latest turn; live only, empty when unknown. */
  last_model: string;
  subagents_running: number;
  /** Background shell tasks of the open conversation that have not finished; absent from older servers. */
  background_tasks_running?: number;
  effort?: string;
  context_size?: string;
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
   * The owner's spending limit (Tools → Usage): `credits` more AI units from when it was set, `spent` of them so far,
   * and the account quota used up to `quota_percent` (`quota_used` now, while known). Once `reached`, a running turn
   * wraps up (`wrapping_up`: tools denied, the agent writes a handoff), and uam refuses sends until the budget changes.
   */
  budget?: { credits?: number; spent: number; left?: number; quota_percent?: number; quota_used?: number; reached?: boolean; wrapping_up?: boolean };
  /** What the Thread left at its budget: `reply_id` is the agent's handoff reply (`no_reply` says why there is none), `facts` uam's Markdown. Gone once the Thread works again. */
  handoff?: Handoff;
  mode?: PermissionMode;
  /** A failed change left the runtime's permission mode unread: `mode` is not a fact, and nothing is allowed automatically. */
  mode_unknown?: boolean;
  execution?: ExecutionState | null;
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
  /** The routine whose run started this Task; absent otherwise. */
  routine_id?: string;
  /** This Task's own changes (the Changes "This task" scope) once known; absent while it has none. */
  diff?: DiffStat;
  /** The Task whose last message this one runs again (Run again, Try with another model); absent otherwise. */
  rerun_of?: string;
  /** Native recorded-history lineage, separate from a last-message rerun. */
  fork_of?: string;
  fork_user_item_id?: string;
  /** Set on a branch that has had no turn of its own: closed only until its first message. */
  not_started?: boolean;
  /** A native rewind that holds the Task until it is reconciled; absent otherwise. */
  rewind?: RewindStatus;
  /** The last completed turn in one line ("Fixed the flaky test; 3 files changed; tests pass"); absent while a turn runs or when there is nothing to say. */
  outcome?: string;
  /** Set while the conversation is being compacted (/compact or the provider's automatic compaction); absent otherwise. */
  compacting?: boolean;
  /** Set while the provider's automatic compaction runs beside the turn, which goes on meanwhile: the Task works, not compacts; absent otherwise. */
  compacting_background?: boolean;
  /** The open conversation's compaction threshold in percent: Settings' value when it opened; absent while none is open. */
  compact_threshold?: number;
  /** Why the last turn was cancelled, while the Task is (lib/stop): your Stop, a routine's time limit, autopilot's credit limit, a remote command or an MCP server; absent otherwise, also when the provider gave no reason. */
  stop_reason?: 'owner' | 'time_limit' | 'credit_limit' | 'budget' | 'remote' | 'mcp';
  /** Why the last turn failed, while the Task is Failed (lib/failure): the provider's category for the error in `state_detail`, `other` for one it does not name; absent when the failure has none. */
  failure_kind?: 'authentication' | 'authorization' | 'policy' | 'quota' | 'rate_limit' | 'context_limit' | 'query' | 'other';
  queued?: number;
  state: SessionState;
  state_detail?: string;
  /** When uam's own stop interrupted the turn, while the Thread stays interrupted; absent otherwise, also after a crash. */
  interrupted_at?: string;
  open: boolean;
  pending: number | boolean;
  /** Messages to or from this Thread that wait for the owner to allow them (`message_pairs`); absent when none. */
  messages_held?: number;
  /** Pages the Thread published with `uam_publish`. */
  artifacts?: number;
  /** Changes whenever the Thread's published pages change, a version added or deleted included; absent until one does. */
  artifacts_revision?: number;
  /** The request the Task waits on, for the Task list's status line and notices; absent when nothing waits, and from older servers. */
  ask?: Ask;
  /** When the provider last reported anything for the open conversation, to the minute; absent until it does. */
  event_at?: string;
  created_at: string;
  updated_at: string;
  capabilities: Capabilities;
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
}

/** GET /api/projects/{id}/branches. */
export interface BranchList {
  branches: { name: string; remote: boolean; updated_at?: string }[];
  /** Why the list is empty or cut short. */
  reason?: string;
  /** What keeps the Project folder on its branch now: the first Thread there that has not finished, and its changed tracked files. Absent from older servers. */
  busy?: { id: string; name: string };
  uncommitted?: number;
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
  /** A running shell call's newest output lines, oldest first, at most 10; absent once it ends. */
  tail?: OutputLine[];
  /** Recorded: its permission was denied because nobody could be asked; it stays failed. */
  unasked?: boolean;
  /** The Thread's budget denied it: it never ran, so it did not fail. */
  budget_stopped?: boolean;
  /** A `uam_surface` call that created a surface: that surface's id, kept after the agent deletes it. */
  surface_id?: string;
  /** Client-only semantic outcome retained after page eviction. */
  question_outcome?: 'pending' | 'answered' | 'declined' | 'cancelled' | 'none' | 'failed';
}

/** One line of a running shell call's output; `err` marks stderr. */
export interface OutputLine {
  text: string;
  err?: boolean;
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
export type OutlineItem = Pick<Item, 'id' | 'kind' | 'time' | 'text' | 'delivery'> & { tool?: { name: string; status?: ToolStatus } };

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

/** A model call the provider is retrying: how many times so far, its reason code, and the failed attempt's HTTP status or a network failure. */
export interface Retry { count: number; reason?: string; status?: number; network?: boolean; at: string }

export type TodoStatus = 'pending' | 'in_progress' | 'done' | 'blocked';

/** One row of the agents' todo list: `note` says why a blocked row is blocked; `agent_id` is the subagent that first wrote it, when uam could tell; `changed_at` is when its status last changed, as far as uam saw; `depends_on` the ids of the rows it waits on; `reopened` how many times uam saw it leave done. */
export interface Todo { id: string; title: string; status: TodoStatus; note?: string; agent_id?: string; changed_at?: string; depends_on?: string[]; reopened?: number }

/** Rows by status over the whole list: `open` is `in_progress` plus `pending`, and counts kept before uam split those two carry `open` alone. */
export interface TodoCounts { done?: number; total?: number; blocked?: number; in_progress?: number; pending?: number; open?: number; omitted?: number }

/**
 * The open conversation's todo list, which the agents keep in Copilot's session `todos` table:
 * `known` is false while it could not be read or no conversation is open; `touched` once the
 * running turn changed it (the last turn's answer between turns); at most 100 rows in the
 * provider's order, the latest open ones then the latest done, `omitted` the rest; `counts` over all; `now` the id of the row the work is at.
 */
export interface TodoView { known: boolean; touched: boolean; todos: Todo[]; omitted?: number; counts: TodoCounts; now?: string }

/** A turn's todo list as uam kept it when the turn ended: the rows it changed and those still open, at most 50 (`counts.omitted` past them), each with the name its subagent had then. */
export interface TurnTodos { timing_id: string; ended_at: string; intent?: string; todos: (Todo & { agent?: string })[]; counts: TodoCounts }

/** Every todo list uam kept for a Thread: `live`, the open conversation's list, else the last one uam wrote when a turn ended, else null; `turns`, the last record of each held turn that changed the list, in the turns' order. */
export interface TodoHistory { live: TodoView | null; turns: TurnTodos[] }

/** The running turn's live activity: what the main agent says it is doing (`assistant.intent`), a model call being retried, the todo list and the phase; never persisted. */
export interface TurnActivity { plan?: boolean; intent?: string; retry?: Retry; todos: TodoView; phase?: Phase; fusion?: Fusion }

/**
 * How Copilot Fusion runs a turn (live on the turn's activity until it completes; recorded ones from `fusionTurns`):
 * its ID and when it routed, its level, its pattern (`single`, `cascade`, `critique`) and the reason it gives
 * (`hint`), the models it picked, and its phases in plan order. A phase is `planned` until it starts (`conditional`
 * when it runs only if needed); `verdict`, `note` and `defect` are a reviewer's assessment, feedback and what it
 * found wrong, or `note` a failure's reason; `tokens` are input plus output. A recorded phase's start is its end
 * less its duration.
 */
export interface Fusion { id?: string; started_at?: string; level?: string; pattern: string; hint?: string; models?: string[]; phases: FusionPhase[] }
export interface FusionPhase { id?: string; kind: string; role?: string; model?: string; effort?: string; status: string; conditional?: boolean; started_at?: string; ended_at?: string; tokens?: number; nano_aiu?: number; verdict?: string; note?: string; defect?: string }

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

/**
 * The snapshot's and the `model_calls` frame's counts across this service's Threads: those whose main agent has a
 * model call in flight (compaction included), the subagent calls in flight (in a turn or after it), the Background AI
 * calls in flight, and the Threads running a tool with no model call; live only. The lists name the Threads behind
 * them by ID (at most 50 each): whose main agent calls the model, which have subagent calls, which run a tool; `busy`
 * counts those Threads once each. An older service leaves them out.
 */
export interface ModelCalls { threads: number; subagents: number; background: number; local: number; busy?: number; model_threads?: string[]; subagent_threads?: string[]; local_threads?: string[] }

/** Live provider-owned shells. Unknown snapshots retain the last observation only. */
export interface BackgroundTasks {
  known: boolean;
  /** `output_unreadable`: the provider keeps no output for that shell, so it has no Output; absent from older servers. */
  tasks: { id: string; description?: string; command: string; status: string; started_at?: string; ended_at?: string; output_unreadable?: boolean; /** A shell its agent waits on (a subagent's ordinary command), not a background command. */ sync?: boolean; /** The provider refused to stop it and still lists it as running: it is not counted as running, and has no Stop. */ stop_refused?: boolean }[];
}

/**
 * One read of a background shell's output, 8 KB at most: `cursor` continues after `text`, `more`
 * says output already waits after it, and `done` that the shell ended and `text` reaches the end.
 */
export interface BackgroundOutput { text: string; cursor: string; more: boolean; done: boolean }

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
  entries: { id: string; recurring: boolean; self_paced?: boolean; interval_ms?: number; cron?: string; timezone?: string; next_run_at?: string }[];
}

/** Subagents recorded before a cursor, read from Copilot's record on request, oldest first. */
export interface SubagentPage extends Representation {
  seq: number;
  subagents: Subagent[];
  /** Cursor for the ones recorded before these; empty at the first. */
  before: string;
}

export interface SubagentDetail extends Representation {
  before?: string;
  /** SSE sequence captured with the transcript and metadata. */
  seq: number;
  subagent: Subagent;
  items: Item[];
}

export type InteractionKind = 'permission' | 'question' | 'plan_review';
export type InteractionState = 'pending' | 'answered' | 'rejected' | 'expired';

export type PlanAction = 'autopilot' | 'autopilot_fleet' | 'interactive' | 'exit_only';

/** A pending or on-demand native review; transcript metadata omits both bodies. */
export interface PlanReview {
  request_id: string;
  summary?: string;
  revision?: number;
  actions?: PlanAction[];
  recommended?: PlanAction;
  content?: string;
  previous?: string;
  truncated?: boolean;
  previous_truncated?: boolean;
  previous_unavailable?: boolean;
}

export interface PlanDraft { exists: boolean; content?: string; truncated?: boolean }

export interface Option {
  id: string;
  label: string;
  reject?: boolean;
  /** What the decision covers beyond this request, when it does. */
  hint?: string;
}

export interface Question {
  text: string;
  header?: string;
  choices?: string[];
  multiple?: boolean;
  custom: boolean;
  /** The typed form field this question asks for, on an elicitation form only. */
  field?: FormField;
  /** The images an answer may carry, as the provider advertised them; absent means text only. */
  images?: { mime_types: string[]; max_bytes: number; max_count: number };
}

/** One form field; the service checks every bound again before the provider sees the answer. */
export interface FormField {
  name: string;
  type: 'string' | 'number' | 'integer' | 'boolean' | 'array';
  /** An optional field may be left empty. */
  required?: boolean;
  format?: 'email' | 'uri' | 'date' | 'date-time';
  minimum?: number;
  maximum?: number;
  min_length?: number;
  max_length?: number;
  min_items?: number;
  max_items?: number;
  /** On uam's own form (`uam_form`): a line under the field, a text box instead of a line, and the starting answer. */
  help?: string;
  multiline?: boolean;
  default?: string[];
}

/** A question that stands for a provider's form or link (an MCP elicitation). */
export interface Elicitation {
  mode: 'form' | 'url';
  /** Who asked, such as an MCP server. */
  source?: string;
  /** URL mode: the https page the user opens themselves; UAM never opens or fetches it. */
  url?: string;
}

export interface Interaction {
  id: string;
  kind: InteractionKind;
  title: string;
  detail?: string;
  /** The agent's own short reason for a permission request, when the provider sends one. */
  intention?: string;
  /** A permission's decisions; on a question, a form's actions (buttons): its answer names one as `decision`. */
  options?: Option[];
  questions?: Question[];
  plan?: PlanReview;
  state: InteractionState;
  resolution?: string;
  time: string;
  agent_id?: string;
  /** The `tool` item (same `agent_id`) this request is for; absent or unmatched means no link. */
  tool_call_id?: string;
  /** Yolo mode or an approving assisted review is answering this pending request: it does not wait for the user. */
  auto?: boolean;
  /** The provider's assisted review of a permission request; absent when it was not reviewed. */
  assisted?: { recommendation: string; model?: string; reason?: string };
  elicitation?: Elicitation;
}

/** A Task's permission policy. Routines stay Safe or Yolo. */
export type PermissionMode = 'safe' | 'yolo' | 'assisted';
/** A new Task's settings: the defaults, with any permission mode chosen for this Task. */
export type TaskSettings = Omit<TaskDefaults, 'mode'> & { mode: PermissionMode };

/** A summary's `ask`: a permission's title, or the first line of a question's first prompt. The Task's detail holds the request whole. */
export interface Ask {
  kind: InteractionKind;
  title: string;
}

export interface Answer {
  decision?: string;
  answers?: string[][];
  reject?: boolean;
  plan?: { action?: PlanAction; feedback?: string };
  /** Dismisses an elicitation without declining it. */
  cancel?: boolean;
  /** Upload IDs of images that go with a question's answer, when the question takes images. */
  attachments?: string[];
}

export type PromptMode = 'send' | 'steer' | 'queue';
export type PromptSettings = Pick<TaskDefaults, 'model' | 'effort' | 'context_size'>;
export type SubmissionStatus = 'accepted' | 'rejected' | 'uncertain' | 'queued' | 'cancelled';
export interface QueuedPrompt {
  request_id: string;
  text: string;
  queued_at: string;
  files?: string[];
  attachments?: Attachment[];
  settings?: PromptSettings;
  /** Set for another Thread's message, or the reply to this Thread's. */
  from?: TurnPeer;
}

/** The Thread whose message, or reply, a prompt carries: its name and Project as they were when sent. */
export interface TurnPeer {
  pair: string;
  message: string;
  from: string;
  from_name?: string;
  from_project?: string;
  reply?: boolean;
}

export type PeerStatus = 'held' | 'queued' | 'working' | 'replying' | 'replied' | 'stopped' | 'failed' | 'interrupted' | 'cancelled' | 'declined' | 'undelivered';

/** One message between the Threads of a pair (`uam_send`). */
export interface PeerMessage {
  id: string;
  from: string;
  to: string;
  status: PeerStatus;
  detail?: string;
  at: string;
  updated_at: string;
}

/**
 * The owner's decision about messages between two Threads `a` and `b`: `pending` until the first is allowed or denied,
 * `denied` until reset. `held` waits for the owner: the pair's first message (`first`), one past the allowance
 * (`limit`), or one the owner must link the pair for (`link`). `used` of `limit` deliveries, a message and its reply each one.
 */
export interface MessagePair {
  id: string;
  a: string;
  b: string;
  state: 'pending' | 'allowed' | 'denied' | 'unlinked';
  ended_through?: string;
  linked?: boolean;
  /** Numbers the owner's allows; each message counts against the one it was sent under. */
  allowance?: number;
  used: number;
  limit: number;
  held?: { id: string; from: string; to: string; text: string; reason: 'first' | 'limit' | 'link'; at: string };
  messages: PeerMessage[];
  updated_at: string;
}

/** Structured parts of a prompt beside its text. */
export interface PromptExtras {
  /** Project paths relative to the Task's directory (at most 20). */
  files?: string[];
  /** Upload IDs from `api.upload` (at most 5). */
  attachments?: string[];
}

export interface Submission {
  request_id: string;
  status: SubmissionStatus;
  command_result?: CommandResult;
  error?: string;
  time: string;
}

export interface PreviousSession {
  provider: string;
  conversation_id: string;
  title: string;
  created_at: string;
  updated_at: string;
  in_use: boolean;
}

export type RewindMode = 'conversation' | 'conversation-and-files';
/** What rewinding to before an owner message would discard and restore. `token` binds the confirmation. */
export interface RewindPreview {
  user_item_id: string;
  token: string;
  /** Owner prompts discarded, this one included. */
  turns: number;
  files_available: boolean;
  files_reason?: string;
  /** Native forward counts over the discarded turns; a rewind shows their inverse. */
  files: TurnChangeCounts & { entries?: { path: string; kind: string; additions?: number; deletions?: number }[] };
}
/** Every native outcome is kept with the presence of its optional fields. */
export interface RewindResult {
  outcome: string;
  error?: string;
  events_removed?: number;
  restored_files: string[];
  skipped_files: { path: string; reason: string }[];
  restored_omitted?: number;
  skipped_omitted?: number;
}
export interface RewindReceipt {
  request_id: string;
  user_item_id: string;
  mode: RewindMode;
  /** pending and applied clear after the conversation is read again; uncertain only by an explicit reconcile. */
  state: 'pending' | 'applied' | 'uncertain' | 'done';
  result?: RewindResult;
  reconcile_failed?: boolean;
  /** The owner released the hold while the outcome stayed unknown. */
  released?: boolean;
}
/** Edit and resend: the rewind's receipt, and the edited prompt's submission when it was sent. */
export interface ResendResult {
  rewind: RewindReceipt;
  submission?: Submission;
  /** Why the edited prompt was not sent after the rewind truncated history. */
  send_error?: string;
  send_code?: string;
}
export interface RewindStatus {
  request_id: string;
  state: 'pending' | 'applied' | 'uncertain';
  mode: RewindMode;
  outcome?: string;
  /** The reread could not establish the outcome: the explicit release is offered. */
  reconcile_failed?: boolean;
}

export interface TurnChangeCounts {
  status: 'available' | 'unknown' | 'busy' | 'unsupported';
  event_id?: string;
  files?: number;
  additions?: number;
  deletions?: number;
  omitted?: number;
}
export interface TurnChanges {
  timing_id: string;
  ended_at: string;
  counts: TurnChangeCounts;
  files: { path: string; kind: string; additions?: number; deletions?: number }[];
}

/** A Thread a wake turn delivered the end note of: `thread` is "" for a note an older uam wrote, and for a Thread that was not created. */
export interface TurnWoke { thread: string; name?: string; end: 'finished' | 'settled' | 'archived' | 'not created' }
/** A wake turn a branch inherited from its source: the branch has its prompt and no timing of it (store.ForkWake). */
export interface ForkWake { user_item_id: string; started_at: string; woke: TurnWoke[] }

/** One event of a Thread this one started (store.WebChildEvent). */
export interface ChildEvent {
  at: string;
  kind: 'started' | 'ask' | 'end' | 'message';
  ix?: string;
  ask?: string;
  answer?: string;
  /** An ask that ended unanswered: nobody waits on it. */
  expired?: boolean;
  /** completed | failed | cancelled | interrupted | owner | settled | archived */
  end?: string;
  files?: number;
}

/** What a Thread knows of one Thread it started: its card in the conversation. */
export interface ChildThread {
  id: string;
  name?: string;
  /** The uam_create_task call's tool item. */
  call_id?: string;
  answered?: number;
  /** Events cut between the first and the kept ones. */
  omitted?: number;
  events: ChildEvent[];
}

export interface TurnTiming {
  id: string;
  /** Set when uam started the turn to deliver the end notes of Threads this one started with wake. */
  woke?: TurnWoke[];
  user_item_id?: string;
  started_at: string;
  ended_at?: string;
  paused_at?: string;
  paused_ms?: number;
  state: 'working' | 'completed' | 'cancelled' | 'failed' | 'unknown';
  /** Set when another Thread's message, or the reply to this Thread's, started the turn. */
  peer?: TurnPeer;
  /** The turn's model calls (main agent and subagents) as reported: tokens in and out, and the calls' own duration. */
  input_tokens?: number;
  output_tokens?: number;
  generation_ms?: number;
  model?: string;
  cache_read_tokens?: number;
  calls?: number;
  nano_aiu?: number;
  premium_cost?: number;
  /** The todo list as the turn left it, for a turn that changed it; its rows come from `turnTodos`. */
  todo?: TodoCounts;
  /** Immutable native captured changes as this owner turn left them, never current Git. */
  changes?: TurnChangeCounts;
}

export interface Representation {
  representation?: 'compact-v1';
  epoch?: string;
  detail_stream?: boolean;
}

export interface BodyReference { agentId: string; itemId: string; coveredSeq?: number }
export interface BodyData { seq: number; epoch: string; session_id: string; agent_id?: string; item: Item }
export interface DetailSnapshot { seq: number; epoch: string; session_id: string; agent_id?: string; subagent?: Subagent; items?: Item[]; before?: string; after?: string; range?: boolean; range_reset?: boolean; scope?: 'window' }
export type DetailFrame =
  | ({ name: 'detail_snapshot' | 'detail_page' } & DetailSnapshot)
  | ({ name: 'body' } & BodyData)
  | { name: 'body_current'; seq: number; epoch: string; session_id: string; agent_id?: string; item_id: string }
  | { name: 'body_unavailable'; seq: number; epoch: string; session_id: string; agent_id?: string; item_id: string }
  | { name: 'detail_ready'; seq: number; epoch: string; session_id: string }
  | { name: 'detail_reset'; seq: number; epoch: string; session_id: string }
  | { name: 'body_delta' | 'body_output'; seq: number; epoch: string; session_id: string; agent_id?: string; item_id: string; kind?: ItemKind; text: string }
  | (Extract<UpdateData, { name: 'item' | 'delta' | 'items_trimmed' }> & { epoch?: string });

/** A skill the Thread's agents loaded: its SKILL.md description, never its body. */
export interface LoadedSkill {
  name: string;
  description?: string;
  first_at: string;
  count: number;
}

export interface SessionDetail extends SessionSummary, Representation {
  /** Client only: the latest `surface` event's version, by creating call id. */
  surface_versions?: Record<string, number>;
  turn_timings?: TurnTiming[];
  steered_peers?: { id: string; peer: TurnPeer }[];
  /** One entry per Thread this one started; absent on older instances. */
  child_threads?: ChildThread[];
  /** A branch's inherited wake turns. */
  fork_wakes?: ForkWake[];
  seq?: number;
  history?: 'loaded' | 'loading' | 'unavailable';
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
  queue?: QueuedPrompt[];
  queue_paused?: boolean;
  /** Main agent items only; subagent items come from the subagent route. */
  items: Item[];
  interactions: Interaction[];
  subagents: Subagent[];
  /** Cursor for older subagents only Copilot's record still lists; absent when `subagents` has them all. */
  subagents_before?: string;
  background_tasks?: BackgroundTasks;
  turn_activity?: TurnActivity;
  plan_version?: number;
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

/** `task`: files this Task's agent edited; `turn`: those of its latest turn; `workspace`: every uncommitted change; `session`: the provider's own record. */
export type Scope = 'task' | 'turn' | 'workspace' | 'session';

/** Scope the header counts and the Changes sheet open on: the provider's own diff when it has one, else the files this Task's agent edited. */
export function defaultScope(s: SessionSummary): Scope {
  return s.capabilities.session_diff ? 'session' : 'task';
}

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
}

export interface Changes {
  scope: Scope;
  label: string;
  supported: boolean;
  reason?: string;
  files: ChangeFile[];
  /** The Thread's folder inside the repository ("sub/") on the git scopes: `files` are repository paths. */
  prefix?: string;
  /** The commits holding the task or turn scope's committed files, newest first; `files` counts the Thread's files each touched. */
  commits?: { hash: string; subject: string; files: number }[];
  /** File counts of the task, turn and workspace scopes; set on those scopes. */
  counts?: { task: number; turn: number; workspace: number };
  /** On the task scope: the other changed files in the Thread's folder, attributed to no Thread. */
  others?: ChangeFile[];
}

/** Threads whose conversation holds the search words, best first (GET /api/search): the Copilot CLI's own index. */
export interface SearchResults {
  available: boolean;
  reason?: string;
  hits: { thread_id: string; snippet: { text: string; match?: boolean }[] }[];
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
  since?: { text: string; ids: string[] };
}

/** A changed file of the Task's repository, with whose edit tools touched it. */
export interface GitFile extends ChangeFile {
  /** This Task's edit tools touched it. */
  mine?: boolean;
  /** Another Task's edit tools touched it and this Task's did not. */
  other_task?: boolean;
}

/** The Task's repository as the commit panel shows it (`GET /api/sessions/{id}/git`). */
export interface GitState {
  /** False when the Task's folder is in no repository: `reason` says why, `can_init` whether "Set up git here" may run. */
  repo: boolean;
  reason?: string;
  can_init?: boolean;
  /** Absent when HEAD is detached. */
  branch?: string;
  /** The branch's upstream, e.g. `origin/main`; ahead/behind count against it as last fetched. */
  upstream?: string;
  ahead: number;
  behind: number;
  /** Whether Push has somewhere to go: an upstream, or a remote named origin. */
  remote: boolean;
  has_commits: boolean;
  files: GitFile[];
  /** False when edits from before the Task's history was read may be unknown (after a restart), so `mine` may be incomplete. */
  task_files_known: boolean;
  /** Why commit, push, pull and set-up are refused now (a Task in the repository could still be writing); absent when they may run. */
  busy?: string;
}

export interface GitResult {
  summary: string;
  commit?: string;
  output?: string;
}

/** A commit message the Utility model drafted; `conventional` says the repository's recent subjects use Conventional Commits. */
export interface CommitDraft {
  message: string;
  conventional: boolean;
  model: string;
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

export interface SnapshotData extends Representation {
  seq: number;
  projects: Project[];
  /** Absent from a service older than settings; the defaults apply then. */
  settings?: Settings;
  /** Absent from a service older than usage (#188). */
  usage?: AccountUsage;
  /** Absent from a service older than model call counts. */
  model_calls?: ModelCalls;
  /** Absent from a service older than messages between Threads. */
  message_pairs?: MessagePair[];
  /** Messages that settling or archiving a Thread of their pair left undelivered; absent from older services. */
  message_outcomes?: PeerMessage[];
  /** Why saving the Threads failed, until a save succeeds; absent while saves succeed. */
  save_error?: string;
  sessions: SessionSummary[];
  session: SessionDetail | null;
}

export type UpdateData =
  | { name: 'history'; seq: number; session_id: string; history: 'loaded' | 'loading' | 'unavailable'; history_reason?: string; history_before?: string; history_truncated: boolean; items: Item[]; subagents: Subagent[]; subagents_before?: string }
  | { name: 'queue'; seq: number; session_id: string; queue: QueuedPrompt[]; paused: boolean }
  | { name: 'session'; seq: number; session: SessionSummary }
  | { name: 'session_removed'; seq: number; session_id: string }
  | { name: 'project'; seq: number; project: Project }
  | { name: 'project_removed'; seq: number; project_id: string }
  | { name: 'settings'; seq: number; settings: Settings }
  | { name: 'usage'; seq: number; usage: AccountUsage }
  | { name: 'model_calls'; seq: number; model_calls: ModelCalls }
  | { name: 'message_pairs'; seq: number; message_pairs: MessagePair[]; message_outcomes?: PeerMessage[] }
  | { name: 'save_status'; seq: number; save_error?: string }
  | { name: 'item'; seq: number; session_id: string; item: Item; agent_id?: string; append?: boolean }
  | { name: 'tool_output'; seq: number; session_id: string; item_id: string; text: string; agent_id?: string }
  | { name: 'items_trimmed'; seq: number; session_id: string; items: { id: string; agent_id?: string }[] }
  | {
      name: 'delta';
      seq: number;
      session_id: string;
      item_id: string;
      kind: ItemKind;
      text: string;
      agent_id?: string;
    }
  | { name: 'interaction'; seq: number; session_id: string; interaction: Interaction }
  | { name: 'submission'; seq: number; session_id: string; submission: Submission }
  | { name: 'subagent'; seq: number; session_id: string; subagent: Subagent }
  | { name: 'steered_peer'; seq: number; session_id: string; peer: { id: string; peer: TurnPeer }; evicted?: string }
  | { name: 'child_thread'; seq: number; session_id: string; thread: ChildThread; evicted?: string }
  | { name: 'turn_timing'; seq: number; session_id: string; turn_timing: TurnTiming }
  | { name: 'background_tasks'; seq: number; session_id: string; background_tasks: BackgroundTasks }
  | { name: 'turn_activity'; seq: number; session_id: string; turn_activity: TurnActivity }
  | { name: 'plan_version'; seq: number; session_id: string; plan_version: number; plan_path?: string }
  | { name: 'schedules'; seq: number; session_id: string; schedules: ScheduleSnapshot | null }
  | { name: 'mcp_status'; seq: number; session_id: string; mcp_status: McpStatusSnapshot }
  | { name: 'skills_loaded'; seq: number; session_id: string; skills_loaded: LoadedSkill[] }
  | { name: 'surface'; seq: number; session_id: string; call_id: string; surface_id: string; version: number };

export const UPDATE_EVENTS = [
  'session',
  'history',
  'session_removed',
  'project',
  'project_removed',
  'settings',
  'usage',
  'model_calls',
  'message_pairs',
  'save_status',
  'item',
  'delta',
  'tool_output',
  'items_trimmed',
  'interaction',
  'submission',
  'queue',
  'subagent',
  'background_tasks',
  'turn_timing',
  'steered_peer',
  'child_thread',
  'turn_activity',
  'plan_version',
  'schedules',
  'mcp_status',
  'skills_loaded',
  'surface',
] as const;

/** How long a prompt waits for the service to take it (it answers once the message is sent or queued). */
export const PROMPT_TIMEOUT_MS = 30_000;
/** How long a read waits for its answer, headers and body: longer than any bound the service puts on one. */
export const READ_TIMEOUT_MS = 60_000;
/** How long a write waits: longer than the steps the service runs for one (30 s a control step, a few in a row; 45 s for MCP; 75 s for a draft). */
export const WRITE_TIMEOUT_MS = 120_000;
/** The same for a write that opens or starts a session, sends to it, or runs git with hooks or an installer: up to 2 minutes a step, two in a row. */
export const LONG_WRITE_TIMEOUT_MS = 300_000;

export class ApiError extends Error {
  status: number;
  /** Parsed JSON error body, when the server sent one (e.g. `project_id` on 409). */
  body: Record<string, unknown>;
  constructor(status: number, message: string, body: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

let unauthorized: () => void = () => {};
const authLossListeners = new Set<() => void>();
export function subscribeAuthLoss(listener: () => void): () => void {
  authLossListeners.add(listener);
  return () => { authLossListeners.delete(listener); };
}
function notifyUnauthorized() {
  authLossListeners.forEach(listener => listener());
  unauthorized();
}

/** Registers the handler run when any request (other than login) gets a 401. */
export function onUnauthorized(fn: () => void): void {
  unauthorized = fn;
}

/** A settle or archive refused over unsaved git work (the Thread's own changes, or all its own worktree's work): its counts and first changed files; null for any other failure. */
export function unsavedRefusal(e: unknown): { pending: GitPending; paths: string[] } | null {
  if (!isStatus(e, 409) || e.body.code !== 'unsaved_work') return null;
  const p = e.body.git_pending as Partial<GitPending> | undefined;
  const paths = Array.isArray(e.body.refs) ? e.body.refs.filter((r): r is string => typeof r === 'string') : [];
  return { pending: { uncommitted: Number(p?.uncommitted) || 0, unpushed: Number(p?.unpushed) || 0 }, paths };
}

export function describeError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function isStatus(e: unknown, status: number): e is ApiError {
  return e instanceof ApiError && e.status === status;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';


async function errorBody(res: Response): Promise<{ message: string; body: Record<string, unknown> }> {
  try {
    const j = (await res.json()) as Record<string, unknown>;
    if (j && typeof j === 'object') {
      const message = typeof j.error === 'string' && j.error ? j.error : `${res.status} ${res.statusText}`.trim();
      return { message, body: j };
    }
  } catch {
    // not JSON
  }
  return { message: `${res.status} ${res.statusText}`.trim(), body: {} };
}

/** A file the service sends as an attachment, with the name its Content-Disposition gives. */

/** Click-only file reads share admission and authentication handling with other UI reads. */

const enc = encodeURIComponent;

/** The query of a directory listing: the path and the hidden flag, each only when given. */
/** `filter` keeps the names holding it, ignoring case, before the server's cap. */
function dirsQuery(path: string | undefined, hidden: boolean, filter = ''): string {
  const query = [path && `path=${enc(path)}`, hidden && 'hidden=1', filter && `filter=${enc(filter)}`].filter(Boolean);
  return query.length ? `?${query.join('&')}` : '';
}

/** The detail stream's query: the agent window's cursors only when given, then one `item` per body. */
function detailEventsQuery(id: string, agentId: string, bodies: BodyReference[], agentBefore?: string, epoch?: string, agentUntil?: string): string {
  const query = [`session=${enc(id)}`];
  if (agentId) query.push(`agent=${enc(agentId)}`);
  if (agentBefore) query.push(`agent_before=${enc(agentBefore)}`);
  if (epoch) query.push(`epoch=${enc(epoch)}`);
  if (agentUntil) query.push(`agent_until=${enc(agentUntil)}`);
  for (const b of bodies) query.push(`item=${enc(JSON.stringify(b.coveredSeq === undefined ? [b.agentId, b.itemId] : [b.agentId, b.itemId, b.coveredSeq]))}`);
  return query.join('&');
}

/** An env variable or header of an MCP server: its name and that a value is stored; the value never leaves the service. */
export interface McpSecret {
  key: string;
  set: boolean;
}

export type McpType = 'stdio' | 'http' | 'sse';
/** How the runtime loads a server's tools: on demand behind tool search (`auto`), always (`never` deferred); none leaves it to the runtime. */
export type McpDeferTools = '' | 'auto' | 'never';

/** One server of the provider's user-wide MCP configuration (Settings → MCP servers). `source` other than `user` is read-only. */
export interface McpServer {
  name: string;
  type: McpType | '';
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  env: McpSecret[];
  headers: McpSecret[];
  enabled: boolean;
  source: string;
  defer_tools?: McpDeferTools;
}

export interface McpServers {
  available: boolean;
  /** Settings → UAM and access → Terminal: a server that runs a command can be added or edited only while it is on. */
  stdio_allowed: boolean;
  servers: McpServer[];
}

/** An env variable or header to save; no `value` keeps the stored one (edit only). */
export interface McpSecretInput {
  key: string;
  value?: string;
}

export interface McpServerInput {
  name?: string;
  type: McpType;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  env?: McpSecretInput[];
  headers?: McpSecretInput[];
  defer_tools?: McpDeferTools;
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


/** When a routine runs, in the service's local time: `time` is HH:MM, `weekday` 0 (Sunday) to 6. */
export type RoutineSchedule =
  | { kind: 'daily' | 'weekdays'; time: string }
  | { kind: 'weekly'; time: string; weekday: number }
  | { kind: 'hours'; hours: number };

export type RoutineOutcome = 'running' | 'finished' | 'failed' | 'cancelled' | 'time_limit' | 'skipped';

/** One firing of a routine: the schedule's, one missed while the service was down, or Run now. */
export interface RoutineRun {
  id: string;
  at: string;
  trigger: 'schedule' | 'missed' | 'manual';
  task_id?: string;
  outcome: RoutineOutcome;
  reason?: string;
  ended_at?: string;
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

/** Recurring work in a Project: each run starts a Task. `next_run` is absent while paused; `runs` is newest first. */
export interface Routine extends RoutineInput {
  id: string;
  project_id: string;
  provider: string;
  created_at: string;
  next_run?: string;
  runs: RoutineRun[];
}

export interface Upload {
  done: Promise<Attachment & { id: string }>;
  abort: () => void;
}

/**
 * Uploads one file as the raw body (`application/octet-stream`, the name in the query).
 * XMLHttpRequest, not fetch: it is the only same-origin transport that reports upload
 * progress over HTTP/1.1. `onProgress` gets 0…1.
 */

export interface ConnectedInstance {
  id: string;
  instance_id: string;
  label: string;
  base_url: string;
  enabled: boolean;
  generation: number;
  has_key: boolean;
  version: string;
  protocol_major: number;
  capabilities: string[];
  allow_private: boolean;
  /** Set while the instance breaks the one-Copilot-account rule; its workload routes are refused. */
  status?: 'account_mismatch';
  reason?: string;
}
export interface AddConnectionInput { label: string; base_url: string; token: string; allow_private?: boolean }
export type UpdateConnectionInput = Partial<AddConnectionInput> & { enabled?: boolean };
export interface ConnectedStatus { status: 'connecting' | 'online' | 'offline' | 'auth-required' | 'unsupported' | 'account-mismatch'; error?: string }

/** A read-only check using the selected UAM server's glab credentials. Omitted token details are unknown. */
export interface GitLabStatus {
  installed: boolean;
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
  commit?: { sha: string; branch: string; task_id: string; task_name: string; created_at: string };
  pipeline?: { id: number; status: string; sha: string; ref: string; web_url: string; duration?: number; created_at?: string; updated_at?: string };
  merge_requests?: { iid: number; title: string; state: string; draft: boolean; web_url: string }[];
  jobs?: { id: number; name: string; stage: string; status: string; allow_failure: boolean; web_url: string; duration?: number }[];
  investigation_task_id?: string;
  can_investigate: boolean;
  reason?: string;
  checked_at?: string;
  error?: string;
  /** The Thread's signed-in GitLab project: its items in the conversation open in the side panel. */
  origin?: { host: string; path: string; web_url?: string };
}

/** One GitLab item a conversation names: `ref` is `mr:2`, `issue:14`, `epic:3[:group/path]`, `pipeline:91` or `job:7`. */
export interface GitLabItemSummary {
  ref: string;
  kind: string;
  title?: string;
  state?: string;
  draft?: boolean;
  /** A job's pipeline, or a merge request's head pipeline. */
  pipeline_id?: number;
  /** A merge request's head pipeline status. */
  pipeline_state?: string;
  /** A merge request's readiness: GitLab's detailed_merge_status ("not_approved", "mergeable"…), conflicts, unresolved blocking threads, auto-merge set. */
  merge_status?: string;
  conflicts?: boolean;
  threads_open?: boolean;
  auto_merge?: boolean;
  web_url?: string;
  error?: string;
  /** The last known state, kept while GitLab rate limits reads. */
  stale?: boolean;
  /** A failed job's failure kind ("Tests failed") and its detail ("2 tests"), read from the job log. */
  failure_kind?: string;
  failure_detail?: string;
}
/** A numbered item a reply cites ("issue 4", "#4"), resolved to where the Thread itself defined it. */
export interface Reference {
  label: string;
  noun: string;
  number: string;
  status: 'resolved' | 'ambiguous' | 'unresolved';
  title?: string;
  /** The state the Thread recorded for it; empty when none was recorded. */
  state?: string;
  /** The state word the reply itself attached to it; empty when none. */
  claimed?: string;
  source?: { item_id: string; time?: string };
  /** An ambiguous number's matches. */
  candidates?: { title: string; noun?: string; item_id?: string }[];
}
export interface GitLabWorkItemLink { ref?: string; iid: number; kind: string; title: string; state: string; web_url?: string }
export interface GitLabWorkItem {
  ref: string;
  iid: number;
  kind: string;
  title: string;
  state: string;
  web_url?: string;
  author?: { name: string; username: string };
  created_at?: string;
  labels: string[];
  assignees: { name: string; username: string }[];
  milestone?: string;
  description?: string;
  parent?: GitLabWorkItemLink;
  children: GitLabWorkItemLink[];
  child_count: number;
}
export interface GitLabPipelineDetail {
  pipeline: NonNullable<GitLabPipelineState['pipeline']>;
  jobs: NonNullable<GitLabPipelineState['jobs']>;
}

export interface GitLabReviewNote {
  id: number;
  body: string;
  author: { name: string; username: string };
  created_at: string;
  updated_at: string;
  resolvable: boolean;
  resolved: boolean;
  system: boolean;
  position?: { old_path: string; new_path: string; old_line?: number; new_line?: number; base_sha: string; head_sha: string; start_sha: string };
}
export interface GitLabDiscussion { id: string; individual_note: boolean; notes: GitLabReviewNote[] }
export interface GitLabReview {
  merge_request: { iid: number; title: string; state: string; draft: boolean; web_url: string; source_branch: string; target_branch: string; head_sha?: string; author?: { name: string; username: string }; head_pipeline?: NonNullable<GitLabPipelineState['pipeline']> };
  discussions: GitLabDiscussion[];
  truncated: boolean;
  checked_at: string;
}
export type GitLabReviewAction = 'investigate' | 'fix' | 'draft_reply';

/** The capability a connected instance must have for a route family; the first match wins. */
const CAPABILITY_FAMILIES: ReadonlyArray<readonly [string, (path: string) => boolean]> = [
  ['gitlab-items-v1', (path) => /^\/api\/sessions\/[^/]+\/gitlab\/(?:items|work-items|pipelines)(?:[/?]|$)/.test(path)],
  ['gitlab-reviews-v1', (path) => /^\/api\/sessions\/[^/]+\/gitlab\/merge-requests(?:[/?]|$)/.test(path)],
  ['gitlab-pipelines-v1', (path) => /^\/api\/sessions\/[^/]+\/gitlab(?:[/?]|$)/.test(path)],
  ['gitlab-status-v1', (path) => /^\/api\/glab(?:[?]|$)/.test(path)],
  ['configuration-v1', (path) => path.startsWith('/api/configuration')],
  ['provider-accounts-v1', (path) => /^\/api\/providers\/[^/]+\/account/.test(path)],
  ['routines-v1', (path) => /^\/api\/(?:projects\/[^/]+\/)?routines(?:[/?]|$)/.test(path)],
  ['usage-v1', (path) => path.startsWith('/api/usage')],
  ['branch-switch-v1', (path) => /^\/api\/sessions\/[^/]+\/git\/branch(?:[?]|$)/.test(path)],
  ['session-stats-v1', (path) => /^\/api\/session-stats(?:[?]|$)/.test(path)],
  ['thread-messages-v1', (path) => path.startsWith('/api/message-pairs/')],
  ['worktrees-v1', (path) => /^\/api\/(?:worktrees|projects\/[^/]+\/branches)(?:[/?]|$)/.test(path)],
  ['terminal-v1', (path) => /\/terminal(?:[?]|$)/.test(path)],
  ['files-v1', (path) => /^\/api\/fs(?:[/?]|$)/.test(path) || /\/(?:files|attachments|file-grants)(?:[/?]|$)/.test(path)],
];

/** A client owns one immutable connection generation. It is never retargeted. */
export function createApiClient(connection: ConnectedInstance | null = null, valid: () => boolean = () => true, onError?: (error: ApiError) => void) {
  const owner = connection && { ...connection };
  function url(path: string): string {
    if (!owner) return path;

    // Grants returned by the home server already include signed generation authority.
    if (path.startsWith(`/api/connected/${enc(owner.id)}/`)) return path;
    if (!path.startsWith('/api/')) throw new ApiError(400, 'Invalid connected resource URL');
    return `/api/connected/${enc(owner.id)}${path}${path.includes('?') ? '&' : '?'}uam_generation=${owner.generation}`;
  }
  function admit(path: string): void {
    if (!owner) return;
    if (!valid()) throw new ApiError(409, 'This connection changed. Select the instance again.', { code: 'connection_changed' });
    const family = CAPABILITY_FAMILIES.find(([, matches]) => matches(path))?.[0] ?? null;
    if (family && !owner.capabilities.includes(family)) throw new ApiError(412, `This instance does not support ${family.replace('-v1', '').replaceAll('-', ' ')}.`, { code: 'feature_unavailable' });
  }
  function report(error: ApiError): ApiError { onError?.(error); return error; }
  /** An older instance refuses a route it predates: that is a missing feature there, not a failure. */
  function failure(status: number, message: string, body: Record<string, unknown>): ApiError {
    if (owner && status === 403 && message === 'this route is not available to connected instances') {
      return new ApiError(412, 'This instance does not support this yet. Update uam there to use it.', { code: 'feature_unavailable' });
    }
    return new ApiError(status, message, body);
  }
  function homeCall<T>(method: Method, path: string, body?: unknown): Promise<T> {
    return owner ? homeTransport<T>(method, path, body) : call<T>(method, path, body);
  }
  /**
   * `run` is given up on after `limit`: on a connection that died without a close it would wait for good,
   * holding its place among the reads (lib/reads.ts). `signal` cancels it as before. The service may still
   * finish a `write` given up on, so its error says the outcome is not known, and nothing here sends it again.
   */
  async function bounded<T>(signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>, limit = READ_TIMEOUT_MS, write = false): Promise<T> {
    const late = new AbortController();
    const cancel = () => late.abort(signal?.reason);
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => late.abort(), limit);
    try {
      return await run(late.signal);
    } catch (error) {
      if (late.signal.aborted && !signal?.aborted) {
        throw report(new ApiError(0, write ? `The server did not answer in ${limit / 60_000} minutes, so it is not known whether this was done` : `The server did not answer in ${limit / 1000} seconds`));
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  }
  /** A read is every GET, and a POST that only reads; anything else is a write, bounded by `limit`. */
  function call<T>(method: Method, path: string, body?: unknown, omitBody = false, signal?: AbortSignal, read = method === 'GET', limit = read ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS): Promise<T> {
    return bounded(signal, (limited) => exchange<T>(method, path, body, omitBody, limited), limit, !read);
  }
  /** A write that may run long by design (see LONG_WRITE_TIMEOUT_MS). */
  function slow<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    return call<T>('POST', path, body, false, signal, false, LONG_WRITE_TIMEOUT_MS);
  }
  async function exchange<T>(method: Method, path: string, body: unknown, omitBody: boolean, signal?: AbortSignal): Promise<T> {
    // Existing DELETE routes are bodyless; revision-checked deletes carry JSON.
    const bodyless = method === 'GET' || (method === 'DELETE' && body === undefined);
    let res: Response;
    try {
      admit(path);
      res = await fetch(url(path), {
        method,
        credentials: 'same-origin',
        signal,
        headers: bodyless ? undefined : { 'Content-Type': 'application/json' },
        body: bodyless || omitBody ? undefined : JSON.stringify(body ?? {}),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof ApiError) throw report(error);
      throw report(new ApiError(0, 'Could not reach the server'));
    }
    if (res.status === 401 && path !== '/api/login') notifyUnauthorized();
    if (!res.ok) {
      const parsed = await errorBody(res);
      throw report(failure(res.status, parsed.message, parsed.body));
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }


  /** A file read whole, headers and body, bounded as a read. */
  function download(path: string, signal?: AbortSignal): Promise<{ blob: Blob; name: string }> {
    return bounded(signal, async (limited) => {
      let res: Response;
      try {
        admit(path);
        res = await fetch(url(path), { credentials: 'same-origin', signal: limited });
      } catch (error) {
        if (limited.aborted) throw error;
        if (error instanceof ApiError) throw report(error);
        throw report(new ApiError(0, 'Could not reach the server'));
      }
      if (res.status === 401) notifyUnauthorized();
      if (!res.ok) {
        const parsed = await errorBody(res);
        throw report(failure(res.status, parsed.message, parsed.body));
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
      return { blob: await res.blob(), name };
    });
  }


  /** `source` reads an HTML page's text too. */
  async function filePreview(path: string, cancelled: AbortSignal, knownMetadata?: PreviewMetadata, source = false): Promise<PreviewMetadata & Partial<TextPreview>> {
    return foregroundRead(() => bounded(cancelled, async (signal) => {
      const request = async (method: 'HEAD' | 'GET'): Promise<Response> => {
        let response: Response;
        try {
          admit(path);
          response = await fetch(url(path), { method, credentials: 'same-origin', signal, headers: method === 'GET' ? { Range: `bytes=0-${PREVIEW_BYTES - 1}` } : undefined });
        } catch (error) {
          if (signal.aborted) throw error;
          if (error instanceof ApiError) throw report(error);
          throw report(new ApiError(0, 'Could not reach the server'));
        }
        signal.throwIfAborted();
        if (response.status === 401) notifyUnauthorized();
        // A failed HEAD has no body to explain it: ask again with GET for the server's message
        // and code. A file that turned readable in between is opened afresh.
        if (!response.ok && method === 'HEAD' && response.status !== 401) {
          await (await request('GET')).body?.cancel();
          throw report(new ApiError(409, 'The file changed while opening. Close and open the preview again.'));
        }
        if (!response.ok && !(method === 'GET' && response.status === 416)) {
          const parsed = await errorBody(response);
          throw report(response.status === 404 ? new ApiError(404, 'This file is no longer available.', parsed.body) : failure(response.status, parsed.message, parsed.body));
        }
        return response;
      };
      const metadata = knownMetadata ?? previewMetadata((await request('HEAD')).headers);
      if (metadata.kind !== 'text' && !(source && metadata.kind === 'html')) return metadata;
      const response = await request('GET');
      if (response.status !== 416 && previewMetadata(response.headers).kind !== metadata.kind) {
        await response.body?.cancel();
        throw new Error('The file type changed. Close and open the preview again.');
      }
      return { ...metadata, ...await readTextPreview(response, signal) };
    }), cancelled);
  }


  function uploadFile(id: string, file: File, onProgress: (fraction: number) => void, model?: string): Upload {
    const xhr = new XMLHttpRequest();
    const modelQuery = model ? `&model=${enc(model)}` : '';
    const done = new Promise<Attachment & { id: string }>((resolve, reject) => {
      admit(`/api/sessions/${enc(id)}/attachments`);
      xhr.open('POST', url(`/api/sessions/${enc(id)}/attachments?name=${enc(file.name)}${modelQuery}`));
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total));
      };
      xhr.onload = () => {
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(xhr.responseText) as Record<string, unknown>;
        } catch {
          // not JSON
        }
        if (xhr.status === 401) notifyUnauthorized();
        if (xhr.status < 200 || xhr.status >= 300) {
          const message = typeof body.error === 'string' && body.error ? body.error : `${xhr.status} ${xhr.statusText}`.trim();
          reject(report(new ApiError(xhr.status, message, body)));
          return;
        }
        resolve(body as unknown as Attachment & { id: string });
      };
      xhr.onerror = () => reject(new ApiError(0, 'Could not reach the server'));
      xhr.onabort = () => reject(new ApiError(0, 'Upload cancelled'));
      xhr.send(file);
    });
    return { done, abort: () => xhr.abort() };
  }


  return {
    owner,
    supports: (capability: string) => !owner || owner.capabilities.includes(capability),
    url,
    storageKey: (key: string) => owner ? `uam.owner.${enc(owner.instance_id)}.${enc(owner.id)}.${key}` : key,
    cacheKey: (id: string) => owner ? `@uam:${enc(owner.instance_id)}:${enc(owner.id)}:${enc(id)}` : id,
    connections: () => call<{ instance_id: string; connections: ConnectedInstance[] }>('GET', '/api/connections'),
    addConnection: (input: AddConnectionInput) => call<ConnectedInstance>('POST', '/api/connections', input),
    updateConnection: (id: string, input: UpdateConnectionInput) => call<ConnectedInstance>('PATCH', `/api/connections/${enc(id)}`, input),
    removeConnection: (id: string) => call<void>('DELETE', `/api/connections/${enc(id)}`),
    auth: () => homeCall<{ authenticated: boolean; required?: boolean }>('GET', '/api/auth'),
    login: (token: string) => homeCall<void>('POST', '/api/login', { token }),
    logout: () => homeCall<void>('POST', '/api/logout'),
    meta: () => call<Meta>('GET', '/api/meta'),
    /** The running and installed UAM; the service looks at its binary first, at most every few seconds. */
    service: () => call<ServiceStatus>('GET', '/api/service'),
    /** Restarts the service onto the installed UAM now, or once no Task works or waits. */
    restartService: () => call<ServiceStatus>('POST', '/api/service/restart', {}),
    account: (provider: string) => call<ProviderAccount>('GET', `/api/providers/${enc(provider)}/account`),
    /** The token goes to the provider's runtime only; nothing here keeps it. */
    signIn: (provider: string, token: string) => call<ProviderAccount>('POST', `/api/providers/${enc(provider)}/account/sign-in`, { token }),
    signOut: (provider: string) => call<ProviderAccount>('POST', `/api/providers/${enc(provider)}/account/sign-out`),
    /** Starts a device-code sign-in, or returns the one in progress. */
    startDeviceSignIn: (provider: string) => call<DeviceSignIn>('POST', `/api/providers/${enc(provider)}/account/device`),
    deviceSignIn: (provider: string) => call<DeviceSignIn>('GET', `/api/providers/${enc(provider)}/account/device`),
    cancelDeviceSignIn: (provider: string) => call<void>('DELETE', `/api/providers/${enc(provider)}/account/device`),
    /** Clears the linked account and signs out a sign-in the runtime stored; the next sign-in links its account. */
    unlink: (provider: string) => call<ProviderAccount>('DELETE', `/api/providers/${enc(provider)}/account/link`),
    /** The CLI's versions and update job, as last checked; `refresh` checks for a newer release first. */
    providerCli: (provider: string, refresh = false) => call<ProviderCLI>('GET', `/api/providers/${enc(provider)}/cli${refresh ? '?refresh=1' : ''}`),
    /** Starts the update to the release the server picked, or returns the one running. */
    updateProviderCli: (provider: string) => call<ProviderCLI>('POST', `/api/providers/${enc(provider)}/cli/update`, {}),
    /** Stops the provider's runtime whatever runs on it; working Threads stop, idle ones reopen on their next use. */
    restartProviderCli: (provider: string) => call<CLIRestart>('POST', `/api/providers/${enc(provider)}/cli/restart`, {}),
    /** Every Thread on this server, as the sidebar lists them. */
    sessions: () => call<SessionSummary[]>('GET', '/api/sessions'),

    session: (id: string) => call<SessionDetail>('GET', `/api/sessions/${enc(id)}?history=recent&view=compact-v1`),
    history: (id: string, before: string, signal?: AbortSignal, direction: 'older' | 'newer' = 'older') => foregroundRead(() => call<HistoryPage>('GET', `/api/sessions/${enc(id)}/history?${direction === 'older' ? 'before' : 'after'}=${enc(before)}&view=compact-v1`, undefined, false, signal), signal),
    previous: (id: string) => call<PreviousSession[]>('GET', `/api/projects/${enc(id)}/previous`),
    importPrevious: (id: string, conversationId: string) => call<SessionSummary>('POST', `/api/projects/${enc(id)}/previous/${enc(conversationId)}/import`),

    projects: async () => (await call<{ projects: Project[] }>('GET', '/api/projects')).projects,
    createProject: (body: { dir: string; name?: string }) => call<Project>('POST', '/api/projects', body),
    updateProject: (id: string, body: { name: string; branch_link?: string; output_style?: string; skills?: string[] | null; branch_prefix?: string }) => call<Project>('PATCH', `/api/projects/${enc(id)}`, body),
    detectBranchLink: (id: string) => call<BranchLinkDetection>('POST', `/api/projects/${enc(id)}/branch-link/detect`),
    deleteProject: (id: string) => call<void>('DELETE', `/api/projects/${enc(id)}`),
    /** Subdirectories of an absolute directory; the service user's home without `path`. Dot-folders only with `hidden`; the 1,000 cap counts what is listed. */
    listDirs: (path?: string, hidden = false, filter = '') => call<DirList>('GET', `/api/fs/dirs${dirsQuery(path, hidden, filter)}`),
    makeDir: (parent: string, name: string) => call<{ path: string }>('POST', '/api/fs/dirs', { parent, name }),

    webSettings: () => call<Settings>('GET', '/api/settings'),
    gitlabStatus: (projectId = '') => call<GitLabStatus>('GET', `/api/glab${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
    gitlabPipeline: (id: string, signal?: AbortSignal) => call<GitLabPipelineState>('GET', `/api/sessions/${enc(id)}/gitlab`, undefined, false, signal),
    /** The same local read as `gitlabPipeline`, for the conversation's GitLab project (`origin`); it asks GitLab nothing. */
    gitlabOrigin: (id: string, signal?: AbortSignal) => call<GitLabPipelineState>('GET', `/api/sessions/${enc(id)}/gitlab`, undefined, false, signal),
    /** Without a commit: any merge request of the Thread's project, read-only (`gitlab-items-v1`). */
    gitlabReview: (id: string, iid: number, commitSHA: string | undefined, signal?: AbortSignal) => call<GitLabReview>('GET', `/api/sessions/${enc(id)}/gitlab/merge-requests/${iid}${commitSHA ? `?commit_sha=${enc(commitSHA)}` : ''}`, undefined, false, signal),
    gitlabItems: (id: string, refs: string[], signal?: AbortSignal) => call<{ items: GitLabItemSummary[] }>('GET', `/api/sessions/${enc(id)}/gitlab/items?${refs.map((ref) => `ref=${encodeURIComponent(ref)}`).join('&')}`, undefined, false, signal),
    /** The numbered items a reply that ends a turn cites, in the reply's order, each resolved from the Thread's own record. */
    references: (id: string, reply: string, signal?: AbortSignal) => call<{ references?: Reference[] }>('GET', `/api/sessions/${enc(id)}/references?reply=${encodeURIComponent(reply)}`, undefined, false, signal),
    gitlabWorkItem: (id: string, ref: string, signal?: AbortSignal) => call<GitLabWorkItem>('GET', `/api/sessions/${enc(id)}/gitlab/work-items?ref=${encodeURIComponent(ref)}`, undefined, false, signal),
    gitlabPipelineDetail: (id: string, pipelineId: number, signal?: AbortSignal) => call<GitLabPipelineDetail>('GET', `/api/sessions/${enc(id)}/gitlab/pipelines/${pipelineId}`, undefined, false, signal),
    postGitlabComment: (id: string, iid: number, body: { commit_sha: string; discussion_id?: string; body: string }) => call<{ discussion_id?: string; note_id?: number }>('POST', `/api/sessions/${enc(id)}/gitlab/merge-requests/${iid}/comments`, body),
    resolveGitlabThread: (id: string, iid: number, body: { commit_sha: string; discussion_id: string; resolved: boolean }) => call<{ resolved: boolean }>('POST', `/api/sessions/${enc(id)}/gitlab/merge-requests/${iid}/resolve`, body),
    gitlabReviewAction: (id: string, iid: number, body: { commit_sha: string; discussion_id: string; action: GitLabReviewAction; request_id: string; mode: 'send' | 'queue' }) => slow<Submission>(`/api/sessions/${enc(id)}/gitlab/merge-requests/${iid}/actions`, body),
    refreshGitlabPipeline: (id: string, signal?: AbortSignal) => call<GitLabPipelineState>('POST', `/api/sessions/${enc(id)}/gitlab/refresh`, undefined, false, signal),
    investigateGitlabPipeline: (id: string, commitSHA: string, pipelineId: number) => slow<{ task_id: string }>(`/api/sessions/${enc(id)}/gitlab/investigate`, { commit_sha: commitSHA, pipeline_id: pipelineId }),
    /** Without a commit: a job of any pipeline of the Thread's project (`gitlab-items-v1`). */
    gitlabJobTrace: (id: string, jobId: number, commitSHA: string | undefined, pipelineId: number, signal?: AbortSignal) => call<{ text: string; truncated: boolean }>('GET', `/api/sessions/${enc(id)}/gitlab/jobs/${jobId}/trace?${commitSHA ? `commit_sha=${enc(commitSHA)}&` : ''}pipeline_id=${pipelineId}`, undefined, false, signal),
    /** Without `bodies`, agents and skills are listed without `content` (hook and instruction files keep theirs). */
    configuration: (projectId = '', bodies = true) => {
      const query = [projectId ? `project_id=${encodeURIComponent(projectId)}` : '', bodies ? '' : 'content=0'].filter(Boolean).join('&');
      return call<Configuration>('GET', `/api/configuration${query ? `?${query}` : ''}`);
    },
    /** One listed file with its content; `path` selects it when several in the scope share the name. */
    configurationFile: (kind: ConfigurationKind, name: string, projectId = '', path?: string) => {
      const query = [projectId ? `project_id=${encodeURIComponent(projectId)}` : '', path ? `path=${encodeURIComponent(path)}` : ''].filter(Boolean).join('&');
      return call<ConfigurationFile>('GET', `/api/configuration/${kind}/${encodeURIComponent(name)}${query ? `?${query}` : ''}`);
    },
    draftConfiguration: (kind: Exclude<ConfigurationKind, 'instructions'>, brief: string, projectId = '') => call<ConfigurationDraft>('POST', `/api/configuration/${kind}/draft${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, { brief }),
    saveConfiguration: (kind: ConfigurationKind, name: string, body: { content: string; revision: string; path?: string }, projectId = '') => call<ConfigurationFile>('PUT', `/api/configuration/${kind}/${encodeURIComponent(name)}${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, body),
    setConfigurationDisabled: (kind: ConfigurationKind, name: string, body: { disabled: boolean; revision: string; path: string }, projectId = '') => call<ConfigurationFile>('PUT', `/api/configuration/${kind}/${encodeURIComponent(name)}${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, body),
    deleteConfiguration: (kind: ConfigurationKind, name: string, revision: string, projectId = '', path?: string) => call<void>('DELETE', `/api/configuration/${kind}/${encodeURIComponent(name)}${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, { revision, ...(path ? { path } : {}) }),
    /** Copilot's global disabled-skills setting for one name; applies to every skill with that name and changes no file. */
    setSkillGloballyDisabled: (name: string, disabled: boolean, projectId = '') => call<void>('POST', `/api/configuration/skills/global-disabled${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, { name, disabled }),
    listSkills: (source: string, projectId = '') => slow<{ output: string }>(`/api/configuration/skills/list${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, { source }),
    installSkills: (source: string, skills: string[], projectId = '') => slow<{ output: string; installed: string[] }>(`/api/configuration/skills/install${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`, { source, skills }),
    /** The service refuses an unknown key or value with 400 and changes nothing. */
    updateWebSettings: (body: Partial<Settings>) => call<Settings>('PATCH', '/api/settings', body),
    /** The model IDs an OpenAI-compatible endpoint lists; the service fetches them with the named key variable. */
    discoverModels: (body: { name?: string; base_url: string; api_key_env: string; api_key?: string; wire_api?: string }) =>
      call<{ models: string[]; truncated?: boolean; key_present: boolean }>('POST', '/api/settings/custom-models/discover', body),
    /** The cached account quotas; never calls the provider. */
    usage: () => call<AccountUsage>('GET', '/api/usage'),
    tokenUsage: () => call<TokenUsageReport>('GET', '/api/usage/tokens'),
    tokenPrices: () => call<TokenPriceCatalog>('GET', '/api/usage/prices'),
    utility: (before?: number, limit = 25) => call<UtilityLog>('GET', `/api/utility?limit=${limit}${before ? `&before=${before}` : ''}`),
    /** Web Push: the service's public key, and this browser's subscription (lib/notify.ts). */
    /** Settings → Worktrees: the Thread worktrees, the disk and the ones removed on settling. */
    worktrees: () => call<Worktrees>('GET', '/api/worktrees'),
    /** Removes a listed worktree, keeping its branch; one with changes needs `force` (409 `worktree_unsaved` without). */
    removeWorktree: (path: string, force: boolean) => slow<void>('/api/worktrees/remove', { path, force }),
    /** Settings → Session stats: scans every Copilot session journal on the server and rewrites its key=value file. */
    sessionStats: (scan = false) => call<SessionStats>('GET', scan ? '/api/session-stats?scan=1' : '/api/session-stats'),
    pushKey: () => call<{ public_key: string }>('GET', '/api/push'),
    pushSubscribe: (subscription: PushSubscriptionJSON) => call<void>('POST', '/api/push/subscribe', subscription),
    pushUnsubscribe: (endpoint: string) => call<void>('POST', '/api/push/unsubscribe', { endpoint }),
    /** The Task this tab shows while it is visible ("" for none): the service pushes no notice for it. */
    viewing: (task: string) => call<void>('POST', '/api/viewing', { page: PAGE_ID, task }),

    createSession: (body: {
      project_id: string;
      provider: string;
      model?: string;
      effort?: string;
      context_size?: string;
      agent?: string;
      output_style?: string;
      skills?: string[];
      mode?: PermissionMode;
      name?: string;
      prompt?: string;
      request_id: string;
      /** Where the Thread runs; absent is the Project's current branch. */
      place?: ThreadPlace;
    }) => slow<SessionSummary>('/api/sessions', body),

    rename: (id: string, name: string) => call<SessionSummary>('PATCH', `/api/sessions/${enc(id)}`, { name }),
    /** Asks the Utility model for a new title from the conversation; it replaces the name too. 409 while a title is being made. */
    regenerateTitle: (id: string) => call<SessionSummary>('POST', `/api/sessions/${enc(id)}/title`),
    setModel: (id: string, model: string) => call<SessionSummary>('PATCH', `/api/sessions/${enc(id)}`, { model }),
    settings: (id: string, body: { model?: string; effort?: string; context_size?: string; mode?: PermissionMode; agent?: string; budget?: { credits: number; quota_percent: number } }) =>
      call<SessionSummary>('PATCH', `/api/sessions/${enc(id)}`, body),
    /** The custom agents a Task of the Project can run as with this provider: user-invocable ones, metadata only. */
    taskAgents: (projectId: string, provider: string) =>
      call<{ agents: ConfigurationDefinition[] }>('GET', `/api/projects/${enc(projectId)}/agents?provider=${encodeURIComponent(provider)}`),
    /** The skills a Thread of the Project can be offered, without uam's own, and the Project's own list, absent for every skill (`thread-skills-v1`). */
    projectSkills: (projectId: string) => call<{ skills: SkillOption[]; project_skills?: string[] }>('GET', `/api/projects/${enc(projectId)}/skills`),
    /** `force`: settle or archive even though the Thread has unsaved git work (otherwise a 409 `unsaved_work`, see `unsavedRefusal`). */
    stage: (id: string, action: 'settle' | 'reopen' | 'archive' | 'unarchive', body?: { force: true }) => slow<SessionSummary>(`/api/sessions/${enc(id)}/${action}`, body),
    /** Archive's dry run: the 409 `unsaved_work` an unforced Archive would meet now (see `unsavedRefusal`), else nothing; nothing moves. */
    archiveCheck: (id: string) => call<void>('GET', `/api/sessions/${enc(id)}/archive`),
    /** `limit`: how many deliveries the allow covers (the service's default when absent). */
    messagePair: (id: string, action: 'allow' | 'deny' | 'reset' | 'unlink', link = false, limit?: number, messageId?: string) =>
      call<MessagePair | undefined>('POST', `/api/message-pairs/${enc(id)}/${action}`, action === 'allow' ? { link, limit, message_id: messageId } : undefined),
    /** Changes how many deliveries an allowed pair's allowance covers. */
    messagePairLimit: (id: string, limit: number) => call<MessagePair | undefined>('POST', `/api/message-pairs/${enc(id)}/limit`, { limit }),
    /** Sends a queued prompt into the running turn now, as a steer. */
    steerQueued: (id: string, requestId: string) => call<void>('POST', `/api/sessions/${enc(id)}/queue/${enc(requestId)}/steer`),
    queueAction: (id: string, action: 'resume' | 'clear') => call<void>('POST', `/api/sessions/${enc(id)}/queue/${action}`),
    /** Replaces the text of one of the owner's waiting messages where it waits. */
    editQueued: (id: string, requestId: string, text: string) => call<void>('PUT', `/api/sessions/${enc(id)}/queue/${enc(requestId)}`, { text }),
    cancelQueued: (id: string, requestId: string) => call<void>('DELETE', `/api/sessions/${enc(id)}/queue/${enc(requestId)}`),
    cancelSubagent: (id: string, agentId: string) => call<Subagent>('POST', `/api/sessions/${enc(id)}/subagents/${enc(agentId)}/cancel`, undefined, true),
    deleteSession: (id: string) => call<void>('DELETE', `/api/sessions/${enc(id)}`),
    /** Replies to send next for the Task's last completed turn; the service asks the Utility model once per state. */
    suggestions: (id: string, signal?: AbortSignal) => call<Suggestions>('POST', `/api/sessions/${enc(id)}/suggestions`, undefined, false, signal),
    /** A new Task in the same Project with the same settings (or `model`) whose first message is this Task's last one. */
    rerun: (id: string, body: { model?: string; request_id: string }) => slow<SessionSummary>(`/api/sessions/${enc(id)}/rerun`, body),
    fork: (id: string, body: { user_item_id: string; model: string; request_id: string }) => slow<SessionSummary>(`/api/sessions/${enc(id)}/fork`, body),
    /** Clears the unresolved branch request for this reply and model; a Copilot session may still exist for it. */
    dismissFork: (id: string, body: { user_item_id: string; model: string }) => call<void>('POST', `/api/sessions/${enc(id)}/fork/dismiss`, body),
    /** Readonly: what rewinding to before this owner message would remove and restore. */
    rewindPreview: (id: string, userItemId: string, signal?: AbortSignal) => call<RewindPreview>('GET', `/api/sessions/${enc(id)}/rewind/preview?user_item_id=${enc(userItemId)}`, undefined, false, signal),
    /** Executes a confirmed preview once; a repeated request ID returns its receipt. */
    rewind: (id: string, body: { user_item_id: string; mode: RewindMode; token: string; request_id: string }) => slow<RewindReceipt>(`/api/sessions/${enc(id)}/rewind`, body),
    /** Rereads the conversation and releases a Task held by an applied or uncertain rewind; never rewinds again. */
    /** Rewinds to before an owner prompt, then sends the edited prompt once; nothing is sent unless history was truncated. */
    resend: (id: string, body: { rewind: { user_item_id: string; mode: RewindMode; token: string; request_id: string }; prompt: { text: string; request_id: string; files?: string[]; attachments?: string[]; settings?: PromptSettings } }) =>
      slow<ResendResult>(`/api/sessions/${enc(id)}/resend`, body),
    reconcileRewind: (id: string, requestId: string) => slow<RewindReceipt>(`/api/sessions/${enc(id)}/rewind/reconcile`, { request_id: requestId }),
    /** Only after a failed reconcile: clears the hold with the outcome unknown; no history request is made. */
    releaseRewind: (id: string, requestId: string) => call<RewindReceipt>('POST', `/api/sessions/${enc(id)}/rewind/release`, { request_id: requestId }),
    /** The whole conversation as a Markdown file. */
    exportMarkdown: (id: string, signal?: AbortSignal) => download(`/api/sessions/${enc(id)}/export`, signal),
    /**
     * A send that has no answer in PROMPT_TIMEOUT_MS fails, so the composer shows it instead of waiting for good. The service
     * may still take it; sending again with the same `request_id` returns that outcome instead of a second message.
     */
    prompt: async (id: string, text: string, request_id: string, mode: PromptMode = 'send', extras: PromptExtras & { settings?: PromptSettings } = {}) => {
      const late = new AbortController();
      const timer = setTimeout(() => late.abort(), PROMPT_TIMEOUT_MS);
      try {
        return await call<Submission>('POST', `/api/sessions/${enc(id)}/prompt`, { text, request_id, mode, ...extras }, false, late.signal);
      } catch (error) {
        if (late.signal.aborted) throw new ApiError(0, `The server did not answer in ${PROMPT_TIMEOUT_MS / 1000} seconds`);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    /** Runs a listed command; the rules of a send (409 while a turn runs, no queue or steer). */
    command: (id: string, name: string, args: string, request_id: string, extras: PromptExtras = {}) =>
      slow<Submission>(`/api/sessions/${enc(id)}/command`, { request_id, name, arguments: args, ...extras }),
    commands: async (id: string) => (await call<{ commands: Command[] }>('GET', `/api/sessions/${enc(id)}/commands`)).commands,
    files: (id: string, q: string, limit = 50, signal?: AbortSignal) => call<FileList>('GET', `/api/sessions/${enc(id)}/files?q=${enc(q)}&limit=${limit}`, undefined, false, signal),
    /** The same listing for a Project's directory: a new Task's `@` picker, before the Task exists. */
    projectFiles: (id: string, q: string, limit = 50, base?: string) =>
      call<FileList>('GET', `/api/projects/${enc(id)}/files?q=${enc(q)}&limit=${limit}${base ? `&base=${enc(base)}` : ''}`),
    /** The branches a new worktree can start from, local and remote, most recently committed first. */
    projectBranches: (id: string, signal?: AbortSignal) => call<BranchList>('GET', `/api/projects/${enc(id)}/branches`, undefined, false, signal),
    /** Switches the Project folder a started Thread runs in to a new `uam/…` branch or an existing one, at once; 409 with the reason while it cannot (`branch_busy`, `branch_dirty`). */
    switchBranch: (id: string, place: { mode: 'branch' } | { mode: 'switch'; branch: string; remote?: boolean }) => slow<SessionSummary>(`/api/sessions/${enc(id)}/git/branch`, place),
    /** The entries directly inside one folder of the Task's directory ("" is the top), folders first; git decides what is listed. */
    tree: (id: string, dir: string, signal?: AbortSignal) => call<FileList>('GET', `/api/sessions/${enc(id)}/files/tree?dir=${enc(dir)}`, undefined, false, signal),
    upload: uploadFile,
    filePreview,
    createFileGrant: (id: string, path: string, signal: AbortSignal) => call<FileGrant>('POST', `/api/sessions/${enc(id)}/file-grants`, { path }, false, signal),
    revokeFileGrant: (id: string, grantId: string) => call<void>('DELETE', `/api/sessions/${enc(id)}/file-grants/${enc(grantId)}`),
    resolveFiles: (id: string, paths: string[], signal?: AbortSignal) => foregroundRead(() => call<{ files: { path: string; exists: boolean; kind: 'file' | 'directory' | 'unavailable'; target?: string }[] }>('POST', `/api/sessions/${enc(id)}/files/resolve`, { paths }, false, signal, true), signal, 'low'),
    attachmentUrl: (id: string, attachmentId: string) => url(`/api/sessions/${enc(id)}/attachments/${enc(attachmentId)}`),
    /** An image file of the Task's directory, by absolute path or one relative to it. */
    rawFileUrl: (id: string, path: string) => url(`/api/sessions/${enc(id)}/files/raw?path=${enc(path)}`),
    /** Any file of the Task's directory by its "/"-separated path relative to it, as a path so a page's relative links resolve to its siblings. */
    viewFileUrl: (id: string, path: string) => url(`/api/sessions/${enc(id)}/files/view/${path.split('/').map(enc).join('/')}`),
    /** A published artifact's page: that version's, or without one the latest's (the stable link). */
    artifactUrl: (id: string, artifactId: string, version?: number) => url(`/api/sessions/${enc(id)}/artifacts/${enc(artifactId)}/${version ? `v/${version}/` : ''}`),
    artifacts: async (id: string, signal?: AbortSignal) => (await call<{ artifacts: Artifact[] }>('GET', `/api/sessions/${enc(id)}/artifacts`, undefined, false, signal)).artifacts,
    /** Deletes one version, or without one the whole artifact. */
    deleteArtifact: (id: string, artifactId: string, version?: number) => call<void>('DELETE', `/api/sessions/${enc(id)}/artifacts/${enc(artifactId)}${version ? `/versions/${version}` : ''}`),
    /** A background shell's output after `cursor`; from its start with an empty cursor. */
    backgroundOutput: (id: string, taskId: string, cursor: string) => call<BackgroundOutput>('GET', `/api/sessions/${enc(id)}/background-tasks/${enc(taskId)}/output?cursor=${enc(cursor)}`),
    cancelBackgroundTask: (id: string, taskId: string) => call<{ accepted: true; background_tasks: BackgroundTasks }>('POST', `/api/sessions/${enc(id)}/background-tasks/${enc(taskId)}/cancel`),
    cancel: (id: string) => call<SessionSummary>('POST', `/api/sessions/${enc(id)}/cancel`),
    close: (id: string) => call<SessionSummary>('POST', `/api/sessions/${enc(id)}/close`),
    planReview: (id: string, requestId: string, signal?: AbortSignal) => call<PlanReview>('GET', `/api/sessions/${enc(id)}/plan-reviews/${enc(requestId)}`, undefined, false, signal),
    planDraft: (id: string, signal?: AbortSignal) => call<PlanDraft>('GET', `/api/sessions/${enc(id)}/plan`, undefined, false, signal),
    respond: (id: string, iid: string, answer: Answer) =>
      call<Interaction>('POST', `/api/sessions/${enc(id)}/interactions/${enc(iid)}`, answer),
    /** The latest turn's evidence; with `since`, also what changed between `since` and `until`. */
    turnChanges: (id: string, timingId: string, signal?: AbortSignal) => call<TurnChanges>('GET', `/api/sessions/${enc(id)}/turns/${enc(timingId)}/changes`, undefined, false, signal),
    turnTodos: (id: string, timingId: string, signal?: AbortSignal) => call<TurnTodos>('GET', `/api/sessions/${enc(id)}/turns/${enc(timingId)}/todos`, undefined, false, signal),
    todoHistory: (id: string, signal?: AbortSignal) => call<TodoHistory>('GET', `/api/sessions/${enc(id)}/todos/history`, undefined, false, signal),
    /** The provider's estimate of one prompt's AI credits on a credit-budget Thread's model; no `credits` without one. */
    budgetPrediction: (id: string, signal?: AbortSignal) => call<{ credits?: number }>('GET', `/api/sessions/${enc(id)}/budget/prediction`, undefined, false, signal),
    contextBreakdown: (id: string, attribution = false, signal?: AbortSignal) => call<ContextBreakdown>('GET', `/api/sessions/${enc(id)}/context${attribution ? '?attribution=true' : ''}`, undefined, false, signal),
    /** Undefined where the runtime (or an older connected instance) reports no prompt prefix. */
    contextPrefix: async (id: string, signal?: AbortSignal) => (await call<ContextBreakdown>('GET', `/api/sessions/${enc(id)}/context?prefix=true`, undefined, false, signal)).prefix,
    /** Null until the conversation has initialized its context. */
    contextHeaviest: async (id: string, signal?: AbortSignal) => (await call<{ heaviest: ContextHeaviest | null }>('GET', `/api/sessions/${enc(id)}/context/heaviest`, undefined, false, signal)).heaviest,
    evidence: (id: string, look?: { since: string; until: string }, signal?: AbortSignal) =>
      call<TurnEvidence>('GET', `/api/sessions/${enc(id)}/evidence${look ? `?since=${enc(look.since)}&until=${enc(look.until)}` : ''}`, undefined, false, signal),
    changes: (id: string, scope: Scope, signal?: AbortSignal) => call<Changes>('GET', `/api/sessions/${enc(id)}/changes?scope=${scope}`, undefined, false, signal),
    changeFile: (id: string, scope: Scope, path: string, signal?: AbortSignal) =>
      call<FileDiff>('GET', `/api/sessions/${enc(id)}/changes/file?scope=${scope}&path=${enc(path)}`, undefined, false, signal),
    /**
     * Puts back one hunk (as the task scope's patch shows it, from its @@ line), or without one the whole file, which `digest`
     * (the listed file's) guards; 409 when the file changed since, or when no commit holds it and the Thread did not create it.
     */
    revertChange: (id: string, path: string, hunk?: string, digest?: string, signal?: AbortSignal) =>
      call<void>('POST', `/api/sessions/${enc(id)}/changes/revert`, { path, hunk, digest }, false, signal),
    gitInit: (id: string) => slow<GitState>(`/api/sessions/${enc(id)}/git/init`),
    search: (q: string, signal?: AbortSignal) => call<SearchResults>('GET', `/api/search?q=${enc(q)}`, undefined, false, signal),
    subagent: (id: string, agentId: string, signal?: AbortSignal) =>
      foregroundRead(() => call<SubagentDetail>('GET', `/api/sessions/${enc(id)}/subagents/${enc(agentId)}`, undefined, false, signal), signal),
    /** The Copilot Fusion turns the Thread's conversation recorded, oldest first. */
    fusionTurns: (id: string, signal?: AbortSignal) => foregroundRead(() => call<{ turns: Fusion[] }>('GET', `/api/sessions/${enc(id)}/fusion`, undefined, false, signal), signal),
    olderSubagents: (id: string, before: string, signal?: AbortSignal) => foregroundRead(() => call<SubagentPage>('GET', `/api/sessions/${enc(id)}/subagents?before=${enc(before)}`, undefined, false, signal), signal),
    subagentHistory: (id: string, agentId: string, before: string, signal?: AbortSignal, direction: 'older' | 'newer' = 'older') => foregroundRead(() => call<HistoryPage>('GET', `/api/sessions/${enc(id)}/subagents/${enc(agentId)}/history?${direction === 'older' ? 'before' : 'after'}=${enc(before)}&view=compact-v1`, undefined, false, signal), signal),
    itemDiff: (id: string, itemId: string, agentId: string, eventId: string, path: string, signal?: AbortSignal) => foregroundRead(() => call<ItemDiffData>('GET', `/api/sessions/${enc(id)}/items/${enc(itemId)}/diff?agent_id=${enc(agentId)}&event_id=${enc(eventId)}&path=${enc(path)}`, undefined, false, signal), signal),
    itemBody: (id: string, itemId: string, agentId: string, signal?: AbortSignal) => foregroundRead(() => call<BodyData>('GET', `/api/sessions/${enc(id)}/items/${enc(itemId)}?agent_id=${enc(agentId)}`, undefined, false, signal), signal),
    detailEventsUrl: (id: string, agentId: string, bodies: BodyReference[], agentBefore?: string, epoch?: string, agentUntil?: string) => url(`/api/events/detail?${detailEventsQuery(id, agentId, bodies, agentBefore, epoch, agentUntil)}`),
    eventsUrl: (id: string | null) => url(id ? `/api/events?session=${enc(id)}&tool_output=delta&history=recent&view=compact-v1&page=${PAGE_ID}` : `/api/events?page=${PAGE_ID}`),

    /** The chart a Task drew with the `uam_chart` call `callId`. */
    chart: (id: string, callId: string, signal?: AbortSignal) => call<Chart>('GET', `/api/sessions/${enc(id)}/chart?call=${enc(callId)}`, undefined, false, signal),
    /** The surface the `uam_surface` call `callId` created, and a Button's action (queued as the user's message). */
    surface: (id: string, callId: string, signal?: AbortSignal) => call<Surface>('GET', `/api/sessions/${enc(id)}/surface?call=${enc(callId)}`, undefined, false, signal),
    /** The press's submission; undefined when a 202 carried no body, which still means queued. */
    surfaceAction: (id: string, body: SurfaceAction) => call<Submission>('POST', `/api/sessions/${enc(id)}/surface/action`, body).catch((err: unknown): undefined => { if (!(err instanceof SyntaxError)) throw err; }),
    pinChart: (id: string, callId: string) => call<PinnedChart>('POST', `/api/sessions/${enc(id)}/chart/pin`, { call_id: callId }),
    pinnedCharts: async (projectId: string, signal?: AbortSignal) => (await call<{ charts: PinnedChart[] }>('GET', `/api/projects/${enc(projectId)}/charts`, undefined, false, signal)).charts,
    /** Runs an owner-pinned chart's command again, no model involved: at most once a minute (429 sooner). */
    refreshChart: (projectId: string, chartId: string) => call<PinnedChart>('POST', `/api/projects/${enc(projectId)}/charts/${enc(chartId)}/refresh`, {}),
    unpinChart: (projectId: string, chartId: string) => call<void>('DELETE', `/api/projects/${enc(projectId)}/charts/${enc(chartId)}`),
    mcpServers: () => call<McpServers>('GET', '/api/mcp'),
    addMcpServer: (body: McpServerInput) => call<McpServers>('POST', '/api/mcp/servers', body),
    updateMcpServer: (name: string, body: McpServerInput) => call<McpServers>('PUT', `/api/mcp/servers/${enc(name)}`, body),
    enableMcpServer: (name: string, enabled: boolean) => call<McpServers>('PATCH', `/api/mcp/servers/${enc(name)}`, { enabled }),
    removeMcpServer: (name: string) => call<McpServers>('DELETE', `/api/mcp/servers/${enc(name)}`),
    taskUsageMetrics: (id: string, signal?: AbortSignal) => call<TaskUsageMetrics>('GET', `/api/sessions/${enc(id)}/usage-metrics`, undefined, false, signal),
    taskTimeSplit: (id: string, signal?: AbortSignal) => call<TimeSplit>('GET', `/api/sessions/${enc(id)}/time-split`, undefined, false, signal),
    /** `question` goes to the model; `typed`, what the owner asked, is what the Task keeps. */
    askAside: (id: string, question: string, typed: string, signal?: AbortSignal) => slow<AsideAnswer>(`/api/sessions/${enc(id)}/aside`, { question, typed }, signal),
    /** A mermaid diagram as the React Flow view's graph, written by the Utility model (cached per source on the server). */
    diagramGraph: (id: string, source: string) => slow<FlowGraph>(`/api/sessions/${enc(id)}/diagram-graph`, { source }),
    asides: (id: string) => call<{ asides: Aside[] }>('GET', `/api/sessions/${enc(id)}/asides`).then((r) => r.asides),
    taskMcp: (id: string, summary = false) => call<McpTaskStatus>('GET', `/api/sessions/${enc(id)}/mcp${summary ? '?summary=1' : ''}`),
    taskMcpAction: (id: string, name: string, action: 'enable' | 'disable' | 'restart') => call<McpTaskStatus>('POST', `/api/sessions/${enc(id)}/mcp/servers/${enc(name)}/${action}?summary=1`),
    reconnectTaskMcp: (id: string) => call<McpTaskStatus>('POST', `/api/sessions/${enc(id)}/mcp/reconnect?summary=1`),
    taskMcpTools: (id: string, name: string) => call<{ tools: McpTool[] }>('GET', `/api/sessions/${enc(id)}/mcp/servers/${enc(name)}/tools`),
    startMcpSignIn: (id: string, name: string, again: boolean) => call<McpSignIn>('POST', `/api/sessions/${enc(id)}/mcp/servers/${enc(name)}/sign-in`, { again }),
    finishMcpSignIn: (id: string, name: string, url: string) => call<void>('POST', `/api/sessions/${enc(id)}/mcp/servers/${enc(name)}/sign-in/finish`, { url }),
    routines: (projectId: string) => call<{ routines: Routine[] }>('GET', `/api/projects/${enc(projectId)}/routines`),
    /** Every Project's routines, oldest first. */
    allRoutines: () => call<{ routines: Routine[] }>('GET', '/api/routines'),
    createRoutine: (projectId: string, body: RoutineInput) => call<Routine>('POST', `/api/projects/${enc(projectId)}/routines`, body),
    updateRoutine: (id: string, body: Partial<RoutineInput>) => call<Routine>('PATCH', `/api/routines/${enc(id)}`, body),
    deleteRoutine: (id: string) => call<void>('DELETE', `/api/routines/${enc(id)}`),
    runRoutine: (id: string) => call<Routine>('POST', `/api/routines/${enc(id)}/run`),
  };
}
export type ApiClient = ReturnType<typeof createApiClient>;
export const api = createApiClient();
function homeTransport<T>(method: Method, path: string, body?: unknown): Promise<T> {
  if (path === '/api/auth') return api.auth() as Promise<T>;
  if (path === '/api/logout') return api.logout() as Promise<T>;
  if (method === 'POST' && path === '/api/login') return api.login((body as {token: string}).token) as Promise<T>;
  throw new Error('Unsupported home authentication request');
}

/** UUID v4; crypto.randomUUID needs a secure context, which a plain-HTTP tunnel host may not be. */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** This tab's name for its event streams, so what it reports showing (`api.viewing`) applies to them. */
export const PAGE_ID = newRequestId();

/** Display name of a Task: the user's name, else the provider title, else a placeholder. */
export function taskName(s: Pick<SessionSummary, 'name' | 'title'>): string {
  return s.name || s.title || '';
}

export function pendingCount(s: SessionSummary): number {
  if (typeof s.pending === 'number') return s.pending;
  return s.pending ? 1 : 0;
}

export function needsYou(s: SessionSummary): boolean {
  return ATTENTION.includes(s.state) || pendingCount(s) > 0 || (s.messages_held ?? 0) > 0;
}

export function provider(meta: Meta | null, name: string): ProviderInfo | undefined {
  return meta?.providers.find((p) => p.name === name);
}

/** Why a new Thread on `info` cannot start in Assisted; '' when it can. */
export function assistedUnavailable(info: ProviderInfo | undefined): string {
  if (info?.capabilities.assisted_unavailable) return info.capabilities.assisted_unavailable;
  return info?.capabilities.assisted_permissions ? '' : `${info?.display_name ?? 'This provider'} does not offer it`;
}

export function providerLabel(meta: Meta | null, name: string): string {
  return provider(meta, name)?.display_name ?? name;
}

export function modelCatalog(meta: Meta | null, providerName: string): Model[] {
  // `?? []` tolerates a server older than the catalog.
  return provider(meta, providerName)?.models ?? [];
}

/**
 * What a new Task starts with, from the Task defaults of Settings checked against the live catalog:
 * the default provider if listed and available, else the first available one; the default
 * model if offered and not hidden in Settings, keeping its effort and context size only
 * where still offered; a model no longer offered, or hidden, falls back to `auto` (else the
 * first visible model) with effort cleared and context size `default`. With the setting unset:
 * `auto`, no effort, `default`, safe. Null until the provider list has loaded.
 */
export function resolveTaskDefaults(meta: Meta | null, defaults?: TaskDefaults, hidden?: Settings['hidden_models']): TaskDefaults | null {
  const providers = meta?.providers ?? [];
  const chosen =
    (defaults && providers.find((p) => p.name === defaults.provider && p.available)) ?? providers.find((p) => p.available) ?? providers[0];
  if (!chosen) return null;
  const mode = defaults?.mode ?? 'safe';
  const offered = visibleModels(chosen.models, hidden?.[chosen.name]);
  const model = defaults && offered.find((m) => m.id === defaults.model);
  if (!defaults || !model) {
    const first = offered.some((m) => m.id === 'auto') ? 'auto' : (offered[0]?.id ?? '');
    return { provider: chosen.name, model: first, effort: '', context_size: 'default', mode };
  }
  const contextOffered = !!chosen.capabilities.context_size && !!model.context_sizes?.some((s) => s.id === defaults.context_size);
  return {
    provider: chosen.name,
    model: model.id,
    effort: model.efforts?.includes(defaults.effort) ? defaults.effort : '',
    context_size: contextOffered ? defaults.context_size : 'default',
    mode,
  };
}

export function modelName(meta: Meta | null, providerName: string, id: string): string {
  if (!id) return 'Default model';
  return modelCatalog(meta, providerName).find((m) => m.id === id)?.name ?? id;
}

/** A model as the picker names it, from any provider's catalog; an id no catalog lists stays raw. */
export function modelDisplayName(meta: Meta | null, id: string): string {
  return meta?.providers.flatMap((p) => p.models ?? []).find((m) => m.id === id)?.name ?? id;
}

/** The model that ran, as the picker names it; "Fusion → MAI-Code-1.1-Flash" when the chosen route (Fusion, Auto) picked it. */
export function ranModelName(meta: Meta | null, chosen: string | undefined, ran: string): string {
  const name = modelDisplayName(meta, ran);
  const route = chosen ? modelDisplayName(meta, chosen) : name;
  return route === name ? name : `${route} → ${name}`;
}

export const readOnly = (s: Pick<SessionSummary, 'stage'>): boolean => s.stage === 'settled' || s.stage === 'archived';
export const stageLabel = (s: SessionSummary): string => {
  if (s.stage === 'settled') return 'Settled';
  if (s.stage === 'archived') return 'Archived';
  return 'Active';
};
