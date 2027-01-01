// What a right click on the logo (toggle.tsx) opens: Suggest auto settle, and the restart of UAM with its question and its
// state. It comes with the other windows that open over Home (components/ui/windows.ts).
import { MenuGroup, MenuSeparator, Tag, say } from '@nodaic/ui';
import { CheckCheck, RotateCw, X } from 'lucide-react';
import { useEffect, useEffectEvent } from 'react';
import { createPortal } from 'react-dom';
import { describeError, type ApiClient, type ServiceStatus } from '../../api';
import { cn } from '../../lib/cn';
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
import { Dot } from '../common/status';
import { ActionItems, type ActionItem } from '../ui/actions';
import { Spinner } from '../ui/spinner';
import type { RestartConfirm } from '../UamService';
import type { TipSide } from './controls';

/** The question before a restart that stops threads; it stays until its exit has run. */
export interface RestartQuestion {
  status: ServiceStatus;
  open: boolean;
  /** What it was asked for and is on its way. */
  running: 'now' | 'idle' | null;
  View: typeof RestartConfirm;
}

/** What the logo holds of the service. */
export interface Logo {
  api: ApiClient;
  /** The box of the logo. */
  shell: Element | null;
  side: TipSide | undefined;
  service: ServiceStatus | null;
  onService: (service: ServiceStatus) => void;
  /** The newest status: the read that the menu started as it opened, else the one that is shown. */
  newest: () => Promise<ServiceStatus | null>;
  question: RestartQuestion | null;
  onQuestion: (next: (now: RestartQuestion | null) => RestartQuestion | null) => void;
  refreshMeta: () => void;
  onSuggestSettle: (() => Promise<number>) | undefined;
}

/** Says a short result at the logo. */
const tell = ({ shell }: Logo, text: string) => void say(shell, text);

async function restart(logo: Logo, base: ServiceStatus, running: RestartQuestion['running']) {
  const { api, onService, onQuestion, refreshMeta } = logo;
  const now = running === 'now';
  onQuestion((question) => question && { ...question, running });
  saveRestartReceipt(base, now);
  try {
    const next = await api.restartService({ now });
    onQuestion((question) => question && { ...question, open: false });
    onService(next);
    if (next.restart !== 'restarting') refreshMeta();
    return true;
  } catch (e) {
    clearRestartReceipt();
    tell(logo, `Could not restart: ${describeError(e)}`);
    void api.service().then(onService, () => {});
    return false;
  } finally {
    onQuestion((question) => question && { ...question, running: null });
  }
}

async function cancel(logo: Logo) {
  try {
    const next = await logo.api.cancelRestartService();
    clearRestartReceipt();
    logo.onService(next);
    logo.refreshMeta();
  } catch (e) {
    tell(logo, `Could not cancel restart: ${describeError(e)}`);
  }
}

async function ask(logo: Logo) {
  const status = await logo.newest();
  if (!status) return;
  if (status.error) return tell(logo, `Could not restart: ${status.error}`);
  if (status.restart === 'pending' || status.restart === 'restarting') return;
  if (!restartBusyCount(status)) return void (await restart(logo, status, null));
  // The idle page has its code (components/behindHome.ts).
  const code = await import('../UamService').catch(() => null);
  if (!code) return tell(logo, 'Could not restart: the page could not load its next part.');
  logo.onQuestion(() => ({ status, open: true, running: null, View: code.RestartConfirm }));
}

function restartItems(logo: Logo, service: ServiceStatus): ActionItem[] {
  if (service.restart === 'restarting')
    return [
      {
        key: 'restarting',
        label: `Restarting UAM ${restartTargetVersion(service)}…`,
        icon: <Spinner />,
        disabled: true,
        onSelect: () => {},
      },
    ];
  if (service.restart === 'pending')
    return [
      {
        key: 'restart-now',
        label: restartStopLabel(restartBusyCount(service)),
        icon: <RotateCw />,
        onSelect: () => void restart(logo, service, 'now'),
      },
      { key: 'cancel-restart', label: 'Cancel restart', icon: <X />, onSelect: () => void cancel(logo) },
    ];
  const newer = restartNewerVersion(service);
  return [
    {
      key: 'restart-uam',
      label: newer ? `Restart onto ${newer}` : 'Restart UAM',
      icon: <RotateCw />,
      warning: !!newer,
      end: newer ? <Dot tone="warning" /> : undefined,
      takesFocus: true,
      onSelect: () => void ask(logo),
    },
  ];
}

/** The entries of the menu. */
export function LogoMenu(logo: Readonly<Logo>) {
  const { service, onSuggestSettle } = logo;
  const canRestart = service && !service.error ? service : null;
  const restarts = canRestart && <ActionItems items={restartItems(logo, canRestart)} />;
  return (
    <>
      {onSuggestSettle && (
        <ActionItems
          items={[
            {
              key: 'suggest-settle',
              label: 'Suggest auto settle',
              icon: <CheckCheck />,
              onSelect: () =>
                void onSuggestSettle().then(
                  (n) =>
                    tell(logo, n ? `Checking ${n} ${n === 1 ? 'thread' : 'threads'}…` : 'No finished threads to check'),
                  () => {},
                ),
            },
          ]}
        />
      )}
      {onSuggestSettle && restarts && <MenuSeparator />}
      {canRestart?.restart === 'pending' ? (
        <MenuGroup label={restartWaitCaption(restartBusyCount(canRestart), canRestart.backup)}>{restarts}</MenuGroup>
      ) : (
        restarts
      )}
    </>
  );
}

/** At the logo: the question before a restart, and that UAM restarts now, until it is back. */
export function LogoRestart(logo: Readonly<Logo>) {
  const { api, question, onQuestion, service, onService, side, shell, refreshMeta } = logo;
  const restarting = service?.restart === 'restarting';
  const followRestart = useEffectEvent((next: ServiceStatus) => {
    if (service && serviceRestarted(service, next)) tell(logo, `UAM restarted on ${next.running}.`);
    else if (next.restart === 'restarting') return;
    onService(next);
    refreshMeta();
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
  const status = restarting && (
    <output
      className={cn(
        'pointer-events-none z-40 whitespace-nowrap',
        side === 'right' ? 'fixed top-2 left-rail-collapsed ml-1.5' : 'absolute top-full left-0 mt-1',
      )}
    >
      <Tag>
        <Spinner />
        Restarting UAM {restartTargetVersion(service)}…
      </Tag>
    </output>
  );
  return (
    <>
      {question && (
        <question.View
          open={question.open}
          onOpenChange={(open) => onQuestion((now) => now && { ...now, open })}
          onClosed={() => onQuestion(() => null)}
          anchor={shell}
          busy={question.status.busy ?? []}
          busyTotal={restartBusyCount(question.status)}
          runningAction={question.running}
          onForce={() => void restart(logo, question.status, 'now')}
          onIdle={() => restart(logo, question.status, 'idle')}
        />
      )}
      {/* The collapsed rail clips its contents, including fixed descendants. */}
      {status && side === 'right' ? createPortal(status, document.body) : status}
    </>
  );
}
