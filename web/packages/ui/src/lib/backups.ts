import type { ApiClient, BackupProject, Backups } from '../api';

const targets = new WeakMap<ApiClient, EventTarget>();

/** Where one service's SSE event `backups` is re-sent for its open Backups page (useEventStream); `detail` is the event's data. */
export function backupEventsFor(api: ApiClient): EventTarget {
  let target = targets.get(api);
  if (!target) {
    target = new EventTarget();
    targets.set(api, target);
  }
  return target;
}

/** The event's data when it carries the whole list, as GET /api/backups does; otherwise the page reads the list again. */
export function backupsFromEvent(data: unknown): Backups | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Partial<Backups>;
  return Array.isArray(d.items) && d.estimate ? (d as Backups) : null;
}

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

/** A file size with one decimal: "6.8 MB", "1.2 GB"; under 1 MB in whole KB. */
export function backupSize(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / KB))} KB`;
}

/** When a backup was made: "today, 10:43", else the date and time ("11 Dec 2026, 09:15" in en-GB). */
export function backupWhen(iso: string, now = new Date(), locale?: string): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (at.toDateString() === now.toDateString()) return `today, ${time}`;
  const date = at.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  return `${date}, ${time}`;
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** "14 Projects, 398 Threads and 6 Routines"; `last` joins the last two. */
export function countsText(c: { projects: number; threads: number; routines: number }, last = ' and '): string {
  return `${plural(c.projects, 'Project')}, ${plural(c.threads, 'Thread')}${last}${plural(c.routines, 'Routine')}`;
}

/** The shortest passphrase Make backup takes. */
export const PASSPHRASE_MIN = 12;

/** Why the passphrase cannot be used yet, or null when it can. */
export function passphraseProblem(passphrase: string, confirm: string): string | null {
  if (passphrase.length < PASSPHRASE_MIN) return `Use at least ${PASSPHRASE_MIN} characters.`;
  if (confirm !== passphrase) return 'The passphrases do not match.';
  return null;
}

/** The Projects whose folder is not on this machine and has no folder or Skip yet. */
export function unmapped(projects: readonly BackupProject[], remap: Readonly<Record<string, string>>): BackupProject[] {
  return projects.filter((p) => !p.found && !(remap[p.id] ?? '').trim());
}

/** The remap a restore sends: every Project not found here, with its folder or "skip". */
export function remapBody(
  projects: readonly BackupProject[],
  remap: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(projects.filter((p) => !p.found).map((p) => [p.id, (remap[p.id] ?? '').trim()]));
}

/** The first remap: each missing Project's suggested folder when it has the same remote; a name-only match is left for the owner to choose. */
export function initialRemap(projects: readonly BackupProject[]): Record<string, string> {
  return Object.fromEntries(
    projects.filter((p) => !p.found).map((p) => [p.id, p.suggestion?.same_remote ? p.suggestion.dir : '']),
  );
}

/** How long the page waits for UAM to come back after a restore before it offers to stop waiting. */
export const RESTART_WAIT_MS = 120_000;

/** What a restore left for the page after UAM restarts: the banner's title, and whether Copilot sign-in comes next. */
export interface ImportReceipt {
  title: string;
  sign_in: boolean;
  /** The service before the restore (version and start time); a change in either means UAM restarted. */
  from: { running: string; started_at?: string };
  /** When the restore was asked for (ms since the epoch). */
  asked_at: number;
  done?: boolean;
}

const RECEIPT_KEY = 'uam.backups.receipt';

export function loadReceipt(): ImportReceipt | null {
  try {
    const raw = sessionStorage.getItem(RECEIPT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ImportReceipt>;
    if (typeof parsed.title !== 'string' || typeof parsed.from?.running !== 'string') return null;
    return {
      title: parsed.title,
      sign_in: parsed.sign_in === true,
      from: {
        running: parsed.from.running,
        ...(typeof parsed.from.started_at === 'string' ? { started_at: parsed.from.started_at } : {}),
      },
      asked_at: typeof parsed.asked_at === 'number' ? parsed.asked_at : 0,
      ...(parsed.done === true ? { done: true } : {}),
    };
  } catch {
    return null;
  }
}

export function saveReceipt(receipt: ImportReceipt | null): void {
  try {
    if (receipt) sessionStorage.setItem(RECEIPT_KEY, JSON.stringify(receipt));
    else sessionStorage.removeItem(RECEIPT_KEY);
  } catch {
    // Storage refused: the banner lasts while the page stays open.
  }
}
