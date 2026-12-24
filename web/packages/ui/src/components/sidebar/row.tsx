import { Check, CheckCheck, GitBranch } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { readOnly, taskName, type CustomModel, type Project, type SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { formatCredits, lineCountsText } from '../../lib/cost';
import type { BrandUse } from '../../lib/models';
import { putAwayWork, taskStatus } from '../../lib/tasks';
import { InlineName, dateTime } from '../common/primitives';
import { ProjectBadge, TaskTitle } from '../common/status';
import { ModelIcon } from '../ModelIcon';
import { canRename, taskMenuItems, useTaskActions } from '../taskActions';
import { Button, rowClass as baseRowClass } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { uamText } from '../ui/uam';
import { DraftMark } from './draftMark';
import { NAV, navRows } from './keys';
import {
  brandName,
  CARD_BRANDS,
  MORE_PILL,
  rowBrands,
  RowState,
  rowState,
  TaskRowContent,
  threadRowClass,
  type RowLine,
} from './rowContent';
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
  place,
  foreign = false,
  parts,
  waiting = 0,
  closed = false,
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
  /** Its place in the list, and as the head of a card its children (RowLine), each a plain value for the memo. */
  place: RowLine['place'];
  foreign?: boolean;
  parts?: string;
  waiting?: number;
  closed?: boolean;
  tabStop: boolean;
  /** Settings' custom models: a failed turn on one names its cause in that provider's words. */
  customModels: readonly CustomModel[];
  /** Settings' Show provider icons on Threads. */
  providerIcons: boolean;
}>) {
  const a = useTaskActions();
  const line: RowLine = { place, foreign, group: parts === undefined ? undefined : { parts, waiting, closed } };
  const twoLines = place === 'list' || !!line.group;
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
  const providers = providerIcons && !compact ? rowBrands(s, line, rowState(s, unread)) : null;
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
      threadRowClass(line),
      selected ? selectedRow : 'group-hover/row:bg-fill-hover',
      readOnly(s) && !selected ? 'text-muted' : 'text-ink',
    );
  }

  const row = (
    <div
      ref={rowRef}
      data-task-row={s.id}
      data-unread={unread || undefined}
      className={compact ? undefined : 'group/row relative'}
    >
      {renaming ? (
        // Not a button while the input is inside: interactive content cannot nest in one.
        <div className={cn(rowClass, line.group && 'pr-10 pointer-coarse:pr-12')}>
          <ProjectBadge
            badge={project.badge}
            className={!compact && twoLines ? 'size-6.5 rounded-xs text-display-sm' : undefined}
          />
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
                line={line}
                named={named}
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
            className={cn(
              'pointer-events-none absolute right-1.5 text-muted opacity-0 after:inset-0 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100 pointer-coarse:after:inset-0',
              // Over the time; on a card beside its chevron.
              line.group ? 'top-4 right-9 pointer-coarse:right-11' : twoLines ? 'top-1' : 'inset-y-0 my-auto',
            )}
            onClick={settle.onSelect}
          >
            <SettleIcon aria-hidden="true" />
          </Button>
        </Tip>
      )}
      {providers && providers.more.length > 0 && !renaming && (
        // A sibling of the row button, laid over the row's own +N: the same line with nothing but it to see, so its tip
        // opens on hover, a tap, or focus from Right, without opening the Thread.
        <div
          className={cn(
            'pointer-events-none absolute inset-x-0 flex items-center gap-2 px-2.5',
            // The marks end the second line of a row that has two.
            twoLines ? 'top-[27px] h-[18px]' : 'inset-y-0',
            line.group && ['top-7 pr-14.5 pointer-coarse:pr-17.5', CARD_BRANDS],
          )}
        >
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
          {!twoLines && (
            <span aria-hidden="true" className="invisible flex min-w-6 shrink-0 items-center justify-end">
              <RowState session={s} state={rowState(s, unread)} glyphs={place !== 'child'} />
            </span>
          )}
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
