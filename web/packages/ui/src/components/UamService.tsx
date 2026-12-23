import { AlertDialog as BaseAlertDialog } from '@base-ui/react/alert-dialog';
import { Popover as BasePopover } from '@base-ui/react/popover';
import { RotateCw } from 'lucide-react';
import { Fragment, useContext, useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, type BusyThread, type ServiceStatus } from '../api';
import { cn } from '../lib/cn';
import { useBackCloses } from '../lib/sheetHistory';
import { Loading, Note, ProjectBadge, StateLabel, useApp, type StatusWord } from './common';
import { TaskList } from './taskActions';
import { Button, corner } from './ui/button';
import { PHONE } from './ui/dialog';
import { floatClass, popupClass as floatingClass } from './ui/menu';

const RESTART_KEY = 'uam.restart';

interface RestartReceipt {
  from_version: string;
  from_started_at?: string;
  forced?: boolean;
  interrupted?: string[];
  interrupted_more?: number;
}

interface RestartDone {
  version: string;
  interrupted?: string[];
  interrupted_more?: number;
}

/** Another version than the running one is installed at the binary's path; null otherwise. */
export function restartNewerVersion(status: ServiceStatus | null | undefined): string | null {
  return status?.installed && status.installed !== status.running ? status.installed : null;
}

/** The version a restart will run onto. */
export function restartTargetVersion(status: ServiceStatus): string {
  return restartNewerVersion(status) ?? status.installed ?? status.running;
}

/** Total busy Threads holding back an idle restart or stopped by a forced one. */
export function restartBusyCount(status: ServiceStatus | null | undefined): number {
  return status?.busy_total ?? status?.busy?.length ?? 0;
}

/** Label for the forced-restart button and menu item. */
export function restartStopLabel(count: number): string {
  return count > 0 ? `Restart now (stops ${count} ${count === 1 ? 'thread' : 'threads'})` : 'Restart now';
}

/** Caption above the logo menu's waiting actions. */
export function restartWaitCaption(count: number, backup = false): string {
  const waits = [count > 0 && `${count} ${count === 1 ? 'thread' : 'threads'}`, backup && 'a backup'].filter(Boolean);
  return waits.length ? `Restart waits for ${waits.join(' and ')}` : 'Restart is waiting';
}

/** A restart onto a newer version is on offer, or a restart is pending: Settings carries a dot. */
export function restartOffered(status: ServiceStatus | undefined): boolean {
  return !!status?.installed && (status.restart === 'available' || status.restart === 'pending');
}

/** The Settings button's notice while a restart onto an update is on offer or a restart waits. */
export function restartNotice(status: ServiceStatus | undefined): string | undefined {
  if (!restartOffered(status)) return undefined;
  const newer = restartNewerVersion(status);
  return newer ? `UAM ${newer} installed; restart to run it` : 'UAM restart waiting for busy threads';
}

/** Reports whether `next` comes from a restarted process compared with `prev`. */
export function serviceRestarted(prev: { running: string; started_at?: string }, next: ServiceStatus): boolean {
  if (next.restart === 'restarting') return false;
  if (prev.running !== next.running) return true;
  return !!prev.started_at && !!next.started_at && prev.started_at !== next.started_at;
}

