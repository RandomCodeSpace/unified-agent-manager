import { ConfirmDialog } from '@nodaic/ui';
import { RotateCw } from 'lucide-react';
import { Fragment, useContext, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type BusyThread, type ServiceStatus } from '../api';
import { Loading, Note, useApp, useSettings } from './common/primitives';
import { ProjectBadge, StateLabel, type StatusWord } from './common/status';
import { TaskList } from './taskActions';
import { Button } from './ui/button';
import {
  clearRestartReceipt,
  readRestartReceipt,
  restartBusyCount,
  restartNewerVersion,
  restartStopLabel,
  restartTargetVersion,
  saveRestartReceipt,
  serviceRestarted,
} from '../lib/restart';

export { clearRestartReceipt, restartBusyCount, saveRestartReceipt };

interface RestartDone {
  version: string;
  interrupted?: string[];
  interrupted_more?: number;
}

function busyStateInfo(state: string): { status: StatusWord; label: string } {
  switch (state) {
    case 'working':
      return { status: 'Working', label: 'Working' };
    case 'starting':
      return { status: 'Starting', label: 'Starting' };
    case 'awaiting_answer':
      return { status: 'Needs answer', label: 'Needs answer' };
    case 'awaiting_permission':
      return { status: 'Needs permission', label: 'Needs permission' };
    case 'queued':
      return { status: 'Idle', label: 'Queued' };
    default:
      return { status: 'Working', label: state };
  }
}

function formatInterruptedList(titles: readonly string[], more = 0): string {
  const list = titles.join(', ');
  if (more > 0) return list ? `${list}, and ${more} more` : `${more} ${more === 1 ? 'thread' : 'threads'}`;
  return list;
}

function WaitingList({ busy, total }: Readonly<{ busy: readonly BusyThread[]; total: number }>) {
  const more = Math.max(0, total - busy.length);
  const items = busy.map((t) => ({ id: t.id, title: t.title, label: busyStateInfo(t.state).label }));
  return (
    <>
      {items.map((item, i) => {
        const sep = i === 0 ? '' : i === items.length - 1 && more === 0 ? ' and ' : ', ';
        return (
          <Fragment key={item.id}>
            {sep}
            <strong className="font-medium text-ink">{item.title}</strong> ({item.label})
          </Fragment>
        );
      })}
      {more > 0 && (items.length > 0 ? ` and ${more} more` : `${more} ${more === 1 ? 'thread' : 'threads'}`)}
    </>
  );
}

export interface RestartConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  anchor: Element | null;
  busy: readonly BusyThread[];
  busyTotal: number;
  runningAction: 'now' | 'idle' | null;
  onForce: () => void;
  /** False when the service refused: the question stays. */
  onIdle: () => Promise<boolean>;
}

/** What becomes of one and of several busy Threads after a restart, by the setting for interrupted turns. */
const AFTER_RESTART = {
  never: [
    'It shows Interrupted; send its message again afterwards.',
    'They show Interrupted; send their message again afterwards.',
  ],
  allow_all: [
    'In Allow all it goes on by itself afterwards; else it shows Interrupted.',
    'Those in Allow all go on by themselves afterwards; the others show Interrupted.',
  ],
  always: ['It goes on by itself afterwards.', 'They go on by themselves afterwards.'],
};

/**
 * Confirmation shown when restarting while Threads are busy: Nodaic's question beside the control that asked, or in the
 * middle on a phone or when that control is off screen. "Restart now" takes initial focus, so it is in the body: the
 * question's own action is "Restart when idle".
 */
