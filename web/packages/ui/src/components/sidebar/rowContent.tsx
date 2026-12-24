// What a Thread's row in the sidebar shows, in each of its places; sidebar/row.tsx makes it a row with its actions.

import { Check, CircleCheck, Pause, Repeat } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Project, SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { MARKS } from '../../lib/modelMarks';
import { brandUses, type BrandUse } from '../../lib/models';
import { BUDGET_REACHED, needsYouNow, taskStatus, WAITING } from '../../lib/tasks';
import { relTime, useOffScreen } from '../common/primitives';
import { ProjectBadge, Sep, StateGlyph, StateLabel, TaskTitle, WorkingMark } from '../common/status';
import type { StatusWord } from '../common/status';
import { ModelIcon } from '../ModelIcon';
import { rowClass as baseRowClass } from '../ui/button';
import { DraftMark } from './draftMark';

/** The +N pill after the marks; the main list lays a button of the same look over it for its tip. */
export const MORE_PILL =
  'ml-[3px] inline-flex h-[15px] shrink-0 items-center rounded-full px-1 text-stamp font-semibold tabular-nums';

export function brandName(use: BrandUse) {
  return use.brand ? MARKS[use.brand].name : use.model;
}

/**
 * The brands of the models a Thread used most, as 11px marks in overlapping 15px discs, then +N for the rest. A
 * model no brand matches has no mark and counts in +N under its ID.
 */
function ProviderStack({
  use,
  selected,
}: Readonly<{ use: NonNullable<ReturnType<typeof brandUses>>; selected: boolean }>) {
  const names = [...use.shown, ...use.more].map(brandName);
  return (
    <span data-providers="" className="flex shrink-0 items-center">
      {use.shown.map((b) => (
        <span
          key={b.brand}
          data-brand={b.brand}
          className={cn(
            'flex size-[15px] shrink-0 items-center justify-center rounded-full bg-canvas text-ink ring-[1.5px] not-first:-ml-1 dark:bg-surface',
            selected ? 'ring-tint-selected' : 'ring-rail',
          )}
        >
          <ModelIcon model={b.model} className="size-[11px]" />
        </span>
      ))}
      {use.more.length > 0 && (
        <span aria-hidden="true" className={cn(MORE_PILL, 'bg-fill text-muted')}>
          +{use.more.length}
        </span>
      )}
      <span className="sr-only">, used {names.join(', ')}</span>
    </span>
  );
}

/**
 * How a Thread stands in the list (sidebar/tree.tsx): on two lines of its own; as the head of a card with the Threads it
 * started (`group`); on one line in that card (`child`), or in the tray of the pinned ones (`pinned`).
 */
export interface RowLine {
  place: 'list' | 'pinned' | 'child';
  /** A child of another Project than its parent, whose badge its line does not show. */ foreign?: boolean;
  /** The head of a card: each child's part of the bar (lib/tasks.ts childParts), the children that need you, and whether the card is closed. */
  group?: { parts: string; waiting: number; closed: boolean };
}

/** A row's box, one height for each place, 44px or more for a finger. Its text starts at the same place whatever its state. */
export const threadRowClass = ({ place, group }: RowLine) =>
  cn(
    baseRowClass,
    'rounded-sm px-2.5 py-0 focus-visible:-outline-offset-2',
    place === 'list' && !group && 'h-[52px] gap-2.5',
    group && 'h-[62px] items-start gap-2.5 pt-2',
    !group && place === 'pinned' && 'h-[34px] pointer-coarse:h-11',
    place === 'child' && 'h-8 pointer-coarse:h-11',
  );

/** What a row shows of a state that waits on the owner; its name and its tip have the whole of it. */
const SHORT: Partial<Record<StatusWord, string>> = { 'Needs answer': 'Answer', 'Needs permission': 'Permission' };

/** The states with nothing left to do: a read row with one has a muted title. */
const QUIET = new Set(['Finished', 'Idle', 'Stopped', 'Settled', 'Archived']);