function readRestartReceipt(): RestartReceipt | null {
  try {
    const raw = sessionStorage.getItem(RESTART_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RestartReceipt>;
    if (typeof parsed.from_version !== 'string') return null;
    return {
      from_version: parsed.from_version,
      ...(typeof parsed.from_started_at === 'string' ? { from_started_at: parsed.from_started_at } : {}),
      ...(parsed.forced === true ? { forced: true } : {}),
      ...(Array.isArray(parsed.interrupted)
        ? { interrupted: parsed.interrupted.filter((t): t is string => typeof t === 'string') }
        : {}),
      ...(typeof parsed.interrupted_more === 'number' && parsed.interrupted_more > 0
        ? { interrupted_more: parsed.interrupted_more }
        : {}),
    };
  } catch {
    return null;
  }
}

/** Remembers the service identity and (when forced) the busy Thread titles across a reload. */
export function saveRestartReceipt(status: ServiceStatus, forced: boolean): void {
  const busy = status.busy ?? [];
  const total = restartBusyCount(status);
  const receipt: RestartReceipt = {
    from_version: status.running,
    ...(status.started_at ? { from_started_at: status.started_at } : {}),
    ...(forced
      ? {
          forced: true,
          interrupted: busy.map((t) => t.title),
          ...(total > busy.length ? { interrupted_more: total - busy.length } : {}),
        }
      : {}),
  };
  try {
    sessionStorage.setItem(RESTART_KEY, JSON.stringify(receipt));
  } catch {
    /* Storage refused: live polling still detects the restart while the page stays open. */
  }
}

export function clearRestartReceipt(): void {
  try {
    sessionStorage.removeItem(RESTART_KEY);
  } catch {
    /* Storage refused. */
  }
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

const onScreen = (el: Element | null | undefined): el is Element => !!el?.isConnected && el.getClientRects().length > 0;

const alertBackdropClass =
  'fixed inset-0 z-55 bg-backdrop transition-opacity duration-150 ease-app data-ending-style:duration-100 data-ending-style:ease-exit data-starting-style:opacity-0 data-ending-style:opacity-0 starting:opacity-0';

const alertViewportClass =
  'fixed inset-0 z-55 grid place-items-center overflow-y-auto overflow-x-hidden p-4 max-sm:items-end max-sm:p-0 max-sm:pb-[var(--app-bottom,0px)]';

const alertPopupClass =
  `${corner.xl} ${floatClass} ` +
  'relative flex max-h-[calc(var(--app-height,100dvh)-32px)] w-full min-w-0 max-w-sheet flex-col p-5 text-body shadow-modal outline-hidden transition-[opacity,scale,translate] duration-160 ease-app data-ending-style:duration-100 data-ending-style:ease-exit data-starting-style:translate-y-1 data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:translate-y-0.5 data-ending-style:scale-[0.97] data-ending-style:opacity-0 starting:translate-y-1 starting:scale-[0.97] starting:opacity-0 max-sm:max-w-none max-sm:rounded-b-none max-sm:pb-[max(20px,env(safe-area-inset-bottom))]';

export interface RestartConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  anchor: Element | null;
  side?: 'bottom' | 'right';
  align?: 'start' | 'end';
  busy: readonly BusyThread[];
  busyTotal: number;
  runningAction: 'now' | 'idle' | null;
  onForce: () => void;
  onIdle: () => void;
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
 * Confirmation shown when restarting while Threads are busy: anchored to the control that asked on desktop
 * (centred dialog on a phone or when the anchor is off screen). "Restart now" is first and takes initial focus.
 */
export function RestartConfirm({
  open,
  onOpenChange,
  onClosed,
  anchor,
  side = 'bottom',
  align = 'end',
  busy,
  busyTotal,
  runningAction,
  onForce,
  onIdle,
}: Readonly<RestartConfirmProps>) {
  const { projects, sessions } = useContext(TaskList);
  const { settings } = useApp();
  const forceRef = useRef<HTMLButtonElement>(null);
  const [resolvedAnchor, setResolvedAnchor] = useState<Element | null | undefined>(undefined);
  const [wasOpen, setWasOpen] = useState(false);
  useBackCloses(open, () => onOpenChange(false));
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setResolvedAnchor(!window.matchMedia(PHONE).matches && onScreen(anchor) ? anchor : null);
  }
  const handleClosed = () => {
    setResolvedAnchor(undefined);
    onClosed?.();
  };
  if (resolvedAnchor === undefined) return null;

  const count = busyTotal || busy.length;
  const title = count === 1 ? 'Restart UAM? 1 thread is busy' : `Restart UAM? ${count} threads are busy`;
  const [one, many] = AFTER_RESTART[settings.resume_turns ?? 'allow_all'];
  const description = count === 1 ? `Restart now stops it. ${one}` : `Restart now stops them. ${many}`;
  const more = Math.max(0, count - busy.length);

  const list = (
    <ul className="mt-2 flex max-h-48 flex-col gap-1.5 overflow-y-auto border-t border-hairline pt-2">
      {busy.map((t) => {
        const session = sessions.find((s) => s.id === t.id);
        const project = session ? projects.find((p) => p.id === session.project_id) : undefined;
        const info = busyStateInfo(t.state);
        return (
          <li key={t.id} className="flex min-w-0 items-center gap-2 py-0.5">
            {project && <ProjectBadge badge={project.badge} className="size-4 rounded-[4px] text-meta" />}
            <span className="min-w-0 flex-1 truncate text-ui text-ink">{t.title}</span>
            <StateLabel status={info.status} text={info.label} className="shrink-0" />
          </li>
        );
      })}
      {more > 0 && <li className="text-caption text-muted">and {more} more</li>}
    </ul>
  );

  const buttons = (
    <>
      <div className="fade-rule mt-2" aria-hidden="true" />
      <div className="mt-2 flex flex-col gap-1.5">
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
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            className="flex-1"
            loading={runningAction === 'idle'}
            disabled={!!runningAction}
            onClick={onIdle}
          >
            Restart when idle
          </Button>
          <Button size="sm" variant="ghost" disabled={!!runningAction} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
        </div>
      </div>
    </>
  );

  if (resolvedAnchor) {
    return (
      <BasePopover.Root
        open={open}
        onOpenChange={onOpenChange}
        onOpenChangeComplete={(o) => !o && handleClosed()}
        modal="trap-focus"
      >
        <BasePopover.Portal>
          <BasePopover.Positioner
            anchor={resolvedAnchor}
            side={side}
            align={align}
            sideOffset={6}
            collisionPadding={8}
            className="z-55 outline-hidden"
          >
            <BasePopover.Popup
              data-popup=""
              role="alertdialog"
              aria-modal="true"
              initialFocus={forceRef}
              className={cn(floatingClass, 'flex w-80 max-w-[calc(100vw-16px)] flex-col gap-1 p-3 text-ui text-body')}
            >
              <BasePopover.Title className="text-ui font-medium text-ink">{title}</BasePopover.Title>
              <BasePopover.Description className="text-caption text-muted">{description}</BasePopover.Description>
              {list}
              {buttons}
            </BasePopover.Popup>
          </BasePopover.Positioner>
        </BasePopover.Portal>
      </BasePopover.Root>
    );
  }

  return (
    <BaseAlertDialog.Root open={open} onOpenChange={onOpenChange} onOpenChangeComplete={(o) => !o && handleClosed()}>
      <BaseAlertDialog.Portal>
        <BaseAlertDialog.Backdrop forceRender className={alertBackdropClass} />
        <BaseAlertDialog.Viewport className={alertViewportClass}>
          <BaseAlertDialog.Popup data-popup="" className={alertPopupClass} initialFocus={forceRef}>
            <BaseAlertDialog.Title className="text-display-sm text-ink">{title}</BaseAlertDialog.Title>
            <BaseAlertDialog.Description className="mt-2 text-ui text-body">{description}</BaseAlertDialog.Description>
            {list}
            {buttons}
          </BaseAlertDialog.Popup>
        </BaseAlertDialog.Viewport>
      </BaseAlertDialog.Portal>
    </BaseAlertDialog.Root>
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
    if (!status) return;
    setAction(kind);
    setFormError(null);
    setDone(null);
    saveRestartReceipt(status, now);
    try {
      const next = await api.restartService({ now });
      setConfirmOpen(false);
      follow(next);
    } catch (e) {
      clearRestartReceipt();
      setFormError(`Could not restart: ${describeError(e)}`);
      // The installed binary may have changed since the status was read.
      setReads((n) => n + 1);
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
          align="end"
          busy={confirm.busy}
          busyTotal={confirm.busyTotal}
          runningAction={action === 'now' || action === 'idle' ? action : null}
          onForce={() => void runRestart(true, 'now')}
          onIdle={() => void runRestart(false, 'idle')}
        />
      )}
    </div>
  );
}
