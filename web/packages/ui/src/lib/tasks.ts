import type {
  CustomModel,
  GitPending,
  Item,
  Project,
  SessionDetail,
  SessionState,
  SessionSummary,
  WaitingToStart,
} from '../api';
import { failureCause } from './failure.ts';
import { stripInlineMarkdown } from './words.ts';
import { SHIP_STUCK, shipStuck } from './ship.ts';
import { stopWords } from './stop.ts';

const readOnly = (s: SessionSummary): boolean => s.stage === 'settled' || s.stage === 'archived';

/** What a Task shows for its state: `retrying` is a failed turn that UAM tries again by itself, so nothing is lost yet. */
export type ShownState = SessionState | 'retrying';

/** What says whether the queue goes on after a turn. */
type QueueState = Partial<Pick<SessionSummary, 'sending' | 'queued' | 'queue_paused' | 'waiting' | 'budget'>>;

/** The next message is on its way to the agent, or leaves the queue now: nothing holds it. */
const goesOn = (s: QueueState) => !!s.sending || (!!s.queued && !s.queue_paused && !s.waiting && !s.budget?.reached);

/**
 * The state a Task shows on its card and header chip: Working while a subagent still runs after its turn completed (Copilot
 * lets background subagents outlive the turn that started them), from one turn to the next that a queued message starts,
 * and while the conversation compacts, unless it waits for the user; Retrying, not Error, until UAM gives a failed turn up.
 */
export function shownState(
  s: Pick<SessionSummary, 'state' | 'subagents_running' | 'compacting' | 'retry'> & QueueState,
): ShownState {
  if (s.compacting && s.state !== 'awaiting_permission' && s.state !== 'awaiting_answer' && s.state !== 'starting')
    return 'working';
  if (s.state === 'failed' && s.retry) return 'retrying';
  const over = s.state === 'completed' || s.state === 'idle';
  return over && (s.subagents_running > 0 || goesOn(s)) ? 'working' : s.state;
}

/**
 * The finish card follows a turn that completed, at the live end of the history: not while the
 * Task works (`live`, or a subagent still running after the turn, a queued message that goes on, or compacting, keeps it Working).
 */
export function showsFinish(
  s: Pick<SessionDetail, 'state' | 'subagents_running' | 'compacting' | 'history_after' | 'turn_timings'> & QueueState,
  items: readonly Item[],
  live: boolean,
): boolean {
  const last = s.turn_timings?.at(-1);
  return (
    !live &&
    shownState(s) !== 'working' &&
    !s.history_after &&
    items.some((item) => item.kind === 'assistant' && !item.agent_id) &&
    (last ? last.state === 'completed' : s.state === 'completed')
  );
}

/** The state of a Thread that waits to start its next turn. */
export const WAITING = 'Waiting to start';

/** How the Thread another one starts after ended without letting it start. */
const ENDED = {
  failed: 'failed',
  stopped: 'was stopped',
  interrupted: 'was interrupted',
  archived: 'was archived',
  deleted: 'was deleted',
} as const;

/** Why a Thread waits to start: "4 of 4 threads work", "Starts after Fix the build", "Waits for Fix the build, which failed". */
export function waitingWhy({ reason, limit = 1, title, ended }: WaitingToStart): string {
  if (reason === 'account') return 'Its account is signed out';
  if (reason === 'restart') return 'Starts after the restart of UAM';
  if (reason === 'limit') return limit === 1 ? '1 of 1 thread works' : `${limit} of ${limit} threads work`;
  const name = title || 'another thread';
  return ended ? `Waits for ${name}, which ${ENDED[ended]}` : `Starts after ${name}`;
}

/** Something waits in the Task: a positive count, or a bare flag. */
function hasPending(s: Pick<SessionSummary, 'pending'>): boolean {
  if (typeof s.pending === 'number') return s.pending > 0;
  return !!s.pending;
}

