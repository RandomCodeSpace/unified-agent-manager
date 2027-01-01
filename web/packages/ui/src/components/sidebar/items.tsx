// A thread as one row of a list, as data for Nodaic's `Rows`: what it belongs to, its name, why it is in its state, how
// far it is and the models it used. The list draws a row again only when this data says something else.

import type { RowItem, RowSign } from '@nodaic/ui';
import { Pencil, Repeat } from 'lucide-react';
import { taskName, type CustomModel, type Doing, type Project, type SessionSummary } from '../../api';
import type { askedRow } from '../../lib/askWords';
import { BRANDS } from '../../lib/modelMarks';
import { threadBrands, type BrandUse } from '../../lib/models';
import { rowReason, type RowReason } from '../../lib/rowReason';
import { rowWide, settleLines } from '../../lib/rowWide';
import { needsYouNow, taskStatus } from '../../lib/tasks';
import { todoParts, TODO_STATES } from '../../lib/todoBar';
import { projectTile } from '../common/status';
import { ModelIcon } from '../ModelIcon';

/** How a list in the full width of the page shows its rows. */
export interface WideList {
  /** The words stand beside the names. Without it, on a narrow page, they stand below them. */
  columns: boolean;
  /** The words of a request, once their code is here. */
  asked?: typeof askedRow;
  /** How many letters of a command one line has room for. */
  fits: number;
}

/** What a row says besides what its thread says. */
export interface RowFacts extends Partial<WideList> {
  project?: Project;
  /** Its step now (state.ts `doing`). */
  doing?: Doing;
  /** Something typed and not sent waits in it. */
  draft?: boolean;
  /** The threads that it started and the list shows with it. */
  children?: readonly RowItem[];
  /** The state of each of them, one letter each (lib/tasks.ts childParts). */
  parts?: string;
  /** Its card is closed. */
  closed?: boolean;
  /** It is in the card of the thread that started it. */
  child?: boolean;
  /** A child of another Project than the thread that started it. */
  foreign?: boolean;
  /** Settings' custom models: a failure on one names its cause in the words of its provider. */
  customModels?: readonly CustomModel[];
  /** In the list of what can settle, a row says why. */
  settles?: boolean;
}

/** The parts of the bar of a card: the threads that this one started, by the letter of their state. */
const CHILD_STATES = [
  { value: 'd', label: 'done', tone: 'success' },
  { value: 'w', label: 'working', tone: 'work' },
  { value: 'y', label: 'need you', tone: 'attention' },
  { value: 'e', label: 'failed', tone: 'danger' },
  { value: 'r', label: 'waiting', tone: 'neutral' },
] as const;

/** Something typed waits in the thread. */
const DRAFT: RowSign = { icon: <Pencil />, label: 'Draft' };

/** A model's brand, or its ID when no brand is known. */
export const brandName = (use: BrandUse) => (use.brand ? BRANDS[use.brand] : use.model);

/** The logos of the models a thread used, then "+2" for the others. */
function modelSigns(s: SessionSummary): RowSign[] {
  const use = threadBrands(s);
  if (!use) return [];
  const signs: RowSign[] = use.shown.map((b) => ({ icon: <ModelIcon model={b.model} />, label: brandName(b) }));
  if (use.more.length) signs.push({ text: `+${use.more.length}`, label: use.more.map(brandName).join(', ') });
  return signs;
}

const SAID = { d: 'done', w: 'working', e: 'failed', r: 'waiting' } as const;

