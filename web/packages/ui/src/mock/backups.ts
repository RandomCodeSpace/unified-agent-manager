// The in-browser fake's Backups (Settings → Server → Backups). The switch is off by default; `?backups=on` turns it
// on with two exports and an automatic backup, `?backups=running` adds a backup being made that never finishes,
// `?backups=imported` opens on the banner after an import's restart, and `?backups=empty` has no backups yet.
// A new backup finishes after about 3 s; an uploaded file is listed as an export. Each export's preview misses one
// Project folder (ledger-app, with a same-remote suggestion) and has a newer Copilot CLI; one with keys and tokens
// unlocks with the passphrase `correct horse battery staple`, 5 tries. A restore "restarts" UAM after 1.6 s.

import type { BackupItem, BackupPreview, Backups, BackupRun } from '../api';

function json(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const MB = 1024 * 1024;
export const MOCK_PASSPHRASE = 'correct horse battery staple';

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
      size: 29.6 * MB,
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

const stamp = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;

function preview(item: BackupItem, tries: number, unlocked: boolean): BackupPreview {
  const found = Array.from({ length: 13 }, (_, i) => ({
    id: `p${i}`,
    name: ['api-gateway', 'billing', 'docs-site', 'infra', 'mobile-app'][i % 5] + (i >= 5 ? `-${i}` : ''),
    dir: `/home/user/projects/${['api-gateway', 'billing', 'docs-site', 'infra', 'mobile-app'][i % 5]}${i >= 5 ? `-${i}` : ''}`,
    found: true,
  }));
  let secrets: BackupPreview['secrets'] = 'none';
  if (item.secrets === 'encrypted') secrets = unlocked ? 'unlocked' : 'encrypted';
  return {
    manifest: { made_at: item.made_at || new Date().toISOString(), uam_version: 'v0.24.40-beta.18' },
    counts: { projects: 14, threads: 398, routines: 6 },
    versions: {
      uam: { backup: 'v0.24.40-beta.18', here: 'v0.24.40-beta.18', ok: true },
      copilot_cli: { backup: '1.0.128', here: '1.0.127', newer_in_backup: true },
    },
    projects: [
      {
        id: 'p-ledger',
        name: 'ledger-app',
        dir: '/home/user/projects/ledger-app',
        found: false,
        suggestion: { dir: '/srv/work/ledger-app', same_remote: true },
        git_remote: 'github.com/acme/ledger-app',
      },
      ...found,
    ],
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
  broadcast: (payload: Backups) => void;
  restarted: () => void;
  /** The progress step of a backup being made; a restore restarts after four of them. */
  tick: number;
}) {
  const mode = new URLSearchParams(window.location.search).get('backups');
  let items = seed(mode);
  let running: BackupRun | null =
    mode === 'running'
      ? {
          id: 'run-hold',
          kind: 'export',
          phase: 'sessions',
          done_bytes: 19.4 * MB,
          total_bytes: 32 * MB,
          note: '',
        }
      : null;
  let timer: ReturnType<typeof setInterval> | undefined;
  const tries = new Map<string, number>();
  if (mode === 'imported')
    sessionStorage.setItem(
      'uam.backups.receipt',
      JSON.stringify({ title: 'Imported 14 Projects, 398 Threads and 6 Routines', sign_in: true, done: true }),
    );

  const state = (): Backups => ({
    enabled: true,
    running,
    items,
    estimate: { projects: 14, threads: 398, routines: 6, bytes: 32 * MB, usage_detail_bytes: 60 * MB },
  });
  const send = () => broadcast(state());

  function start(usageDetail: boolean, secrets: boolean) {
    const now = new Date();
    const name = `uam-backup-${stamp(now)}.tar.gz`;
    const total = (usageDetail ? 92 : 32) * MB;
    running = { id: `b-${now.getTime()}`, kind: 'export', phase: 'store', done_bytes: 0, total_bytes: total, note: '' };
    timer = setInterval(() => {
      if (!running) return;
      running = { ...running, done_bytes: Math.min(total, running.done_bytes + total / 8) };
      if (running.done_bytes >= total) {
        clearInterval(timer);
        const item: BackupItem = {
          id: running.id,
          kind: 'export',
          name,
          size: 31.8 * MB,
          made_at: now.toISOString(),
          secrets: secrets ? 'encrypted' : 'none',
          usage_detail: usageDetail,
        };
        running = null;
        items = [item, ...items];
      }
      send();
    }, tick);
  }

  return (method: string, url: URL, body: Record<string, unknown>): Response | null => {
    const path = url.pathname;
    if (path !== '/api/backups' && !path.startsWith('/api/backups/')) return null;
    if (!enabled()) return json(404, { error: 'backups are off' });
    if (path === '/api/backups' && method === 'GET') return json(200, state());
    if (path === '/api/backups' && method === 'POST') {
      if (running) return json(409, { error: 'a backup is already being made' });
      start(body.usage_detail === true, typeof body.passphrase === 'string');
      return json(202, { id: running!.id });
    }
    if (path === '/api/backups/running' && method === 'DELETE') {
      clearInterval(timer);
      running = null;
      send();
      return json(204);
    }
    if (path === '/api/backups/upload' && method === 'POST') {
      const item: BackupItem = {
        id: `u-${Date.now()}`,
        kind: 'export',
        name: typeof body.name === 'string' ? body.name : 'uploaded-backup.tar.gz',
        size: 30.9 * MB,
        made_at: new Date().toISOString(),
        secrets: 'none',
        usage_detail: false,
      };
      items = [item, ...items];
      send();
      return json(200, { id: item.id });
    }
    const m = /^\/api\/backups\/([^/]+)(?:\/(download|preview|restore))?$/.exec(path);
    const item = m && items.find((i) => i.id === decodeURIComponent(m[1]));
    if (!m || !item) return json(404, { error: 'no such backup' });
    const action = m[2];
    if (!action && method === 'DELETE') {
      items = items.filter((i) => i !== item);
      send();
      return json(204);
    }
    if (action === 'download' && method === 'GET')
      return new Response(new Uint8Array([0x1f, 0x8b]), {
        status: 200,
        headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${item.name}"` },
      });
    const left = tries.get(item.id) ?? 5;
    const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';
    const wrong = item.secrets === 'encrypted' && !!passphrase && passphrase !== MOCK_PASSPHRASE;
    if (wrong) tries.set(item.id, left - 1);
    if (action === 'preview' && method === 'POST') {
      const p = preview(item, tries.get(item.id) ?? 5, passphrase === MOCK_PASSPHRASE);
      return json(200, wrong ? { ...p, secrets: 'wrong_passphrase' } : p);
    }
    if (action === 'restore' && method === 'POST') {
      if (wrong) return json(422, { error: 'wrong passphrase', tries_left: tries.get(item.id) });
      setTimeout(() => {
        const now = new Date();
        items = [
          {
            id: `a-${now.getTime()}`,
            kind: 'automatic',
            name: `Before import, ${now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`,
            size: 7.1 * MB,
            made_at: now.toISOString(),
            secrets: 'none',
            usage_detail: false,
          },
          ...items,
        ];
        restarted();
      }, tick * 4);
      return json(202, {});
    }
    return json(405, { error: 'method not allowed' });
  };
}
