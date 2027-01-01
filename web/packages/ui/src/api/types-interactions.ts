import type { Attachment, CommandResult, TaskDefaults } from './types-platform.ts';
import type { SpecKitChoice } from './types-workspace.ts';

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

export interface PlanDraft {
  exists: boolean;
  content?: string;
  truncated?: boolean;
}

export interface Option {
  id: string;
  label: string;
  reject?: boolean;
  /** This option approves only the current request and can be approved automatically. */
  allow_once?: boolean;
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

/** A command that waits for a password or a token from the owner. The answer goes to the command, never to the agent, and the service keeps no copy. */
export interface SecretRequest {
  /** The program that asked (`git`, `ssh`, `sudo`); absent when UAM runs `command` itself. */
  program?: string;
  /** The environment variable UAM gives `command` the value in. */
  name?: string;
  /** Which credential it is (`npm @acme`): one variable can take several. */
  credential?: string;
  command: string;
  cwd?: string;
  /** `command` or `cwd` is not the exact text, so it cannot run later without a question. */
  inexact?: boolean;
  /** The agent says that the saved value is not the right one. */
  another?: boolean;
  /** UAM remembers a value for it, which the browser never gets. `used_at`: this command last got it then. */
  saved?: { id: string; until: string; used_at?: string };
  /** `secret` is masked, `text` is visible (a user name), `confirm` is a yes or no whose answer is `yes`. */
  input: 'secret' | 'text' | 'confirm';
}

/** A password or a token that UAM remembers, as Settings list it. */
export interface RememberedSecret {
  id: string;
  name: string;
  project_id: string;
  until: string;
  /** Until then a command runs with it without a question. */
  quiet_until?: string;
}

export interface Interaction {
  id: string;
  kind: InteractionKind;
  title: string;
  detail?: string;
  path_access?: 'read' | 'write' | 'shell';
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
  /** Set by the service: why it leaves this pending request, which the review approved, with the owner. */
  hold?: string;
  elicitation?: Elicitation;
  /** Set on a question whose one answer is for a command (`secret-input-v1`). Never keep or show the answer. */
  secret?: SecretRequest;
  /** When the request stopped waiting, set by the service: with `time`, how long it waited. */
  decided_at?: string;
}

/**
 * A summary's `ask`: the request that waits first (`pending` counts all), with what answers it from a list (lib/ask.ts):
 * a permission's title, or the first line of a question's first prompt. The Task's detail holds the request whole.
 */
export interface Ask {
  /** For `api.respond`; absent from an older service, whose requests are answered in the Thread. */
  id?: string;
  kind: InteractionKind;
  title: string;
  /** A permission's command, path or URL (its first paragraph); absent when it has none. */
  detail?: string;
  /** Why the agent asks its question. */
  reason?: string;
  /** These texts are not all that the request says: it must be read in the Thread before it is allowed. */
  cut?: boolean;
  /** Copilot itself warns about the command. */
  warned?: boolean;
  /** The request is to run outside the sandbox. */
  unsandboxed?: boolean;
  /** A permission's decisions, as in the Task's detail. */
  options?: Option[];
  /** The choices of the one question asked, each whole, as an answer gives it. */
  choices?: string[];
  /** How many choices after those are left out. */
  more_choices?: number;
  /** More than one choice may be picked. */
  multiple?: boolean;
  /** An answer in own words is taken. */
  custom?: boolean;
  /** How many fields a form has, which is answered in the Thread. */
  fields?: number;
}

export interface Answer {
  decision?: string;
  answers?: string[][];
  reject?: boolean;
  plan?: { action?: PlanAction; feedback?: string };
  /** Dismisses an elicitation without declining it. */
  cancel?: boolean;
  /** Answers a secret request with the value that UAM remembers. */
  saved?: boolean;
  /** UAM remembers the value for 24 hours; the same command gets it without a question for `quiet_minutes`. */
  keep?: { quiet_minutes?: number };
  /** Upload IDs of images that go with a question's answer, when the question takes images. */
  attachments?: string[];
}

export type PromptMode = 'send' | 'steer' | 'queue';
export type PromptSettings = Pick<TaskDefaults, 'model' | 'effort' | 'context_size'>;
export type SubmissionStatus = 'accepted' | 'rejected' | 'uncertain' | 'queued' | 'cancelled';

/** The Thread whose message, or reply, a prompt carries: its name and Project as they were when sent. */
export interface TurnPeer {
  message: string;
  from: string;
  from_name?: string;
  from_project?: string;
  reply?: boolean;
}

export interface QueuedPrompt {
  request_id: string;
  text: string;
  queued_at: string;
  files?: string[];
  attachments?: Attachment[];
  settings?: PromptSettings;
  /** Set for another Thread's message, or the reply to this Thread's. */
  from?: TurnPeer;
  /** Set while the message waits for Spec Kit in the Thread's folder. */
  spec_kit?: SpecKitChoice;
  /** Set while the message waits for the compaction its owner asked for (Compact first). */
  compact_first?: boolean;
  /** Set when UAM stopped while it sent the message and could not check if it arrived: the owner sends or removes it. */
  unchecked?: boolean;
  /** Set when a stopped or failed turn gave the message back unused. */
  returned?: boolean;
  /** Set while the message is in the line of turns that wait to start (`SessionSummary.waiting`); a paused queue does not hold it. */
  waits?: boolean;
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
  error: string;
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

/** A Thread a wake turn delivered the end note of: `thread` is "" for a note an older uam wrote, for a Thread that was not created, and for a subagent that did not answer. */
export interface TurnWoke {
  thread: string;
  name?: string;
  end: 'finished' | 'settled' | 'archived' | 'not created' | 'no answer';
  /** Why a message to the Thread got no answer. */
  why?: string;
}
/** The failed pipeline a uam turn sent back to its Thread (store.TurnCI): `pipeline` is the host's number ("#4182"); `round` of `of` counts the rounds since the owner's last message. A review round has `ref` (the pull or merge request, "pull request #12") and `comments`, the review comments it sent, instead. A Ship's round has `ref`, the rounds and `why`, what keeps the request from merging ("conflicts with main"). */
export interface TurnCI {
  pipeline?: string;
  url?: string;
  branch: string;
  jobs?: string[];
  round?: number;
  of?: number;
  ref?: string;
  comments?: number;
  why?: string;
}
/** A wake turn a branch inherited from its source: the branch has its prompt and no timing of it (store.ForkWake). */
export interface ForkWake {
  user_item_id: string;
  started_at: string;
  woke: TurnWoke[];
}

/** One event of a Thread this one started (store.WebChildEvent). */
export interface ChildEvent {
  at: string;
  kind: 'started' | 'ask' | 'end' | 'message' | 'report';
  ix?: string;
  ask?: string;
  answer?: string;
  /** An ask that ended unanswered: nobody waits on it. */
  expired?: boolean;
  /** completed | failed | cancelled | interrupted | owner | settled | archived */
  end?: string;
  files?: number;
  /** report: what uam checked of the Thread's work after its end (store.WebHandoffReport). */
  report?: HandoffReport;
}

/** A started Thread's hand-off report: failed and unverified checks only (never passes), commits ahead of its creator's branch, a read-only merge check. */
export interface HandoffReport {
  failed?: number;
  unverified?: number;
  /** Failed first, at most a few. */
  checks?: { command: string; failed?: boolean; detail?: string }[];
  /** Commits `branch` is ahead of `base`, when known. */
  ahead?: number;
  branch?: string;
  base?: string;
  /** Absent when the Thread has no branch of its own to merge. */
  merge?: 'clean' | 'merged' | 'conflicts' | 'unavailable';
  conflicts?: string[];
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

export type TodoStatus = 'pending' | 'in_progress' | 'done' | 'blocked';

/** One row of the agents' todo list: `note` is its description (why a blocked row is blocked, what any other row is about); `agent_id` is the subagent that first wrote it, when uam could tell; `changed_at` is when its status last changed, as far as uam saw; `depends_on` the ids of the rows it waits on; `reopened` how many times uam saw it leave done; `created_at` when the agent added it, when the provider says. */
export interface Todo {
  id: string;
  title: string;
  status: TodoStatus;
  note?: string;
  agent_id?: string;
  changed_at?: string;
  depends_on?: string[];
  reopened?: number;
  created_at?: string;
}

/** Rows by status over the whole list: `open` is `in_progress` plus `pending`, and counts kept before uam split those two carry `open` alone. */
export interface TodoCounts {
  done?: number;
  total?: number;
  blocked?: number;
  in_progress?: number;
  pending?: number;
  open?: number;
  omitted?: number;
}

export interface TurnTiming {
  id: string;
  /** Set when uam started the turn to deliver the end notes of Threads this one started with wake. */
  woke?: TurnWoke[];
  /** Set when uam started the turn to send a failed pipeline back. */
  ci?: TurnCI;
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
  /** The share of the Thread's budget used, in percent, when uam told the agent in this turn to wrap up; absent when it did not. */
  budget_wrap_at?: number;
  /** uam sent the turn's prompt on its own: after a restart (`resume_*`) or at the budget (`wrap`). It is uam's caption, not the owner's message. */
  uam_prompt?: 'resume_answer' | 'resume_permission' | 'resume' | 'wrap' | 'ship' | 'constitution';
}
