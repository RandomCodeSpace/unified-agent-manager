// The in-browser fake's Backups (Settings → Server → Backups). The switch is off by default; `?backups=on` turns it
// on with two exports and an automatic backup, `?backups=running` adds a backup being made that never finishes,
// `?backups=imported` opens on the banner after an import's restart, `?backups=empty` has no backups yet,
// `?backups=failed` keeps a failed backup's row, `?backups=stuck` never comes back from a restore's restart, and `?backups=busy` refuses to make or restore a backup while 2
// Threads run (409). The SSE event `backups` is `{seq, running, items?}`, with the list when a job ends or after an
// upload or a delete.
// A new backup finishes after eight progress steps; the 5 newest of each kind are kept. An uploaded file is listed
// as an export of its size. The export of 11 Dec misses one Project folder (ledger-app, with a same-remote
// suggestion) and has a newer Copilot CLI; the export of 4 Dec has keys and tokens (passphrase
// `correct horse battery staple`, 5 tries shared by every copy; an upload starting "keys" is one), was made by another UAM version, and also misses notes-site (a folder of
// the same name only) and old-tool (no suggestion). A restore is a job through backup_first, verify, stage and
// restart; then UAM "restarts" (a new start time, `last_import` set) without a last event, as the real stream drops.

import type { BackupItem, BackupPreview, BackupProject, Backups, BackupsEvent, BackupRun } from '../api';

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const MB = 1024 * 1024;
export const MOCK_PASSPHRASE = 'correct horse battery staple';
const KEEP = 5;

function seed(mode: string | null): BackupItem[] {
  if (mode === 'empty') return [];
  return [
    {
      id: 'b-1211',
      kind: 'export',
      name: 'uam-backup-2026-12-11-0915.tar.gz',
      size: 30.2 * MB,
      made_at: '2026-12-11T09:15:00',
      secrets: 'none',
      usage_detail: false,
    },
    {
      id: 'b-1204',
      kind: 'export',
      name: 'uam-backup-2026-12-04-1720.tar.gz',
      size: 89.6 * MB,
      made_at: '2026-12-04T17:20:00',
      secrets: 'encrypted',
      usage_detail: true,
    },
    {
      id: 'a-1202',
      kind: 'automatic',
      name: 'Before import, 2 Dec 2026',
      size: 6.8 * MB,
      made_at: '2026-12-02T18:40:00',
      secrets: 'none',
      usage_detail: false,
    },
  ];
}

const pad = (n: number) => String(n).padStart(2, '0');
const stamp = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;

const FOUND_NAMES = ['api-gateway', 'billing', 'docs-site', 'infra', 'mobile-app'];

function preview(item: BackupItem, tries: number, unlocked: boolean): BackupPreview {
  const keys = item.secrets === 'encrypted';
  const found: BackupProject[] = Array.from({ length: keys ? 11 : 13 }, (_, i) => {
    const name = FOUND_NAMES[i % 5] + (i >= 5 ? `-${i}` : '');
    return { id: `p${i}`, name, dir: `/home/user/projects/${name}`, found: true };
  });
  const missing: BackupProject[] = [
    {
      id: 'p-ledger',
      name: 'ledger-app',
      dir: '/home/user/projects/ledger-app',
      found: false,
      suggestion: { dir: '/srv/work/ledger-app', same_remote: true },
      git_remote: 'github.com/acme/ledger-app',
    },
  ];
  if (keys)
    missing.push(
      {
        id: 'p-notes',
        name: 'notes-site',
        dir: '/home/user/projects/notes-site',
        found: false,
        suggestion: { dir: '/srv/notes-site', same_remote: false },
      },
      { id: 'p-old', name: 'old-tool', dir: '/home/user/projects/old-tool', found: false },
    );
  let secrets: BackupPreview['secrets'] = 'none';
  if (keys) secrets = unlocked ? 'unlocked' : 'encrypted';
  return {
    kind: item.kind,
    manifest: {
      made_at: item.made_at || new Date().toISOString(),
      uam_version: keys ? 'v0.24.41' : 'v0.24.40-beta.18',
      copilot_cli_version: '1.0.128',
      machine: { home: '/home/user', config_dir: '/home/user/.config/uam' },
      secrets: item.secrets,
      usage_detail: item.usage_detail,
      size: item.size,
    },
    counts: { projects: 14, threads: 398, routines: 6 },
    versions: {
      uam: keys
        ? { backup: 'v0.24.41', here: 'v0.24.40-beta.18', ok: false }
        : { backup: 'v0.24.40-beta.18', here: 'v0.24.40-beta.18', ok: true },
      copilot_cli: { backup: '1.0.128', here: '1.0.127', newer_in_backup: true },
    },
    projects: item.kind === 'automatic' ? [] : [...missing, ...found],
    secrets,
    tries_left: tries,
    backup_first: { projects: 2, threads: 37, path: '~/.config/uam.pre-import-2026-12-18-1102' },
    sign_in_after: [
      { what: 'GitHub Copilot', why: 'Threads cannot run until you sign in.' },
      { what: '2 MCP servers with OAuth', why: 'Each asks when a Thread first uses it.' },
    ],
  };
}

