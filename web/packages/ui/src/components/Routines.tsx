import {
  Card,
  Editable,
  EmptyState,
  Link,
  List,
  ListItem,
  Menu,
  RowGround,
  RowPress,
  Separator,
  Switch,
} from '@nodaic/ui';
import {
  Check,
  CircleMinus,
  CircleX,
  Clock,
  Ellipsis,
  History,
  Pause,
  Pencil,
  Play,
  Plus,
  Timer,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useApi } from '../ApiContext';
import {
  describeError,
  modelCatalog,
  type Project,
  type Routine,
  type RoutineInput,
  type RoutineRun,
  type SessionSummary,
} from '../api';
import { cn } from '../lib/cn';
import { keysTaken } from '../lib/overlays';
import { usePage } from '../lib/page';
import {
  describeSchedule,
  doneRun,
  doneText,
  isEvent,
  outcomeLabel,
  outcomeTone,
  routineModeLabel,
  runTime,
  TRIGGER_LABEL,
  untilText,
  weekTime,
} from '../lib/routines';
import { Note, ProjectBadge, Skeleton, timeAgo, useApp, useMinuteTick } from './common';
import { NewRoutine } from './NewRoutine';
import { RoutinesProjectPicker } from './ProjectPicker';
import {
  changeOf,
  invalidField,
  routineDraft,
  RoutineAccess,
  RoutineLimits,
  RoutinePrompt,
  RoutineWhen,
  type DraftKey,
  type Fields,
  type NewRoutine as Draft,
  type RoutineDraft,
} from './routineFields';
import { ActionItems, type ActionItem } from './ui/actions';
import { Button } from './ui/button';
import { PageHead } from './common/PageHead';

const POLL_MS = 5000;

function lastRun(r: Routine) {
  return r.runs.find((run) => run.outcome !== 'skipped') ?? r.runs.find((run) => run.id !== r.done_run);
}

/** Failed ones first, then by the next run; the paused ones last. */
function order(a: Routine, b: Routine) {
  const rank = (r: Routine) => (!r.enabled ? 2 : lastRun(r)?.outcome === 'failed' ? 0 : 1);
  return (
    rank(a) - rank(b) ||
    (a.next_run ? Date.parse(a.next_run) : Infinity) - (b.next_run ? Date.parse(b.next_run) : Infinity)
  );
}

type Unsaved = Map<string, Partial<RoutineDraft>>;
type Removal = { routine: Routine; undo: () => void; finish: () => void; leave: () => void };

