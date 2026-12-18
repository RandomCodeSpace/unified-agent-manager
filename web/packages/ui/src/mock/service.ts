// The in-browser fake's UAM version and restart (Settings → UAM and access → UAM and the sidebar logo menu).
// By default the running version is installed and idle; `?uam=installed` has a newer one installed, `?uam=busy`
// has a newer one while two Threads are busy, `?uam=busy-same` has the same version while two Threads are busy,
// and `?uam=error` cannot read the installed binary. A restart never comes back: the fake stays restarting.

import type { BusyThread, Meta, ServiceStatus } from '../api';

const BUSY_THREADS: BusyThread[] = [
  { id: 't7', title: 'Fix session timeout', state: 'working' },
  { id: 't1', title: 'Bump katex override', state: 'awaiting_answer' },
];

function json(status: number, body?: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function initial(mode: string | null, running: string, started_at: string): ServiceStatus {
  switch (mode) {
    case 'installed':
      return { running, installed: 'v0.16.0', restart: 'available', started_at };
    case 'busy':
      return {
        running,
        installed: 'v0.16.0',
        restart: 'available',
        started_at,
        busy: BUSY_THREADS,
        busy_total: BUSY_THREADS.length,
      };
    case 'busy-same':
      return {
        running,
        installed: running,
        restart: 'none',
        started_at,
        busy: BUSY_THREADS,
        busy_total: BUSY_THREADS.length,
      };
    case 'error':
      return { running, restart: 'none', error: 'run uam version: exit status 2', started_at };
    default:
      return { running, installed: running, restart: 'none', started_at };
  }
}

/** Routes /api/service*, keeping `meta.service` in step; null for any other path. */
export function serviceMock(meta: Meta) {
  const mode = new URLSearchParams(window.location.search).get('uam');
  const startedAt = meta.started ?? new Date().toISOString();
  meta.started ??= startedAt;
  let status = initial(mode, meta.version, startedAt);
  function sync() {
    meta.service = { ...status, ...(status.busy ? { busy: [...status.busy] } : {}) };
  }
  sync();
  const route = (method: string, url: URL, body?: Record<string, unknown>): Response | null => {
    const path = url.pathname;
    if (path === '/api/service' && method === 'GET') return json(200, status);
    if (path === '/api/service/restart' && method === 'POST') {
      if (status.error) return json(409, { error: `cannot restart: ${status.error}` });
      if (status.restart !== 'restarting') {
        const now = body?.now === true;
        const hasBusy = (status.busy_total ?? status.busy?.length ?? 0) > 0;
        status = { ...status, restart: now || !hasBusy ? 'restarting' : 'pending' };
        sync();
      }
      return json(200, status);
    }
    if (path === '/api/service/restart' && method === 'DELETE') {
      if (status.restart === 'pending') {
        const newer = !!status.installed && status.installed !== status.running;
        status = { ...status, restart: newer ? 'available' : 'none' };
        sync();
      }
      return json(200, status);
    }
    return null;
  };
  /** A restore's restart (mock/backups.ts): the service comes back as a new process. */
  const restarted = () => {
    status = { ...status, restart: 'none', started_at: new Date().toISOString() };
    sync();
  };
  return Object.assign(route, { restarted });
}
