import { useApi } from '../ApiContext';
import { ChevronRight, Clock, Ellipsis, History, Pause, Pencil, Play, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  describeError,
  offers,
  modelCatalog,
  resolveTaskDefaults,
  type Project,
  type Routine,
  type RoutineInput,
  type RoutineRun,
  type SessionSummary,
  type ThreadPlace,
} from '../api';
import { cn } from '../lib/cn';
import { modelChoices } from '../lib/models';
import {
  EVENT_KINDS,
  ROUTINE_MODES,
  SCHEDULE_KINDS,
  TRIGGER_LABEL,
  WEEKDAYS,
  clockText,
  describeSchedule,
  doneRun,
  doneText,
  isEvent,
  outcomeLabel,
  outcomeTone,
  placeLabel,
  autopilotHint,
  routineModeLabel,
  runTime,
  scheduleOf,
  untilText,
  weekTime,
  type OutcomeTone,
  type RoutineMode,
  type ScheduleKind,
} from '../lib/routines';
import {
  BAR_BOX,
  Note,
  ProjectBadge,
  ScrollSentinel,
  Skeleton,
  VIEW_BAR,
  timeAgo,
  useApp,
  useMinuteTick,
  useScrolled,
} from './common';
import { RISKS } from './composer/shared';
import { DraftPlaceFoot } from './PlacePicker';
import { RoutinesProjectPicker } from './ProjectPicker';
import { Field, choiceLabel } from './TaskDefaults';
import { Button } from './ui/button';
import { Chip } from './ui/chip';
import { Collapse, usePresence } from './ui/collapse';
import { AlertDialog, Dialog, useConfirm } from './ui/dialog';
import { Input } from './ui/input';
import { Menu, type ActionItem } from './ui/menu';
import { Segmented } from './ui/segmented';
import { Select } from './ui/select';
import { Switch } from './ui/switch';
import { Textarea } from './ui/textarea';
import { Tip } from './ui/tooltip';

/** How often the open view reads the routines again, for next runs and outcomes. */
const POLL_MS = 5000;

const TONE: Record<OutcomeTone, string> = {
  accent: 'text-activity',
  attention: 'text-attention',
  error: 'text-error',
  warning: 'text-warning',
  muted: 'text-muted',
  ink: 'text-ink',
};

/**
 * Routines (docs/guide/agents-and-automation.md, Routines): a view in the main pane like Settings. `#routines` lists every
 * Project's routines, one card per Project; the header's Project filter narrows it to one, `#routines=<project>`. Each
 * routine is a row with its schedule, next run and last outcome, Run now and a menu (Pause or Resume, Edit, History,
 * Delete); a press on it opens its limits, place, prompt and run history. Each run is a normal Task in the Project.
 */
