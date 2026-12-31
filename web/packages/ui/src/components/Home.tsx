import { Row as ListRow, Card, Note, Heading as NdHeading } from '@nodaic/ui';
import { ChevronRight, CircleX, Clock3, FolderOpen, MessageCircleQuestion, SquarePen } from 'lucide-react';
import { createContext, Fragment, useContext, useMemo, useState, type ReactNode } from 'react';
import { readOnly, type CustomModel, type NextRun, type Project, type SessionSummary } from '../api';
import { cn } from '../lib/cn';
import { formatCredits } from '../lib/cost';
import { shipWords } from '../lib/ship';
import {
  byActivity,
  endedUnread,
  filteredProject,
  isWorkingThread,
  needKind,
  needsYouNow,
  outcomeFailures,
  reportedAbove,
  shownState,
  taskNeed,
  taskStatus,
} from '../lib/tasks';
import { comingTime, untilText } from '../lib/routines';
import { ALL_ROUTINES } from '../lib/useHashRoute';
import { LineCounts, Num, ProjectBadge, Sep, TaskTitle, TONE_TEXT, type Tone } from './common/status';
import { relTime, useMedia, useMinuteTick } from './common/primitives';
import { dateTime } from '../lib/clock';
import { HomeNotices } from './app/PageNotices';
import { Button } from './ui/button';
import { plural } from '../lib/plural';
import { statusLabel } from '../lib/words';
import { hintPath } from '../lib/filePaths';