export function RoutinesView({
  leading,
  newRoutineRequest = 0,
  projects,
  scope,
  onScope,
  sessions,
  onOpenTask,
  onClose,
  onBackups,
  drafts,
  unsaved,
}: Readonly<{
  leading?: ReactNode;
  newRoutineRequest?: number;
  projects: Project[];
  scope: string | null;
  onScope: (id: string | null) => void;
  sessions: SessionSummary[];
  onOpenTask: (id: string) => void;
  onClose: () => void;
  onBackups?: () => void;
  drafts?: Map<string, Draft>;
  unsaved?: Unsaved;
}>) {
  const api = useApi();
  const [changes] = useState(() => unsaved ?? new Map<string, Partial<RoutineDraft>>());
  const [memory] = useState(() => drafts ?? new Map<string, Draft>());
  const [routines, setRoutines] = useState<Routine[] | null>(null);
  /** Why a routine was not deleted, for its row. */
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  const refuse = (id: string, text: string) => setRefused((all) => ({ ...all, [id]: text }));
  const [loadError, setLoadError] = useState('');
  const [removed, setRemoved] = useState<Removal[]>([]);
  const [open, setOpen] = useState('');
  /** The order of the rows, kept while the same routines are there. */
  const [held, setHeld] = useState<{ known: string; ids: string[] }>({ known: '', ids: [] });
  const [adding, setAdding] = useState(false);
  const [handled, setHandled] = useState(0);
  if (handled !== newRoutineRequest) {
    setHandled(newRoutineRequest);
    setAdding(!!newRoutineRequest);
  }
  const [tick, setTick] = useState(0);
  const load = () => setTick((n) => n + 1);
  const project = projects.find((p) => p.id === scope);
  const revision = useRef(0);
  useMinuteTick();

  // A read that started before a save must not put the old value back.
  useEffect(() => {
    const serial = ++revision.current;
    let current = true;
    api.allRoutines().then(
      (res) => {
        if (!current || serial !== revision.current) return;
        setRoutines(res.routines);
        setLoadError('');
      },
      (e: unknown) => {
        if (current && serial === revision.current) setLoadError(describeError(e));
      },
    );
    return () => {
      current = false;
    };
  }, [api, tick]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, []);

  function put(r: Routine) {
    revision.current++;
    setRoutines((list) =>
      list?.some((x) => x.id === r.id) ? list.map((x) => (x.id === r.id ? r : x)) : [...(list ?? []), r],
    );
  }

  // Delete has no inverse on the server. Stop launches immediately. Only discard the record
  // when Undo goes away, so Undo keeps the ID, run history and daily counters.
  function remove(r: Routine) {
    refuse(r.id, '');
    revision.current++;
    let done = false;
    const clear = () => setRemoved((all) => all.filter((x) => x.routine.id !== r.id));
    /** Its row comes back, on if it was, with the reason. */
    async function back(reason = '') {
      let text = reason;
      try {
        if (r.enabled) put(await api.updateRoutine(r.id, { enabled: true }));
      } catch (e) {
        text = `${(reason || describeError(e)).replace(/\.$/, '')}. It stays paused.`;
        load();
      }
      clear();
      refuse(r.id, text);
    }
    const stay = (e: unknown) => back(`Not deleted: ${describeError(e)}`);
    // Mount the Undo row before the pause returns. Leaving the page also ends its timer.
    const stopped = r.enabled ? api.updateRoutine(r.id, { enabled: false }) : Promise.resolve(r);
    stopped.catch((e: unknown) => {
      if (done) return;
      done = true;
      void stay(e);
    });
    function end(undo: boolean, after: Promise<unknown> = stopped) {
      if (done) return;
      done = true;
      if (undo) void after.catch(() => {}).then(() => back());
      else
        void after
          .then(() => api.deleteRoutine(r.id))
          .then(() => {
            changes.delete(r.id);
            revision.current++;
            setRoutines((list) => list?.filter((x) => x.id !== r.id) ?? null);
            clear();
          }, stay);
    }
    setRemoved((all) => [
      ...all,
      {
        routine: r,
        undo: () => end(true),
        finish: () => end(false),
        // The browser sends only what starts before the page is gone.
        leave: () => end(false, Promise.resolve()),
      },
    ]);
    if (open === r.id) setOpen('');
  }

  if (adding)
    return (
      <NewRoutine
        key={scope}
        leading={leading}
        projects={projects}
        project={project}
        drafts={memory}
        onClose={() => setAdding(false)}
        onSaved={(r) => {
          put(r);
          setAdding(false);
          setOpen('');
          if (scope && scope !== r.project_id) onScope(r.project_id);
        }}
      />
    );

  const byProject = new Map(projects.map((p) => [p.id, p]));
  const rows = (routines ?? [])
    .filter((r) => byProject.has(r.project_id))
    .map((r) => removed.find((x) => x.routine.id === r.id)?.routine ?? r)
    .sort(order);
  // While the page is open, a switch or a run moves no row: the next press would meet another routine. A routine that
  // comes or goes gives the list its order again.
  const ids = rows.map((r) => r.id);
  const known = [...ids].sort().join(' ');
  if (held.known !== known) setHeld({ known, ids });
  else rows.sort((a, b) => held.ids.indexOf(a.id) - held.ids.indexOf(b.id));
  const counts = new Map<string, number>();
  for (const r of rows)
    if (!removed.some((x) => x.routine.id === r.id)) counts.set(r.project_id, (counts.get(r.project_id) ?? 0) + 1);
  counts.set('all', rows.length - removed.length);
  const shown = rows.filter((r) => !project || project.id === r.project_id);
  const history = shown
    .filter((r) => r.id !== open && !removed.some((x) => x.routine.id === r.id))
    .flatMap((r) => r.runs.map((run) => ({ run, r })))
    .sort((a, b) => Date.parse(b.run.at) - Date.parse(a.run.at));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHead
        leading={leading}
        crumbs={[
          {
            id: 'project',
            label: (
              <RoutinesProjectPicker
                projects={projects}
                value={project?.id ?? null}
                counts={counts}
                onPick={(id) => {
                  setOpen('');
                  onScope(id);
                }}
              />
            ),
          },
        ]}
        title="Routines"
        info="A routine starts a thread on a schedule or on an event, for example each weekday to check dependencies."
        count={routines ? (counts.get(scope ?? 'all') ?? 0) : undefined}
        close="Close routines"
        onClose={onClose}
      >
        {routines && (
          <Button variant="primary" aria-label="New routine" onClick={() => setAdding(true)}>
            <Plus />
            <span>
              New<span className="max-sm:hidden"> routine</span>
            </span>
          </Button>
        )}
      </PageHead>
      <div className="@container min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2 text-ui sm:px-3">
        {loadError && (
          <Note role="alert" tone="error" className="mx-3 my-2">
            <strong>{routines ? 'Could not refresh the routines' : 'The routines cannot be read'}</strong>
            <p>{loadError}</p>
            {onBackups && (
              <Button size="sm" variant="secondary" onClick={onBackups}>
                Open Backups
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={load}>
              Try again
            </Button>
          </Note>
        )}
        {!routines && !loadError && <Skeleton label="Loading routines…" rows={3} />}
        {routines && !shown.length && <EmptyState title="No routines yet" />}
        {!!shown.length && (
          <ul aria-label="Routines">
            {shown.map((r, i) => {
              const gone = removed.find((x) => x.routine.id === r.id);
              return (
                <li key={r.id}>
                  {i > 0 && open !== r.id && open !== shown[i - 1].id && <Separator />}
                  {gone ? (
                    <Deleted item={gone} />
                  ) : (
                    <RoutineRow
                      r={r}
                      refused={refused[r.id]}
                      changes={changes}
                      project={byProject.get(r.project_id)!}
                      open={open === r.id}
                      onOpen={(next) => setOpen(next ? r.id : '')}
                      onChange={(next) => {
                        refuse(r.id, '');
                        put(next);
                      }}
                      onDelete={remove}
                      sessions={sessions}
                      onOpenTask={onOpenTask}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!!history.length && (
          <section className="mx-3 mt-7">
            <h2 className="mb-1 font-semibold">Last runs</h2>
            <ul>
              {history.map(({ run, r }) => (
                <RunRow key={r.id + run.id} run={run} routine={r.name} sessions={sessions} onOpenTask={onOpenTask} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

function Deleted({ item }: Readonly<{ item: Removal }>) {
  const row = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const list = row.current;
    return () => {
      if (!list?.isConnected) item.finish();
    };
  }, [item]);
  useEffect(() => {
    window.addEventListener('pagehide', item.leave);
    return () => window.removeEventListener('pagehide', item.leave);
  }, [item]);
  return (
    <List ref={row} compact className="max-w-md">
      <ListItem
        title={item.routine.name}
        gone={{
          icon: <Trash2 />,
          text: 'Deleted. The threads of its runs stay.',
          onUndo: item.undo,
          onEnd: item.finish,
        }}
      />
    </List>
  );
}

type HistoryProps = { sessions: SessionSummary[]; onOpenTask: (id: string) => void };

function RoutineRow({
  r,
  refused,
  changes,
  project,
  open,
  onOpen,
  onChange,
  onDelete,
  sessions,
  onOpenTask,
}: Readonly<
  HistoryProps & {
    r: Routine;
    /** Why it was not deleted. */
    refused?: string;
    changes: Unsaved;
    project: Project;
    open: boolean;
    onOpen: (open: boolean) => void;
    onChange: (r: Routine) => void;
    onDelete: (r: Routine) => void;
  }
>) {
  const api = useApi();
  const { meta, settings } = useApp();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [restored] = useState(() => changes.has(r.id));
  const [edits, setEdits] = useState<Partial<RoutineDraft>>(() => changes.get(r.id) ?? {});
  function keep(patch: Partial<RoutineDraft>) {
    if (Object.keys(patch).length) changes.set(r.id, patch);
    else changes.delete(r.id);
    setEdits(patch);
  }
  function clearField(key: DraftKey, value: RoutineDraft) {
    const rest = { ...changes.get(r.id) };
    for (const name of Object.keys(rest) as DraftKey[]) {
      if (
        (name === key || (changeOf(value, key).schedule && changeOf(value, name).schedule)) &&
        rest[name] === value[name]
      )
        delete rest[name];
    }
    keep(rest);
  }
  const [saved, setSaved] = useState<{ key: DraftKey; undo: Partial<RoutineInput> } | null>(null);
  const [saving, setSaving] = useState(0);
  const queue = useRef(Promise.resolve());
  const history = useRef<HTMLUListElement>(null);
  const base = routineDraft(r.provider, r.model, r);
  const draft = { ...base, ...edits };
  const last = lastRun(r);
  const done = doneRun(r);
  const skipped = r.runs[0] !== last && r.runs[0] !== done ? r.runs[0] : undefined;
  const model = modelCatalog(meta, r.provider).find((m) => m.id === r.model)?.name ?? r.model;
  const pause = r.enabled ? 'Pause' : 'Resume';
  const event = isEvent(r.schedule.kind);
  const next =
    event && !settings.routine_events
      ? 'Off: turn on Event triggers for routines in Settings'
      : done
        ? done.reason
        : !r.enabled
          ? event
            ? 'Not checked'
            : 'Paused'
          : event
            ? 'Checked every 5 minutes'
            : r.next_run
              ? `${untilText(r.next_run)}, ${weekTime(r.next_run)}`
              : 'No next run';

  function save(key: DraftKey, value = draft, undo?: Partial<RoutineInput>) {
    const patch = undo ?? changeOf(value, key);
    const before = changeOf(base, key);
    const invalid = undo ? '' : invalidField(value, key);
    if (invalid) {
      setError(invalid);
      return;
    }
    if (!undo && !saving && JSON.stringify(patch) === JSON.stringify(before)) {
      clearField(key, value);
      setError('');
      return;
    }
    setSaved(null);
    setError('');
    setSaving((n) => n + 1);
    queue.current = queue.current.then(async () => {
      try {
        const result = await api.updateRoutine(r.id, patch);
        onChange(result);
        if (!undo) clearField(key, value);
        setSaved(undo ? null : { key, undo: before });
      } catch (e) {
        setError(describeError(e));
      } finally {
        setSaving((n) => n - 1);
      }
    });
  }

  const fields: Fields = {
    target: project,
    edit: true,
    draft,
    save: (key) => {
      if (edits[key] !== undefined) save(key);
    },
    change: (key, patch, send) => {
      keep({ ...changes.get(r.id), ...patch });
      setSaved(null);
      if (send) save(key, { ...draft, ...patch });
    },
  };

  async function act(kind: string, call: () => Promise<Routine | void>) {
    setBusy(kind);
    setError('');
    try {
      await queue.current;
      if (kind === 'run' && changes.has(r.id)) {
        setError('Save your changes before you start a run.');
        onOpen(true);
        return;
      }
      const result = await call();
      if (result) onChange(result);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy('');
    }
  }
  const run = () => void act('run', () => api.runRoutine(r.id));
  const toggle = () => void act('pause', () => api.updateRoutine(r.id, { enabled: !r.enabled }));
  const items: ActionItem[] = [
    { key: 'run', label: 'Run now', icon: <Play />, disabled: !!busy, onSelect: run },
    {
      key: 'edit',
      label: 'Edit',
      icon: <Pencil />,
      takesFocus: true,
      onSelect: () => {
        flushSync(() => onOpen(true));
        document.getElementById('routine-prompt')?.focus();
      },
    },
    {
      key: 'pause',
      label: pause,
      icon: r.enabled ? <Pause /> : <Play />,
      disabled: !!busy || !!r.done_run,
      reason: r.done_run ? 'Done. Edit it to set a new time' : undefined,
      onSelect: toggle,
    },
    {
      key: 'history',
      label: 'History',
      icon: <History />,
      disabled: !r.runs.length,
      reason: 'Not run yet',
      takesFocus: true,
      onSelect: () => {
        flushSync(() => onOpen(true));
        history.current?.focus();
      },
    },
    {
      key: 'delete',
      label: 'Delete',
      icon: <Trash2 />,
      separator: true,
      danger: true,
      disabled: !!busy || !!saving,
      onSelect: () => onDelete(r),
    },
  ];
  const head = (
    <RowGround className="group grid min-h-13 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 @3xl:grid-cols-[auto_minmax(0,1fr)_21%_13%_14%_7rem]">
      <RowPress
        aria-label={r.name}
        aria-expanded={open}
        onClick={() => onOpen(!open)}
        className="row-span-3 @3xl:row-span-1"
      >
        <ProjectBadge size="m" badge={project.badge} />
      </RowPress>
      <div className="min-w-0 flex-1">
        <h2 className="flex min-w-0 items-center font-medium">
          {!open && <span className="truncate">{r.name}</span>}
          {open && (
            <Editable
              aria-label="Name"
              value={draft.name}
              onValueChange={(name) => fields.change('name', { name }, true)}
            />
          )}
        </h2>
        <p className={cn('truncate text-caption', !open && last?.outcome === 'failed' ? 'text-error' : 'text-muted')}>
          {open
            ? project.name
            : last?.outcome === 'failed'
              ? last.reason || r.prompt
              : skipped
                ? `Skipped ${runTime(skipped.at)}: ${skipped.reason ?? ''}`
                : r.prompt}
        </p>
      </div>
      <div className="min-w-0 [overflow-wrap:anywhere] @max-3xl:col-start-2 @max-3xl:text-caption">
        <p>{doneText(r) ?? describeSchedule(r.schedule)}</p>
        <p className="text-caption text-muted">{next}</p>
      </div>
      <div className="min-w-0 @max-3xl:col-start-2 @max-3xl:flex @max-3xl:gap-2 @max-3xl:text-caption">
        {last ? (
          <>
            <RunResult run={last} sessions={sessions} />
            <p className="text-caption text-muted">{timeAgo(last.at)}</p>
          </>
        ) : (
          'Not run yet'
        )}
      </div>
      <div className="min-w-0 @max-3xl:hidden">
        <p className="truncate" title={model}>
          {model}
        </p>
        <p className="text-caption text-muted">{routineModeLabel(r)}</p>
      </div>
      <div className="flex items-center justify-end gap-2 @max-3xl:col-start-3 @max-3xl:row-span-3 @max-3xl:row-start-1">
        {!open && (
          <Button
            aria-label="Run now"
            size="icon"
            tone="neutral"
            className="group-hover:visible group-focus-within:visible [@media(hover:hover)]:invisible @max-3xl:hidden"
            loading={busy === 'run'}
            disabled={!!busy}
            onClick={run}
          >
            <Play />
          </Button>
        )}
        <Switch
          aria-label={`Schedule of ${r.name}`}
          checked={r.enabled}
          disabled={!!busy || !!r.done_run}
          onCheckedChange={toggle}
        />
        <Menu
          align="end"
          trigger={
            <Button size="icon" aria-label={`Actions for ${r.name}`} tone="neutral">
              <Ellipsis />
            </Button>
          }
        >
          {() => <ActionItems items={items} />}
        </Menu>
      </div>
    </RowGround>
  );
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes the editor from any field
    <section
      aria-label={r.name}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape' && !e.defaultPrevented && !keysTaken() && !e.nativeEvent.isComposing) {
          e.preventDefault();
          const row = e.currentTarget;
          flushSync(() => onOpen(false));
          row.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus();
        }
      }}
    >
      {open ? (
        <Card padding="none" className="my-1">
          {head}
          <div className="grid min-w-0 gap-5 px-3 pb-5 @4xl:grid-cols-[minmax(0,1fr)_minmax(16rem,32%)] @4xl:pl-12">
            <div className="@container flex min-w-0 flex-col gap-2">
              <RoutinePrompt fields={fields} />
              <div className="grid items-center gap-2 @md:grid-cols-[4.5rem_minmax(0,1fr)]">
                <span className="text-caption text-muted">When</span>
                <RoutineWhen {...fields} />
                <span className="text-caption text-muted">Limits</span>
                <RoutineLimits {...fields} />
                {r.budget?.quota_percent && (
                  <Note className="col-span-full">Stops at {r.budget.quota_percent}% of the account quota.</Note>
                )}
                <span className="text-caption text-muted">Can use</span>
                <RoutineAccess {...fields} />
              </div>
              <div role="status" className="flex items-center gap-2 text-caption">
                {saving
                  ? 'Saving…'
                  : saved && (
                      <>
                        <Check className="size-4 text-success" />
                        Saved
                        <Button variant="link" quiet onClick={() => save(saved.key, draft, saved.undo)}>
                          Undo
                        </Button>
                      </>
                    )}
              </div>
            </div>
            <div className="min-w-0">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">Runs</h3>
                <Button size="sm" variant="secondary" loading={busy === 'run'} disabled={!!busy} onClick={run}>
                  <Play />
                  Run now
                </Button>
              </div>
              <ul ref={history} tabIndex={-1} aria-label={`${r.name} runs`}>
                {r.runs.map((run) => (
                  <RunRow key={run.id} run={run} sessions={sessions} onOpenTask={onOpenTask} />
                ))}
              </ul>
              {!r.runs.length && <Note>Not run yet</Note>}
            </div>
          </div>
        </Card>
      ) : (
        head
      )}
      {!saving && Object.keys(edits).length > 0 && (error || !open || restored) && (
        <div className="flex items-center gap-2 px-3 text-caption">
          Unsaved changes
          <Button
            variant="link"
            quiet
            onClick={() => {
              onOpen(true);
              const fields = new Set<string>();
              for (const key of Object.keys(edits) as DraftKey[]) {
                const part = changeOf(draft, key).schedule ? 'schedule' : key;
                if (!fields.has(part)) save(key);
                fields.add(part);
              }
            }}
          >
            Save changes
          </Button>
        </div>
      )}
      {(error || refused) && (
        <Note tone="error" role="alert">
          {error || refused}
        </Note>
      )}
    </section>
  );
}

function RunResult({ run, sessions }: Readonly<{ run: RoutineRun; sessions: SessionSummary[] }>) {
  const state = run.task_id ? sessions.find((s) => s.id === run.task_id)?.state : undefined;
  const tone = outcomeTone(run, state);
  const Icon = {
    finished: Check,
    failed: CircleX,
    skipped: CircleMinus,
    time_limit: Timer,
    cancelled: CircleMinus,
    running: Clock,
  }[run.outcome];
  return (
    <span
      className={cn(
        'inline-flex items-baseline gap-2',
        tone === 'error' && 'text-error',
        tone === 'accent' && 'text-activity',
        tone === 'attention' && 'text-attention',
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          'size-4 shrink-0 self-center',
          run.outcome === 'finished' && 'text-success',
          tone === 'warning' && 'text-warning',
        )}
      />
      {run.outcome === 'time_limit' ? 'Stopped' : outcomeLabel(run, state)}
    </span>
  );
}

function RunRow({
  run,
  routine,
  sessions,
  onOpenTask,
}: Readonly<HistoryProps & { run: RoutineRun; routine?: string }>) {
  const task = run.task_id ? sessions.find((s) => s.id === run.task_id) : undefined;
  const time = runTime(run.at);
  return (
    <li
      className={cn(
        'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 py-1',
        routine && '@3xl:grid-cols-[7rem_12rem_minmax(0,1fr)_auto]',
      )}
    >
      <RunResult run={run} sessions={sessions} />
      {routine && <span className="truncate @max-3xl:col-span-2 @max-3xl:row-start-2">{routine}</span>}
      <span
        className={cn(
          'min-w-0 text-caption text-muted [overflow-wrap:anywhere]',
          routine ? '@max-3xl:col-span-2 @3xl:truncate' : 'col-span-2 row-start-2 pl-6',
        )}
        title={run.reason}
      >
        {run.reason && <span>{run.reason}</span>}
        {run.reason && (run.event?.ref || run.trigger !== 'schedule') && ' · '}
        {run.event?.url ? (
          <Link href={run.event.url} target="_blank" rel="noreferrer" title={run.event.title}>
            {run.event.ref}
          </Link>
        ) : (
          (run.event?.ref ?? (run.trigger !== 'schedule' ? TRIGGER_LABEL[run.trigger] : ''))
        )}
      </span>
      <span
        className={cn(
          'text-caption text-muted',
          routine ? '@max-3xl:col-start-2 @max-3xl:row-start-1' : 'col-start-2 row-start-1',
        )}
      >
        {task ? (
          <Button
            size="xs"
            variant="link"
            quiet
            aria-label={`Open thread: ${time}`}
            onClick={() => onOpenTask(task.id)}
          >
            {time}
          </Button>
        ) : (
          time
        )}
      </span>
    </li>
  );
}

/** The page of the app: with the projects and threads that it names. */
export function RoutinesPage(shown: Readonly<Omit<Parameters<typeof RoutinesView>[0], 'projects' | 'sessions'>>) {
  const projects = usePage((s) => s.projects);
  const sessions = usePage((s) => s.sessions);
  return <RoutinesView {...shown} projects={projects} sessions={sessions} />;
}
