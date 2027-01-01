import type { ChildThread, Interaction, QueuedPrompt, Submission, TurnPeer, TurnTiming } from './types-interactions.ts';
import type { AccountUsage, DiskLow, Settings } from './types-platform.ts';
import type {
  BackgroundTasks,
  Item,
  ItemKind,
  LoadedSkill,
  Doing,
  ModelCalls,
  OutlineItem,
  Representation,
  ScheduleSnapshot,
  SessionDetail,
  SessionSummary,
  Subagent,
  TurnActivity,
} from './types-session.ts';
import type { McpStatusSnapshot, NextRun, Project } from './types-workspace.ts';

export interface BodyReference {
  agentId: string;
  itemId: string;
  coveredSeq?: number;
}
export interface BodyData {
  seq: number;
  epoch: string;
  session_id: string;
  agent_id: string;
  item: Item;
}
export interface DetailSnapshot {
  seq: number;
  epoch: string;
  session_id: string;
  agent_id?: string;
  subagent?: Subagent;
  items?: Item[];
  before?: string;
  after?: string;
  range?: boolean;
  range_reset?: boolean;
  scope?: 'window';
}
export type DetailFrame =
  | ({ name: 'detail_snapshot' | 'detail_page' } & DetailSnapshot)
  | ({ name: 'body' } & BodyData)
  | { name: 'body_current'; seq: number; epoch: string; session_id: string; agent_id: string; item_id: string }
  | { name: 'body_unavailable'; seq: number; epoch: string; session_id: string; agent_id: string; item_id: string }
  | { name: 'detail_ready'; seq: number; epoch: string; session_id: string }
  | { name: 'detail_reset'; seq: number; epoch: string; session_id: string }
  | {
      name: 'body_delta' | 'body_output';
      seq: number;
      epoch: string;
      session_id: string;
      agent_id: string;
      item_id: string;
      kind: ItemKind;
      text: string;
    }
  | Extract<UpdateData, { name: 'item' | 'delta' | 'items_trimmed' }>;

export interface SnapshotData extends Representation {
  seq: number;
  projects: Project[];
  settings: Settings;
  usage: AccountUsage;
  model_calls: ModelCalls;
  /** What each Thread at work does now, by its ID; absent from an older service. */
  doing?: Record<string, Doing>;
  /** Why saving the Threads failed, until a save succeeds; absent while saves succeed. */
  save_error?: string;
  /** Saved entries this version keeps but cannot use, such as "1 routine and 2 custom models"; absent for none. */
  unreadable?: string;
  /** The disk that is nearly full; absent while there is space. */
  disk_low?: DiskLow;
  /** The routines' coming runs; absent for none and from a service older than them. */
  next_runs?: NextRun[];
  sessions: SessionSummary[];
  session: SessionDetail | null;
  /** Names the stream for watchEvents; absent from a service older than it, which reopens the stream on a Thread switch. */
  stream?: string;
}

/** The Thread an event stream follows after watchEvents: a snapshot's session part, without the workspace the stream already carried. */
export interface ThreadData extends Representation {
  seq: number;
  session: SessionDetail | null;
}

export type UpdateData =
  | {
      name: 'history';
      seq: number;
      epoch?: string;
      representation?: 'compact-v1';
      session_id: string;
      history: 'loaded' | 'loading' | 'unavailable';
      history_reason?: string;
      history_before?: string;
      history_truncated: boolean;
      items: Item[];
      subagents: Subagent[];
      subagents_before?: string;
      /** As in the detail; absent from older services. */
      outline?: OutlineItem[];
      /** All that the thread has now; absent from older services. */
      interactions?: Interaction[];
    }
  | { name: 'queue'; seq: number; session_id: string; queue: QueuedPrompt[]; paused: boolean }
  | { name: 'session'; seq: number; session: SessionSummary }
  | { name: 'session_removed'; seq: number; session_id: string }
  | { name: 'project'; seq: number; project: Project }
  | { name: 'project_removed'; seq: number; project_id: string }
  | { name: 'settings'; seq: number; settings: Settings }
  | { name: 'usage'; seq: number; usage: AccountUsage }
  | { name: 'model_calls'; seq: number; model_calls: ModelCalls }
  /** Every Thread at work, at most one frame in 2 seconds for all of them. */
  | { name: 'doing'; seq: number; doing: Record<string, Doing> }
  | { name: 'save_status'; seq: number; save_error?: string }
  | { name: 'disk_status'; seq: number; disk_low?: DiskLow }
  | { name: 'next_runs'; seq: number; next_runs: NextRun[] }
  | { name: 'item'; seq: number; epoch?: string; session_id: string; item: Item; agent_id?: string; append?: boolean }
  | { name: 'tool_output'; seq: number; session_id: string; item_id: string; text: string; agent_id?: string }
  | {
      name: 'items_trimmed';
      seq: number;
      session_id: string;
      items: { id: string; agent_id?: string }[];
      /** The items are text a retry streams again, not old history the service let go. */
      replaced?: boolean;
    }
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
  | { name: 'subagent'; seq: number; epoch?: string; session_id: string; subagent: Subagent }
  | { name: 'steered_peer'; seq: number; session_id: string; peer: { id: string; peer: TurnPeer }; evicted?: string }
  | { name: 'child_thread'; seq: number; session_id: string; thread: ChildThread; evicted?: string }
  | { name: 'turn_timing'; seq: number; session_id: string; turn_timing: TurnTiming }
  | { name: 'background_tasks'; seq: number; session_id: string; background_tasks: BackgroundTasks }
  | { name: 'turn_activity'; seq: number; session_id: string; turn_activity: TurnActivity }
  | { name: 'plan_version'; seq: number; session_id: string; plan_version: number; plan_path?: string }
  | { name: 'schedules'; seq: number; session_id: string; schedules: ScheduleSnapshot | null }
  | { name: 'mcp_status'; seq: number; session_id: string; mcp_status: McpStatusSnapshot }
  | { name: 'skills_loaded'; seq: number; session_id: string; skills_loaded: LoadedSkill[] }
  /**
   * The files of the Thread changed: a page that shows them reads its list of changes again. One frame for a burst of
   * tools, at most two in a second, and none for a command that changed nothing. `files_at` is the detail's too.
   */
  | { name: 'files'; seq: number; session_id: string; files_at: string }
  /** The service read another commit, pipeline or pipeline status for the Thread: its page reads the pipeline again. */
  | { name: 'gitlab'; seq: number; session_id: string };

export const UPDATE_EVENTS = [
  'session',
  'history',
  'session_removed',
  'project',
  'project_removed',
  'settings',
  'usage',
  'model_calls',
  'doing',
  'save_status',
  'disk_status',
  'next_runs',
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
  'gitlab',
  'files',
] as const;