export function RestartConfirm({
  open,
  onOpenChange,
  onClosed,
  anchor,
  busy,
  busyTotal,
  runningAction,
  onForce,
  onIdle,
}: Readonly<RestartConfirmProps>) {
  const { projects, sessions } = useContext(TaskList);
  const settings = useSettings();
  const forceRef = useRef<HTMLButtonElement>(null);
  // Focus goes back to the control that asked. From the logo's menu that control is gone when the question opens.
  const asker = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    asker.current = anchor?.closest('button') ?? anchor?.querySelector('button') ?? null;
  }, [anchor]);

  const count = busyTotal || busy.length;
  const title = count === 1 ? 'Restart UAM? 1 thread is busy' : `Restart UAM? ${count} threads are busy`;
  const [one, many] = AFTER_RESTART[settings.resume_turns ?? 'allow_all'];
  const description = count === 1 ? `Restart now stops it. ${one}` : `Restart now stops them. ${many}`;
  const more = Math.max(0, count - busy.length);

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      anchor={anchor}
      title={title}
      description={description}
      initialFocus={forceRef}
      finalFocus={asker}
      confirmLabel="Restart when idle"
      disabled={!!runningAction}
      errorText="Could not restart."
      onConfirm={async () => {
        if (!(await onIdle())) throw new Error('refused');
      }}
    >
      <ul className="flex max-h-48 flex-col gap-1.5 overflow-y-auto">
        {busy.map((t) => {
          const session = sessions.find((s) => s.id === t.id);
          const project = session ? projects.find((p) => p.id === session.project_id) : undefined;
          const info = busyStateInfo(t.state);
          return (
            <li key={t.id} className="flex min-w-0 items-center gap-2 py-0.5">
              {project && <ProjectBadge badge={project.badge} size="xs" />}
              <span className="min-w-0 flex-1 truncate text-ui text-ink">{t.title}</span>
              <StateLabel status={info.status} text={info.label} className="shrink-0" />
            </li>
          );
        })}
        {more > 0 && <li className="text-caption text-muted">and {more} more</li>}
      </ul>
      <Button
        ref={forceRef}
        size="md"
        variant="destructive"
        className="w-full"
        loading={runningAction === 'now'}
        disabled={!!runningAction}
        onClick={onForce}
      >
        {restartStopLabel(count)}
      </Button>
    </ConfirmDialog>
  );
}

/**
 * Settings → UAM and access → UAM: the running version and an on-demand Restart UAM control (same version or onto an
 * installed update). When no Thread is busy, pressing Restart begins at once; otherwise an anchored confirm lists the
 * busy Threads and offers "Restart now", "Restart when idle" and "Cancel". While waiting or restarting, status polls
 * every 2 s; a changed `started_at` or version reports the completed restart and any Threads forced to stop.
 */
