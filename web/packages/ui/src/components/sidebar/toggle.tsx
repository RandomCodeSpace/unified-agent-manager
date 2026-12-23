import { CheckCheck, RotateCw, X } from 'lucide-react';
import { useContext, useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApi } from '../../ApiContext';
import { describeError, taskName, type ServiceStatus } from '../../api';
import { cn } from '../../lib/cn';
import type { ThreadActivity } from '../../lib/tasks';
import { Dot, ProjectBadge, WorkingMark } from '../common/status';
import { relTime, useApp } from '../common/primitives';
import { TaskList } from '../taskActions';
import { Button, iconBadgeClass, rowClass as baseRowClass } from '../ui/button';
import type { ActionItem } from '../ui/menu';
import { Popover } from '../ui/popover';
import { Tip } from '../ui/tooltip';
import { UamMark, uamText } from '../ui/uam';
import type { TipSide } from './controls';
import {
  clearRestartReceipt,
  restartBusyCount,
  restartNewerVersion,
  restartStopLabel,
  restartTargetVersion,
  restartWaitCaption,
  saveRestartReceipt,
  serviceRestarted,
} from '../../lib/restart';
import type { RestartConfirm } from '../UamService';
import { ContextActions, useLazyContextMenu } from '../ui/contextMenu';