/**
 * Whether a Task needs the user (the Needs you count, Alt+J/K): a request waits (`needsYou` in api.ts), its Ship is stuck, or the Task failed
 * for good or was interrupted, unless it waits to start again. Opening it repairs nothing, so it counts until a new turn, or until it is
 * settled. Never the shelves.
 */
export function needsYouNow(s: SessionSummary): boolean {
  if (readOnly(s)) return false;
  return (
    s.state === 'awaiting_permission' ||
    s.state === 'awaiting_answer' ||
    hasPending(s) ||
    shipStuck(s) ||
    ((s.state === 'failed' || s.state === 'interrupted') && !s.retry && !s.waiting)
  );
}

/** The Threads that need the user in the order of the list, the chosen Project's first. */
export function needsYouOrder(
  projects: Project[],
  sessions: readonly SessionSummary[],
  filter: string | null,
): SessionSummary[] {
  const known = new Set(projects.map((p) => p.id));
  const chosen = filteredProject(projects, filter)?.id;
  const elsewhere = (s: SessionSummary) => Number(!!chosen && s.project_id !== chosen);
  return sessions
    .filter((s) => known.has(s.project_id) && needsYouNow(s))
    .sort((a, b) => elsewhere(a) - elsewhere(b) || byActivity(a, b));
}

/** How many Tasks need the user: the count the tab title, the app badge and the drawer button carry. */
export function needsYouCount(sessions: readonly SessionSummary[]): number {
  return sessions.filter(needsYouNow).length;
}

export function isWorkingThread(s: SessionSummary): boolean {
  const state = shownState(s);
  return (state === 'starting' || state === 'working') && !taskNeed(s);
}

/** The Threads of a Project a new one can start after, newest activity first: those whose work has not ended, and the one already `chosen`. */
export function startsAfter(sessions: readonly SessionSummary[], projectId: string, chosen?: string): SessionSummary[] {
  const unfinished = (s: SessionSummary) =>
    !readOnly(s) &&
    (isWorkingThread(s) || !!taskNeed(s) || !!s.waiting || !!s.queued || (s.background_tasks_running ?? 0) > 0);
  return sessions
    .filter((s) => s.project_id === projectId && (s.id === chosen || unfinished(s)))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
}

/** The service judged its work done, and it is not put away yet. */
export const canSettle = (s: SessionSummary): boolean => !!s.settle_suggestion && !readOnly(s);

/** Whether a Thread's last turn ended unseen and asks nothing: Home's Ready for you, unless the Thread that started it reports for it. */
export function endedUnread(s: SessionSummary): boolean {
  return !!s.unread && !s.retry && !s.waiting && !readOnly(s) && !needsYouNow(s) && !isWorkingThread(s);
}

/**
 * Whether the active Thread that started `s` reports for it: the service hands it the end of `s`, so its running turn,
 * or the one it ended since, covers that end. A parent that rested before then (its wake is off) says nothing.
 */
export function reportedAbove(s: SessionSummary, sessions: readonly SessionSummary[]): boolean {
  const parent = s.spawned_by ? sessions.find((p) => p.id === s.spawned_by) : undefined;
  if (!parent || readOnly(parent)) return false;
  return isWorkingThread(parent) || !!taskNeed(parent) || Date.parse(parent.updated_at) >= Date.parse(s.updated_at);
}

/** One entry per working thread across projects, even if several of its subagents are running. */
export function threadActivity(projects: readonly Project[], sessions: readonly SessionSummary[]) {
  const projectOf = new Map(projects.map((p) => [p.id, p]));
  const working: SessionSummary[] = [];
  for (const s of sessions) {
    if (!readOnly(s) && projectOf.has(s.project_id) && isWorkingThread(s)) working.push(s);
  }
  return { projectOf, working };
}

/** Alt+J / Alt+K: the next (or previous) Task in `ids` after the open one, wrapping; the first (or last) when the open one is not among them. */
export function cycleTask(ids: readonly string[], current: string | null, step: 1 | -1): string | null {
  if (!ids.length) return null;
  const i = current ? ids.indexOf(current) : -1;
  if (i < 0) return step === 1 ? ids[0] : ids[ids.length - 1];
  return ids[(i + step + ids.length) % ids.length];
}

