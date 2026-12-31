import { ContextMenu, Count, MenuGroup, MenuSeparator, Tag, say } from '@nodaic/ui';
import { CheckCheck, RotateCw, X } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApi } from '../../ApiContext';
import { describeError, type ServiceStatus } from '../../api';
import { cn } from '../../lib/cn';
import { Dot } from '../common/status';
import { Spinner } from '../ui/spinner';
import { useApp } from '../common/primitives';
import { Button } from '../ui/button';
import type { ActionItem } from '../ui/actions';
import { Tip } from '../ui/tooltip';
import { UamMark } from '../ui/uam';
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
import { ActionItems } from '../ui/actions';

/**
 * The sidebar toggle (Ctrl/Cmd+B). In the sidebar header it hides the sidebar; at the start
 * of the main pane's header, once hidden, it brings it back. On a narrow screen it opens
 * and closes the drawer instead.
 */
export function SidebarToggle({
  id,
  open,
  onToggle,
  size = 'icon',
  inHeader = false,
  count = 0,
  side,
  onSuggestSettle,
}: Readonly<{
  id?: string;
  open: boolean;
  onToggle: () => void;
  size?: 'icon' | 'icon-md';
  inHeader?: boolean;
  /** Tasks that need you, shown on the button (beside the logo in the sidebar header); hidden at zero. */ count?: number;
  side?: TipSide;
  /** Gives the logo a right-click (long-press) menu, with no visible hint: Suggest auto settle, then a short line on what it started. */
  onSuggestSettle?: () => Promise<number>;
}>) {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const label = (open ? 'Hide sidebar' : 'Show sidebar') + (count > 0 ? `, ${count} need you` : '');
  const [shell, setShell] = useState<HTMLSpanElement | null>(null);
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
  const readService = (show: boolean) => {
    if (!show) return;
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
  };
  /** Says a short result at the logo. */
  const tell = (text: string) => void say(shell, text);

  const restarting = service?.restart === 'restarting';
  const followRestart = useEffectEvent((next: ServiceStatus) => {
    if (service && serviceRestarted(service, next)) {
      setFetchedService(next);
      tell(`UAM restarted on ${next.running}.`);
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
      return true;
    } catch (e) {
      clearRestartReceipt();
      tell(`Could not restart: ${describeError(e)}`);
      void api.service().then(setFetchedService, () => {});
      return false;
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
      tell(`Could not cancel restart: ${describeError(e)}`);
    } finally {
      setRestartAction(null);
    }
  }

  async function onMenuRestart() {
    const current = (await pendingRead.current) ?? latestService.current;
    if (!current) return;
    if (current.error) {
      tell(`Could not restart: ${current.error}`);
      return;
    }
    if (current.restart === 'pending' || current.restart === 'restarting') return;
    if (restartBusyCount(current) > 0) {
      // Its code is off the first load; the idle page has it (components/behindHome.ts).
      const code = await import('../UamService').catch(() => null);
      if (!code) return tell('Could not restart: the page could not load its next part.');
      setConfirm({ status: current, anchor: shell, View: code.RestartConfirm });
      setConfirmOpen(true);
      return;
    }
    await runRestart(current, false, 'start');
  }
  const toggle = (
    <Count count={count} tone="attention" label={false}>
      <Tip
        side={side}
        label={
          <>
            <span className="block">UAM</span>
            {label}
            <span className="block text-muted">Ctrl+B</span>
          </>
        }
      >
        <Button
          id={id}
          size={inHeader ? 'icon-md' : size}
          aria-label={label}
          aria-expanded={open}
          aria-keyshortcuts="Control+B Meta+B"
          onClick={onToggle}
        >
          <UamMark className="size-5 text-ink" />
        </Button>
      </Tip>
    </Count>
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
              (n) => tell(n ? `Checking ${n} ${n === 1 ? 'thread' : 'threads'}…` : 'No finished threads to check'),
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
          icon: <Spinner />,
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
  const status = restarting && service && (
    <output
      className={cn(
        'pointer-events-none z-40 whitespace-nowrap',
        side === 'right' ? 'fixed top-2 left-rail-collapsed ml-1.5' : 'absolute top-full left-0 mt-1',
      )}
    >
      <Tag>
        <Spinner />
        Restarting UAM {restartTarget}…
      </Tag>
    </output>
  );
  return (
    <span ref={setShell} className="relative inline-flex">
      <ContextMenu trigger={<span className="inline-flex">{toggle}</span>} onOpenChange={readService}>
        <ActionItems items={settleItems} />
        {settleItems.length > 0 && canRestartMenu && <MenuSeparator />}
        {service?.restart === 'pending' ? (
          <MenuGroup label={restartWaitCaption(busyTotal, service.backup)}>
            <ActionItems items={restartItems} />
          </MenuGroup>
        ) : (
          <ActionItems items={restartItems} />
        )}
      </ContextMenu>
      {confirm && (
        <confirm.View
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          onClosed={() => setConfirm(null)}
          anchor={confirm.anchor}
          busy={confirm.status.busy ?? []}
          busyTotal={restartBusyCount(confirm.status)}
          runningAction={restartAction === 'now' || restartAction === 'idle' ? restartAction : null}
          onForce={() => void runRestart(confirm.status, true, 'now')}
          onIdle={() => runRestart(confirm.status, false, 'idle')}
        />
      )}
      {/* The collapsed rail clips its contents, including fixed descendants. */}
      {status && side === 'right' ? createPortal(status, document.body) : status}
    </span>
  );
}
