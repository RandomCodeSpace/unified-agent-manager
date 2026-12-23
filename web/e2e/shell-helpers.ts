// Helpers for the shell-* specs (app shell and navigation).
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { binary, copilotStarting, expect, MOCK_MODEL, startService, stopService, type Project } from './harness';

/**
 * A service of the test's own, for cases that restart it: the worker's service
 * is shared by every test of the worker. It uses the worker's aimock, so the
 * test's `model` scripts answer it; `dir` is registered as its Project. `root`
 * holds its HOME, config (sessions.json), session and cache directories.
 * `bin` is the program it starts, the built binary unless a case wraps it.
 * `env` adds variables to the service's environment.
 */
export type OwnService = {
  url: string;
  root: string;
  context: BrowserContext;
  page: Page;
  project: Project;
  /** `stopped` runs while the service is down, on the state it left. */
  restart: (stopped?: () => void) => Promise<void>;
  /** Kills the service and its CLIs at once, as a crash or a power cut does, and starts it again. */
  crash: () => Promise<void>;
  stop: () => Promise<void>;
};

export async function ownService(
  browser: Browser,
  mockURL: string,
  dir: string,
  bin = binary(),
  env: Record<string, string> = {},
): Promise<OwnService> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uam-e2e-own-'));
  let proc: ChildProcess | undefined;
  let context: BrowserContext | undefined;
  const stop = async () => {
    await context?.close();
    if (proc) await stopService(proc);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  };
  try {
    const started = await startService(bin, root, '127.0.0.1:0', env);
    proc = started.proc;
    const url = started.url;
    const token = fs.readFileSync(path.join(root, 'config', 'web-token'), 'utf8').trim();
    context = await browser.newContext({ baseURL: url, viewport: { width: 1280, height: 900 } });
    expect((await context.request.post(`${url}/api/login`, { data: { token } })).status()).toBe(204);
    const api = async (method: string, route: string, data?: unknown) => {
      const res = await context!.request.fetch(url + route, { method, data });
      expect(res.ok(), `${method} ${route}: ${res.status()}`).toBe(true);
      return res.status() === 204 ? null : res.json();
    };
    await api('PATCH', '/api/settings', {
      custom_models: [
        {
          name: MOCK_MODEL.name,
          display_name: MOCK_MODEL.displayName,
          base_url: `${mockURL}/v1`,
          model_id: MOCK_MODEL.modelId,
          api_key: 'mock-key',
          api_key_env: '',
        },
      ],
    });
    // As for the worker's own service: a busy machine can answer late.
    await expect.poll(async () => copilotStarting(await api('GET', '/api/meta')), { timeout: 60_000 }).toBe(false);
    const project = (await api('POST', '/api/projects', { dir })) as Project;
    const page = await context.newPage();
    // Stops the service and starts it again on the same address with the same state.
    const restart = async (stopped?: () => void) => {
      await stopService(proc!);
      stopped?.();
      proc = (await startService(bin, root, new URL(url).host, env)).proc;
    };
    const crash = async () => {
      const gone = new Promise((resolve) => proc!.once('exit', resolve));
      process.kill(-proc!.pid!, 'SIGKILL');
      await gone;
      proc = (await startService(bin, root, new URL(url).host, env)).proc;
    };
    return { url, root, context, page, project, restart, crash, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}