/** Routes /api/backups*; null for any other path. `broadcast` sends the SSE event `backups`; `restarted` ends a restore. */
export function backupsMock({
  enabled,
  broadcast,
  restarted,
  tick,
}: {
  enabled: () => boolean;
  broadcast: (payload: Omit<BackupsEvent, 'seq'>) => void;
  restarted: () => void;
  /** The progress step of a backup being made; a restore restarts after four of them. */
  tick: number;
}) {
  const mode = new URLSearchParams(window.location.search).get('backups');
  let items = seed(mode);
  let running: BackupRun | null = null;
  if (mode === 'running')
    running = { id: 'run-hold', kind: 'export', phase: 'write', done_bytes: 19.4 * MB, total_bytes: 32 * MB, note: '' };
  if (mode === 'failed')
    running = {
      id: 'run-failed',
      kind: 'export',
      phase: 'failed',
      done_bytes: 0,
      total_bytes: 0,
      note: 'write backup: no space left on device',
    };
  let lastImport: Backups['last_import'] =
    mode === 'imported' ? { counts: { projects: 14, threads: 398, routines: 6 }, at: '2026-12-18T11:02:00Z' } : null;
  let timer: ReturnType<typeof setInterval> | undefined;
  // Passphrase tries belong to the sealed keys, not to a file: every copy of a backup shares them.
  const tries = new Map<string, number>();
  const sealedKeys = new Map<string, string>([['b-1204', 'keys-1204']]);

  const state = (): Backups => ({
    enabled: true,
    running,
    items,
    estimate: { projects: 14, threads: 398, routines: 6, bytes: 32 * MB, usage_detail_bytes: 60 * MB },
    last_import: lastImport,
    daily_copy: mode === 'empty' ? null : '2026-12-18T04:02:00',
  });
  /** A frame: the job, and the list when `list` (a job ended, an upload, a delete). */
  const send = (list = false) => broadcast({ running, ...(list ? { items } : {}) });
  /** Newest first; the 5 newest of each kind stay, and the backup a job uses besides, so a sixth can stay listed. */
  const add = (item: BackupItem) => {
    const next = [item, ...items];
    items = next.filter((i) => next.filter((j) => j.kind === i.kind).indexOf(i) < KEEP || i.id === running?.id);
  };
  const busy = () => mode === 'busy' && json(409, { error: '2 Threads are running; stop them first', running: 2 });

  function start(usageDetail: boolean, secrets: boolean) {
    const now = new Date();
    const name = `uam-backup-${stamp(now)}.tar.gz`;
    const total = (usageDetail ? 92 : 32) * MB;
    running = {
      id: `b-${now.getTime()}`,
      kind: 'export',
      phase: 'collect',
      done_bytes: 0,
      total_bytes: total,
      note: '',
    };
    timer = setInterval(() => {
      if (!running) return;
      const done = Math.min(total, running.done_bytes + total / 8);
      running = {
        ...running,
        done_bytes: done,
        phase: done < total / 2 ? 'collect' : done < total ? 'write' : 'compress',
      };
      if (done >= total) {
        clearInterval(timer);
        add({
          id: running.id,
          kind: 'export',
          name,
          size: (usageDetail ? 91.8 : 31.8) * MB,
          made_at: now.toISOString(),
          secrets: secrets ? 'encrypted' : 'none',
          usage_detail: usageDetail,
        });
        running = null;
        send(true);
        return;
      }
      send();
    }, tick);
  }

  /** A restore: its phases one step each, then the restart, after which the stream has nothing more to say. */
  function restore(item: BackupItem, counts: Backups['estimate'] | BackupPreview['counts']) {
    const phases: BackupRun['phase'][] = ['backup_first', 'verify', 'stage', 'restart'];
    let step = 0;
    running = { id: item.id, kind: 'restore', phase: phases[0], done_bytes: 0, total_bytes: 7.1 * MB, note: '' };
    send();
    timer = setInterval(() => {
      step++;
      if (step < phases.length) {
        running = { ...running!, phase: phases[step], done_bytes: running!.total_bytes };
        send();
        return;
      }
      // `?backups=stuck`: UAM never comes back from the restart.
      if (mode === 'stuck') return;
      clearInterval(timer);
      const now = new Date();
      add({
        id: `a-${now.getTime()}`,
        kind: 'automatic',
        name: `Before import, ${now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`,
        size: 7.1 * MB,
        made_at: now.toISOString(),
        secrets: 'none',
        usage_detail: false,
      });
      running = null;
      lastImport = {
        counts: { projects: counts.projects, threads: counts.threads, routines: counts.routines },
        at: now.toISOString(),
      };
      restarted();
    }, tick);
  }

  return (method: string, url: URL, body: Record<string, unknown>, raw?: Uint8Array): Response | null => {
    const path = url.pathname;
    if (path !== '/api/backups' && !path.startsWith('/api/backups/')) return null;
    if (!enabled()) return json(404, { error: 'backups are off' });
    if (path === '/api/backups' && method === 'GET') return json(200, state());
    if (path === '/api/backups' && method === 'POST') {
      const refused = busy();
      if (refused) return refused;
      if (running && running.phase !== 'failed') return json(409, { error: 'a backup or restore is already running' });
      start(body.usage_detail === true, typeof body.passphrase === 'string');
      return json(202, { id: running!.id });
    }
    if (path === '/api/backups/running' && method === 'DELETE') {
      if (running?.phase === 'restart') return json(409, { error: 'UAM is restarting onto the restored data' });
      clearInterval(timer);
      running = null;
      send();
      return json(200, state());
    }
    if (path === '/api/backups/upload' && method === 'POST') {
      // A file starting "keys" is another copy of the 4 Dec backup: the same sealed keys.
      const copy = !!raw && new TextDecoder().decode(raw.slice(0, 4)) === 'keys';
      const item: BackupItem = {
        id: `u-${Date.now()}`,
        kind: 'export',
        name: `uam-backup-upload-${stamp(new Date())}.tar.gz`,
        size: raw?.length ?? 0,
        made_at: copy ? '2026-12-04T17:20:00' : new Date().toISOString(),
        secrets: copy ? 'encrypted' : 'none',
        usage_detail: copy,
      };
      if (copy) sealedKeys.set(item.id, 'keys-1204');
      add(item);
      send(true);
      return json(200, { id: item.id });
    }
    const m = /^\/api\/backups\/([^/]+)(?:\/(download|preview|restore))?$/.exec(path);
    const item = m && items.find((i) => i.id === decodeURIComponent(m[1]));
    if (!m || !item) return json(404, { error: 'no such backup' });
    const action = m[2];
    if (!action && method === 'DELETE') {
      items = items.filter((i) => i !== item);
      send(true);
      return json(204);
    }
    if (action === 'download' && method === 'GET')
      return new Response(new Uint8Array([0x1f, 0x8b]), {
        status: 200,
        headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${item.name}"` },
      });
    const keys = sealedKeys.get(item.id) ?? item.id;
    const left = tries.get(keys) ?? 5;
    const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
    const encrypted = item.secrets === 'encrypted';
    // A wrong passphrase costs a try; with none left every passphrase is refused.
    const wrong = encrypted && !!passphrase && (left <= 0 || passphrase !== MOCK_PASSPHRASE);
    if (wrong) tries.set(keys, Math.max(0, left - 1));
    const triesLeft = tries.get(keys) ?? 5;
    if (action === 'preview' && method === 'POST') {
      const p = preview(item, triesLeft, encrypted && !wrong && passphrase === MOCK_PASSPHRASE);
      return json(200, wrong ? { ...p, secrets: 'wrong_passphrase' } : p);
    }
    if (action === 'restore' && method === 'POST') {
      const refused = busy();
      if (refused) return refused;
      if (wrong) return json(422, { error: 'wrong passphrase', tries_left: triesLeft });
      if (encrypted && !passphrase && body.without_secrets !== true && item.kind === 'export')
        return json(400, { error: 'this backup has keys and tokens: give the passphrase or import without them' });
      if (running && running.phase !== 'failed') return json(409, { error: 'a backup or restore is already running' });
      restore(item, item.kind === 'automatic' ? state().estimate : preview(item, triesLeft, false).counts);
      return json(202, { id: item.id });
    }
    return json(405, { error: 'method not allowed' });
  };
}