/** A working row's ring, paused while the row is scrolled out of the sidebar or the sidebar is collapsed (index.css). */
function RowWorkingMark() {
  const [el, setEl] = useState<HTMLSpanElement | null>(null);
  const off = useOffScreen(el);
  return (
    <span
      ref={setEl}
      data-row-mark=""
      className={cn('inline-flex shrink-0', off && '[&_*]:[animation-play-state:paused]')}
    >
      <WorkingMark className="text-activity" />
    </span>
  );
}

/** What a row says of its Thread's state. `rested`: nothing but its time; `live`: it works, and its ring turns. */
export function rowState(session: SessionSummary, unread: boolean) {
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

/** Whether the second line has the state in words. A rested row shows its time alone, and a card its ring beside the chevron. */
const inWords = (state: RowStateOf, group: RowLine['group']) => !state.rested && !(group && state.live);

/**
 * The brands a row ends its line with, under Settings' Show provider icons on Threads. A card has room for them only
 * while its line says no more than how far the children are.
 */
export function rowBrands(session: SessionSummary, { group }: RowLine, state: RowStateOf) {
  return group && (group.waiting > 0 || inWords(state, group)) ? null : brandUses(session.models_used);
}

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
  return (
    <StateLabel
      status={state.label}
      text={state.text}
      short={short}
      plain
      bare={bare}
      icon={icon}
      className={cn('text-state font-medium', state.paused && 'text-warning', state.held && 'text-muted')}
    />
  );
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

/**
 * The state at the right edge of a row of one line: an icon and a word, the ring alone while it works, the time alone
 * once it rests. A child's glyph leads its line (`glyphs` false), so its word stands alone.
 */
export function RowState({
  session,
  state,
  glyphs,
}: Readonly<{ session: SessionSummary; state: RowStateOf; glyphs: boolean }>) {
  const when = relTime(session.updated_at);
  if (state.rested)
    return (
      <>
        <RestedWord state={state} />
        <Sep />
        <time dateTime={session.updated_at} className="text-state font-normal text-muted tabular-nums">
          {when}
        </time>
      </>
    );
  return (
    <>
      <StateWord state={state} icon={glyphs ? stateIcon(state) : false} short={SHORT[state.label]} bare={state.live} />
      <span className="sr-only">, {when}</span>
    </>
  );
}

/** The parts of a card's bar, by the letter of a child's state (lib/tasks.ts childParts). */
const PART: Record<string, string> = {
  d: 'bg-positive',
  w: 'bg-activity',
  y: 'bg-attention-fill',
  e: 'bg-destructive',
  r: 'bg-hairline-strong',
};

/** How many children have the state of this letter. */
const count = (parts: string, letter: string) => parts.split(letter).length - 1;

/** More children than this share one part for each state: single ones would be too narrow to see. */
const MAX_PARTS = 16;

/** How far a card's children are, at a glance: one part for each, in the order done, working, needs you, failed, the rest. */
function GroupBar({ parts }: Readonly<{ parts: string }>) {
  const each = parts.length <= MAX_PARTS;
  const shown = each ? [...parts] : [...new Set(parts)];
  return (
    <span aria-hidden="true" data-bar={parts} className="col-span-2 mt-1.5 flex h-1 min-w-0 gap-[3px]">
      {shown.map((part, i) => (
        <span
          key={i}
          className={cn('min-w-0 rounded-full', PART[part])}
          style={{ flexGrow: each ? 1 : count(parts, part), flexBasis: 0 }}
        />
      ))}
    </span>
  );
}

const Middot = ({ className }: Readonly<{ className?: string }>) => (
  <span aria-hidden="true" className={cn('shrink-0 text-faint', className)}>
    ·
  </span>
);

/** What a card's second line leaves to screen readers and the bar on a narrow list. */
const NARROW = '@max-[19rem]/threads:sr-only';
/** The brands of a card, with the button over their +N (row.tsx), need the room there. */
export const CARD_BRANDS = '@max-[19rem]/threads:hidden';

const RoutineMark = () => (
  <>
    <Repeat aria-hidden="true" className="size-3 shrink-0 text-muted" />
    <span className="sr-only">Started by a routine: </span>
  </>
);

/** What a Thread's row is made of, whatever its place. */
type RowParts = Readonly<{
  session: SessionSummary;
  project?: Project;
  selected: boolean;
  unread: boolean;
  /** Settle takes the time's place under the pointer. */
  settleable?: boolean;
  /** Settings' Show provider icons on Threads: the brands of the models the Thread used. */
  providerIcons?: boolean;
}>;

/**
 * Shared task presentation; owner-specific actions stay with each caller. In the list a Thread has two lines: its title
 * and the time of its last activity, then its Project and its state in words. The head of a card says how far its
 * children are in place of the Project, with a bar. A title gives way first and is cut at its end.
 */
export function TaskRowContent(props: RowParts & Readonly<{ line: RowLine; named?: boolean }>) {
  return props.line.place === 'list' || props.line.group ? <TwoLines {...props} /> : <OneLine {...props} />;
}

function TwoLines({
  session,
  project,
  selected,
  unread,
  line,
  settleable = false,
  providerIcons = false,
}: RowParts & Readonly<{ line: RowLine }>) {
  const { group } = line;
  const [working, failed] = ['w', 'e'].map((letter) => count(group?.parts ?? '', letter));
  const strong = selected || unread || needsYouNow(session);
  const state = rowState(session, unread);
  const providers = providerIcons ? rowBrands(session, line, state) : null;
  const quiet = QUIET.has(state.label) && !strong;
  const words = inWords(state, group);
  const ring = !!group && (state.live || (group.closed && working > 0));
  const gone = settleable && 'group-hover/row:opacity-0 group-has-focus-visible/row:opacity-0';
  return (
    <>
      {project && (
        <ProjectBadge badge={project.badge} className={cn('size-6.5 rounded-xs text-display-sm', group && 'mt-1.5')} />
      )}
      <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] gap-x-2">
        <span className={cn('flex min-w-0 items-center gap-1.5', group && 'pr-12 pointer-coarse:pr-15')}>
          {session.routine_id && <RoutineMark />}
          <span data-title="" className="flex min-w-0 text-ui">
            <TaskTitle
              session={session}
              className={cn('min-w-0 truncate', strong ? 'font-semibold' : 'font-normal', quiet && 'text-muted')}
            />
          </span>
        </span>
        <span
          data-line=""
          className={cn(
            'col-span-2 row-start-2 flex h-[18px] min-w-0 items-center gap-1.5 overflow-hidden text-state text-muted',
            group && 'pr-12 pointer-coarse:pr-15',
          )}
        >
          {project && (
            <>
              <Sep />
              <span data-project-name="" className={cn('truncate', group && 'sr-only')}>
                {project.name}
              </span>
            </>
          )}
          {group && (
            <>
              <Sep />
              {/* Its own state, then the children that need you, then how far they are: with room for two of these the
                  last one goes, and a narrow list has room for one. The bar has the rest. */}
              <span
                className={cn(
                  'flex min-w-0 items-center gap-1.5 tabular-nums',
                  group.waiting > 0 && words ? 'sr-only' : (group.waiting > 0 || words) && NARROW,
                )}
              >
                <span className="truncate">
                  <span className="sr-only">child threads: </span>
                  {`${count(group.parts, 'd')} of ${group.parts.length} done`}
                </span>
                {group.waiting > 0 && <Middot />}
              </span>
              {group.waiting > 0 && (
                <span className={cn('min-w-0 truncate font-semibold text-attention', words && NARROW)}>
                  <Sep />
                  {group.waiting} {group.waiting === 1 ? 'needs' : 'need'} you
                </span>
              )}
              {/* What the bar and the ring say of the others. */}
              {working > 0 && <span className="sr-only">, {working} working</span>}
              {failed > 0 && <span className="sr-only">, {failed} failed</span>}
            </>
          )}
          {/* Last on the line, before the state in the row's name; the open Thread shows its box, and an archived one has none. */}
          <span className={cn('order-last flex shrink-0 items-center gap-1.5', group ? 'grow' : 'ml-auto')}>
            {!selected && session.stage !== 'archived' && <DraftMark id={session.id} />}
            {unread && !selected && (
              <span aria-hidden="true" data-unread-dot="" className="size-[7px] rounded-full bg-accent" />
            )}
            {providers && (
              <span className={cn('ml-auto flex', group && CARD_BRANDS)}>
                <ProviderStack use={providers} selected={selected} />
              </span>
            )}
          </span>
          <span
            data-slot=""
            className={cn(words ? 'flex shrink-0 items-center gap-1.5' : 'sr-only', group && 'order-first')}
          >
            <Sep />
            {words && !group && project && <Middot />}
            {words && <StateWord state={state} icon={state.live && <RowWorkingMark />} />}
            {words && group && <Middot className={NARROW} />}
            {state.rested && <RestedWord state={state} />}
            {group && state.live && <span className="sr-only">{state.text}</span>}
          </span>
        </span>
        <span className={cn(group ? 'sr-only' : 'col-start-2 row-start-1 flex min-w-6 items-center justify-end', gone)}>
          <Sep />
          <time dateTime={session.updated_at} className="text-state font-normal text-muted tabular-nums">
            {relTime(session.updated_at)}
          </time>
        </span>
        {group && <GroupBar parts={group.parts} />}
      </span>
      {ring && (
        // Not hidden from screen readers as a whole: rings under an [aria-hidden] stand still (index.css).
        <span data-rung="live" className={cn('absolute top-[21px] right-10 flex pointer-coarse:right-12', gone)}>
          <RowWorkingMark />
        </span>
      )}
    </>
  );
}