export function RoutinesView({
  leading,
  newRoutineRequest = 0,
  projects,
  scope,
  onScope,
  sessions,
  onOpenTask,
  onClose,
}: Readonly<{
  leading?: React.ReactNode;
  newRoutineRequest?: number;
  projects: Project[];
  /** The Project the view is filtered to; null lists every Project. */ scope: string | null;
  onScope: (id: string | null) => void;
  sessions: SessionSummary[];
  onOpenTask: (id: string) => void;
  onClose: () => void;
}>) {
  const api = useApi();
  const [routines, setRoutines] = useState<Routine[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ routine?: Routine; project?: Project } | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [scrolled, sentinel] = useScrolled();
  const removal = useConfirm<Routine>();
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const project = scope ? projects.find((p) => p.id === scope) : undefined;

  const [tick, setTick] = useState(0);
  const load = () => setTick((n) => n + 1);

  // One list for every Project, filtered here; read again every few seconds while the page is visible.
  useEffect(() => {
    let current = true;
    api
      .allRoutines()
      .then((res) => {
        if (!current) return;
        setRoutines(res.routines);
        setLoadError(null);
      })
      .catch((e: unknown) => current && setLoadError(describeError(e)));
    return () => {
      current = false;
    };
  }, [api, tick]);
  useEffect(() => {
    const timer = window.setInterval(() => document.visibilityState === 'visible' && setTick((n) => n + 1), POLL_MS);
    return () => window.clearInterval(timer);
  }, []);

  const put = (r: Routine) =>
    setRoutines((list) =>
      (list ?? []).some((x) => x.id === r.id) ? (list ?? []).map((x) => (x.id === r.id ? r : x)) : [...(list ?? []), r],
    );
  const edit = (routine?: Routine, target?: Project) => {
    setEditing({ routine, project: target ?? (routine ? projects.find((p) => p.id === routine.project_id) : project) });
    setEditOpen(true);
  };
  // Sidebar New can request the editor again while this view is already open.
  const [handledRequest, setHandledRequest] = useState(0);
  if (handledRequest !== newRoutineRequest) {
    setHandledRequest(newRoutineRequest);
    if (newRoutineRequest) edit();
  }

  async function remove() {
    const r = removal.target;
    if (!r) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      await api.deleteRoutine(r.id);
      setRoutines((list) => (list ?? []).filter((x) => x.id !== r.id));
      removal.close();
    } catch (e) {
      setRemoveError(describeError(e));
    } finally {
      setRemoving(false);
    }
  }

  const rows = (of: Routine[], heading: 'h2' | 'h3', className?: string) => (
    <ul className={cn('flex flex-col divide-y divide-hairline', className)}>
      {of.map((r) => (
        <li key={r.id}>
          <RoutineRow
            routine={r}
            heading={heading}
            scratch={projects.find((p) => p.id === r.project_id)?.scratch}
            sessions={sessions}
            onChange={put}
            onEdit={() => edit(r)}
            onDelete={() => {
              setRemoveError(null);
              removal.ask(r);
            }}
            onOpenTask={onOpenTask}
          />
        </li>
      ))}
    </ul>
  );
  // The filtered Project's routines, or every listed Project's in the sidebar's order.
  const groups = projects
    .filter((p) => !project || p.id === project.id)
    .map((p) => ({ project: p, routines: (routines ?? []).filter((r) => r.project_id === p.id) }))
    .filter((g) => g.routines.length > 0);

  let body: React.ReactNode;
  if (routines === null && loadError) {
    body = (
      <div className="flex flex-col items-start gap-2">
        <Note tone="error" role="alert">
          Could not load the routines: {loadError}
        </Note>
        <Button variant="secondary" onClick={load}>
          Retry
        </Button>
      </div>
    );
  } else if (routines === null) {
    body = (
      <section aria-busy="true" className="rounded-lg bg-raised p-5 shadow-raised">
        <Skeleton label="Loading routines…" rows={3} />
      </section>
    );
  } else if (groups.length === 0) {
    body = (
      <section className="flex flex-col items-start gap-3 rounded-lg bg-raised p-5 shadow-raised">
        <h2 className="text-title text-ink">No routines yet</h2>
        <p className="max-w-3xl text-ui text-body">
          Start a thread on a schedule, for example weekdays at {clockText('09:00')} to check dependencies.
        </p>
        <Button variant="primary" onClick={() => edit()}>
          <Plus />
          New routine
        </Button>
      </section>
    );
  } else if (project) {
    body = <div className={CARD}>{rows(groups[0].routines, 'h2')}</div>;
  } else {
    body = groups.map((g) => (
      <section key={g.project.id} aria-labelledby={`routines-${g.project.id}`} className={CARD}>
        <div className="flex min-w-0 items-center gap-2 py-2 pr-4 pl-4">
          <ProjectBadge badge={g.project.badge} className="shrink-0" />
          <h2 id={`routines-${g.project.id}`} className="min-w-0 truncate text-title text-ink">
            {g.project.name}
          </h2>
          <span className="text-caption tabular-nums text-muted">{g.routines.length}</span>
          <span className="flex-1" />
          <Tip label={`New routine in ${g.project.name}`}>
            <Button
              size="icon"
              variant="subtle"
              aria-label={`New routine in ${g.project.name}`}
              className="text-muted"
              onClick={() => edit(undefined, g.project)}
            >
              <Plus />
            </Button>
          </Tip>
        </div>
        {rows(g.routines, 'h3', 'border-t border-hairline')}
      </section>
    ));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col animate-rise">
      <header className={VIEW_BAR} data-scrolled={scrolled || undefined}>
        <div className={BAR_BOX}>
          {leading}
          <Clock aria-hidden="true" className="size-4 shrink-0 text-muted max-sm:hidden" />
          <h1 className="shrink-0 text-title text-ink">Routines</h1>
          <RoutinesProjectPicker projects={projects} value={project?.id ?? null} onPick={onScope} />
          <span className="flex-1" />
          {loadError && routines !== null && (
            <Tip label={`Could not refresh: ${loadError}`}>
              <span className="text-caption text-warning">Not refreshed</span>
            </Tip>
          )}
          {groups.length > 0 && (
            <Button variant="secondary" aria-label="New routine" onClick={() => edit()}>
              <Plus />
              <span className="max-[480px]:hidden">New routine</span>
            </Button>
          )}
          <Tip label="Close routines">
            <Button size="icon-md" aria-label="Close routines" className="text-muted" onClick={onClose}>
              <X />
            </Button>
          </Tip>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain">
        <ScrollSentinel sentinelRef={sentinel} />
        <div className="flex w-full min-w-0 flex-col gap-4 px-4 py-4 md:px-6">{body}</div>
      </div>
      {editing && (
        <RoutineDialog
          key={editing.routine?.id ?? `new:${editing.project?.id ?? ''}`}
          open={editOpen}
          projects={projects}
          project={editing.project}
          routine={editing.routine}
          onClose={() => setEditOpen(false)}
          onClosed={() => setEditing(null)}
          onSaved={put}
        />
      )}
      <AlertDialog
        {...removal.props}
        title={`Delete ${removal.target?.name ?? 'this routine'}?`}
        description="It stops running and its run history goes with it. The threads its runs started stay."
        confirmLabel="Delete routine"
        busy={removing}
        onConfirm={() => void remove()}
      >
        {removeError && (
          <Note tone="error" role="alert" className="mt-3">
            {removeError}
          </Note>
        )}
      </AlertDialog>
    </div>
  );
}

