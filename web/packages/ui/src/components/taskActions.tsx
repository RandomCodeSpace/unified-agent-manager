import {
  Archive,
  ArchiveRestore,
  CheckCheck,
  CircleStop,
  Cpu,
  Download,
  EyeOff,
  Pencil,
  Pin,
  PinOff,
  PowerOff,
  RotateCw,
  Settings,
  Ship as ShipIcon,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { createContext, useContext } from 'react';
import { ATTENTION, LIVE, needsYou, readOnly, type Project, type SessionSummary } from '../api';
import { shipping } from '../lib/ship';
import { putAwayWork } from '../lib/tasks';
import type { ActionItem } from './ui/menu';
import { relTime } from './common/primitives';

/** Where an in-place rename is happening: the sidebar row or the Task header. */
export interface Renaming {
  id: string;
  place: 'row' | 'header';
}

/**
 * Task lifecycle shared by the sidebar rows, their context menus and the open Task's
 * header menu, so every entry point runs the same rules and the same confirmations.
 * The dialogs live in App; these are the verbs.
 */
export interface TaskActions {
  select: (id: string) => void;
  /** Start an in-place rename; the matching row or header swaps its title for an input. */
  startRename: (id: string, place: Renaming['place']) => void;
  renaming: Renaming | null;
  cancelRename: () => void;
  /** Saves the name (empty clears it so the provider's title shows again). */
  rename: (id: string, name: string) => Promise<void>;
  /** Asks the Utility model for a new title, replacing the name; absent where the instance cannot. */
  regenerateTitle?: (id: string) => void;
  /** Threads whose Regenerate title is still being made, by id: their Regenerate title waits. */
  titling?: Readonly<Record<string, unknown>>;
  settle: (id: string) => void;
  /** Judges now whether a finished Thread can settle, also after a check (one decision call); absent where the instance cannot. */
  checkSettle?: (id: string) => void;
  /** Turns the settle suggestion on or off for one Thread; absent where the instance cannot. */
  settleSuggestions?: (id: string, on: boolean) => void;
  /** Opens the settings of the Thread's Project (Edit project); absent where the instance cannot. */
  editProject?: (projectId: string) => void;
  reopen: (id: string) => void;
  /** Asks to ship a Thread (ShipDialog), and ends a Ship; absent where the instance cannot. */
  ship?: (id: string) => void;
  stopShip?: (id: string) => void;
  /** Pins or unpins an active Thread (the sidebar's Pinned section); absent where the instance cannot. */
  pin?: (id: string, pinned: boolean) => void;
  /** Restores an archived Task as Finished; absent on older instances. */
  unarchive?: (id: string) => void;
  /** Archives at once, with a line to undo it, as Settle does; with unsaved work or a Ship its confirmation opens first. */
  archive: (id: string) => void;
  /** Opens the delete confirmation; only an archived Task can be deleted. */
  remove: (id: string) => void;
  /** Opens the close-conversation confirmation (active, open Tasks). */
  close: (id: string) => void;
  /** Tasks with a lifecycle request in flight, by id; several may run at once. */
  busy: Readonly<Record<string, boolean>>;
  /** Starts a new Task with this one's last message and settings, linked back to it (`rerun_of`). */
  runAgain?: (id: string) => void;
  /** The same, on a model the owner picks in a dialog. */
  tryModel?: (id: string) => void;
  /** Downloads the whole conversation as a Markdown file. */
  exportMarkdown?: (id: string) => void;
  /**
   * Opens a new Thread draft in the Project with `text` as its message (a handoff), after any text the draft holds, or
   * before it with `first` (a command); nothing is sent.
   */
  continueFrom?: (projectId: string, text: string, first?: boolean) => void;
}

export const TaskActionsContext = createContext<TaskActions>({
  select: () => {},
  startRename: () => {},
  renaming: null,
  cancelRename: () => {},
  rename: async () => {},
  settle: () => {},
  reopen: () => {},
  archive: () => {},
  remove: () => {},
  close: () => {},
  busy: {},
});

export const useTaskActions = () => useContext(TaskActionsContext);

/**
 * The Tasks and Projects for Settings: Background AI's rows name them, and the configuration
 * sections offer the Projects. Apart from the app's context, so a Task update re-renders only their readers.
 */
export interface TaskListValue {
  sessions: SessionSummary[];
  projects: Project[];
  /** The Project chosen in the sidebar. */
  filter?: string | null;
  openTask: (id: string) => void;
}

export const TaskList = createContext<TaskListValue>({ sessions: [], projects: [], openTask: () => {} });

/** "the subagent", "the 3 subagents". */
const the = (n: number, noun: string) => (n === 1 ? `the ${noun}` : `the ${n} ${noun}s`);

/**
 * What the owner has to do before the lifecycle rules let a Thread settle or be archived (a busy or compacting one, or
 * work that outlived its turn), in one sentence with only what is true now; '' when nothing stops it.
 */
export function stageReason(s: SessionSummary): string {
  const queued = s.queued ?? 0;
  const commands = s.background_tasks_running ?? 0;
  const first = [
    needsYou(s) && 'answer what waits for you',
    LIVE.includes(s.state) && !ATTENTION.includes(s.state) && 'stop the turn or let it end',
    queued > 0 && `send or clear ${the(queued, 'waiting message')}`,
    s.subagents_running > 0 &&
      `let ${the(s.subagents_running, 'subagent')} finish or stop ${s.subagents_running === 1 ? 'it' : 'them'}`,
    commands > 0 && `let ${the(commands, 'background command')} finish or stop ${commands === 1 ? 'it' : 'them'}`,
    s.compacting && 'wait until the compaction ends',
  ].filter(Boolean);
  return first.length ? `To settle or archive this thread, ${first.join(', and ')}.` : '';
}

/**
 * Ship, and Stop shipping while one runs, for the header's menu and Changes; none for a Thread that cannot ship. A stuck
 * Ship offers both: a new click starts it again.
 */
export function shipActions(s: SessionSummary, a: TaskActions): ActionItem[] {
  const { ship, stopShip } = a;
  const disabled = !!a.busy[s.id];
  const items: ActionItem[] = [];
  if (ship && s.ship_base && !readOnly(s) && (!shipping(s) || s.ship?.state === 'needs_you'))
    items.push({ key: 'ship', label: 'Ship…', icon: <ShipIcon />, disabled, onSelect: () => ship(s.id) });
  if (stopShip && shipping(s))
    items.push({
      key: 'stop-ship',
      label: 'Stop shipping',
      icon: <CircleStop />,
      disabled,
      onSelect: () => stopShip(s.id),
    });
  return items;
}

/** True when a rename may start: not archived and no lifecycle request in flight. Every entry point (menu, double-click, F2, the header pencil) asks this. */
export function canRename(s: SessionSummary, a: TaskActions): boolean {
  return s.stage !== 'archived' && !a.busy[s.id];
}

/** The decision model's picks, as the last settle check's result. */
const SETTLE_CHECK: Record<string, string> = {
  done: 'looks finished',
  asks: 'asks you something',
  unfinished: 'work left to do',
  failed: 'failed or blocked',
};

/** "Last: asks you something · 2h ago" for a checked turn; none before its first check. */
function settleCheckDetail(check: SessionSummary['settle_check']): string | undefined {
  if (!check) return undefined;
  const ago = check.at ? relTime(check.at) : '';
  const when = ago && ` · ${ago === 'now' ? 'just now' : `${ago} ago`}`;
  return `Last: ${SETTLE_CHECK[check.choice ?? ''] ?? 'no clear answer'}${when}`;
}

/**
 * The same items everywhere (T3 Code): Pin or Unpin for an active Task when App provides it, Rename, Regenerate title when App provides it, Project settings, Settle or Reopen,
 * Archive, then Check if it can settle and Never suggest settling (or Suggest settling) for an active Task, Delete; Close
 * for an open conversation; Run again, Try with another model and Export as Markdown when
 * App provides them. Unarchive and Delete appear only for archived Tasks.
 */
export function taskMenuItems(s: SessionSummary, a: TaskActions, place: Renaming['place']): ActionItem[] {
  const stage = s.stage ?? 'active';
  const blocked = stageReason(s);
  const busy = !!a.busy[s.id];
  const items: ActionItem[] = [];
  const { pin } = a;
  if (pin && stage === 'active')
    items.push({
      key: 'pin',
      label: s.pinned ? 'Unpin' : 'Pin',
      icon: s.pinned ? <PinOff /> : <Pin />,
      disabled: busy,
      onSelect: () => pin(s.id, !s.pinned),
    });
  items.push({
    key: 'rename',
    label: 'Rename',
    icon: <Pencil />,
    disabled: !canRename(s, a),
    takesFocus: true,
    onSelect: () => a.startRename(s.id, place),
    separator: items.length > 0,
  });
  const { regenerateTitle } = a;
  if (regenerateTitle)
    items.push({
      key: 'regenerate-title',
      label: 'Regenerate title',
      icon: <Sparkles />,
      disabled: !canRename(s, a) || !!s.title_pending || !!a.titling?.[s.id],
      onSelect: () => regenerateTitle(s.id),
    });
  if (stage === 'active' && s.open)
    items.push({
      key: 'close',
      label: 'Close conversation',
      icon: <PowerOff />,
      detail: 'Disconnects Copilot and keeps everything. Your next message opens it again.',
      disabled: busy,
      onSelect: () => a.close(s.id),
    });
  const { runAgain, tryModel, exportMarkdown, unarchive } = a;
  if (runAgain)
    items.push({
      key: 'run-again',
      label: 'Run again',
      icon: <RotateCw />,
      disabled: busy,
      onSelect: () => runAgain(s.id),
      separator: true,
    });
  if (tryModel)
    items.push({
      key: 'try-model',
      label: 'Try with another model…',
      icon: <Cpu />,
      disabled: busy,
      onSelect: () => tryModel(s.id),
    });
  if (exportMarkdown)
    items.push({
      key: 'export',
      label: 'Export as Markdown',
      icon: <Download />,
      detail: 'The whole conversation, with the commands and their output.',
      disabled: busy,
      onSelect: () => exportMarkdown(s.id),
      separator: !runAgain,
    });
  const { editProject } = a;
  if (editProject)
    items.push({
      key: 'project-settings',
      label: 'Project settings…',
      icon: <Settings />,
      onSelect: () => editProject(s.project_id),
      separator: true,
    });
  if (stage === 'active')
    items.push({
      key: 'settle',
      label: putAwayWork(s) || shipping(s) ? 'Settle…' : 'Settle',
      icon: <CheckCheck />,
      detail: blocked ? undefined : 'Moves it under Settled in the sidebar. Write to it to open it again.',
      disabled: busy || !!blocked,
      reason: blocked || undefined,
      onSelect: () => a.settle(s.id),
      separator: true,
    });
  if (stage === 'settled')
    items.push({
      key: 'reopen',
      label: 'Reopen',
      icon: <ArchiveRestore />,
      disabled: busy,
      onSelect: () => a.reopen(s.id),
      separator: true,
    });
  if (stage === 'archived' && unarchive)
    items.push({
      key: 'unarchive',
      label: 'Unarchive',
      icon: <ArchiveRestore />,
      disabled: busy,
      onSelect: () => unarchive(s.id),
      separator: true,
    });
  if (stage !== 'archived')
    items.push({
      key: 'archive',
      label: 'Archive',
      detail:
        stage === 'active' && blocked ? undefined : 'Takes it out of the sidebar. Find it in Settings → Archived.',
      icon: <Archive />,
      disabled: busy || (stage === 'active' && !!blocked),
      reason: (stage === 'active' && blocked) || undefined,
      onSelect: () => a.archive(s.id),
    });
  // After Archive, so Settle and Archive stay side by side and share a disabled reason.
  const { checkSettle, settleSuggestions } = a;
  if (checkSettle && stage === 'active' && s.state === 'completed' && !s.no_settle_suggestion)
    items.push({
      key: 'check-settle',
      label: 'Check if it can settle',
      icon: <CheckCheck />,
      detail: settleCheckDetail(s.settle_check),
      disabled: busy,
      onSelect: () => checkSettle(s.id),
      separator: true,
    });
  if (settleSuggestions && stage === 'active')
    items.push({
      key: 'suggest-settle',
      label: s.no_settle_suggestion ? 'Suggest settling' : 'Never suggest settling',
      icon: s.no_settle_suggestion ? <CheckCheck /> : <EyeOff />,
      detail: s.no_settle_suggestion
        ? 'UAM checks again if this thread is finished.'
        : 'UAM no longer checks if this thread is finished.',
      disabled: busy,
      onSelect: () => settleSuggestions(s.id, !!s.no_settle_suggestion),
      separator: !(checkSettle && s.state === 'completed' && !s.no_settle_suggestion),
    });
  if (stage === 'archived')
    items.push({
      key: 'delete',
      label: 'Delete',
      icon: <Trash2 />,
      disabled: busy,
      onSelect: () => a.remove(s.id),
      separator: true,
    });
  return items;
}
