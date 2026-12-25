// The in-browser fake's browser on the owner's computer (Settings → Server → My browser): the forwarding is there, and the
// owner presses Allow some seconds after Check again.
import type { BrowserStatus, ServerBrowserStatus, Settings } from '../api';

let permission: BrowserStatus['permission'] = 'unknown';
let allowAt = Infinity;

let serverTabs = 3;

/** GET /api/server-browser and POST /api/server-browser/close: a Chrome that runs while the setting is on, until Close it. */
export function mockServerBrowser(path: string, settings: Settings): Response {
  if (path.endsWith('/close')) {
    serverTabs = 0;
    return new Response(null, { status: 204 });
  }
  const runs = !!settings.server_browser && serverTabs > 0;
  const status: ServerBrowserStatus = {
    program: '/usr/bin/google-chrome',
    version: 'Chrome 149',
    runs,
    tabs: runs ? serverTabs : 0,
  };
  return Response.json(status);
}

/** GET /api/browser, POST /api/browser/check and POST /api/browser/disconnect. */
export function mockBrowser(path: string, settings: Settings): Response {
  const answer = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  if (path.endsWith('/disconnect')) {
    permission = 'unknown';
    allowAt = Infinity;
    return answer(204);
  }
  if (!settings.my_browser) return answer(409, { error: 'My browser is turned off in Settings' });
  if (path.endsWith('/check') && permission !== 'allowed') {
    permission = 'waiting';
    allowAt = Date.now() + 3000;
  } else if (Date.now() >= allowAt) permission = 'allowed';
  const status: BrowserStatus = { port: settings.browser_port ?? 9222, port_state: 'ready', permission };
  return answer(200, permission === 'allowed' ? { ...status, browser: 'Edge', version: '149.0.4022.52' } : status);
}
