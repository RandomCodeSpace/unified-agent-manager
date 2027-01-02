import {
  Archive,
  ArchiveRestore,
  CheckCheck,
  Cpu,
  Download,
  Globe,
  Group,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCw,
  Trash2,
  Ungroup,
} from 'lucide-react';
import { createContext, useContext } from 'react';
import { ATTENTION, LIVE, needsYou, readOnly, type Project, type SessionSummary } from '../api';
import { shipping } from '../lib/ship';
import { putAwayWork } from '../lib/tasks';
import type { ActionItem } from './ui/actions';

/** Where an in-place rename is happening: the sidebar row or the Task header. */
export interface Renaming {
  id: string;
  place: 'row' | 'header';
}

/**
 * Task lifecycle shared by the sidebar rows, their context menus and the open Task's
 * header menu, so every entry point runs the same rules and the same confirmations.
 * The dialogs live in app/ThreadDialogs.tsx; these are the verbs.
 */
export interface TaskActions {
  select: (id: string) => void;
  /** Opens a Thread at its Changes. */
  openChanges?: (id: string) => void;
  /** Start an in-place rename; the matching row or header swaps its title for an input. */
  startRename: (id: string, place: Renaming['place']) => void;
  renaming: Renaming | null;
  cancelRename: () => void;
  /** Saves the name (empty clears it so the provider's title shows again). */
  rename: (id: string, name: string) => Promise<void>;
  /** Opens the window of a group, or of a new one that starts with the Thread `add`. */
  editGroup?: (group: { id?: string; add?: string }) => void;
  /** Puts a Thread into a group, or takes it out of the one that it is in. */
  moveToGroup?: (id: string, group: string | null) => void;
  /** Takes all Threads out of a group. */
  dropGroup?: (group: string) => void;
  /** The groups of the list as they are now. */
  groups?: () => readonly { id: string; name: string }[];
  /** Asks the Utility model for a new title, replacing the name; absent where the instance cannot. */
  regenerateTitle?: (id: string) => void;
  /** Threads whose Regenerate title is still being made, by id: their Regenerate title waits. */
  titling?: Readonly<Record<string, unknown>>;
  settle: (id: string) => void;
  /** Judges now whether a finished Thread can settle, also after a check (one decision call); absent where the instance cannot. */
  checkSettle?: (id: string) => void;
  /** Turns the settle suggestion on or off for one Thread; absent where the instance cannot. */
  settleSuggestions?: (id: string, on: boolean) => void;
  /** Opens Home with only the Threads of a Project. */
  showProject?: (projectId: string) => void;
  /** Opens the settings of the Thread's Project (Edit project); absent where the instance cannot. */
  /** `opener` gets the focus back, when the pressed row of a menu is gone by then. */
  editProject?: (projectId: string, opener?: Element | null) => void;
  reopen: (id: string) => void;
  /** Asks to ship a Thread (ShipDialog), and ends a Ship; absent where the instance cannot. */
  ship?: (id: string) => void;
  /** Ships a Thread, without a question. It fails when nothing started. */
  shipNow?: (id: string, merge: boolean, accept?: string) => Promise<void>;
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
   * Opens a new Thread draft in the Project with `text` as its message (a handoff); nothing is sent.
   */
  continueFrom?: (projectId: string, text: string) => void;
  /** Opens the draft of a new Thread that was left, by its place (lib/drafts.ts). */
  openDraft?: (place: string) => void;
  /** Takes such a draft away, with Undo in its row. */
  discardDraft?: (place: string) => void;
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
function stageReason(s: SessionSummary): string {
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

/** Nothing stops a Thread from being settled. */
export const mayPutAway = (s: SessionSummary) => (s.stage ?? 'active') === 'active' && !stageReason(s);

/** True when a rename may start: not archived and no lifecycle request in flight. Every entry point (menu, double-click, F2, the header pencil) asks this. */
export function canRename(s: SessionSummary, a: TaskActions): boolean {
  return s.stage !== 'archived' && !a.busy[s.id];
}

/** What the menu shows of `stageReason` at the end of a disabled Settle: what comes first, in two or three words. */
function stageHint(s: SessionSummary): string | undefined {
  if (needsYou(s)) return 'answer first';
  if (LIVE.includes(s.state)) return 'when it is done';
  if (s.queued) return 'messages wait';
  if (s.subagents_running > 0) return 'subagents work';
  if (s.background_tasks_running) return 'a command runs';
  return s.compacting ? 'after compaction' : undefined;
}

/** The group of a Thread: the window that edits it, the other groups, a new one, and the way out. */
function groupItems(s: SessionSummary, a: TaskActions): ActionItem[] {
  const { editGroup, moveToGroup, groups } = a;
  if (!editGroup || !moveToGroup || readOnly(s)) return [];
  const own = s.thread_group?.id;
  const items: ActionItem[] = [];
  if (own)
    items.push(
      { key: 'edit-group', label: 'Edit group…', icon: <Pencil />, onSelect: () => editGroup({ id: own }) },
      { key: 'leave-group', label: 'Remove from group', icon: <Ungroup />, onSelect: () => moveToGroup(s.id, null) },
    );
  const others = (groups?.() ?? []).filter((group) => group.id !== own);
  others.forEach(({ id, name }, at) =>
    items.push({
      key: `group:${id}`,
      label: `Move to ${name}`,
      separator: at === 0 && !!own,
      onSelect: () => moveToGroup(s.id, id),
    }),
  );
  items.push({
    key: 'new-group',
    label: 'New group…',
    alone: 'Put in a new group…',
    icon: <Plus />,
    separator: items.length > 0,
    onSelect: () => editGroup({ add: s.id }),
  });
  return items;
}

/** What only an open thread's header knows, for its place in the thread's menu. */
export interface OpenThreadItems {
  /** Its work: Changes, Ship, and what nothing else on the screen opens. */
  work: ActionItem[];
  /** Its pages on the web: the branch, the merge request, the issue, the project. */
  web: ActionItem[];
  /** What has no button: the project settings, and more on a phone. */
  more: ActionItem[];
  /** Whether it can settle, and whether UAM looks (task/settleItems.tsx). */
  settle?: ActionItem[];
}

const NOTHING: OpenThreadItems = { work: [], web: [], more: [] };

/**
 * The thread's menu, in the header and on its rows: Pin and Rename; its work, a second run, the web and the export; then
 * Settle and Archive, or what brings it back. The order is the same in every state, so a hand finds a row without
 * reading; what cannot be done now is dimmed or left out, never moved. What a thread is asked seldom has its place
 * elsewhere: a new title in the name's field (InlineName), MCP
 * servers and Close conversation on the page Agent and MCP servers.
 */
export function taskMenuItems(
  s: SessionSummary,
  a: TaskActions,
  place: Renaming['place'],
  open: OpenThreadItems = NOTHING,
): ActionItem[] {
  const stage = s.stage ?? 'active';
  const blocked = stage === 'active' ? stageReason(s) || undefined : undefined;
  const disabled = !!a.busy[s.id];
  const { pin, runAgain, tryModel, exportMarkdown, unarchive } = a;
  const name: ActionItem[] = [];
  if (pin && stage === 'active')
    name.push({
      key: 'pin',
      label: s.pinned ? 'Unpin' : 'Pin',
      icon: s.pinned ? <PinOff /> : <Pin />,
      disabled,
      onSelect: () => pin(s.id, !s.pinned),
    });
  name.push({
    key: 'rename',
    label: 'Rename',
    icon: <Pencil />,
    disabled: !canRename(s, a),
    takesFocus: true,
    onSelect: () => a.startRename(s.id, place),
  });
  const inGroup = groupItems(s, a);
  if (inGroup.length) name.push({ key: 'group', label: 'Group', icon: <Group />, items: inGroup });

  const again: ActionItem[] = [];
  if (runAgain)
    again.push({
      key: 'run-again',
      label: 'With the same model',
      alone: 'Run again',
      icon: <RotateCw />,
      disabled,
      onSelect: () => runAgain(s.id),
    });
  if (tryModel)
    again.push({
      key: 'try-model',
      label: 'With another model…',
      alone: 'Run again with another model…',
      icon: <Cpu />,
      disabled,
      onSelect: () => tryModel(s.id),
    });
  const work: ActionItem[] = [
    ...open.work,
    { key: 'again', label: 'Run again', icon: <RotateCw />, items: again },
    { key: 'web', label: 'Open on the web', icon: <Globe />, items: open.web },
  ];
  if (exportMarkdown)
    work.push({
      key: 'export',
      label: 'Export as Markdown',
      icon: <Download />,
      disabled,
      onSelect: () => exportMarkdown(s.id),
    });
  work.push(...open.more);

  const end: ActionItem[] = [];
  if (stage === 'active')
    end.push({
      key: 'settle',
      label: putAwayWork(s) || shipping(s) ? 'Settle…' : 'Settle',
      icon: <CheckCheck />,
      disabled: disabled || !!blocked,
      title: blocked,
      hint: stageHint(s),
      onSelect: () => a.settle(s.id),
    });
  end.push(...(open.settle ?? []));
  if (stage === 'settled')
    end.push({ key: 'reopen', label: 'Reopen', icon: <ArchiveRestore />, disabled, onSelect: () => a.reopen(s.id) });
  if (stage === 'archived' && unarchive)
    end.push({
      key: 'unarchive',
      label: 'Unarchive',
      icon: <ArchiveRestore />,
      disabled,
      onSelect: () => unarchive(s.id),
    });
  const danger: ActionItem[] = [];
  if (stage === 'archived')
    danger.push({
      key: 'delete',
      label: 'Delete',
      icon: <Trash2 />,
      danger: true,
      disabled,
      onSelect: () => a.remove(s.id),
    });
  else
    end.push({
      key: 'archive',
      label: 'Archive',
      icon: <Archive />,
      disabled: disabled || !!blocked,
      title: blocked,
      onSelect: () => a.archive(s.id),
    });
  return [name, work, end, danger]
    .filter((group) => group.length > 0)
    .flatMap((group, at) => group.map((item, i) => ({ ...item, separator: at > 0 && i === 0 })));
}
