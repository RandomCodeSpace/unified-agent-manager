// What a Thread's row in the sidebar shows, in each of its places; sidebar/row.tsx makes it a row with its actions.

import { Dot, GroupMeter, Text, type RowMore, type RowProps } from '@nodaic/ui';
import { Check, CircleCheck, Pause, Repeat } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { taskName, type Project, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { formatCredits } from '../../lib/cost';
import { MARKS } from '../../lib/modelMarks';
import { brandUses, type BrandUse } from '../../lib/models';
import { useStillMarks } from '../../lib/motion';
import { BUDGET_REACHED, needsYouNow, taskStatus, WAITING } from '../../lib/tasks';
import { relTime, useOffScreen } from '../common/primitives';
import { ProjectBadge, Sep, StateGlyph, StateLabel, TaskTitle, WorkingMark } from '../common/status';
import type { StatusWord } from '../common/status';
import { ModelIcon } from '../ModelIcon';
import { DraftMark } from './draftMark';

function brandName(use: BrandUse) {
  return use.brand ? MARKS[use.brand].name : use.model;
}

/** What a brand used: AI credits, or requests while it reports none. */
function brandUseText(use: BrandUse) {
  if (use.ai_units > 0) return `${formatCredits(use.ai_units)} AI credits`;
  return `${use.requests} ${use.requests === 1 ? 'request' : 'requests'}`;
}

type Brands = NonNullable<ReturnType<typeof brandUses>>;

/** The marks of the brands a Thread used most; a model no brand matches has none, and counts in the "+N" (`moreBrands`). */
function ProviderMarks({ use }: Readonly<{ use: Brands }>) {
  const names = [...use.shown, ...use.more].map(brandName);
  return (
    <span data-providers="" className="flex shrink-0 items-center gap-1">
      {use.shown.map((b) => (
        <span key={b.brand} data-brand={b.brand} className="flex">
          <ModelIcon model={b.model} className="size-3" />
        </span>
      ))}
      <span className="sr-only">, used {names.join(', ')}</span>
    </span>
  );
}

/** The "+N" after the marks: its tip has the brands they leave out, each with what it used; "Models used" when there are no marks. */
function moreBrands({ shown, more }: Brands): RowMore | undefined {
  if (!more.length) return undefined;
  return {
    text: `+${more.length}`,
    label: `+${more.length}, ${shown.length ? 'also used' : 'models used'}: ${more.map(brandName).join(', ')}`,
    hint: (
      <>
        <Text as="span" size="s" strong className="block">
          {shown.length ? 'Also used' : 'Models used'}
        </Text>
        {more.map((b) => (
          <span key={b.brand ?? `model:${b.model}`} className="mt-1 flex items-center gap-1.5">
            <ModelIcon model={b.model} className="size-3 shrink-0" fallback={<span className="size-3 shrink-0" />} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{brandName(b)}</span>
            <Text as="span" size="s" tone="neutral" numeric className="shrink-0">
              {brandUseText(b)}
            </Text>
          </span>
        ))}
      </>
    ),
  };
}

/**
 * How a Thread stands in the list (sidebar/tree.tsx): on two lines of its own; as the head of a card with the Threads it
 * started (`group`); on one line in that card (`child`), or in the tray of the pinned ones (`pinned`).
 */
export interface RowLine {
  place: 'list' | 'pinned' | 'child';
  /** A child of another Project than its parent, whose mark its line does not show. */ foreign?: boolean;
  /** The head of a card: each child's part of the bar (lib/tasks.ts childParts), the children that need you, and whether the card is closed. */
  group?: { parts: string; waiting: number; closed: boolean };
}

/** What a row shows of a state that waits on the owner; its name and its tip have the whole of it. */
const SHORT: Partial<Record<StatusWord, string>> = { 'Needs answer': 'Answer', 'Needs permission': 'Permission' };

/** The states with nothing left to do: a read row with one is quiet. */
const QUIET = new Set(['Finished', 'Idle', 'Stopped', 'Settled', 'Archived']);

/** A working row's ring, paused while the row is scrolled out of the sidebar or the sidebar is collapsed (index.css). */
function RowWorkingMark() {
  const [el, setEl] = useState<HTMLSpanElement | null>(null);
  const off = useOffScreen(el);
  const still = useStillMarks();
  return (
    <span ref={setEl} data-row-mark="" data-nd-marks={off ? 'still' : still} className="inline-flex shrink-0">
      <WorkingMark />
    </span>
  );
}

/** What a row says of its Thread's state. `rested`: nothing but its time; `live`: it works, and its ring turns. */
function rowState(session: SessionSummary, unread: boolean) {
  const { label } = taskStatus(session, unread);
  const live = label === 'Working' || label === 'Starting';
  // A queue that waits for the owner's Resume says so in place of the resting state. After a retry it goes on by itself.
  const paused = !live && !SHORT[label] && !['Error', 'Retrying', WAITING].includes(label) && !!session.queue_paused;
  // A Thread held at its budget says so in place of Finished.
  const held = label === 'Finished' && !paused && !!session.budget?.reached;
  const rested = !paused && !held && (label === 'Finished' || label === 'Idle');
  let text: string = label;
  if (paused) text = 'Queue paused';
  else if (held) text = BUDGET_REACHED;
  else if (label === 'Finished' && session.settle_suggestion) text = 'Can settle';
  return { label, text, live, paused, held, rested };
}
type RowStateOf = ReturnType<typeof rowState>;

/** The state's word in its colour, without a fill. */
function StateWord({
  state,
  icon,
  short,
  bare,
}: {
  state: RowStateOf;
  icon?: ReactNode;
  short?: string;
  bare?: boolean;
}) {
  let tint: 'warning' | 'neutral' | undefined;
  if (state.paused) tint = 'warning';
  else if (state.held) tint = 'neutral';
  return <StateLabel status={state.label} text={state.text} short={short} plain bare={bare} icon={icon} tint={tint} />;
}

/** The word of a rested Thread, for screen readers: its row shows the time alone. */
const RestedWord = ({ state }: Readonly<{ state: RowStateOf }>) => (
  <span data-rung="done" className="sr-only">
    {state.text}
  </span>
);

/** The glyph of a state that stands in place of the state's own, on a row that shows glyphs. */
function stateIcon({ live, paused, held }: RowStateOf): ReactNode {
  if (live) return <RowWorkingMark />;
  if (paused) return <Pause aria-hidden="true" className="size-3.5 shrink-0" />;
  if (held) return <CircleCheck aria-hidden="true" className="size-3.5 shrink-0" />;
  return undefined;
}

const When = ({ session }: Readonly<{ session: SessionSummary }>) => (
  <time dateTime={session.updated_at}>{relTime(session.updated_at)}</time>
);

/**
 * The state at the right edge of a row of one line: an icon and a word, the ring alone while it works, the time alone
 * once it rests. A child's glyph leads its line (`glyphs` false), so its word stands alone.
 */
function RowState({
  session,
  state,
  glyphs,
}: Readonly<{ session: SessionSummary; state: RowStateOf; glyphs: boolean }>) {
  if (state.rested)
    return (
      <>
        <RestedWord state={state} />
        <Sep />
        <When session={session} />
      </>
    );
  return (
    <>
      <StateWord state={state} icon={glyphs ? stateIcon(state) : false} short={SHORT[state.label]} bare={state.live} />
      <span className="sr-only">, {relTime(session.updated_at)}</span>
    </>
  );
}

/** The parts of a card's bar, by the letter of a child's state (lib/tasks.ts childParts), in their order. */
const PARTS = [
  { value: 'd', label: 'done', tone: 'success' },
  { value: 'w', label: 'working', tone: 'info' },
  { value: 'y', label: 'need you', tone: 'attention' },
  { value: 'e', label: 'failed', tone: 'danger' },
  { value: 'r', label: 'waiting', tone: 'neutral' },
] as const;

/** How many children have the state of this letter. */
const count = (parts: string, letter: string) => parts.split(letter).length - 1;

const Middot = ({ className }: Readonly<{ className?: string }>) => (
  <span aria-hidden="true" className={cn('shrink-0', className)}>
    ·
  </span>
);

/** What a card's second line leaves to screen readers and the bar on a narrow list. */
const NARROW = '@max-[19rem]/threads:sr-only';

const RoutineMark = () => (
  <>
    <Repeat aria-hidden="true" className="mr-1.5 inline size-3 align-[-0.1em]" />
    <span className="sr-only">Started by a routine: </span>
  </>
);

/** What a Thread's row is made of, whatever its place. */
type RowParts = Readonly<{
  session: SessionSummary;
  project?: Project;
  selected: boolean;
  unread: boolean;
  line: RowLine;
  /** The mark does not tell the Project apart: its name follows the title. */
  named?: boolean;
  /** Settings' Show provider icons on Threads: the brands of the models the Thread used. */
  providerIcons?: boolean;
  /** Something typed waits in the Thread, so that a row knows if its second line has something at its end. */
  draft?: boolean;
}>;

/** What a row shows, as the properties of Nodaic's `Row`. */
export type RowLook = Pick<RowProps, 'children' | 'mark' | 'end' | 'detail' | 'detailEnd' | 'more' | 'below' | 'look'>;

/**
 * Shared task presentation; owner-specific actions stay with each caller. In the list a Thread has two lines: its title
 * and the time of its last activity, then its Project and its state in words. The head of a card says how far its
 * children are in place of the Project, with a bar. A title gives way first and is cut at its end.
 */
export function threadRow(props: RowParts): RowLook {
  const { session, selected, unread, line } = props;
  const state = rowState(session, unread);
  const strong = selected || unread || needsYouNow(session);
  const quiet = QUIET.has(state.label) && !strong;
  const parts = { ...props, state };
  let rest: RowLook;
  if (line.group) rest = cardHead(parts, line.group);
  else rest = line.place === 'list' ? twoLines(parts) : oneLine(parts);
  let look: RowLook['look'] = 'plain';
  if (strong) look = 'strong';
  else if (quiet) look = 'quiet';
  return { ...rest, look };
}

/** The arrow at the end of a card's head, which closes the card and opens it. */
export function cardFold(session: SessionSummary, { group }: RowLine, onFold: ((id: string) => void) | undefined) {
  // Each `Row` has the arrow or not; its type wants one of the two.
  if (!group || !onFold) return {} as { expanded?: never };
  return {
    expanded: !group.closed,
    onExpandedChange: () => onFold(session.id),
    foldLabel: `${group.closed ? 'Expand' : 'Collapse'} child threads of ${taskName(session) || 'New thread'}`,
    foldPlace: 'end' as const,
  };
}

type StateParts = RowParts & { state: RowStateOf };

const title = ({ session }: StateParts) => (
  <>
    {session.routine_id && <RoutineMark />}
    <TaskTitle session={session} />
  </>
);

/** Last on the second line; the open Thread shows its box, and an archived one has none. */
const marks = ({ session, selected, unread, draft }: StateParts, brands: Brands | null) =>
  // Nothing there: the buttons of the row take the place, on one line with the arrow.
  (selected || (!unread && draft === false)) && !brands ? undefined : (
    <>
      {!selected && session.stage !== 'archived' && <DraftMark id={session.id} />}
      {unread && !selected && <Dot tone="info" data-unread-dot="" />}
      {brands && <ProviderMarks use={brands} />}
    </>
  );

function twoLines(parts: StateParts): RowLook {
  const { session, project, state, providerIcons } = parts;
  const brands = providerIcons ? brandUses(session.models_used) : null;
  return {
    mark: project && <ProjectBadge badge={project.badge} size="m" />,
    children: title(parts),
    end: (
      <>
        <Sep />
        <When session={session} />
      </>
    ),
    detail: (
      <span data-line="" className="flex min-w-0 items-center gap-1.5">
        {project && (
          <>
            <Sep />
            <span data-project-name="" className="truncate">
              {project.name}
            </span>
          </>
        )}
        <Sep />
        {state.rested ? (
          <RestedWord state={state} />
        ) : (
          <>
            {project && <Middot />}
            <StateWord state={state} icon={state.live && <RowWorkingMark />} />
          </>
        )}
      </span>
    ),
    detailEnd: marks(parts, brands),
    more: brands ? moreBrands(brands) : undefined,
  };
}

/** The head of a card with the Threads that this one started. */
function cardHead(parts: StateParts, group: NonNullable<RowLine['group']>): RowLook {
  const { session, project, state, providerIcons } = parts;
  const [working, failed] = ['w', 'e'].map((letter) => count(group.parts, letter));
  // The ring beside the arrow says that it works.
  const words = !state.rested && !state.live;
  // There is room for the brands only while the line says no more than how far the children are.
  const brands = providerIcons && !words && !group.waiting ? brandUses(session.models_used) : null;
  return {
    mark: project && <ProjectBadge badge={project.badge} size="m" />,
    children: title(parts),
    end: (
      <>
        <span className="sr-only">
          , <When session={session} />
        </span>
        {(state.live || (group.closed && working > 0)) && (
          // Not hidden from screen readers as a whole: rings under an [aria-hidden] stand still (index.css).
          <span data-rung="live" className="flex">
            <RowWorkingMark />
          </span>
        )}
      </>
    ),
    detail: (
      <span data-line="" className="flex min-w-0 items-center gap-1.5">
        {project && (
          <span data-project-name="" className="sr-only">
            , {project.name}
          </span>
        )}
        <Sep />
        {/* Its own state, then the children that need you, then how far they are: with room for two of these the last one
            goes, and a narrow list has room for one. The bar has the rest. */}
        {words && <StateWord state={state} icon={false} />}
        {state.rested && <RestedWord state={state} />}
        {state.live && <span className="sr-only">{state.text}</span>}
        {words && <Middot className={NARROW} />}
        <span
          className={cn(
            'flex min-w-0 items-center gap-1.5 tabular-nums',
            group.waiting > 0 && words ? 'sr-only' : (group.waiting > 0 || words) && NARROW,
          )}
        >
          <span className="truncate">
            <span className="sr-only">, child threads: </span>
            {`${count(group.parts, 'd')} of ${group.parts.length} done`}
          </span>
          {group.waiting > 0 && <Middot />}
        </span>
        {group.waiting > 0 && (
          <Text as="span" size="s" tone="attention" strong className={cn('min-w-0 truncate', words && NARROW)}>
            <Sep />
            {group.waiting} {group.waiting === 1 ? 'needs' : 'need'} you
          </Text>
        )}
        {/* What the bar and the ring say of the others. */}
        {working > 0 && <span className="sr-only">, {working} working</span>}
        {failed > 0 && <span className="sr-only">, {failed} failed</span>}
      </span>
    ),
    detailEnd: marks(parts, brands),
    more: brands ? moreBrands(brands) : undefined,
    below: (
      <GroupMeter
        decorative
        states={PARTS}
        items={[...group.parts] as (typeof PARTS)[number]['value'][]}
        data-bar={group.parts}
      />
    ),
  };
}

/**
 * A child's state before its title, in the place of the mark its card has. Each glyph hides itself from screen readers:
 * a ring under an [aria-hidden] stands still (index.css).
 */
function ChildGlyph({ state, fresh }: Readonly<{ state: RowStateOf; /** Nothing sent yet. */ fresh: boolean }>) {
  let tone: 'warning' | 'neutral' | undefined;
  if (state.paused) tone = 'warning';
  else if (state.held) tone = 'neutral';
  const glyph =
    state.rested && !fresh ? (
      <Check className="size-3.5 text-success" />
    ) : (
      (stateIcon(state) ?? <StateGlyph status={state.label} />)
    );
  return (
    <Text as="span" tone={tone} data-glyph="" className="flex">
      {glyph}
    </Text>
  );
}

/** One line: the Project's mark, or a child's state; the title; the state at the right edge. */
function oneLine(parts: StateParts): RowLook {
  const { session, project, state, selected, named, providerIcons } = parts;
  const { place, foreign } = parts.line;
  const brands = providerIcons ? brandUses(session.models_used) : null;
  const child = place === 'child';
  return {
    mark: child ? (
      <ChildGlyph state={state} fresh={!!session.not_started} />
    ) : (
      project && <ProjectBadge badge={project.badge} />
    ),
    children: (
      <>
        {/* The name wraps to a second line, which this one hides, unless the title keeps 120px or all of itself beside it. */}
        <span className="flex h-lh min-w-0 flex-wrap content-start items-baseline gap-x-2 overflow-hidden">
          <span className="max-w-max min-w-0 flex-[1_1_120px] truncate">{title(parts)}</span>
          {(child ? foreign : named) && project && (
            <Text as="span" size="xs" tone="neutral" aria-hidden="true" data-project-name="" className="shrink-0">
              {project.name}
            </Text>
          )}
        </span>
        {project && <span className="sr-only">, {project.name}</span>}
      </>
    ),
    end: (
      <>
        {brands && <ProviderMarks use={brands} />}
        {/* Beside the state, never in its place; the open Thread shows its box, and an archived one has none. */}
        {!selected && session.stage !== 'archived' && <DraftMark id={session.id} />}
        <Sep />
        <RowState session={session} state={state} glyphs={!child} />
      </>
    ),
    more: brands ? moreBrands(brands) : undefined,
  };
}