export function UamService({ shown = true }: Readonly<{ shown?: boolean }>) {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [action, setAction] = useState<'start' | 'now' | 'idle' | 'cancel' | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState<RestartDone | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirm, setConfirm] = useState<{
    busy: BusyThread[];
    busyTotal: number;
    anchor: Element | null;
  } | null>(null);
  const restartBtn = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const refresh = useRef(refreshMeta);
  useEffect(() => {
    refresh.current = refreshMeta;
  });
  const [wasShown, setWasShown] = useState(shown);
  if (shown !== wasShown) {
    setWasShown(shown);
    if (shown) setReads((n) => n + 1);
  }

  function follow(next: ServiceStatus) {
    const receipt = readRestartReceipt();
    const fromReceipt =
      receipt !== null &&
      serviceRestarted({ running: receipt.from_version, started_at: receipt.from_started_at }, next);
    const fromPrev = status !== null && serviceRestarted(status, next);
    if (fromReceipt || fromPrev) {
      clearRestartReceipt();
      setDone({
        version: next.running,
        ...(fromReceipt && receipt.forced && receipt.interrupted?.length
          ? { interrupted: receipt.interrupted, interrupted_more: receipt.interrupted_more }
          : {}),
      });
      refresh.current();
    } else if (receipt && next.restart !== 'pending' && next.restart !== 'restarting') {
      clearRestartReceipt();
    }
    setStatus(next);
  }
  const applyRead = useEffectEvent(follow);

  const metaStarted = meta?.started;
  useEffect(() => {
    let current = true;
    api
      .service()
      .then((s) => {
        if (!current) return;
        applyRead(s);
        setError(null);
      })
      .catch((e: unknown) => current && setError(describeError(e)));
    return () => {
      current = false;
    };
  }, [api, reads, metaStarted]);

  // Keep meta.service in step with status so the Settings dot and logo menu stay current.
  const listedRestart = meta?.service?.restart;
  const listedInstalled = meta?.service?.installed;
  useEffect(() => {
    if (!status || status.restart === 'restarting') return;
    if (status.restart !== listedRestart || status.installed !== listedInstalled) refresh.current();
  }, [status, listedRestart, listedInstalled]);

  // Poll while the restart waits or runs; a hidden page skips its turns, and a service on its way down is not an error.
  const waiting = status?.restart === 'pending' || status?.restart === 'restarting';
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      api
        .service()
        .then((s) => current && applyRead(s))
        .catch(() => {});
    }, 2000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [api, waiting]);

  async function runRestart(now: boolean, kind: 'start' | 'now' | 'idle') {
    if (!status) return false;
    setAction(kind);
    setFormError(null);
    setDone(null);
    saveRestartReceipt(status, now);
    try {
      const next = await api.restartService({ now });
      setConfirmOpen(false);
      follow(next);
      return true;
    } catch (e) {
      clearRestartReceipt();
      setFormError(`Could not restart: ${describeError(e)}`);
      // The installed binary may have changed since the status was read.
      setReads((n) => n + 1);
      return false;
    } finally {
      setAction(null);
    }
  }

  async function runCancel() {
    if (!status) return;
    setAction('cancel');
    setFormError(null);
    try {
      const next = await api.cancelRestartService();
      clearRestartReceipt();
      follow(next);
    } catch (e) {
      setFormError(`Could not cancel restart: ${describeError(e)}`);
      setReads((n) => n + 1);
    } finally {
      setAction(null);
    }
  }

  function onPressRestart() {
    if (!status || status.error) return;
    const busyTotal = restartBusyCount(status);
    if (busyTotal > 0) {
      setConfirm({ busy: status.busy ?? [], busyTotal, anchor: restartBtn.current });
      setConfirmOpen(true);
      return;
    }
    void runRestart(false, 'start');
  }

  if (!status) {
    return error ? (
      <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Could not read the UAM version: {error}</span>
        <Button size="sm" variant="secondary" onClick={() => setReads((n) => n + 1)}>
          Retry
        </Button>
      </Note>
    ) : (
      <Loading label="Reading the UAM version…" />
    );
  }

  const newer = restartNewerVersion(status);
  const busy = status.busy ?? [];
  const busyTotal = restartBusyCount(status);
  const target = restartTargetVersion(status);
  const canRestart = !status.error && (status.restart === 'none' || status.restart === 'available');
  const showButton = canRestart || status.restart === 'restarting';

  const doneText = done && (
    <>
      UAM restarted on {done.version}.
      {done.interrupted && done.interrupted.length > 0 && (
        <>
          {' '}
          Interrupted:{' '}
          <strong className="font-medium text-ink">
            {formatInterruptedList(done.interrupted, done.interrupted_more)}
          </strong>
          .
        </>
      )}
    </>
  );

  return (
    <div role="group" aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
          <div className="flex items-baseline gap-2 text-ui">
            <h3 id={titleId} className="font-medium text-ink">
              Version
            </h3>
            <span className="text-muted tabular-nums [overflow-wrap:anywhere]">{status.running}</span>
          </div>
          <div role="status" className="flex flex-col gap-1">
            {status.error ? (
              <Note className="[overflow-wrap:anywhere]">Could not read the installed UAM: {status.error}</Note>
            ) : status.restart === 'restarting' ? (
              <Note className="[overflow-wrap:anywhere]">Restarting UAM {target}…</Note>
            ) : (
              <>
                {newer && (
                  <Note className="[overflow-wrap:anywhere]">
                    UAM {newer} is installed (running {status.running}).
                  </Note>
                )}
                {status.restart === 'pending' && (
                  <Note tone="warn">
                    Restarts when no thread is working or waiting.
                    {busyTotal > 0 && (
                      <>
                        {' '}
                        Waiting for <WaitingList busy={busy} total={busyTotal} />.
                      </>
                    )}
                    {status.backup && ' Waiting for the backup to end. Restart now stops it.'}
                  </Note>
                )}
                {status.restart === 'none' &&
                  !newer &&
                  (doneText ? (
                    <Note>{doneText}</Note>
                  ) : (
                    <Note>Starts the installed UAM again, with the same flags and environment.</Note>
                  ))}
              </>
            )}
          </div>
          {status.restart === 'pending' && (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              {/* It stops the busy Threads at once: this button is the confirm step. */}
              <Button
                size="sm"
                variant="danger"
                loading={action === 'now'}
                disabled={!!action}
                onClick={() => void runRestart(true, 'now')}
              >
                {restartStopLabel(busyTotal)}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                loading={action === 'cancel'}
                disabled={!!action}
                onClick={() => void runCancel()}
              >
                Cancel restart
              </Button>
            </div>
          )}
        </div>
        {showButton && (
          <Button
            ref={restartBtn}
            size="md"
            variant={newer ? 'warning' : 'secondary'}
            loading={action === 'start' || status.restart === 'restarting'}
            disabled={!!action && action !== 'start'}
            onClick={onPressRestart}
          >
            <RotateCw aria-hidden="true" />
            {newer ? `Restart onto ${newer}` : 'Restart UAM'}
          </Button>
        )}
      </div>
      {formError && (
        <Note tone="error" role="alert" className="[overflow-wrap:anywhere]">
          {formError}
        </Note>
      )}
      {doneText && (newer || status.restart !== 'none') && <Note role="status">{doneText}</Note>}
      {confirm && (
        <RestartConfirm
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onClosed={() => setConfirm(null)}
          anchor={confirm.anchor}
          busy={confirm.busy}
          busyTotal={confirm.busyTotal}
          runningAction={action === 'now' || action === 'idle' ? action : null}
          onForce={() => void runRestart(true, 'now')}
          onIdle={() => runRestart(false, 'idle')}
        />
      )}
    </div>
  );
}