/** How far the children of a thread are: "1 needs you, 1 failed, 2 of 4 done". */
export function childWords(parts: string): string {
  const count = (letter: string) => parts.split(letter).length - 1;
  const [you, failed, working, done] = ['y', 'e', 'w', 'd'].map(count);
  return [
    you && `${you} ${you === 1 ? 'needs' : 'need'} you`,
    failed && `${failed} ${SAID.e}`,
    working && `${working} ${SAID.w}`,
    `${done} of ${parts.length} ${SAID.d}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** The second line: the reason of the state in its color, or quiet words. */
function secondLine(
  s: SessionSummary,
  reason: RowReason | null,
  { project, parts, child, columns, settles }: RowFacts,
): Partial<Pick<RowItem, 'state' | 'detail'>> {
  const { label } = taskStatus(s, !!s.unread);
  // Beside the name the reason stands in full, so here only its point stays, with the project, or with the state for a child.
  // The row of a child has no room there for the command that it asks for.
  const only = columns && !child ? project?.name : undefined;
  if (settles && s.settle_suggestion && !parts)
    return { state: { tone: 'success', label: 'Can settle', text: only ?? s.settle_suggestion } };
  if (reason && reason.tone !== 'neutral')
    return {
      state: only
        ? { tone: reason.tone, label, text: only }
        : columns && !reason.code
          ? { tone: reason.tone, label, text: label }
          : { tone: reason.tone, label, text: reason.text, more: reason.what },
    };
  if (parts) {
    const text = childWords(parts);
    return parts.includes('y') ? { state: { tone: 'attention', label: text, text } } : { detail: text };
  }
  if (only) return { detail: only };
  const quiet = reason && [reason.text, reason.what].filter(Boolean).join(': ');
  const name = child ? undefined : project?.name;
  const detail = [name, quiet && (name ? quiet.charAt(0).toLowerCase() + quiet.slice(1) : quiet)]
    .filter(Boolean)
    .join(', ');
  return { detail: detail || undefined };
}

/** The bar at the end of the second line: the children of a thread, or its todos while it works. */
function meterOf(reason: RowReason | null, { doing, parts, columns }: RowFacts): RowItem['meter'] {
  if (parts && columns && parts.length === 1) return undefined;
  if (parts) {
    const text = columns ? `${parts.split('d').length - 1} of ${parts.length}` : undefined;
    return { states: CHILD_STATES, items: [...parts], text };
  }
  const todos = reason?.tone === 'work' ? doing?.todos : undefined;
  if (!todos?.total) return undefined;
  return { states: TODO_STATES, items: [...todoParts(todos)], text: `${todos.done ?? 0} of ${todos.total}` };
}

const lost = new WeakSet<SessionSummary>();
/** Its row says that it could not be shown. */
export const isLost = (s: SessionSummary) => lost.has(s);

/** What `make` gives, or a row with only the name when the data of the thread is wrong: that would take away the list. */
function rowOr(s: SessionSummary, make: () => RowItem): RowItem {
  try {
    const row = make();
    const { title, detail = '', end = '', state } = row;
    if ([title, detail, end, state?.text ?? '', state?.more ?? ''].every((words) => typeof words === 'string'))
      return row;
  } catch {
    // The row below says it.
  }
  lost.add(s);
  return { id: s.id, title: taskName(s) || 'New thread', detail: 'Its state is not readable' };
}

/** The rows in the order they stand, each before those of its card. */
export const rowsIn = (rows: readonly RowItem[]): RowItem[] => rows.flatMap((row) => [row, ...rowsIn(row.rows ?? [])]);

/** A thread as a row. */
export const threadItem = (s: SessionSummary, facts: RowFacts = {}) => rowOr(s, () => itemOf(s, facts));

function itemOf(s: SessionSummary, facts: RowFacts): RowItem {
  const {
    project,
    doing,
    draft,
    children,
    closed,
    child,
    foreign,
    customModels,
    columns,
    fits,
    asked,
    settles,
    parts,
  } = facts;
  const unread = !!s.unread;
  // A card says what its threads did, also when you read it.
  const reason = rowReason(s, unread || !!child, doing, customModels);
  const signs: RowSign[] = [];
  if (s.routine_id) signs.push({ icon: <Repeat />, label: 'Started by a routine' });
  if (draft) signs.push(DRAFT);
  if (!child) signs.push(...modelSigns(s));
  const second = secondLine(s, reason, facts);
  // The tip of the tile says what the line does not, and a screen reader hears it: the Project, or how the Thread is.
  const status = taskStatus(s, unread).label;
  const own = !!reason && reason.tone !== 'neutral';
  const label = [
    ((own && !columns) || parts) && project?.name,
    !own && !second.detail?.toLowerCase().includes(status.toLowerCase()) && status,
  ]
    .filter(Boolean)
    .join(', ');
  return {
    id: s.id,
    title: taskName(s) || (s.title_pending ? 'Waiting for a title…' : 'New thread'),
    ...(!child && project && { tile: { ...projectTile(project.badge), label: label || undefined } }),
    ...(foreign && { end: project?.name }),
    ...second,
    since: s.updated_at,
    signs,
    meter: meterOf(reason, facts),
    strong: unread || needsYouNow(s),
    // On a narrow page only a row with buttons has more than its two lines.
    ...((columns || (fits !== undefined && (needsYouNow(s) || settles))) && {
      wide: rowWide(s, reason, {
        parts,
        asked:
          s.stage === 'settled' || s.stage === 'archived'
            ? undefined
            : settles && s.settle_suggestion
              ? settleLines(s, parts)
              : asked?.(s, fits!, child)?.lines,
      }),
    }),
    ...(children && { rows: children, open: !closed }),
  };
}

/** A Settled row: one quiet line with what it belongs to. Its tip has the rest. */
export const settledItem = (s: SessionSummary, project: Project | undefined, draft: boolean) =>
  rowOr(s, () => ({
    id: s.id,
    title: taskName(s) || 'New thread',
    ...(project && { tile: { ...projectTile(project.badge), label: project.name } }),
    signs: draft ? [DRAFT] : [],
    strong: !!s.unread || needsYouNow(s),
  }));

const sameRows = (a: readonly RowItem[] = [], b: readonly RowItem[] = []) =>
  a.length === b.length && a.every((row, i) => row === b[i]);

function sameFacts(a: RowFacts, b: RowFacts) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof RowFacts)[]);
  keys.delete('children');
  return [...keys].every((k) => a[k] === b[k]) && sameRows(a.children, b.children);
}

/** `threadItem` that gives a Thread its row of before while its facts are the same, so that a list has nothing to compare. */
export function rowMaker() {
  const rows = new WeakMap<SessionSummary, { facts: RowFacts; row: RowItem }>();
  return (s: SessionSummary, facts: RowFacts): RowItem => {
    const old = rows.get(s);
    if (old && sameFacts(old.facts, facts)) return old.row;
    const row = threadItem(s, facts);
    rows.set(s, { facts, row });
    return row;
  };
}
