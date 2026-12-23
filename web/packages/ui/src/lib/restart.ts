// Restarting UAM: what a service status means for it, and the receipt a tab keeps over the reload. Plain rules, so the
// sidebar has them without the confirmation (components/UamService.tsx).

import type { ServiceStatus } from '../api';

const RESTART_KEY = 'uam.restart';

interface RestartReceipt {
  from_version: string;
  from_started_at?: string;
  forced?: boolean;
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

/** What the tab remembered before the restart, or null. */
export function readRestartReceipt(): RestartReceipt | null {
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
