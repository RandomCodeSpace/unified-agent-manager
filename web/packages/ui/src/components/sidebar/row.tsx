import { Check, CheckCheck, CircleCheck, GitBranch, Pause, Repeat } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { readOnly, taskName, type CustomModel, type Project, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { formatCredits, lineCountsText } from '../../lib/cost';
import { MARKS } from '../../lib/modelMarks';
import { brandUses, type BrandUse } from '../../lib/models';
import { BUDGET_REACHED, needsYouNow, putAwayWork, taskStatus, WAITING } from '../../lib/tasks';
import { InlineName, dateTime, relTime, useOffScreen } from '../common/primitives';
import { ProjectBadge, Sep, StateLabel, TaskTitle, WorkingMark } from '../common/status';
import type { StatusWord } from '../common/status';
import { ModelIcon } from '../ModelIcon';
import { canRename, taskMenuItems, useTaskActions } from '../taskActions';
import { Button, rowClass as baseRowClass } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { uamText } from '../ui/uam';
import { DraftMark } from './draftMark';
import { NAV, navRows } from './keys';
import { ContextActions, useLazyContextMenu } from '../ui/contextMenu';

/** A shelf row's tip: the full title, its Project with the directory (none for No Project), and when the Task was created and settled. */
function shelfTip(s: SessionSummary, project: Project) {
  const at = (label: string, iso?: string) =>
    iso && (
      <span className="block">
        {label} <time dateTime={iso}>{dateTime(iso)}</time>
      </span>
    );
  return (
    <>
      <span className="block font-medium">{uamText(taskName(s) || 'New thread')}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <ProjectBadge badge={project.badge} />
        {project.name}
      </span>
      {!project.scratch && <span className="block text-on-primary/70 [overflow-wrap:anywhere]">{project.dir}</span>}
      <span className="mt-1 block text-on-primary/70">
        {at('Created', s.created_at)}
        {at('Settled', s.settled_at)}
        {s.stage === 'settled' && s.settled_by && <span className="block">{SETTLED_BY[s.settled_by]}</span>}
      </span>
    </>
  );
}

/** Why the service settled a Task, in a Settled row's tip. */
const SETTLED_BY = {
  auto: 'Settled automatically after 7 quiet days',
  merged: 'Settled automatically once its branch was merged',
  reviewed: 'Settled after you reviewed it',
} as const;

/** This Task's own changes (contract C1), when the service reports them. */
type DiffStat = { files: number; additions: number; deletions: number };

/** The branch the Thread works on: its worktree's or its folder's, else (older servers, a detached head) the Project's. */
const taskBranch = (s: SessionSummary, project?: Project) => s.worktree?.branch ?? s.branch ?? project?.branch;

/** A Task row's tip, styled like a shelf row's: the full title, its Project, the state in words, the Thread's branch, the Task's changes and its folder's unsaved git work. */
function rowTip(s: SessionSummary, project: Project, status: string, diff?: DiffStat) {
  // The 7-day settle skips a Thread with unsaved work: the tip says why it is still here. The summary shows that work
  // only for a Thread in its own worktree; in a shared folder the folder's counts are not the Thread's.
  const stopsSettle = readOnly(s) ? null : putAwayWork(s);
  const quietDays = Math.floor((Date.now() - Date.parse(s.updated_at)) / 86_400_000);
  return (
    <>
      <span className="block font-medium">{uamText(taskName(s) || 'New thread')}</span>
      <span className="mt-1 flex items-center gap-1.5">
        <ProjectBadge badge={project.badge} />
        {project.name}
      </span>
      <span className="mt-1 block text-on-primary/70">
        <span className="block">{status}</span>
        {s.routine_id && <span className="block">Started by a routine</span>}
        {s.settle_suggestion && <span className="block">Can settle: {s.settle_suggestion}</span>}
        {taskBranch(s, project) && (
          <span className="flex items-center gap-1">
            <GitBranch aria-hidden="true" className="size-3 shrink-0" />
            {taskBranch(s, project)}
          </span>
        )}
        {diff && diff.files > 0 && (
          <span className="block">
            {diff.files} {diff.files === 1 ? 'file' : 'files'} changed ·{' '}
            {lineCountsText(diff.additions, diff.deletions)} lines
          </span>
        )}
        {stopsSettle && quietDays >= 7 && (
          <span className="block">{`Quiet ${quietDays} days; stays active until this work is saved`}</span>
        )}
      </span>
    </>
  );
}

/** The +N pill after the marks; the main list lays a button of the same look over it for its tip. */
const MORE_PILL =
  'ml-[3px] inline-flex h-[15px] shrink-0 items-center rounded-full px-1 text-stamp font-semibold tabular-nums';

function brandName(use: BrandUse) {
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

/** What a brand used, for the +N tip: AI credits, or requests while it reports none. */
function brandUseText(use: BrandUse) {
  if (use.ai_units > 0) return `${formatCredits(use.ai_units)} AI credits`;
  return `${use.requests} ${use.requests === 1 ? 'request' : 'requests'}`;
}

/** The +N tip: the brands the stack leaves out, each with what it used; "Models used" when the stack shows none. */
function AlsoUsed({ more, alone }: Readonly<{ more: readonly BrandUse[]; alone: boolean }>) {
  return (
    <>
      <span className="block font-medium">{alone ? 'Models used' : 'Also used'}</span>
      {more.map((b) => (
        <span key={b.brand ?? `model:${b.model}`} className="mt-1 flex items-center gap-1.5">
          <ModelIcon model={b.model} className="size-3 shrink-0" fallback={<span className="size-3 shrink-0" />} />
          <span className="min-w-0 [overflow-wrap:anywhere]">{brandName(b)}</span>
          <span className="shrink-0 text-on-primary/70 tabular-nums">{brandUseText(b)}</span>
        </span>
      ))}
    </>
  );
}

/** One line of the list: 31px, 44px for a finger. Its text starts at the same place whatever its state. */
export const threadRowClass = cn(
  baseRowClass,
  'h-[31px] rounded-xs px-2.5 py-0 focus-visible:-outline-offset-2 pointer-coarse:h-11',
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

/**
 * The state at the row's right edge, in coloured text without a fill: an icon and a word, the ring alone while it works,
 * the time alone once it rests (then the word is for screen readers).
 */
function RowState({ session, unread }: Readonly<{ session: SessionSummary; unread: boolean }>) {
  const { label } = taskStatus(session, unread);
  const when = relTime(session.updated_at);
  const live = label === 'Working' || label === 'Starting';
  // A queue that waits for the owner's Resume says so in place of the resting state. After a retry it goes on by itself.
  const paused = !live && !SHORT[label] && !['Error', 'Retrying', WAITING].includes(label) && !!session.queue_paused;
  // A Thread held at its budget says so in place of Finished.
  const held = label === 'Finished' && !paused && !!session.budget?.reached;
  const rested = !paused && !held && (label === 'Finished' || label === 'Idle');
  if (rested)
    return (
      <>
        <span data-rung="done" className="sr-only">
          {label === 'Finished' && session.settle_suggestion ? 'Can settle' : label}
        </span>
        <Sep />
        <time dateTime={session.updated_at} className="text-state font-normal text-muted tabular-nums">
          {when}
        </time>
      </>
    );
  let text: string = label;
  let icon: ReactNode;
  if (live) icon = <RowWorkingMark />;
  else if (paused) {
    text = 'Queue paused';
    icon = <Pause aria-hidden="true" className="size-3.5 shrink-0" />;
  } else if (held) {
    text = BUDGET_REACHED;
    icon = <CircleCheck aria-hidden="true" className="size-3.5 shrink-0" />;
  }
  return (
    <>
      <StateLabel
        status={label}
        text={text}
        short={SHORT[label]}
        plain
        bare={live}
        icon={icon}
        className={cn('text-state font-medium', paused && 'text-warning', held && 'text-muted')}
      />
      <span className="sr-only">, {when}</span>
    </>
  );
}

/**
 * Shared task presentation, one line; owner-specific actions stay with each caller: the Project's badge, the title, then
 * the state at the right edge. The title gives way first and is cut at its end. `named` adds the Project's name after it
 * where the badge does not tell the Project apart, while the title keeps 120px; else the name is in the tip alone.
 */
export function TaskRowContent({
  session,
  project,
  selected,
  unread,
  named = false,
  childCount = 0,
  settleable = false,
  providerIcons = false,
}: Readonly<{
  session: SessionSummary;
  project?: Project;
  selected: boolean;
  unread: boolean;
  named?: boolean;
  childCount?: number;
  /** Settle takes the state's place under the pointer. */
  settleable?: boolean;
  /** Settings' Show provider icons on Threads: the brands of the models the Thread used follow its title. */
  providerIcons?: boolean;
}>) {
  const providers = providerIcons ? brandUses(session.models_used) : null;
  const strong = selected || unread || needsYouNow(session);
  const quiet = QUIET.has(taskStatus(session, unread).label) && !strong;
  return (
    <>
      {project && <ProjectBadge badge={project.badge} className="size-4 rounded-[3px] text-ui" />}
      {session.routine_id && (
        <>
          <Repeat aria-hidden="true" className="size-3 shrink-0 text-muted" />
          <span className="sr-only">Started by a routine: </span>
        </>
      )}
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
        {named && project && (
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
      {childCount > 0 && (
        <span className="rounded-xs bg-fill px-1 text-meta font-normal text-muted tabular-nums">
          <Sep />
          {childCount}
          <span className="sr-only"> child {childCount === 1 ? 'thread' : 'threads'}</span>
        </span>
      )}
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
        <RowState session={session} unread={unread} />
      </span>
    </>
  );
}

/**
 * `compact`: a Settled shelf row, the Project badge and title alone, faded until hovered, focused or selected.
 * The tip holds the rest: the full title, the Project, the branch and the changed files.
 * `tabStop`: the row holds the list's one tab stop.
 */
export const TaskRow = memo(function TaskRow({
  session: s,
  project,
  selected,
  unread,
  attention,
  named,
  compact = false,
  childCount,
  tabStop,
  customModels,
  providerIcons,
}: Readonly<{
  session: SessionSummary;
  project: Project;
  selected: boolean;
  unread: boolean;
  attention: boolean;
  /** The badge does not tell the Project apart: its name follows the title. */
  named: boolean;
  /** The list's shared clock refreshes relative times even when the Task has not changed. */ minute: number;
  compact?: boolean;
  childCount: number;
  tabStop: boolean;
  /** Settings' custom models: a failed turn on one names its cause in that provider's words. */
  customModels: readonly CustomModel[];
  /** Settings' Show provider icons on Threads. */
  providerIcons: boolean;
}>) {
  const a = useTaskActions();
  // A touch release after opening the context menu must not select the Task and close the drawer.
  const contextOpen = useRef(false);
  const context = useLazyContextMenu((open) => {
    contextOpen.current = open;
  });
  const rowRef = useRef<HTMLDivElement>(null);
  const strong = selected || attention || unread;
  const items = taskMenuItems(s, a, 'row');
  // The menu's own Settle item, shown on hover only while its rules allow it.
  const settle = compact ? undefined : items.find((item) => item.key === 'settle' && !item.disabled);
  const renaming = a.renaming?.id === s.id && a.renaming.place === 'row';
  // Enter or Esc ends a rename with its input focused: focus goes back to the row once the input is gone.
  const refocus = useRef(false);
  const endRename = () => {
    refocus.current = !!rowRef.current?.contains(document.activeElement);
  };
  useEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    rowRef.current?.querySelector<HTMLElement>(NAV)?.focus();
  }, [renaming]);
  // A row leaving the list (settled, archived) with keyboard focus inside hands it to the row now in its place.
  useLayoutEffect(() => {
    const node = rowRef.current;
    return () => {
      const nav = node?.closest('nav');
      if (!nav || !node?.querySelector(':focus-visible')) return;
      const at = navRows(nav).indexOf(node.querySelector<HTMLElement>(NAV)!);
      queueMicrotask(() => {
        const rows = navRows(nav);
        (rows[at] ?? rows.at(-1))?.focus();
      });
    };
  }, []);
  // Settle or +N leaving under keyboard focus (the row went busy settling, the switch went off) hands focus to the row.
  const actionRef = useCallback(
    (el: HTMLButtonElement) => () => {
      if (el.matches(':focus-visible')) queueMicrotask(() => rowRef.current?.querySelector<HTMLElement>(NAV)?.focus());
    },
    [],
  );
  const status = taskStatus(s, unread, undefined, customModels);
  const providers = providerIcons ? brandUses(s.models_used) : null;
  const SettleIcon = status.label === 'Finished' && s.settle_suggestion ? CheckCheck : Check;
  const diff = (s as SessionSummary & { diff?: DiffStat }).diff;
  // One class string for the button and for the plain container that replaces it while renaming, so the swap never shifts layout.
  // The whole row, including Settle, uses `fill-hover` under the pointer. The open Thread keeps `bg-tint-selected`.
  const weight = strong ? 'font-medium text-ink' : 'text-body';
  const selectedRow = 'bg-tint-selected text-ink aria-[current=true]:bg-tint-selected aria-[current=true]:shadow-none';
  let rowClass: string;
  if (compact) {
    rowClass = cn(
      baseRowClass,
      'h-8 py-0 focus-visible:-outline-offset-2 pointer-coarse:h-11',
      weight,
      // Quiet at rest by colour, never by opacity (it would take the title under AA); the row's own ink on hover and focus.
      !selected &&
        cn('text-muted', strong ? 'hover:text-ink focus-visible:text-ink' : 'hover:text-body focus-visible:text-body'),
      selected && selectedRow,
    );
  } else {
    rowClass = cn(
      threadRowClass,
      selected ? selectedRow : 'group-hover/row:bg-fill-hover',
      readOnly(s) && !selected ? 'text-muted' : 'text-ink',
    );
  }

  const row = (
    // A Thread row has one height: rows scrolled out of the sidebar skip layout and paint, and keep it.
    <div
      ref={rowRef}
      data-task-row={s.id}
      data-unread={unread || undefined}
      className={
        compact
          ? undefined
          : 'group/row relative [contain-intrinsic-size:auto_31px] [content-visibility:auto] pointer-coarse:[contain-intrinsic-size:auto_44px]'
      }
    >
      {renaming ? (
        // Not a button while the input is inside: interactive content cannot nest in one.
        <div className={rowClass}>
          <ProjectBadge badge={project.badge} className={compact ? undefined : 'size-4 rounded-[3px] text-ui'} />
          <InlineName
            initial={taskName(s)}
            onSave={(v) => {
              endRename();
              void a.rename(s.id, v);
            }}
            onCancel={() => {
              endRename();
              a.cancelRename();
            }}
            onSuggest={a.regenerateTitle && (() => a.regenerateTitle!(s.id))}
            suggesting={!!s.title_pending || !!a.titling?.[s.id]}
            className="h-7"
            label="Thread name"
          />
        </div>
      ) : (
        <Tip label={compact ? shelfTip(s, project) : rowTip(s, project, status.text, diff)} side="right">
          <button
            type="button"
            data-nav={s.id}
            tabIndex={tabStop ? 0 : -1}
            aria-current={selected ? 'true' : undefined}
            className={rowClass}
            onClick={(event) => {
              if (contextOpen.current) {
                event.preventDefault();
                return;
              }
              a.select(s.id);
            }}
            onDoubleClick={() => canRename(s, a) && a.startRename(s.id, 'row')}
            onKeyDown={(e) => {
              if (e.key === 'F2' && canRename(s, a)) {
                e.preventDefault();
                a.startRename(s.id, 'row');
              }
            }}
          >
            {compact ? (
              <>
                <ProjectBadge badge={project.badge} />
                <span className="sr-only">{project.name}, </span>
                <TaskTitle session={s} className={cn('min-w-0 flex-1 truncate', selected && 'font-semibold')} />
                {!selected && <DraftMark id={s.id} />}
              </>
            ) : (
              <TaskRowContent
                session={s}
                project={project}
                selected={selected}
                unread={unread}
                named={named}
                childCount={childCount}
                settleable={!!settle}
                providerIcons={providerIcons}
              />
            )}
          </button>
        </Tip>
      )}
      {settle && !renaming && (
        // A sibling of the row button, so Settle works without selecting the Task.
        // No touch target of its own: a tap on the status opens the Thread; touch Settle is in the long-press and header menus.
        // Not a tab stop of its own: Right from the row reaches it (onListKeyDown), and the row's menu has it too.
        <Tip label={settle.label}>
          <Button
            ref={actionRef}
            size="icon-sm"
            tabIndex={-1}
            data-settle=""
            aria-label={`Settle ${taskName(s) || 'New thread'}`}
            className="pointer-events-none absolute inset-y-0 right-1.5 my-auto text-muted opacity-0 after:inset-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100 pointer-coarse:after:inset-0"
            onClick={settle.onSelect}
          >
            <SettleIcon aria-hidden="true" />
          </Button>
        </Tip>
      )}
      {providers && providers.more.length > 0 && !compact && !renaming && (
        // A sibling of the row button, laid over the row's own +N: the same line with nothing but it to see, so its tip
        // opens on hover, a tap, or focus from Right, without opening the Thread.
        <div className="pointer-events-none absolute inset-0 flex items-center gap-2 px-2.5">
          <span className="flex-1" />
          <Tip label={<AlsoUsed more={providers.more} alone={!providers.shown.length} />} side="right" openOnClick>
            <button
              ref={actionRef}
              type="button"
              tabIndex={-1}
              data-more=""
              aria-label={`+${providers.more.length}, ${providers.shown.length ? 'also used' : 'models used'}: ${providers.more.map(brandName).join(', ')}`}
              className={cn(
                MORE_PILL,
                'pointer-events-auto relative text-transparent pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3',
              )}
            >
              +{providers.more.length}
            </button>
          </Tip>
          <span aria-hidden="true" className="invisible flex min-w-6 shrink-0 items-center justify-end">
            <RowState session={s} unread={unread} />
          </span>
        </div>
      )}
    </div>
  );

  return (
    <div {...context.shell}>
      {row}
      {context.menu(<ContextActions items={items} />)}
    </div>
  );
});
