// What Home says beside the list of threads (DESIGN.md Home and Search): the way to a new thread, what needs the owner,
// what works, and what ended, each with its own words.
import type { RowButtons, RowLine, RowWords } from '@nodaic/ui';
import { CheckCheck } from 'lucide-react';
import { memo, useId, useMemo, type ReactNode } from 'react';
import type { CustomModel, Doing, Project, SessionSummary } from '../../api';
import type { askedRow } from '../../lib/askWords';
import { cn } from '../../lib/cn';
import { useLastReplies } from '../../lib/lastReplies';
import { usePage } from '../../lib/page';
import { plural } from '../../lib/plural';
import { rowReason } from '../../lib/rowReason';
import { rowWide } from '../../lib/rowWide';
import { canSettle, endedUnread, isWorkingThread, needsYouNow, newTaskProject, taskStatus } from '../../lib/tasks';
import type { Only } from '../../lib/useListView';
import { Dot, LineCounts, ProjectBadge, TaskTitle, type Tone } from '../common/status';
import type { WorkspaceActions } from '../sidebar/controls';
import type { ThreadList } from '../sidebar/useThreadList';
import { mayPutAway, useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Since } from '../ui/since';
import type { useMarkRead } from './HomeHead';

/** So many threads that ended stand here. The list has all of them. */
const ENDED = 8;
/** And so many older ones, after the new ones. */
const OLDER = 5;

/** The threads of each part, in the order of the list. */
export function newsOf(active: readonly SessionSummary[], only: Only, stays: ReadonlySet<string>) {
  const needs = active.filter((s) => needsYouNow(s) || stays.has(s.id));
  const rest = active.filter((s) => !needs.includes(s));
  const works = rest.filter(isWorkingThread);
  const ended = rest.filter((s) => !works.includes(s) && !s.not_started && taskStatus(s, false).label !== 'Idle');
  const fresh = ended.filter(endedUnread).slice(0, ENDED);
  return {
    needs,
    works,
    fresh,
    ready: only === 'settle' ? ended.filter(canSettle) : [],
    older: ended.filter((s) => !endedUnread(s)).slice(0, OLDER),
  };
}
export type News = ReturnType<typeof newsOf>;

const TONES: Readonly<Record<string, string>> = {
  attention: 'text-attention',
  danger: 'text-error',
  success: 'text-success',
  work: 'text-activity',
  added: 'text-success',
  removed: 'text-error',
};

const Words = ({ of }: Readonly<{ of: string | RowWords }>) =>
  typeof of === 'string' ? (
    of
  ) : (
    <span className={cn(of.tone && TONES[of.tone], of.strong && 'font-medium', of.code && 'font-mono text-caption')}>
      {of.text}
    </span>
  );
const Line = ({ of }: Readonly<{ of: RowLine }>) =>
  typeof of === 'string' ? of : of.map((part, at) => <Words key={at} of={part} />);

interface Facts {
  projectOf: ReadonlyMap<string, Project>;
  customModels: readonly CustomModel[];
  doing: Readonly<Record<string, Doing>>;
  asked: typeof askedRow | undefined;
  fits: number;
  buttonsOf: (id: string) => RowButtons;
  onButton: (value: string, id: string) => boolean;
}

function Part({
  title,
  tone,
  count,
  some = false,
  end,
  children,
}: Readonly<{ title: string; tone: Tone; count: number; some?: boolean; end?: ReactNode; children: ReactNode }>) {
  if (!count) return null;
  return (
    <section aria-label={title}>
      <div className="mb-1.5 flex min-h-7 items-center gap-2">
        <Dot tone={tone} />
        <h2 className="text-ui font-semibold text-ink">
          {title} {!some && <span className="font-normal text-muted tabular-nums">{count}</span>}
        </h2>
        {end}
      </div>
      <ul className="divide-y divide-hairline rounded-[var(--nd-radius-l)] border border-hairline bg-[var(--nd-main-card)]">
        {children}
      </ul>
    </section>
  );
}

/** One thread. A press anywhere in it opens it, but for its own buttons. */
function Thread({
  s,
  project,
  buttons,
  onButton,
  words,
  high = false,
  children,
}: Readonly<{
  s: SessionSummary;
  project?: Project;
  buttons: RowButtons;
  onButton: (value: string, id: string) => void;
  words: ReactNode;
  /** The words have a line of their own, and all of them show. */
  high?: boolean;
  children?: ReactNode;
}>) {
  const { select } = useTaskActions();
  const name = useId();
  return (
    <li className="relative flex min-w-0 items-center gap-3 px-3.5 py-2 first:rounded-t-[var(--nd-radius-l)] last:rounded-b-[var(--nd-radius-l)] hover:bg-[var(--nd-fill)]">
      {project && <ProjectBadge badge={project.badge} size="m" className={cn(high && 'self-start')} />}
      <div className={cn('flex min-w-0 flex-1 gap-x-3', high ? 'flex-col gap-y-0.5' : 'items-baseline')}>
        <span className="flex max-w-full min-w-0 shrink-0 items-baseline gap-2">
          <button
            type="button"
            id={name}
            className="min-w-0 truncate text-left font-medium text-ink outline-hidden after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus"
            onClick={() => select(s.id)}
          >
            <TaskTitle session={s} />
          </button>
          {high && <span className="shrink-0 text-caption text-muted">{project?.name}</span>}
        </span>
        <span className={cn('min-w-0 text-ui text-muted', high ? '[overflow-wrap:anywhere]' : 'flex-1 truncate')}>
          {words}
        </span>
      </div>
      {children}
      <span className="w-9 shrink-0 text-right text-caption text-muted tabular-nums">
        <Since at={s.updated_at} />
      </span>
      {typeof buttons === 'string' ? (
        <span role="status" className="shrink-0 text-ui text-muted">
          {buttons}
        </span>
      ) : (
        !!buttons?.length && (
          <span className="relative flex shrink-0 gap-1.5">
            {buttons.map(({ value, label, icon, primary, off }) => (
              <Button
                key={value}
                size="sm"
                aria-describedby={name}
                variant={primary ? 'primary' : 'secondary'}
                disabled={off !== undefined}
                title={off || undefined}
                onClick={() => onButton(value, s.id)}
              >
                {icon}
                {label}
              </Button>
            ))}
          </span>
        )
      )}
    </li>
  );
}