/** The browser's date of tomorrow, as a date field writes it. */
function tomorrow(): string {
  const d = new Date();
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + 1)).toISOString().slice(0, 10);
}

/** The card a Project's routines share, one row each. */
const CARD = '@container overflow-hidden rounded-lg bg-raised shadow-raised';

/** One routine: a two-line row whose press opens the rest of it, its limits, place, prompt and runs, in place. */
function RoutineRow({
  routine: r,
  heading: Heading,
  scratch,
  sessions,
  onChange,
  onEdit,
  onDelete,
  onOpenTask,
}: Readonly<{
  routine: Routine;
  /** h3 under a Project's heading. */ heading: 'h2' | 'h3';
  /** The routine is No Project's: each run gets a new folder. */
  scratch?: boolean;
  sessions: SessionSummary[];
  onChange: (r: Routine) => void;
  onEdit: () => void;
  onDelete: () => void;
  onOpenTask: (id: string) => void;
}>) {
  const api = useApi();
  const { meta, settings } = useApp();
  useMinuteTick();
  const [busy, setBusy] = useState<'run' | 'pause' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const details = usePresence(open);
  const history = useRef<HTMLOListElement>(null);
  // A one-time routine that is done says how it went in place of its schedule, a skip with its reason.
  const done = doneRun(r);
  const unrun = done?.outcome === 'skipped' ? done : undefined;
  // The last run is the newest that started a Task (or tried to); a newer skip shows under the row.
  const last = r.runs.find((run) => run.outcome !== 'skipped') ?? r.runs.find((run) => run !== unrun);
  const skip = r.runs[0] !== last && r.runs[0] !== unrun ? r.runs[0] : undefined;
  const lastState = last?.task_id ? sessions.find((s) => s.id === last.task_id)?.state : undefined;
  const model = modelCatalog(meta, r.provider).find((m) => m.id === r.model)?.name ?? r.model;
  // A mode that asks for attention is a mark beside the name, and is not said again after the model.
  const marked = r.mode === 'yolo' || r.autopilot;
  // The composer's shield for the same permission.
  const Shield = RISKS[(r.mode === 'yolo' ? 2 : 0) + (r.autopilot ? 1 : 0)].Icon;
  // What a run has of the owner's own: only what is on in Settings too.
  const devices = [
    settings.my_computer && r.my_computer && 'My computer',
    settings.my_browser && r.my_browser && 'My browser',
  ].filter(Boolean);
  const titleId = `routine-${r.id}-title`;
  const detailsId = `routine-${r.id}-details`;
  // Closed, a line is cut to keep every row two lines high; open, it shows whole.
  const line = open ? '[overflow-wrap:anywhere]' : 'truncate';

  async function act(kind: 'run' | 'pause', call: () => Promise<Routine>) {
    setBusy(kind);
    setError(null);
    try {
      onChange(await call());
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  let next: string;
  if (isEvent(r.schedule.kind)) {
    if (!settings.routine_events) next = 'Off: turn on Event triggers for routines in Settings';
    else next = r.enabled ? 'Checked every 5 minutes' : 'Not checked';
  } else if (r.done_run) {
    next = unrun?.reason ?? 'Once';
  } else {
    next = r.enabled && r.next_run ? `Next ${untilText(r.next_run)} · ${weekTime(r.next_run)}` : 'No next run';
  }

  const items: ActionItem[] = [
    {
      key: 'pause',
      label: r.enabled ? 'Pause' : 'Resume',
      icon: r.enabled ? <Pause /> : <Play />,
      disabled: !!busy || !!r.done_run,
      reason: r.done_run ? 'Done. Edit it to set a new time' : undefined,
      onSelect: () => void act('pause', () => api.updateRoutine(r.id, { enabled: !r.enabled })),
    },
    { key: 'edit', label: 'Edit', icon: <Pencil />, onSelect: onEdit },
    {
      key: 'history',
      label: 'History',
      icon: <History />,
      disabled: r.runs.length === 0,
      reason: 'Not run yet',
      takesFocus: true,
      onSelect: () => {
        flushSync(() => setOpen(true));
        history.current?.focus();
      },
    },
    { key: 'delete', label: 'Delete', icon: <Trash2 />, separator: true, onSelect: onDelete },
  ];

  return (
    <section aria-labelledby={titleId}>
      {/* The name's button covers the row (its `after:`), so a press anywhere on it opens the details; Run now and the menu sit over it. */}
      <div className="relative flex flex-col gap-x-5 gap-y-2 px-4 py-3 hover:bg-fill-hover @2xl:grid @2xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto]">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <Heading className="flex min-w-0">
              <button
                type="button"
                aria-expanded={open}
                aria-controls={details.mounted ? detailsId : undefined}
                className="flex min-w-0 items-center gap-2 text-left text-ui font-semibold text-ink after:absolute after:inset-0 after:content-['']"
                onClick={() => setOpen((o) => !o)}
              >
                <ChevronRight
                  aria-hidden="true"
                  className={cn(
                    'size-4 shrink-0 text-muted transition-transform duration-120 ease-app',
                    open && 'rotate-z-90',
                  )}
                />
                <span id={titleId} className="min-w-0 truncate">
                  {r.name}
                </span>
              </button>
            </Heading>
            {!r.enabled && !r.done_run && <Chip fill="outline">Paused</Chip>}
            {marked && (
              <Chip tone="warning" fill="well">
                <Shield aria-hidden="true" className="size-3" />
                {routineModeLabel(r)}
              </Chip>
            )}
          </div>
          {/* Open, the details show it whole. */}
          {!open && <p className="truncate pl-6 text-caption text-muted">{r.prompt}</p>}
        </div>
        <div className="min-w-0 @max-2xl:pl-6">
          <p className={cn('text-ui text-ink', line)}>{doneText(r) ?? describeSchedule(r.schedule)}</p>
          <p className={cn('text-caption text-muted', line)}>{next}</p>
        </div>
        <div className="min-w-0 @max-2xl:pl-6">
          <p className={cn('text-ui text-muted', line)}>
            {last ? (
              <>
                <span className={cn('font-medium', TONE[outcomeTone(last, lastState)])}>
                  {outcomeLabel(last, lastState)}
                </span>{' '}
                <time dateTime={last.at}>{timeAgo(last.at)}</time>
              </>
            ) : (
              'Not run yet'
            )}
          </p>
          <p className={cn('text-caption text-muted', line)}>{marked ? model : `${model} · ${routineModeLabel(r)}`}</p>
        </div>
        <div className="flex items-center gap-1 self-center @max-2xl:self-start @max-2xl:pl-6">
          <Button
            variant="secondary"
            loading={busy === 'run'}
            disabled={!!busy}
            onClick={() => void act('run', () => api.runRoutine(r.id))}
          >
            <Play />
            Run now
          </Button>
          <Menu.Root modal={false}>
            <Menu.Trigger
              render={<Button size="icon-md" aria-label={`Actions for ${r.name}`} className="text-muted" />}
            >
              <Ellipsis />
            </Menu.Trigger>
            <Menu.Content>
              <Menu.Actions items={items} />
            </Menu.Content>
          </Menu.Root>
        </div>
      </div>
      {!open && skip && (
        <p className="truncate px-4 pb-3 pl-10 text-caption text-muted">
          Skipped {runTime(skip.at)}: {skip.reason}
        </p>
      )}
      {error && (
        <Note tone="error" role="alert" className="px-4 pb-3 pl-10">
          {error}
        </Note>
      )}
      {details.mounted && (
        <Collapse open={open} onClosed={details.onClosed} inner="px-4 pb-4 pl-10">
          <dl
            id={detailsId}
            className="grid items-baseline gap-x-6 gap-y-1.5 text-ui @2xl:grid-cols-[max-content_minmax(0,1fr)] @max-2xl:gap-y-0 @max-2xl:[&>dt]:mt-2 @max-2xl:[&>dt]:text-caption @max-2xl:[&>dt:first-child]:mt-0"
          >
            <dt className="text-muted">Prompt</dt>
            <dd className="whitespace-pre-line text-body [overflow-wrap:anywhere]">{r.prompt}</dd>
            <dt className="text-muted">Limits</dt>
            <dd className="text-body">
              At most {r.max_runs_per_day} {r.max_runs_per_day === 1 ? 'run' : 'runs'} a day, stopped after{' '}
              {r.max_minutes} min
              {r.budget?.credits ? `, budget ${r.budget.credits} AI credits a run` : ''}
              {r.budget?.quota_percent ? `, stops at ${r.budget.quota_percent}% of the account quota` : ''}
              {r.subagents === false ? ', without subagents' : ''}
              {devices.length > 0 ? `, with ${devices.join(' and ')}` : ''}
            </dd>
            <dt className="text-muted">Runs in</dt>
            <dd className="text-body [overflow-wrap:anywhere]">{placeLabel(r.place, scratch)}</dd>
            {r.runs.length > 0 && (
              <>
                <dt className="text-muted">History</dt>
                <dd className="min-w-0">
                  <ol
                    ref={history}
                    tabIndex={-1}
                    aria-label={`${r.name} runs`}
                    className="flex flex-col rounded-md bg-tint-well p-1"
                  >
                    {r.runs.map((run) => (
                      <RunRow key={run.id} run={run} sessions={sessions} onOpenTask={onOpenTask} />
                    ))}
                  </ol>
                </dd>
              </>
            )}
          </dl>
        </Collapse>
      )}
    </section>
  );
}

/** One run of the history: when, how it went and what fired it. A phone stacks the outcome under the time and the trigger. */
function RunRow({
  run,
  sessions,
  onOpenTask,
}: Readonly<{ run: RoutineRun; sessions: SessionSummary[]; onOpenTask: (id: string) => void }>) {
  const task = run.task_id ? sessions.find((s) => s.id === run.task_id) : undefined;
  return (
    <li className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-0.5 rounded-sm px-2 py-1.5 text-ui @2xl:grid-cols-[9.5rem_minmax(0,1fr)_auto]">
      <span className="tabular-nums text-body">{runTime(run.at)}</span>
      <span className="col-span-full row-start-2 inline-flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 @2xl:col-span-1 @2xl:col-start-2 @2xl:row-start-1">
        <span className={cn('font-medium', TONE[outcomeTone(run, task?.state)])}>{outcomeLabel(run, task?.state)}</span>
        {run.reason && <span className="min-w-0 text-body [overflow-wrap:anywhere]">{run.reason}</span>}
        {task && (
          <Button variant="subtle" size="sm" className="-my-1 text-link" onClick={() => onOpenTask(task.id)}>
            Open thread
          </Button>
        )}
      </span>
      <span className="text-right text-caption text-muted">
        {run.event?.url ? (
          <a
            href={run.event.url}
            target="_blank"
            rel="noreferrer"
            title={run.event.title}
            className="underline decoration-hairline-strong underline-offset-2 hover:text-ink"
          >
            {run.event.ref}
          </a>
        ) : (
          (run.event?.ref ?? TRIGGER_LABEL[run.trigger])
        )}
      </span>
    </li>
  );
}

/** A choice of the form about what a run can use, with what it means now. A `risk` that is on warns, as Autopilot does. */
function RunSwitch({
  id,
  label,
  checked,
  onChange,
  risk,
  on,
  off,
}: Readonly<{
  id: string;
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  risk?: boolean;
  on: string;
  off: string;
}>) {
  const warns = risk && checked;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex min-h-8 items-center gap-2">
        <span className="flex-1 text-caption text-muted">{label}</span>
        <Switch aria-label={label} aria-describedby={`${id}-hint`} checked={checked} onCheckedChange={onChange} />
      </div>
      <Note id={`${id}-hint`} {...(warns ? { tone: 'warn', role: 'status' } : {})}>
        {warns && 'High risk. '}
        {checked ? on : off}
      </Note>
    </div>
  );
}

/**
 * Create or edit a routine. A new one runs with the model New task starts with, in Allow all (nobody watches a run)
 * and without Autopilot, until changed here: Autopilot is each routine's own choice, whatever Settings says of a
 * Thread's. An existing one keeps the mode and the Autopilot choice it was saved with. Where each run works is New thread's
 * choice (`DraftPlaceFoot`): the Project folder, as before the choice existed, or a new worktree for every run.
 * Without a `project` (New routine over every Project) the form asks which one, while there are several.
 */
function RoutineDialog({
  open,
  projects,
  project,
  routine,
  onClose,
  onClosed,
  onSaved,
}: Readonly<{
  open: boolean;
  projects: Project[];
  project?: Project;
  routine?: Routine;
  onClose: () => void;
  onClosed: () => void;
  onSaved: (r: Routine) => void;
}>) {
  const api = useApi();
  const { meta, settings } = useApp();
  const [projectId, setProjectId] = useState(project?.id ?? projects[0]?.id ?? '');
  const target = projects.find((p) => p.id === projectId);
  // With several Projects to pick from, the Project field names the target; the subtitle would only repeat it.
  const pickProject = !routine && !project && projects.length > 1;
  const first = useRef<HTMLInputElement>(null);
  const defaults = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
  const providerName = routine?.provider ?? defaults?.provider ?? '';
  const catalog = modelCatalog(meta, providerName);
  const s = routine?.schedule;
  const [name, setName] = useState(routine?.name ?? '');
  const [prompt, setPrompt] = useState(routine?.prompt ?? '');
  const [model, setModel] = useState(routine?.model ?? defaults?.model ?? '');
  const [kind, setKind] = useState<ScheduleKind>(s?.kind ?? 'weekdays');
  const [time, setTime] = useState(s && 'time' in s ? s.time : '09:00');
  const [date, setDate] = useState(s?.kind === 'once' ? s.date : tomorrow);
  const [label, setLabel] = useState(s?.kind === 'issue_label' ? s.label : '');
  const event = isEvent(kind);
  const [weekday, setWeekday] = useState(s?.kind === 'weekly' ? s.weekday : 1);
  const [hours, setHours] = useState(String(s?.kind === 'hours' ? s.hours : 6));
  const [mode, setMode] = useState<RoutineMode>(routine?.mode ?? 'yolo');
  const [autopilot, setAutopilot] = useState(routine?.autopilot ?? false);
  const [subagents, setSubagents] = useState(routine ? routine.subagents !== false : false);
  const [myComputer, setMyComputer] = useState(routine?.my_computer ?? false);
  const [myBrowser, setMyBrowser] = useState(routine?.my_browser ?? false);
  const modeHint = ROUTINE_MODES.find((m) => m.value === mode)?.hint;
  const [perDay, setPerDay] = useState(String(routine?.max_runs_per_day ?? 24));
  const [minutes, setMinutes] = useState(String(routine?.max_minutes ?? 30));
  const [credits, setCredits] = useState(routine?.budget?.credits ? String(routine.budget.credits) : '');
  const [chosenPlace, setPlace] = useState<ThreadPlace>(routine?.place ?? { mode: 'current' });
  // Where no worktree can be made there is no choice to show: a run works in the Project folder.
  const placeable = !!target && !target.no_git && offers(target, 'worktree');
  const place: ThreadPlace = placeable ? chosenPlace : { mode: 'current' };
  const placeHint =
    place.mode === 'worktree'
      ? 'Each run gets its own worktree and branch. Settling its thread removes the worktree, and the branch once it is merged.'
      : 'Each run works in the Project folder, beside the threads open there.';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = modelChoices(catalog, settings.hidden_models?.[providerName], model);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Omit<RoutineInput, 'enabled'> = {
      name: name.trim(),
      prompt,
      model,
      schedule: scheduleOf(kind, time, weekday, Number(hours), label, date),
      mode,
      autopilot,
      subagents,
      my_computer: myComputer,
      my_browser: myBrowser,
      max_runs_per_day: Number(perDay),
      max_minutes: Number(minutes),
      place,
      // Only a credit limit this form changed is sent, and alone: the service keeps the limits a request leaves out, so a
      // quota limit set through the API meanwhile is not written over. Emptied, it is 0, which removes the credit limit.
      ...(Number(credits) !== (routine?.budget?.credits ?? 0) ? { budget: { credits: Number(credits) } } : {}),
    };
    try {
      onSaved(
        routine
          ? await api.updateRoutine(routine.id, body)
          : await api.createRoutine(projectId, { ...body, enabled: true }),
      );
      onClose();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      onClosed={onClosed}
      initialFocus={first}
      title={routine ? 'Edit routine' : 'New routine'}
      description={
        target &&
        !pickProject && (
          <span className="flex min-w-0 items-center gap-1.5">
            <ProjectBadge badge={target.badge} />
            <span className="truncate">Each run starts a thread in {target.name}.</span>
          </span>
        )
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="routine-form"
            variant="primary"
            loading={busy}
            disabled={!name.trim() || !prompt.trim() || !model || !target || (kind === 'issue_label' && !label.trim())}
          >
            {routine ? 'Save' : 'Create routine'}
          </Button>
        </>
      }
    >
      <form id="routine-form" className="flex flex-col gap-4" onSubmit={submit}>
        {pickProject && (
          <Field id="routine-project" label="Project">
            {/* A worktree's source branch is one Project's: another Project starts without it. */}
            <Select
              id="routine-project"
              value={projectId}
              items={projects.map((p) => ({ value: p.id, label: p.name }))}
              onValueChange={(id) => {
                setProjectId(id);
                setPlace((p) => ({ mode: p.mode }));
              }}
            />
          </Field>
        )}
        <Field id="routine-name" label="Name" hint="Each run's thread is named after it, with the date.">
          <Input
            id="routine-name"
            ref={first}
            required
            aria-describedby="routine-name-hint"
            placeholder="Dependency check"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field id="routine-prompt" label="What the agent should do">
          <Textarea
            id="routine-prompt"
            required
            // In a low window the next field shows under it, so the form reads as longer than the dialog.
            className="min-h-28 [@media(height<700px)]:min-h-20"
            placeholder="Check the dependencies for updates and write a short summary of what changed."
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </Field>
        <div className="grid gap-x-3 gap-y-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field
              id="routine-when"
              label="When"
              hint={
                event
                  ? "Checked every 5 minutes with gh or glab for this Project's repository."
                  : kind === 'once'
                    ? 'In the local time of the host UAM runs on. If UAM is off then, it runs at the next start, up to 12 hours later.'
                    : 'In the local time of the host UAM runs on. A run is skipped while the previous one is still running.'
              }
            >
              <Select
                id="routine-when"
                aria-describedby="routine-when-hint"
                value={kind}
                // Off in Settings, the events are not offered; a stored one still shows as chosen.
                items={[...SCHEDULE_KINDS, ...EVENT_KINDS.map((k) => ({ ...k, hidden: !settings.routine_events }))]}
                onValueChange={(k) => setKind(k as ScheduleKind)}
              />
            </Field>
          </div>
          {kind === 'issue_label' && (
            <div className="sm:col-span-2">
              <Field id="routine-label" label="Label">
                <Input
                  id="routine-label"
                  required
                  maxLength={100}
                  spellCheck={false}
                  placeholder="bug"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </Field>
            </div>
          )}
          {kind === 'weekly' && (
            <Field id="routine-day" label="Day">
              <Select
                id="routine-day"
                value={String(weekday)}
                items={[1, 2, 3, 4, 5, 6, 0].map((d) => ({ value: String(d), label: WEEKDAYS[d] }))}
                onValueChange={(d) => setWeekday(Number(d))}
              />
            </Field>
          )}
          {kind === 'once' && (
            <Field id="routine-date" label="Date">
              <Input id="routine-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
          )}
          {event ? null : kind === 'hours' ? (
            <Field id="routine-hours" label="Every how many hours (1 to 24)">
              <Input
                id="routine-hours"
                type="number"
                inputMode="numeric"
                min={1}
                max={24}
                required
                value={hours}
                onChange={(e) => setHours(e.target.value)}
              />
            </Field>
          ) : (
            <Field id="routine-time" label="At">
              <Input id="routine-time" type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
            </Field>
          )}
        </div>
        <Field id="routine-model" label="Model">
          <Select
            id="routine-model"
            value={model}
            items={choices.map(({ model: m, note }) => ({
              value: m.id,
              label: choiceLabel(m.name, note),
              hidden: !!note,
            }))}
            onValueChange={setModel}
          />
        </Field>
        <div className="flex flex-col gap-1">
          <span id="routine-mode-label" className="text-caption text-muted">
            Mode
          </span>
          <Segmented
            aria-labelledby="routine-mode-label"
            aria-describedby="routine-mode-hint"
            className="self-start max-sm:self-stretch"
            value={mode}
            items={ROUTINE_MODES.map(({ value, label }) => ({ value, label }))}
            onValueChange={(v) => setMode(v as RoutineMode)}
          />
          {mode === 'safe' ? (
            <Note id="routine-mode-hint">{modeHint}</Note>
          ) : (
            <Note id="routine-mode-hint" tone="warn" role="status">
              {modeHint} The agent can run commands and edit files while unattended. Git safeguards and spending limits
              still apply.
            </Note>
          )}
        </div>
        <div className="flex flex-col gap-1">
          <div className="flex min-h-8 items-center gap-2">
            <span className="flex-1 text-caption text-muted">Autopilot</span>
            <Switch
              aria-label="Autopilot"
              aria-describedby="routine-autopilot-hint"
              checked={autopilot}
              onCheckedChange={setAutopilot}
            />
          </div>
          {autopilot ? (
            <Note id="routine-autopilot-hint" tone="warn" role="status">
              High risk. {autopilotHint(true)} Nobody is there to stop it sooner
              {mode === 'yolo' ? '. Allow all approves eligible permission requests automatically' : ''}.
            </Note>
          ) : (
            <Note id="routine-autopilot-hint">{autopilotHint(false)}</Note>
          )}
        </div>
        <RunSwitch
          id="routine-subagents"
          label="Subagents"
          checked={subagents}
          onChange={setSubagents}
          on="The agent can start subagents when the message asks for them. They cost more and use the budget of the run."
          off="The agent does all the work itself."
        />
        {/* Off in Settings, no run has them, so there is nothing to choose; the saved choice stays as it is. */}
        {settings.my_computer && (
          <RunSwitch
            id="routine-my-computer"
            label="My computer"
            checked={myComputer}
            onChange={setMyComputer}
            risk
            on="The agent runs the commands on your list on your Windows computer, and nobody watches. It asks you before each other command."
            off="The agent cannot use your computer."
          />
        )}
        {settings.my_browser && (
          <RunSwitch
            id="routine-my-browser"
            label="My browser"
            checked={myBrowser}
            onChange={setMyBrowser}
            risk
            on="The agent uses the Edge or Chrome on your computer, with your sign-ins, and nobody watches."
            off="The agent cannot use the browser on your computer."
          />
        )}
        {target && placeable && (
          <div className="flex flex-col gap-1">
            <span className="text-caption text-muted">Runs in</span>
            <DraftPlaceFoot routine project={target} place={place} onPlace={setPlace} />
            <Note>{placeHint}</Note>
          </div>
        )}
        <div className="grid gap-x-3 gap-y-3 sm:grid-cols-2">
          <Field
            id="routine-per-day"
            label="Daily run limit"
            hint={
              kind === 'hours'
                ? 'Scheduled runs and Run now both count.'
                : 'The schedule runs at most once a day; this caps Run now too.'
            }
          >
            <Input
              id="routine-per-day"
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              required
              aria-describedby="routine-per-day-hint"
              value={perDay}
              onChange={(e) => setPerDay(e.target.value)}
            />
          </Field>
          <Field id="routine-minutes" label="Stop a run after (minutes)" hint="A turn still running then is cancelled.">
            <Input
              id="routine-minutes"
              type="number"
              inputMode="numeric"
              min={1}
              max={720}
              required
              aria-describedby="routine-minutes-hint"
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </Field>
          <div className="sm:col-span-2">
            <Field
              id="routine-budget"
              label="Budget for each run (AI credits)"
              hint="At it the run's thread wraps up with a handoff and takes no more messages. Empty is no limit."
            >
              <Input
                id="routine-budget"
                type="number"
                inputMode="decimal"
                min={0}
                max={1000000}
                step="any"
                placeholder="No limit"
                aria-describedby="routine-budget-hint"
                value={credits}
                onChange={(e) => setCredits(e.target.value)}
              />
            </Field>
          </div>
        </div>
        {error && (
          <Note tone="error" role="alert">
            {error}
          </Note>
        )}
      </form>
    </Dialog>
  );
}