function WorkingThreads({ activity, onClose }: Readonly<{ activity: ThreadActivity; onClose: () => void }>) {
  const { openTask } = useContext(TaskList);
  return (
    <div className="min-h-0 overflow-y-auto overscroll-contain">
      {activity.working.map((thread) => {
        const project = activity.projectOf.get(thread.project_id)!;
        return (
          <button
            key={thread.id}
            type="button"
            className={cn(
              baseRowClass,
              'h-11.5 flex-col items-stretch justify-center gap-0.5 text-ink focus-visible:-outline-offset-2',
            )}
            onClick={() => {
              onClose();
              openTask(thread.id);
            }}
          >
            <span className="truncate">{uamText(taskName(thread) || 'New thread')}</span>
            <span className="flex items-center gap-1.5 text-caption text-muted">
              <ProjectBadge badge={project.badge} />
              <span className="truncate">{project.name}</span>
              <span className="ml-auto shrink-0">{relTime(thread.updated_at)}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** A count that is drawn, not text: the button's name and description say it in words, and a label with bare numbers would not match them. */
const DRAWN = 'before:content-[attr(data-count)]';

/**
 * The sidebar toggle (Ctrl/Cmd+B). In the sidebar header it hides the sidebar; at the start
 * of the main pane's header, once hidden, it brings it back. On a narrow screen it opens
 * and closes the drawer instead.
 */
export function SidebarToggle({
  id,
  activity,
  open,
  onToggle,
  size = 'icon',
  inHeader = false,
  count = 0,
  side,
  className,
  onSuggestSettle,
}: Readonly<{
  id?: string;
  activity?: ThreadActivity;
  open: boolean;
  onToggle: () => void;
  size?: 'icon' | 'icon-md';
  inHeader?: boolean;
  /** Tasks that need you, shown on the button (beside the logo in the sidebar header); hidden at zero. */ count?: number;
  side?: TipSide;
  className?: string;
  /** Gives the logo a right-click (long-press) menu, with no visible hint: Suggest auto settle, then a short line on what it started. */
  onSuggestSettle?: () => Promise<number>;
}>) {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const label = (open ? 'Hide sidebar' : 'Show sidebar') + (count > 0 ? `, ${count} need you` : '');
  const working = activity?.working.length ?? 0;
  const canPreview = working > 0 && (inHeader ? open : !open);
  const [preview, setPreview] = useState<'hover' | 'keyboard' | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLSpanElement>(null);
  const metaService = meta?.service ?? null;
  const [fetchedService, setFetchedService] = useState<ServiceStatus | null>(null);
  const [prevMetaService, setPrevMetaService] = useState(metaService);
  if (metaService !== prevMetaService) {
    setPrevMetaService(metaService);
    setFetchedService(metaService);
  }
  const service = fetchedService ?? metaService;
  const latestService = useRef<ServiceStatus | null>(service);
  useEffect(() => {
    latestService.current = service;
  }, [service]);
  const pendingRead = useRef<Promise<ServiceStatus | null> | null>(null);
  const [restartAction, setRestartAction] = useState<'start' | 'now' | 'idle' | 'cancel' | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirm, setConfirm] = useState<{
    status: ServiceStatus;
    anchor: Element | null;
    View: typeof RestartConfirm;
  } | null>(null);
  const context = useLazyContextMenu((show) => {
    if (!show) return;
    setPreview(null);
    if (!metaService) return;
    const read = api
      .service()
      .then((s) => {
        setFetchedService(s);
        return s;
      })
      .catch(() => null);
    pendingRead.current = read;
    void read.finally(() => {
      if (pendingRead.current === read) pendingRead.current = null;
    });
  });
  if (!canPreview && preview !== null) setPreview(null);
  const [started, setStarted] = useState('');
  useEffect(() => {
    if (!started) return;
    const done = setTimeout(() => setStarted(''), 3000);
    return () => clearTimeout(done);
  }, [started]);

  const restarting = service?.restart === 'restarting';
  const followRestart = useEffectEvent((next: ServiceStatus) => {
    if (service && serviceRestarted(service, next)) {
      setFetchedService(next);
      setStarted(`UAM restarted on ${next.running}.`);
      refreshMeta();
    } else if (next.restart !== 'restarting') {
      setFetchedService(next);
      refreshMeta();
    }
  });
  useEffect(() => {
    if (!restarting) return;
    let current = true;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      api
        .service()
        .then((s) => current && followRestart(s))
        .catch(() => {});
    }, 2000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [api, restarting]);

  async function runRestart(base: ServiceStatus, now: boolean, kind: 'start' | 'now' | 'idle') {
    setRestartAction(kind);
    saveRestartReceipt(base, now);
    try {
      const next = await api.restartService({ now });
      setConfirmOpen(false);
      setFetchedService(next);
      if (next.restart !== 'restarting') refreshMeta();
    } catch (e) {
      clearRestartReceipt();
      setStarted(`Could not restart: ${describeError(e)}`);
      void api.service().then(setFetchedService, () => {});
    } finally {
      setRestartAction(null);
    }
  }

  async function runCancel() {
    setRestartAction('cancel');
    try {
      const next = await api.cancelRestartService();
      clearRestartReceipt();
      setFetchedService(next);
      refreshMeta();
    } catch (e) {
      setStarted(`Could not cancel restart: ${describeError(e)}`);
    } finally {
      setRestartAction(null);
    }
  }

  async function onMenuRestart() {
    const current = (await pendingRead.current) ?? latestService.current;
    if (!current) return;
    if (current.error) {
      setStarted(`Could not restart: ${current.error}`);
      return;
    }
    if (current.restart === 'pending' || current.restart === 'restarting') return;
    if (restartBusyCount(current) > 0) {
      // Its code is off the first load; the idle page has it (components/behindHome.ts).
      const code = await import('../UamService').catch(() => null);
      if (!code) return setStarted('Could not restart: the page could not load its next part.');
      setConfirm({ status: current, anchor: shellRef.current, View: code.RestartConfirm });
      setConfirmOpen(true);
      return;
    }
    await runRestart(current, false, 'start');
  }
  const toggle = (
    <Popover.Root
      open={canPreview && !!preview}
      onOpenChange={(next, details) => {
        // A click always toggles the sidebar. Hover and ArrowDown open the working list.
        if (next && (!canPreview || details.reason === 'trigger-press')) return details.cancel();
        setPreview(next ? 'hover' : null);
      }}
    >
      <Tip
        side={side}
        disabled={canPreview}
        label={
          <>
            <span className="block">UAM</span>
            {label}
            <span className="block text-on-primary/70">Ctrl+B</span>
          </>
        }
      >
        <Popover.Trigger
          id={id}
          openOnHover={canPreview}
          delay={180}
          closeDelay={220}
          aria-label={label}
          aria-description={canPreview ? `${working} working. Down arrow to view working threads.` : undefined}
          aria-expanded={open}
          aria-haspopup={canPreview ? 'dialog' : undefined}
          aria-keyshortcuts="Control+B Meta+B"
          onClick={onToggle}
          onKeyDown={(event) => {
            if (canPreview && event.key === 'ArrowDown') {
              event.preventDefault();
              if (preview) popup.current?.querySelector('button')?.focus();
              else setPreview('keyboard');
            }
          }}
          render={
            <Button size={inHeader ? 'md' : size} className={cn('[&_svg]:size-5', inHeader && 'px-2', className)} />
          }
        >
          <UamMark className={cn('text-ink', working > 0 && !inHeader && side !== 'right' && 'translate-y-1')} />
          {/* The three rail counts differ in shape as well as colour: Working is a ring, Needs you a filled circle, Can settle a square. */}
          {/* Not in the open sidebar's header: each row there says it. */}
          {working > 0 && !inHeader && (
            <span
              aria-hidden="true"
              data-badge="working"
              data-count={working}
              className={cn(
                iconBadgeClass,
                'border border-activity bg-rail text-activity',
                DRAWN,
                side === 'right' && '-top-2.5',
              )}
            />
          )}
          {count > 0 && (
            <span
              aria-hidden="true"
              data-count={count}
              className={cn(
                'absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-attention-fill px-1 text-meta font-semibold text-on-attention-fill tabular-nums forced-edge pointer-coarse:top-0.5 pointer-coarse:right-0.5',
                DRAWN,
              )}
            />
          )}
        </Popover.Trigger>
      </Tip>
      {activity && canPreview && (
        <Popover.Content
          ref={popup}
          side={side ?? 'bottom'}
          sideOffset={side === 'right' ? 14 : 6}
          initialFocus={preview === 'keyboard'}
          className="w-80 max-h-[min(70dvh,var(--available-height))] p-2"
        >
          <div className="flex items-center justify-between px-2 py-1">
            <Popover.Title>{working} working</Popover.Title>
            <span className="text-caption text-badge-blue">{activity.activeCount} open</span>
          </div>
          <WorkingThreads activity={activity} onClose={() => setPreview(null)} />
        </Popover.Content>
      )}
    </Popover.Root>
  );
  const canRestartMenu = !!service && !service.error;
  if (!onSuggestSettle && !canRestartMenu) return toggle;
  const settleItems: ActionItem[] = onSuggestSettle
    ? [
        {
          key: 'suggest-settle',
          label: 'Suggest auto settle',
          icon: <CheckCheck />,
          onSelect: () =>
            void onSuggestSettle().then(
              (n) =>
                setStarted(n ? `Checking ${n} ${n === 1 ? 'thread' : 'threads'}…` : 'No finished threads to check'),
              () => {},
            ),
        },
      ]
    : [];
  const newer = restartNewerVersion(service);
  const busyTotal = restartBusyCount(service);
  const restartTarget = service ? restartTargetVersion(service) : '';
  let restartItems: ActionItem[] = [];
  if (canRestartMenu && service) {
    if (service.restart === 'restarting') {
      restartItems = [
        {
          key: 'restarting',
          label: `Restarting UAM ${restartTarget}…`,
          icon: <WorkingMark />,
          disabled: true,
          onSelect: () => {},
        },
      ];
    } else if (service.restart === 'pending') {
      restartItems = [
        {
          key: 'restart-now',
          label: restartStopLabel(busyTotal),
          icon: <RotateCw />,
          onSelect: () => void runRestart(service, true, 'now'),
        },
        {
          key: 'cancel-restart',
          label: 'Cancel restart',
          icon: <X />,
          onSelect: () => void runCancel(),
        },
      ];
    } else {
      restartItems = [
        {
          key: 'restart-uam',
          label: newer ? `Restart onto ${newer}` : 'Restart UAM',
          icon: <RotateCw />,
          warning: !!newer,
          end: newer ? <Dot tone="warning" /> : undefined,
          takesFocus: true,
          onSelect: () => void onMenuRestart(),
        },
      ];
    }
  }
  const statusContent =
    restarting && service ? (
      <>
        <WorkingMark />
        <span>Restarting UAM {restartTarget}…</span>
      </>
    ) : (
      started || null
    );
  const status = statusContent && (
    <span
      role="status"
      className={cn(
        'pointer-events-none z-40 inline-flex items-center gap-1.5 rounded-md bg-float px-2.5 py-1.5 text-caption whitespace-nowrap text-body shadow-float transition-opacity duration-150 starting:opacity-0',
        side === 'right' ? 'fixed top-2 left-rail-collapsed ml-1.5' : 'absolute top-full left-0 mt-1',
      )}
    >
      {statusContent}
    </span>
  );
  return (
    <span ref={shellRef} {...context.shell} className="relative inline-flex">
      {toggle}
      {context.menu(
        <>
          <ContextActions items={settleItems} />
          <ContextActions
            items={restartItems}
            label={service?.restart === 'pending' ? restartWaitCaption(busyTotal, service.backup) : undefined}
            separator={settleItems.length > 0}
          />
        </>,
      )}
      {confirm && (
        <confirm.View
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onClosed={() => setConfirm(null)}
          anchor={confirm.anchor}
          side={side === 'right' ? 'right' : 'bottom'}
          align="start"
          busy={confirm.status.busy ?? []}
          busyTotal={restartBusyCount(confirm.status)}
          runningAction={restartAction === 'now' || restartAction === 'idle' ? restartAction : null}
          onForce={() => void runRestart(confirm.status, true, 'now')}
          onIdle={() => void runRestart(confirm.status, false, 'idle')}
        />
      )}
      {/* The collapsed rail clips its contents, including fixed descendants. */}
      {status && side === 'right' ? createPortal(status, document.body) : status}
    </span>
  );
}
