// A thread as one row of a list, as data for Nodaic's `Rows`: what it belongs to, its name, why it is in its state, how
// far it is and the models it used. The list draws a row again only when this data says something else.

import { CircleCheckIcon, DoubleCheckIcon, RepeatIcon, type RowItem, type RowSign } from '@nodaic/ui';
import { Pencil } from 'lucide-react';
import { taskName, type CustomModel, type Doing, type Project, type SessionSummary } from '../../api';
import type { askedRow } from '../../lib/askWords';
import type { NewDraft } from '../../lib/drafts';
import { BRANDS } from '../../lib/modelMarks';
import { threadBrands, type BrandUse } from '../../lib/models';
import { draftRow } from '../../lib/draftRows';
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
  /** The first words of what was typed in it and not sent. */
  draft?: string;
  /** It is in the card of a group: one short line, and a second one only where it waits for the owner or failed. */
  member?: boolean;
  /** Settings' custom models: a failure on one names its cause in the words of its provider. */
  customModels?: readonly CustomModel[];
  /** In the list of what can settle, a row says why. */
  settles?: boolean;
}

/** Something typed waits in the thread. */
const DRAFT: RowSign = { icon: <Pencil />, label: 'Draft' };
/** The same where the second line has the words of it: that line starts with "Draft" (index.css), so nothing is drawn here. */
const DRAFT_WORDS: RowSign = { icon: <i hidden data-draft-words="" />, label: 'Draft' };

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

/** The second line: the reason of the state in its color, or quiet words. */
function secondLine(
  s: SessionSummary,
  reason: RowReason | null,
  { project, columns, settles }: RowFacts,
): Partial<Pick<RowItem, 'state' | 'detail'>> {
  const { label } = taskStatus(s, !!s.unread);
  // Beside the name the reason stands in full, so here only its point stays, with the project.
  const only = columns ? project?.name : undefined;
  if (settles && s.settle_suggestion)
    return { state: { tone: 'success', label: 'Can settle', text: only ?? s.settle_suggestion } };
  if (reason && reason.tone !== 'neutral')
    return {
      state: only
        ? { tone: reason.tone, label, text: only }
        : columns && !reason.code
          ? { tone: reason.tone, label, text: label }
          : { tone: reason.tone, label, text: reason.text, more: reason.what },
    };
  if (only) return { detail: only };
  const quiet = reason && [reason.text, reason.what].filter(Boolean).join(': ');
  const name = project?.name;
  const detail = [name, quiet && (name ? quiet.charAt(0).toLowerCase() + quiet.slice(1) : quiet)]
    .filter(Boolean)
    .join(', ');
  return { detail: detail || undefined };
}

/** The bar at the end of the second line: its todos while it works. */
function meterOf(reason: RowReason | null, { doing }: RowFacts): RowItem['meter'] {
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
export const threadItem = (s: SessionSummary, facts: RowFacts = {}) =>
  rowOr(s, () => (facts.member ? memberOf(s, facts) : itemOf(s, facts)));

/** A thread in the card of its group. Its mark has the color of its state, and a check when it finished; the tip has the project and the models. */
function memberOf(s: SessionSummary, facts: RowFacts): RowItem {
  const { tile, signs, meter: _, state, detail: __, ...row } = itemOf(s, facts);
  const tone = rowReason(s, !!s.unread, facts.doing, facts.customModels)?.tone ?? 'neutral';
  const own = tone === 'attention' || tone === 'danger';
  const status = taskStatus(s, !!s.unread).label;
  const ended =
    status !== 'Finished' || s.budget?.reached ? undefined : s.settle_suggestion ? (
      <DoubleCheckIcon />
    ) : (
      <CircleCheckIcon />
    );
  return {
    ...row,
    point: {
      tone,
      icon: ended,
      label: [facts.project?.name ?? tile?.label, !own && status].filter(Boolean).join(', '),
    },
    ...(own && { state }),
    signs: signs?.filter((sign) => sign === DRAFT),
  };
}

function itemOf(s: SessionSummary, facts: RowFacts): RowItem {
  const { project, doing, draft, customModels, columns, fits, asked, settles } = facts;
  const unread = !!s.unread;
  const reason = rowReason(s, unread, doing, customModels);
  const signs: RowSign[] = [];
  if (s.routine_id) signs.push({ icon: <RepeatIcon />, label: 'Started by a routine' });
  let second = secondLine(s, reason, facts);
  // Beside the name there is the room of the last message, and a state goes before the draft.
  const says = draft && !second.state && !columns && !facts.member;
  if (says) second = { detail: draft };
  if (draft) signs.push(says ? DRAFT_WORDS : DRAFT);
  signs.push(...modelSigns(s));
  // The tip of the tile says what the line does not, and a screen reader hears it: the Project, or how the Thread is.
  const status = taskStatus(s, unread).label;
  const own = !!reason && reason.tone !== 'neutral';
  const label = [
    own && !columns && project?.name,
    !own && !second.detail?.toLowerCase().includes(status.toLowerCase()) && status,
  ]
    .filter(Boolean)
    .join(', ');
  return {
    id: s.id,
    title: taskName(s) || (s.title_pending ? 'Waiting for a title…' : 'New thread'),
    ...(project && { tile: { ...projectTile(project.badge), label: label || undefined } }),
    ...second,
    since: s.updated_at,
    signs,
    meter: meterOf(reason, facts),
    strong: unread || needsYouNow(s),
    // On a narrow page only a row with buttons has more than its two lines.
    ...((columns || (fits !== undefined && (needsYouNow(s) || settles))) && {
      wide: rowWide(s, reason, {
        asked:
          s.stage === 'settled' || s.stage === 'archived'
            ? undefined
            : settles && s.settle_suggestion
              ? settleLines(s)
              : asked?.(s, fits!)?.lines,
      }),
    }),
  };
}

/** The draft of a new thread: it is no thread yet, so its name is what was typed. */
export const draftItem = ({ place, words, saved }: NewDraft, project: Project): RowItem => ({
  id: draftRow(place),
  title: words,
  tile: projectTile(project.badge),
  detail: project.name,
  ...(saved && { since: new Date(saved).toISOString() }),
  signs: [DRAFT_WORDS],
});

/** A Settled row: one quiet line with what it belongs to. Its tip has the rest. */
export const settledItem = (s: SessionSummary, project: Project | undefined, draft: boolean) =>
  rowOr(s, () => ({
    id: s.id,
    title: taskName(s) || 'New thread',
    ...(project && { tile: { ...projectTile(project.badge), label: project.name } }),
    signs: draft ? [DRAFT] : [],
    strong: !!s.unread || needsYouNow(s),
  }));

function sameFacts(a: RowFacts, b: RowFacts) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof RowFacts)[]);
  return [...keys].every((k) => a[k] === b[k]);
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