const SETTLE: RowButtons = [{ value: 'settle', label: 'Settle', icon: <CheckCheck /> }];

export const HomeNews = memo(function HomeNews({
  news: { needs, works, fresh, ready, older },
  facts,
  list: { projects, sessions, chosen },
  actions: { onNewTask },
  read,
  ready: starts,
  children,
}: Readonly<{
  news: News;
  facts: Facts;
  list: ThreadList;
  actions: WorkspaceActions;
  read: ReturnType<typeof useMarkRead>;
  /** The providers are known, so a thread can start. */
  ready: boolean;
  /** What stands below the threads. */
  children?: ReactNode;
}>) {
  const { projectOf, customModels, doing, asked, fits, buttonsOf, onButton } = facts;
  const background = usePage((s) => s.modelCalls?.background ?? 0);
  const ended = useMemo(() => [...ready, ...fresh, ...older], [ready, fresh, older]);
  const said = useLastReplies(ended);
  const project = newTaskProject(projects, sessions, chosen?.id ?? null, null);
  const linesOf = (s: SessionSummary) =>
    rowWide(s, rowReason(s, !!s.unread, doing[s.id], customModels), { asked: asked?.(s, fits)?.lines }).lines ?? [];
  const row = (s: SessionSummary) => ({ s, project: projectOf.get(s.project_id), onButton });
  const over = (s: SessionSummary) => (
    <Thread
      key={s.id}
      {...row(s)}
      buttons={mayPutAway(s) ? SETTLE : undefined}
      words={said(s) ?? <Line of={linesOf(s)[0] ?? ''} />}
    >
      {!!s.diff?.files && (
        <span className="shrink-0 text-caption tabular-nums">
          <LineCounts additions={s.diff.additions} deletions={s.diff.deletions} />
        </span>
      )}
    </Thread>
  );
  return (
    <div className="flex max-w-[1400px] flex-col gap-6 px-8 pt-3 pb-8">
      <button
        type="button"
        disabled={!starts}
        aria-label={project ? `Write a new thread in ${project.name}` : 'Write a new thread'}
        className="flex cursor-text flex-col gap-7 rounded-[var(--nd-radius-l)] border border-hairline bg-[var(--nd-main-card)] px-4 pt-3.5 pb-3 text-left hover:border-[var(--nd-line-strong)]"
        onClick={onNewTask}
      >
        <span className="text-heading font-normal text-muted">What do you want to do?</span>
        <span className="flex items-center gap-2 text-ui text-muted">
          {project && <ProjectBadge badge={project.badge} />}
          <span className="min-w-0 truncate">{project?.name ?? 'Choose a project'}</span>
        </span>
      </button>
      <Part title="Needs you" tone="attention" count={needs.length}>
        {needs.map((s) => (
          <Thread
            key={s.id}
            {...row(s)}
            high
            buttons={buttonsOf(s.id)}
            words={linesOf(s).map((line, at) => (
              <span key={at} className="block">
                <Line of={line} />
              </span>
            ))}
          />
        ))}
      </Part>
      <Part
        title="Working"
        tone="accent"
        count={works.length}
        end={
          background > 0 && (
            <span className="text-caption text-muted">Background AI makes {plural(background, 'call')} now</span>
          )
        }
      >
        {works.map((s) => {
          const todos = doing[s.id]?.todos;
          return (
            <Thread key={s.id} {...row(s)} buttons={undefined} words={<Line of={linesOf(s)[0] ?? ''} />}>
              {!!todos?.total && (
                <span className="flex shrink-0 items-center gap-2 text-caption text-muted tabular-nums">
                  <span aria-hidden="true" className="h-1.5 w-24 overflow-hidden rounded-full bg-[var(--nd-fill)]">
                    <span
                      className="block h-full rounded-full bg-activity"
                      style={{ width: `${((todos.done ?? 0) / todos.total) * 100}%` }}
                    />
                  </span>
                  {todos.done ?? 0} of {todos.total}
                </span>
              )}
            </Thread>
          );
        })}
      </Part>
      <Part title="Can settle" tone="success" count={ready.length}>
        {ready.map(over)}
      </Part>
      <Part
        title="Finished since you left"
        tone="success"
        count={ready.length ? 0 : fresh.length}
        end={
          <Button size="xs" tone="neutral" className="ml-auto" onClick={read.markRead}>
            Mark {read.ended} as read
          </Button>
        }
      >
        {fresh.map(over)}
      </Part>
      <Part
        some
        title={fresh.length ? 'Before that' : 'Last finished'}
        tone="faint"
        count={ready.length ? 0 : older.length}
      >
        {older.map(over)}
      </Part>
      {children}
    </div>
  );
});