/**
 * A child's state before its title, in the place of the badge its card has. Each glyph hides itself from screen
 * readers: a ring under an [aria-hidden] stands still (index.css).
 */
function ChildGlyph({ state, fresh }: Readonly<{ state: RowStateOf; /** Nothing sent yet. */ fresh: boolean }>) {
  return (
    <span
      data-glyph=""
      className={cn(
        'flex w-4 shrink-0 items-center justify-center',
        state.paused && 'text-warning',
        state.held && 'text-muted',
      )}
    >
      {state.rested && !fresh ? (
        <Check className="size-3.5 text-success" />
      ) : (
        (stateIcon(state) ?? <StateGlyph status={state.label} />)
      )}
    </span>
  );
}

/** One line: the Project's badge, or a child's state; the title; the state at the right edge. */
function OneLine({
  session,
  project,
  selected,
  unread,
  line: { place, foreign },
  named = false,
  settleable = false,
  providerIcons = false,
}: RowParts &
  Readonly<{
    line: RowLine;
    /** The badge does not tell the Project apart: its name follows the title. */ named?: boolean;
  }>) {
  const providers = providerIcons ? brandUses(session.models_used) : null;
  const strong = selected || unread || needsYouNow(session);
  const state = rowState(session, unread);
  const quiet = QUIET.has(state.label) && !strong;
  const child = place === 'child';
  return (
    <>
      {child ? (
        <ChildGlyph state={state} fresh={!!session.not_started} />
      ) : (
        project && <ProjectBadge badge={project.badge} className="size-4.5 rounded-[5px] text-ui" />
      )}
      {session.routine_id && <RoutineMark />}
      {/* The name wraps to a second line, which this one hides, unless the title keeps 120px or all of itself beside it. */}
      <span
        data-title=""
        className="flex h-lh min-w-0 flex-1 flex-wrap content-start items-baseline gap-x-2 overflow-hidden text-ui"
      >
        <TaskTitle
          session={session}
          className={cn(
            'max-w-max min-w-0 flex-[1_1_120px] truncate',
            strong ? 'font-semibold' : 'font-normal',
            quiet && 'text-muted',
          )}
        />
        {(child ? foreign : named) && project && (
          <span
            aria-hidden="true"
            data-project-name=""
            className="shrink-0 text-meta leading-[inherit] font-normal text-muted"
          >
            {project.name}
          </span>
        )}
      </span>
      {project && <span className="sr-only">, {project.name}</span>}
      {providers && <ProviderStack use={providers} selected={selected} />}
      {/* Beside the state, never in its place; the open Thread shows its box, and an archived one has none. */}
      {!selected && session.stage !== 'archived' && <DraftMark id={session.id} />}
      <span
        data-slot=""
        className={cn(
          'flex min-w-6 shrink-0 items-center justify-end',
          settleable && 'group-hover/row:opacity-0 group-has-focus-visible/row:opacity-0',
        )}
      >
        <Sep />
        <RowState session={session} state={state} glyphs={!child} />
      </span>
    </>
  );
}