/** What a permission asks for, as the end of "Wants your OK to …". */
export const PERMISSION_WORDS: Record<string, string> = {
  'Run shell command': 'run a shell command',
  'Write file': 'write a file',
  'Read file': 'read a file',
  'Access paths outside the workspace': 'use paths outside the project',
  'Fetch URL': 'fetch a web page',
  'Store memory': 'remember something',
};

/** How long ago, in words: "12m", "3h", "2d". */
function span(ms: number): string {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** Quiet this long and a Working row says so. */
const QUIET_MS = 3 * 60_000;

/**
 * The failure a finished turn's outcome line reports, "tests fail"; '' when none. The service appends it from the
 * turn's own evidence as a "; "-separated part, after any verb phrase. Failed commands are not one: agents run
 * commands that fail on the way (a grep that finds nothing, a retry), so they stay in the line's words only.
 */
export function outcomeFailures(outcome?: string): string {
  return (outcome ?? '').split('; ').some((part) => /^tests fail$/i.test(part)) ? 'tests fail' : '';
}

type TaskStatus = {
  label:
    | 'Needs answer'
    | 'Needs permission'
    | 'Starting'
    | 'Working'
    | typeof WAITING
    | 'Finished'
    | 'Retrying'
    | 'Ship stuck'
    | 'Error'
    | 'Interrupted'
    | 'Stopped'
    | 'Idle'
    | 'Settled'
    | 'Archived';
  text: string;
  tone: 'attention' | 'accent' | 'success' | 'error' | 'warning' | 'muted';
};

/** A Thread held at its budget: its turn ended and uam refuses sends until the budget changes. */
export const BUDGET_REACHED = 'Budget reached';

/** A turn the owner's Deny ended, with no reply after it (`denied`): stopped by them, not finished. */
export const STOPPED_BY_YOU = 'Stopped by you';

/**
 * A completed turn's status. The last turn's outcome line ("Fixed the flaky test; 3 files changed; tests fail") says
 * what finished, in the detail only: what the turn found is no state.
 */
function finishedStatus(s: SessionSummary, unread: boolean): TaskStatus {
  // A background command still running does not make the Thread Working (it may be a server): the detail says it runs.
  const left = commandsLeft(s);
  const tail = left ? ` · ${left}` : '';
  if (s.budget?.reached) return { label: 'Finished', text: BUDGET_REACHED + tail, tone: 'warning' };
  if (unread)
    return {
      label: 'Finished',
      text: (s.outcome ? `Finished, unread · ${s.outcome}` : 'Finished, unread') + tail,
      tone: 'success',
    };
  // "Answered" is how the turn ended, not a state: the Thread is Finished.
  return {
    label: 'Finished',
    text: (s.outcome && s.outcome !== 'Answered' ? `Finished · ${s.outcome}` : 'Finished') + tail,
    tone: 'muted',
  };
}

/** "2 background commands running" for a Thread whose background shells outlived its turn; '' with none. */
export function commandsLeft(s: Pick<SessionSummary, 'background_tasks_running'>): string {
  const n = s.background_tasks_running ?? 0;
  return n > 0 ? `${n} background ${n === 1 ? 'command' : 'commands'} running` : '';
}

/**
 * What a Task that waits on you asks, without the "Needs …" words (Home's groups say the kind once): `text` is the
 * request, '' when the service named none. Null when nothing waits. Plan reviews are answers.
 */
export function taskNeed(s: SessionSummary): { kind: 'answer' | 'permission'; text: string; detail?: string } | null {
  const ask = s.ask;
  if (ask?.kind === 'permission')
    return {
      kind: 'permission',
      text: PERMISSION_WORDS[ask.title] ?? ask.title.charAt(0).toLowerCase() + ask.title.slice(1),
      // The command, path or URL, on one line: a row says what would happen without opening the Thread.
      ...(ask.detail?.trim() ? { detail: ask.detail.trim().split('\n')[0] } : {}),
    };
  if (ask?.kind === 'question') return { kind: 'answer', text: stripInlineMarkdown(ask.title) };
  if (ask?.kind === 'plan_review') return { kind: 'answer', text: 'plan ready' };
  if (s.state === 'awaiting_permission') return { kind: 'permission', text: '' };
  if (s.state === 'awaiting_answer' || hasPending(s)) return { kind: 'answer', text: '' };
  return null;
}

/** The status of a Task that waits on you, or null when nothing does. */
function inputStatus(s: SessionSummary): TaskStatus | null {
  const need = taskNeed(s);
  if (!need) return null;
  if (need.kind === 'permission')
    return { label: 'Needs permission', text: `Needs permission to ${need.text || 'continue'}`, tone: 'attention' };
  return { label: 'Needs answer', text: need.text ? `Needs answer: ${need.text}` : 'Needs answer', tone: 'attention' };
}

/**
 * A compact row label plus the full detail for its hover text and the Home view.
 * Working detail reports quiet time from the provider's last event, never invented activity.
 */
export function taskStatus(
  s: SessionSummary,
  unread: boolean,
  now = Date.now(),
  custom?: readonly Pick<CustomModel, 'name' | 'model_id'>[],
): TaskStatus {
  if (s.stage === 'settled') return { label: 'Settled', text: 'Settled', tone: 'muted' };
  if (s.stage === 'archived') return { label: 'Archived', text: 'Archived', tone: 'muted' };
  const input = inputStatus(s);
  if (input) return input;
  if (s.waiting) return { label: WAITING, text: `${WAITING} · ${waitingWhy(s.waiting)}`, tone: 'muted' };
  const state = shownState(s);
  // A stuck Ship asks for you in any Thread that does not work now.
  if (shipStuck(s) && state !== 'working' && state !== 'starting')
    return { label: SHIP_STUCK, text: `${SHIP_STUCK}: ${s.ship?.reason}`, tone: 'attention' };
  switch (state) {
    case 'starting':
      return {
        label: 'Starting',
        text: s.setup_spec_kit
          ? 'Starting · preparing Spec Kit'
          : s.setup_started_at
            ? 'Starting · setting up the worktree'
            : 'Starting',
        tone: 'accent',
      };
    case 'working': {
      // Phases of the work are Working, named in the detail.
      if (s.compacting) return { label: 'Working', text: 'Working · compacting', tone: 'accent' };
      // At its budget: tools are denied and the agent writes its handoff.
      if (s.budget?.wrapping_up)
        return { label: 'Working', text: 'Working · wrapping up: budget reached, writing a handoff', tone: 'accent' };
      const quiet = now - Date.parse(s.event_at ?? s.updated_at);
      return {
        label: 'Working',
        text: quiet >= QUIET_MS ? `Working · quiet ${span(quiet)}` : 'Working',
        tone: 'accent',
      };
    }
    case 'completed':
      if (s.denied && !s.budget?.reached)
        return { label: 'Stopped', text: `${STOPPED_BY_YOU}: you denied ${s.denied}`, tone: 'muted' };
      return finishedStatus(s, unread);
    case 'retrying': {
      const cause = failureCause(s, undefined, custom);
      return { label: 'Retrying', text: cause ? `Retrying · ${cause}` : 'Retrying', tone: 'warning' };
    }
    // It names the cause when the provider gave one (lib/failure), in a custom provider's words on its models.
    case 'failed':
      return {
        label: 'Error',
        text: failureCause(s, undefined, custom) ?? 'Stopped with an error',
        tone: 'error',
      };
    case 'interrupted':
      return { label: 'Interrupted', text: 'Interrupted', tone: 'warning' };
    // It names what stopped it when it was not you (a routine's time limit, autopilot's credit limit).
    case 'cancelled':
      return { label: 'Stopped', text: stopWords(s).title, tone: 'muted' };
    case 'closed':
      // A new branch is closed only until its first message.
      if (s.not_started) return { label: 'Idle', text: 'Branched; starts with your first message', tone: 'muted' };
      return { label: 'Idle', text: 'Conversation closed; your message reopens it', tone: 'muted' };
    default:
      return { label: 'Idle', text: 'Waiting for your message', tone: 'muted' };
  }
}

/** A Thread held at its budget: its turn finished and uam refuses sends until the budget changes. */
export const budgetHeld = (s: SessionSummary) => !!s.budget?.reached && taskStatus(s, false).label === 'Finished';

/** Keep both counts near the start so narrow tabs still show work in progress. */
export function pageTitle(needsYou: number, shown: string | null, working = 0): string {
  const count = needsYou > 0 ? `(${needsYou}) ` : '';
  const title = working ? `${count}UAM · ${working} working` : `${count}UAM`;
  return shown === null ? title : `${title} - ${shown || 'New thread'}`;
}

/** A project's Tasks, newest first. */
export function tasksOf(sessions: SessionSummary[], projectId: string): SessionSummary[] {
  return sessions.filter((s) => s.project_id === projectId).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

/** The unsaved git work a Thread shares with its repository, or null when there is none. */
export function pendingWork(s: Pick<SessionSummary, 'git_pending'> | undefined): GitPending | null {
  const p = s?.git_pending;
  return p && (p.uncommitted > 0 || p.unpushed > 0) ? p : null;
}

/**
 * The unsaved work the summary shows that stops Settle and Archive: a Thread in its own worktree owns all the work
 * there. In a folder Threads share only the Thread's own changes stop them, which the service reads on the request.
 */
export function putAwayWork(s: Pick<SessionSummary, 'git_pending' | 'worktree'> | undefined): GitPending | null {
  return s?.worktree ? pendingWork(s) : null;
}

/** Active Tasks, then the two shelves. */
export function groupTasks(tasks: SessionSummary[]) {
  return {
    active: tasks.filter((t) => !readOnly(t)),
    // Newest settled first; older records without `settled_at` last, in the given order.
    settled: tasks
      .filter((t) => t.stage === 'settled')
      .sort((a, b) => (b.settled_at ?? '').localeCompare(a.settled_at ?? '')),
    archived: tasks.filter((t) => t.stage === 'archived'),
  };
}

/** The Project a sidebar filter names, while it exists; null means every Project shows (no filter, or a remembered one that was removed). */
export function filteredProject(projects: Project[], filter: string | null): Project | null {
  return (filter && projects.find((p) => p.id === filter)) || null;
}

/** The Projects the sidebar lists: the filtered one alone, else all of them. */
export function visibleProjects(projects: Project[], filter: string | null): Project[] {
  const chosen = filteredProject(projects, filter);
  return chosen ? [chosen] : projects;
}

/**
 * Local Project search for the filter dropdown and the New task palette: every word must
 * appear in the name or the directory. Name matches rank before directory-only ones; the
 * given order holds otherwise. An empty query lists them all.
 */
export function searchProjects(projects: Project[], query: string): Project[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return projects;
  const hits = (text: string) => words.every((word) => text.includes(word));
  const byName = projects.filter((p) => hits(p.name.toLocaleLowerCase()));
  // No Project's folder is UAM's own: a search never matches it.
  const byDir = projects.filter(
    (p) => !p.scratch && !byName.includes(p) && hits(`${p.name} ${p.dir}`.toLocaleLowerCase()),
  );
  return [...byName, ...byDir];
}

/** The Project the New task palette highlights first: the filtered one, else the one with the newest activity. */
export function newTaskProject(
  projects: Project[],
  sessions: SessionSummary[],
  filter: string | null,
  selectedId: string | null,
): Project | undefined {
  return mostRecentProject(visibleProjects(projects, filter), sessions, selectedId);
}

/**
 * The Project with the newest activity: the open Task's, else the one whose Task updated last (or that was created last).
 * No Project counts only its Threads, never its own creation, which an upgrade sets to the upgrade's time.
 */
export function mostRecentProject(
  projects: Project[],
  sessions: SessionSummary[],
  selectedId: string | null,
): Project | undefined {
  const selected = sessions.find((s) => s.id === selectedId);
  if (selected) return projects.find((p) => p.id === selected.project_id) ?? projects[0];
  let best: Project | undefined;
  let bestAt = '';
  for (const p of projects) {
    const at = sessions
      .filter((s) => s.project_id === p.id)
      .reduce((m, s) => (s.updated_at > m ? s.updated_at : m), p.scratch ? '' : p.created_at);
    if (at > bestAt) {
      best = p;
      bestAt = at;
    }
  }
  return best ?? projects[0];
}

/** The Projects, the one whose Threads the owner touched last first; of those without a Thread, the newest first. */
export function byLastUse(projects: readonly Project[], sessions: readonly SessionSummary[]): Project[] {
  const used = new Map<string, string>();
  for (const s of sessions) {
    const at = s.owner_at ?? s.updated_at;
    if (at > (used.get(s.project_id) ?? '')) used.set(s.project_id, at);
  }
  const last = (p: Project) => used.get(p.id) ?? (p.scratch ? '' : p.created_at);
  return [...projects].sort((a, b) => (last(a) < last(b) ? 1 : last(a) > last(b) ? -1 : 0));
}

/** What a search looks through in a thread, as long as neither it nor its project changes. */
const searched = new WeakMap<SessionSummary, { project: Project; text: string }>();

function searchText(task: SessionSummary, project: Project): string {
  const known = searched.get(task);
  if (known?.project === project) return known.text;
  const text = [task.name, task.title, task.thread_group?.name, project.name, project.dir, project.branch, task.branch]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
  searched.set(task, { project, text });
  return text;
}

/** Local sidebar search. Every word may match the title, project, directory, the Project's branch or the Thread's own. */
export function matchesTask(task: SessionSummary, project: Project, query: string): boolean {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  // No query matches everything: the list recomputes on every streamed update, so skip building the text.
  if (!words.length) return true;
  const text = searchText(task, project);
  return words.every((word) => text.includes(word));
}

/** Matches, the one the owner touched last first. Active pins stay above every Project filter; explicit searches respect the filter. */
export function sidebarTasks(
  projects: Project[],
  sessions: SessionSummary[],
  filter: string | null,
  query = '',
): SessionSummary[] {
  const visible = new Map(projects.map((project) => [project.id, project]));
  const scope = filteredProject(projects, filter);
  return sessions
    .filter((task) => {
      if (scope && task.project_id !== scope.id && (query || !task.pinned || readOnly(task))) return false;
      const project = visible.get(task.project_id);
      return !!project && matchesTask(task, project, query);
    })
    .sort(byOwnerAction);
}

/** One group in the thread list, or one thread on its own. */
export interface ThreadGroup {
  id?: string;
  title?: string;
  members: SessionSummary[];
}

/** Reuse the topic of the original thread, even when a more recent member comes first.
 * Deleted originals fall back to the oldest member. This needs no model call. */
export function threadGroupName(members: readonly SessionSummary[], automatic = false): string {
  const group = members[0]?.thread_group;
  if (group?.name && !automatic) return group.name;
  let first: SessionSummary | undefined;
  for (const member of members) {
    if (member.id === group?.id) {
      first = member;
      break;
    }
    if (
      !first ||
      member.created_at < first.created_at ||
      (member.created_at === first.created_at && member.id < first.id)
    )
      first = member;
  }
  const name = first?.name || first?.title;
  if (typeof name !== 'string' || !name.trim()) return 'Related threads';
  const topic = name.trim().split(/:\s+|\s+[—–|]\s+|\n/, 1)[0];
  return topic || name.trim();
}

/** The threads of a group that are not archived, the oldest first. */
export const groupMembers = (sessions: readonly SessionSummary[], id: string) =>
  id
    ? sessions
        .filter((s) => s.thread_group?.id === id && s.stage !== 'archived')
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
    : [];

/** The groups that the list can show, by name. */
export function groupNames(sessions: readonly SessionSummary[]): { id: string; name: string }[] {
  const groups = new Map<string, SessionSummary[]>();
  for (const s of sessions) {
    const id = s.thread_group?.id;
    if (!id || readOnly(s)) continue;
    const members = groups.get(id);
    if (members) members.push(s);
    else groups.set(id, [s]);
  }
  return [...groups]
    .map(([id, members]) => ({ id, name: threadGroupName(members) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The first visible member places its group. A filter changes the rows, never the group's name.
 * Pins lift the whole visible group. Messages, projects and subagents do not create groups. */
export function threadGroups(threads: readonly SessionSummary[], context: readonly SessionSummary[] = threads) {
  const groups = new Map<string, ThreadGroup>();
  const ordered: ThreadGroup[] = [];
  // The service can name a thread twice while it changes: it has one row.
  const seen = new Set<string>();
  for (const t of threads) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    const id = t.thread_group?.id;
    if (!id) {
      ordered.push({ members: [t] });
      continue;
    }
    let group = groups.get(id);
    if (!group) {
      group = { id, members: [] };
      groups.set(id, group);
      ordered.push(group);
    }
    group.members.push(t);
  }
  const families = new Map<string, SessionSummary[]>();
  if (groups.size) {
    for (const t of context) {
      const id = t.thread_group?.id;
      if (!id || !groups.has(id)) continue;
      const members = families.get(id);
      if (members) members.push(t);
      else families.set(id, [t]);
    }
  }
  const pinned: ThreadGroup[] = [];
  const others: ThreadGroup[] = [];
  for (const group of ordered) {
    if (group.id) group.title = threadGroupName(families.get(group.id) ?? group.members);
    if (group.members.some((t) => t.pinned && !readOnly(t))) pinned.push(group);
    else others.push(group);
  }
  return { pinned, others };
}

/** The order of the parts in a card's bar: done, working, needs you, failed, the rest. */
const PART_ORDER = 'dwyer';

/**
 * The state of each child of a Thread as one letter, in the order of the card's bar: `d` done, `w` working, `y` needs
 * you, `e` failed, `r` waiting, held at its budget or a paused queue, stopped or interrupted. `settled` children left the
 * list, and are done.
 */
export function childParts(children: readonly SessionSummary[], settled = 0): string {
  const part = (s: SessionSummary) => {
    switch (taskStatus(s, false).label) {
      case 'Finished':
        return s.queue_paused || s.budget?.reached ? 'r' : 'd';
      case 'Idle':
        return s.not_started || s.queue_paused ? 'r' : 'd';
      case 'Starting':
      case 'Working':
      case 'Retrying':
        return 'w';
      case 'Needs answer':
      case 'Needs permission':
      case SHIP_STUCK:
        return 'y';
      case 'Error':
        return 'e';
      default:
        return 'r';
    }
  };
  const parts = [...children.map(part), ...Array<string>(settled).fill('d')];
  return parts.sort((a, b) => PART_ORDER.indexOf(a) - PART_ORDER.indexOf(b)).join('');
}

/** Latest activity first (`updated_at` moves on durable state, item and queue changes, not on viewing), then newest first. */
const byActivity = (a: SessionSummary, b: SessionSummary): number =>
  latest(a.updated_at, b.updated_at) || latest(a.created_at, b.created_at);

/** The Thread where the owner did something last first, so that no row moves by itself while agents work. */
const byOwnerAction = (a: SessionSummary, b: SessionSummary): number =>
  latest(a.owner_at ?? a.updated_at, b.owner_at ?? b.updated_at) || latest(a.created_at, b.created_at);

/** RFC 3339 in one zone compares as plain text, which costs a tenth of localeCompare. */
const latest = (a: string, b: string): number => (a < b ? 1 : a > b ? -1 : 0);
