// The in-browser fake's two browsers for agents (Settings → Server → My browser): the owner's one behind the forwarding,
// and a Chrome on the server, each with threads in it until Disconnect or Close it.
import type { BrowserStatus, Settings } from '../api';

let ownerThreads = 2;
let serverThreads = 3;
let cut = false;

/** GET /api/browser, POST /api/browser/check, POST /api/browser/disconnect and POST /api/server-browser/close. */
export function mockBrowser(path: string, settings: Settings): Response {
  if (path.endsWith('/disconnect')) {
    ownerThreads = 0;
    cut = true;
    return new Response(null, { status: 204 });
  }
  if (path.endsWith('/close')) {
    serverThreads = 0;
    return new Response(null, { status: 204 });
  }
  if (path.endsWith('/check')) cut = false;
  const threads = settings.server_browser ? serverThreads : 0;
  const status: BrowserStatus = {
    cli: { state: 'ready', path: '/usr/local/bin/playwright-cli', version: '0.1.26', minimum: '0.1.20' },
    server: { program: '/usr/bin/google-chrome', version: 'Chrome 149', runs: threads > 0, threads },
  };
  if (settings.my_browser)
    status.owner = {
      port: settings.browser_port ?? 9222,
      port_state: 'ready',
      asks: false,
      cut,
      threads: ownerThreads,
    };
  return Response.json(status);
}