export function Home({
  projects,
  sessions,
  filter = null,
  onShowAll,
  newTaskReady = true,
  onNewTask,
  onAddProject,
  onStartScratch,
  onSelect,
  onMarkRead,
  nextRuns = [],
  onRoutines,
  customModels,
}: Readonly<{
  projects: Project[];
  sessions: SessionSummary[];
  /** The sidebar's Project scope (one per shell): Home lists that Project alone, and says what needs you elsewhere. */
  filter?: string | null;
  /** Clears the sidebar's Project scope. */
  onShowAll?: () => void;
  newTaskReady?: boolean;
  onNewTask: () => void;
  onAddProject: () => void;
  /** Opens a new Thread draft in the built-in No Project (scratch) folder, when the service offers one. */
  onStartScratch?: (projectId: string) => void;
  onSelect: (id: string) => void;
  /** Marks these Threads as read, in every browser. */
  onMarkRead: (ids: string[]) => void;
  /** The routines' coming runs, soonest first, as the event stream tells them. */
  nextRuns?: readonly NextRun[];
  /** Opens the routines of a Project, or all of them (`ALL_ROUTINES`). */
  onRoutines?: (projectId: string) => void;
  /** Settings' custom models, so a failure on one is worded for its provider. */
  customModels?: readonly CustomModel[];
}>) {
  useMinuteTick();
  const phone = useMedia('(max-width: 639px)');
  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  // The sidebar's scope; a removed Project falls back to all of them, as the sidebar does.
  const scopedProject = filteredProject(projects, filter);

  // Active Threads only, newest first; Home shows what needs your action, what is ready and active budgets.
  const everywhere = useMemo(
    () =>
      sessions
        .filter((session) => !readOnly(session) && projectById.has(session.project_id))
        .map((session) => ({ session, project: projectById.get(session.project_id)! }))
        .sort((a, b) => byActivity(a.session, b.session)),
    [sessions, projectById],
  );
  const inScope = (row: Row) => !scopedProject || row.project.id === scopedProject.id;
  const active = everywhere.filter(inScope);
  const needs = active.filter(({ session }) => needsYouNow(session));
  // What the scope hides still needs you: the header's badges count it, and Home says where.
  const elsewhere = scopedProject ? everywhere.filter((row) => !inScope(row) && needsYouNow(row.session)) : [];
  // What finished unseen. A Thread that another one reports for has no row; marking the list read covers it too.
  const ended = active.filter(({ session }) => endedUnread(session));
  const ready = ended.filter(({ session }) => !reportedAbove(session, sessions));
  // With nothing to answer, Home says what goes on, what comes and what ended last. A Thread stands in one part alone.
  const quiet = !needs.length;
  const going = quiet ? active.filter(({ session }) => inProgress(session)) : [];
  const last = quiet
    ? active.filter(({ session }) => shownState(session) === 'completed' && !session.unread && !inProgress(session))
    : [];
  const coming = nextRuns
    .filter((run) => projectById.has(run.project_id) && (!scopedProject || run.project_id === scopedProject.id))
    .slice(0, QUIET_CAP);
  const budgets = active.filter(({ session }) => session.budget?.credits || session.budget?.quota_percent);
  const realProjects = useMemo(() => projects.filter((project) => !project.scratch), [projects]);
  const scratchProject = useMemo(() => projects.find((project) => project.scratch), [projects]);
  const projectCount = projectById.size;
  const hasTasks = sessions.some((session) => projectById.has(session.project_id));
  // Clean first run: no real projects added yet and no threads created yet (built-in No Project may exist).
  const firstRun = realProjects.length === 0 && !hasTasks;

  let title = 'Needs you';
  let introduction = '';
  if (!hasTasks) {
    title = 'Start your first thread';
    introduction = 'An agent works in the project that you choose.';
    if (projectCount === 1) introduction = `An agent works in ${[...projectById.values()][0].name}.`;
  } else if (!needs.length) {
    title = 'Nothing needs you';
    if (!scopedProject && ![ready, going, last].some((part) => part.length))
      introduction = 'Threads that ask you something or finish come here.';
  }
  // Only a chosen Project is named beside the headings.
  const where = scopedProject?.name ?? '';

  return (
    <OnPhone value={phone}>
      <section aria-label="Home" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        {/* Fills the pane (no centred column). Needs you is the page; only the clean first run is a centred launcher. */}
        <div
          className={cn(
            'w-full px-5 pb-12 min-[960px]:px-10',
            firstRun ? 'pt-16 min-[960px]:pt-24' : 'pt-3 min-[960px]:pt-6',
          )}
        >
          {firstRun ? (
            <div className="mx-auto flex max-w-[650px] flex-col gap-3">
              <HomeNotices />
              <NdHeading level={1} size="l">
                Start your first thread
              </NdHeading>
              <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-3">
                  <FolderOpen aria-hidden="true" className="size-4 shrink-0 text-accent" />
                  <div className="min-w-0">
                    <p className="text-ui font-semibold text-ink">Work in a project</p>
                    <p className="text-caption text-muted">Choose a folder on this host.</p>
                  </div>
                </div>
                <Button variant="primary" size="md" onClick={onAddProject}>
                  <FolderOpen aria-hidden="true" />
                  Open a project
                </Button>
              </Card>
              {scratchProject && onStartScratch && (
                <div className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-center gap-3">
                    <SquarePen aria-hidden="true" className="size-4 shrink-0 text-muted" />
                    <div className="min-w-0">
                      <p className="text-ui font-semibold text-ink">Use a scratch folder</p>
                      <p className="text-caption text-muted">Start with an empty folder of your own.</p>
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    size="md"
                    disabled={!newTaskReady}
                    onClick={() => onStartScratch(scratchProject.id)}
                  >
                    <SquarePen aria-hidden="true" />
                    Start without a project
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="mb-2.5 flex min-h-9 flex-wrap items-center gap-3 px-1 min-[960px]:mb-3.5 min-[960px]:px-2.5">
              <div className="flex min-w-0 flex-1 flex-col max-[960px]:basis-full min-[960px]:flex-row min-[960px]:items-baseline min-[960px]:gap-3">
                <NdHeading level={1} size="l">
                  {title}
                  {needs.length > 0 && (
                    <>
                      {' '}
                      <span className="font-medium text-muted tabular-nums">{needs.length}</span>
                    </>
                  )}
                </NdHeading>
                {(introduction || where) && <p className="text-caption text-muted">{introduction || where}</p>}
              </div>
              <HomeNotices />
              <Button variant="primary" size="lg" disabled={!newTaskReady} onClick={onNewTask}>
                <SquarePen aria-hidden="true" />
                New thread
              </Button>
            </div>
          )}

          {!firstRun && elsewhere.length > 0 && <Elsewhere rows={elsewhere} onShowAll={onShowAll} />}
          {!firstRun && needs.length > 0 && <NeedsYou rows={needs} onOpen={onSelect} customModels={customModels} />}
          {!firstRun && ready.length > 0 && (
            <Ready
              rows={ready}
              where={where}
              onOpen={onSelect}
              onMarkRead={() => onMarkRead(ended.map(({ session }) => session.id))}
            />
          )}
          {!firstRun && going.length > 0 && (
            <Part title="In progress" where={where}>
              <Rows
                rows={going.slice(0, QUIET_CAP * 2)}
                onOpen={onSelect}
                line={({ session }) => ({ text: progressText(session, customModels), tone: 'muted' })}
              />
            </Part>
          )}
          {!firstRun && last.length > 0 && (
            <Part title="Last finished" where={where}>
              <Rows rows={last.slice(0, QUIET_CAP)} onOpen={onSelect} line={readyLine} />
            </Part>
          )}
          {!firstRun && budgets.length > 0 && (
            <Part title="Budgets" where={where}>
              <Rows rows={budgets} onOpen={onSelect} line={({ session }) => budgetStatus(session.budget!)} />
            </Part>
          )}
          {!firstRun && onRoutines && (
            <Part
              title="Next routines"
              where={where}
              end={
                <Button size="sm" onClick={() => onRoutines(scopedProject?.id ?? ALL_ROUTINES)}>
                  {scopedProject ? 'Routines' : 'All routines'}
                </Button>
              }
            >
              {coming.length ? (
                <Card padding="none">
                  <ul className="p-1">
                    {coming.map((run) => {
                      const project = projectById.get(run.project_id)!;
                      return (
                        <HomeRow
                          key={run.routine_id}
                          leading={<ProjectBadge badge={project.badge} />}
                          title={<span className={ROW_TITLE}>{run.name}</span>}
                          project={project}
                          line={{
                            text: comingTime(run.at),
                            tone: 'muted',
                          }}
                          time={run.at}
                          when={untilText(run.at)}
                          onClick={() => onRoutines(project.id)}
                        />
                      );
                    })}
                  </ul>
                </Card>
              ) : (
                <p className="px-1 text-ui text-muted min-[960px]:px-2.5">No routine has a next run.</p>
              )}
            </Part>
          )}
        </div>
      </section>
    </OnPhone>
  );
}

/** How many rows a part of an idle Home shows; what goes on, twice as many. */
const QUIET_CAP = 3;

/** A Thread at work, or one that goes on by itself later: it waits to start, or for its next try. */
const inProgress = (s: SessionSummary) => isWorkingThread(s) || !!s.waiting || !!s.retry;

/** The state of a Thread in progress, with its subagents while it works and nothing else is to say. */
function progressText(s: SessionSummary, customModels?: readonly CustomModel[]): string {
  const { text } = taskStatus(s, false, undefined, customModels);
  return text === 'Working' && s.subagents_running ? `Working · ${plural(s.subagents_running, 'subagent')}` : text;
}

/** A part of Home under its heading: what goes on, what comes, what ended last, and the budgets. */
function Part({
  title,
  where,
  end,
  children,
}: Readonly<{ title: string; where: string; end?: ReactNode; children: ReactNode }>) {
  return (
    <section aria-label={title} className="mt-8">
      <div className="mb-1.5 flex items-center justify-between gap-3 px-1 min-[960px]:px-2.5">
        <NdHeading level={2} size="m">
          {title}
        </NdHeading>
        {end ?? (where && <p className="text-caption text-muted">{where}</p>)}
      </div>
      {children}
    </section>
  );
}

type Row = { session: SessionSummary; project: Project };
type Line = { text: ReactNode; tone: Tone; detail?: string; facts?: ReactNode };

/** The Needs you groups, in order. The heading says what a row owes, in the attention tone, so the row carries the request alone. */
const GROUPS = [
  { kind: 'answer', label: 'Answers', note: 'The agent asked you something' },
  { kind: 'permission', label: 'Permissions', note: 'Allow or deny one action' },
  // Needs you without a request: an error or interruption, a Ship that is stuck, or a Thread message held for your OK.
  { kind: 'other', label: 'Other', note: 'Stopped, stuck, or holding a message' },
] as const;

/** "4 need you in other projects · UAM Playground 2, ui-ledger 2", and the way back to every Project. */
function Elsewhere({ rows, onShowAll }: Readonly<{ rows: Row[]; onShowAll?: () => void }>) {
  const counts = new Map<string, { project: Project; n: number }>();
  for (const { project } of rows) {
    const count = counts.get(project.id) ?? { project, n: 0 };
    count.n++;
    counts.set(project.id, count);
  }
  return (
    <section aria-label="Needs you in other projects" className="mb-5.5">
      <Note tone="attention" className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1">
        <MessageCircleQuestion aria-hidden="true" className="size-4 shrink-0" />
        <p className="min-w-0 flex-1">
          <span className="font-medium">{`${rows.length} need${rows.length === 1 ? 's' : ''} you in other projects`}</span>
          {' · '}
          {[...counts.values()].map(({ project, n }) => `${project.name} ${n}`).join(', ')}
        </p>
        {onShowAll && (
          <Button variant="ghost" size="sm" onClick={onShowAll}>
            Show all projects
            <ChevronRight aria-hidden="true" />
          </Button>
        )}
      </Note>
    </section>
  );
}

/** Leading icon for an Other row: error for failed, warning for interrupted or held. */
function needLeading(session: SessionSummary): ReactNode {
  if (shownState(session) === 'failed') return <CircleX aria-hidden="true" className="size-4 shrink-0 text-error" />;
  return <Clock3 aria-hidden="true" className="size-4 shrink-0 text-warning" />;
}

/** Needs you, grouped by what you owe, each group in the list's order; a group without rows is not shown. */
function NeedsYou({
  rows,
  onOpen,
  customModels,
}: Readonly<{ rows: Row[]; onOpen: (id: string) => void; customModels?: readonly CustomModel[] }>) {
  return (
    <section aria-label="Needs you">
      {GROUPS.map(({ kind, label, note }) => {
        const owed = rows.filter(({ session }) => needKind(session) === kind);
        if (!owed.length) return null;
        // A glyph every row shares says nothing the heading does not: those rows lead with their Project, as Budgets.
        const mixed = kind === 'other' && new Set(owed.map(({ session }) => shownState(session) === 'failed')).size > 1;
        return (
          <section key={kind} aria-label={label} className="mt-5.5 first:mt-0">
            <div className="mb-1.5 flex items-baseline gap-2 px-1 text-caption min-[960px]:px-2.5">
              <h2 className="font-semibold text-attention">
                {label} <span className="font-medium text-muted tabular-nums">{owed.length}</span>
              </h2>
              <p className="text-muted">{note}</p>
            </div>
            <Rows
              rows={owed}
              onOpen={onOpen}
              leading={mixed ? ({ session }) => needLeading(session) : undefined}
              line={(row) => needLine(row, customModels)}
            />
          </section>
        );
      })}
    </section>
  );
}

/** What a Needs you row says under its title: the request alone, else (nothing asked) the Thread's status. */
function needLine({ session }: Row, customModels?: readonly CustomModel[]): Line {
  const need = taskNeed(session);
  const text = need?.text ?? taskStatus(session, !!session.unread, undefined, customModels).text;
  // A permission's command or path under it, a path relative to the Thread's folder.
  const detail = need?.detail && (hintPath(need.detail, session.workdir) ?? need.detail);
  return { text: text.charAt(0).toUpperCase() + text.slice(1), tone: 'muted', ...(detail ? { detail } : {}) };
}

/** The rows Ready for you shows before "Show all": what a low window (600px) or a phone holds, and a tall window. */
const READY_CAP = { low: 6, tall: 12 };

/** Ready for you: what finished while no page showed it, newest first, so it is also the summary of a night's work. */
function Ready({
  rows,
  where,
  onOpen,
  onMarkRead,
}: Readonly<{ rows: Row[]; where: string; onOpen: (id: string) => void; onMarkRead: () => void }>) {
  const [all, setAll] = useState(false);
  const cap = useMedia('(min-width: 960px) and (min-height: 800px)') ? READY_CAP.tall : READY_CAP.low;
  // One more than the cap shows too: the button would take the room of the row it hides.
  const capped = rows.length > cap + 1;
  return (
    <section aria-label="Ready for you" className="mt-8">
      <div className="mb-1.5 flex min-h-7 items-center gap-2 px-1 min-[960px]:px-2.5">
        <NdHeading level={2} size="m">
          Ready for you <span className="font-medium text-muted tabular-nums">{rows.length}</span>
        </NdHeading>
        {where && <p className="min-w-0 truncate text-caption text-muted">{where}</p>}
        <Button variant="ghost" size="sm" className="ml-auto" tone="neutral" onClick={onMarkRead}>
          Mark all as read
        </Button>
      </div>
      <Rows rows={capped && !all ? rows.slice(0, cap) : rows} onOpen={onOpen} line={readyLine} />
      {capped && (
        <Button variant="ghost" size="sm" className="mt-1" tone="neutral" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all (${rows.length})`}
        </Button>
      )}
    </section>
  );
}

/**
 * A Ready for you row: how the turn ended, then what must not be cut with a long outcome line: failed tests, the files
 * the Thread changed and its merge request. Each is said once, so the outcome line leaves out what the facts say.
 */
function readyLine({ session }: Row): Line {
  const { diff, merge_request: mr, outcome } = session;
  const failures = outcomeFailures(outcome);
  const said = (outcome ?? '')
    .split('; ')
    .filter((part) => !(diff?.files && /^\d+ files? changed$/.test(part)) && !outcomeFailures(part))
    .join('; ');
  const status = taskStatus(session, false);
  const requestState = mr?.draft && mr.state === 'opened' ? 'draft' : statusLabel(mr?.state ?? '');
  const request = (session.ship ? shipWords(session.ship) : requestState).toLowerCase();
  const text = status.label === 'Finished' && !session.budget?.reached ? said || 'Finished' : status.text;
  return {
    text: text.charAt(0).toUpperCase() + text.slice(1),
    tone: 'muted',
    facts: (failures || !!diff?.files || mr) && (
      <>
        {failures && (
          <span className="text-error">
            <Sep />
            {failures}
          </span>
        )}
        {!!diff?.files && (
          <span>
            <Sep />
            {plural(diff.files, 'file')} <LineCounts additions={diff.additions} deletions={diff.deletions} />
          </span>
        )}
        {mr && (
          <span>
            <Sep />
            MR !{mr.iid} {request}
          </span>
        )}
      </>
    ),
  };
}

/** A Thread budget in a few words: reached, else what is spent of each limit set. */
function budgetStatus(b: NonNullable<SessionSummary['budget']>): { text: ReactNode; tone: Tone } {
  if (b.reached) return { text: 'Budget reached', tone: 'warning' };
  const parts: ReactNode[] = [];
  if (b.credits)
    parts.push(
      <>
        <Num value={b.spent} format={formatCredits} /> of <Num value={b.credits} format={formatCredits} /> AI credits
      </>,
    );
  if (b.quota_percent)
    parts.push(
      <>
        quota {b.quota_used === undefined ? 'not read yet' : `${formatCredits(b.quota_used)}%`} of {b.quota_percent}%
      </>,
    );
  return {
    text: parts.map((part, i) => (
      <Fragment key={i}>
        {i > 0 && ' · '}
        {part}
      </Fragment>
    )),
    tone: 'muted',
  };
}

const ROW_TITLE = 'min-w-0 truncate';

/** A Home list: a Thread per row inside a raised surface, opening it, with its Project's badge or `leading` before it. */
function Rows({
  rows,
  onOpen,
  leading,
  line,
}: Readonly<{
  rows: Row[];
  onOpen: (id: string) => void;
  leading?: (row: Row) => ReactNode;
  line: (row: Row) => Line;
}>) {
  return (
    <Card padding="none">
      <ul className="p-1">
        {rows.map((row) => {
          const { session, project } = row;
          const badge = <ProjectBadge badge={project.badge} />;
          return (
            <HomeRow
              key={session.id}
              leading={leading ? leading(row) : badge}
              badge={leading && <ProjectBadge badge={project.badge} className="mx-0" />}
              title={<TaskTitle session={session} className={ROW_TITLE} />}
              project={project}
              line={line(row)}
              time={session.updated_at}
              when={relTime(session.updated_at)}
              onClick={() => onOpen(session.id)}
            />
          );
        })}
      </ul>
    </Card>
  );
}

/** Read once for all rows. */
const OnPhone = createContext(false);

/**
 * Title and Project on one line, `line` on one line under it with its `facts` beside it, the time and chevron opposite.
 * Under 960px nothing hovers, so the Project moves into the second line, which wraps to two, and the facts take a line
 * of their own. A phone has no room for the chevron.
 */
function HomeRow({
  leading,
  badge,
  title,
  project,
  line: shown,
  time,
  when,
  onClick,
}: Readonly<{
  leading: ReactNode;
  /** The Project's badge beside its name, when another glyph leads the row. */
  badge?: ReactNode;
  title: ReactNode;
  project: Project;
  line: Line;
  /** The row's moment, and the words for it. */
  time: string;
  when: string;
  onClick: () => void;
}>) {
  const phone = useContext(OnPhone);
  const place = (
    <>
      <Sep />
      {project.name}
    </>
  );
  return (
    <li className="max-[959px]:py-1">
      <ListRow
        size="large"
        wrap
        arrow={!phone}
        center={!phone}
        mark={<span className="flex w-6 justify-center">{leading}</span>}
        detail={
          <span className="flex min-w-0 flex-col min-[960px]:flex-row min-[960px]:items-baseline min-[960px]:gap-3">
            <span
              title={typeof shown.text === 'string' ? shown.text : undefined}
              className={cn('line-clamp-2 min-w-0 min-[960px]:block min-[960px]:truncate', TONE_TEXT[shown.tone])}
            >
              <span className="text-muted min-[960px]:hidden">
                {place}
                <span aria-hidden="true" className="mx-1.5">
                  ·
                </span>
              </span>
              <Sep />
              {shown.text}
            </span>
            {shown.facts && (
              <span className="flex shrink-0 flex-wrap items-baseline gap-x-3 tabular-nums">{shown.facts}</span>
            )}
          </span>
        }
        below={
          shown.detail ? (
            <span title={shown.detail} className="block truncate font-mono text-caption text-muted">
              {shown.detail}
            </span>
          ) : undefined
        }
        end={
          <time dateTime={time} title={dateTime(time)}>
            <Sep />
            {when}
          </time>
        }
        onClick={onClick}
      >
        <span className="flex min-w-0 items-center gap-2 font-medium">
          {title}
          <span className="hidden min-w-0 shrink-[10] items-center gap-1 truncate text-meta font-normal text-muted min-[960px]:inline-flex">
            {badge}
            <span className="truncate">{place}</span>
          </span>
        </span>{' '}
      </ListRow>
    </li>
  );
}
