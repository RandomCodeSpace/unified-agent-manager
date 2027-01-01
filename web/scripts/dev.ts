// make dev serves the UI through Vite and runs a private copy of the Go service.
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createListener } from 'node:net';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer, type ViteDevServer } from 'vite';

const root = resolve(import.meta.dirname, '../..');
const worktree = createHash('sha256').update(root).digest('hex').slice(0, 16);
const data = join(homedir(), '.local/share/uam-dev', worktree);
// The host can supply its own service settings when it already has an
// authenticated reverse proxy. make dev always uses the private settings.
type Service = {
  cwd: string;
  env: NodeJS.ProcessEnv;
  tokenPath: string;
  listen: string;
  origin?: string;
  port?: number;
};

async function localService(): Promise<Service> {
  const home = join(data, 'home');
  const config = join(data, 'config');
  const tokenPath = join(config, 'web-token');
  for (const dir of [home, config]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(config, 'boot-service-removed'), '');

  return {
    cwd: home,
    tokenPath,
    listen: await address(),
    env: {
      HOME: home,
      PATH: process.env.PATH,
      LANG: 'C.UTF-8',
      UAM_CONFIG_DIR: config,
      UAM_SESSION_DIR: join(data, 'run'),
      UAM_CACHE_DIR: join(data, 'cache'),
    },
  };
}

// --listen :0 would pick a different port on each restart. Pass the
// chosen port explicitly so the proxy keeps working across exec.
async function address() {
  const listener = createListener().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const addr = listener.address();
  listener.close();
  if (!addr || typeof addr === 'string') throw new Error('No loopback port available');
  return '127.0.0.1:' + addr.port;
}

// Starting a second copy must never replace the binary of the one that
// holds the service's folder lock.
export async function runDev(settings: Service) {
  const { listen, tokenPath } = settings;
  const api = 'http://' + listen;
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const build = mkdtempSync(join(data, 'build-'));
  const bin = join(build, 'uam');
  const overlay = join(build, 'overlay.json');
  // NewServer requires an embedded index. Supply it only to this go build,
  // without creating or overwriting any assets in internal/web/dist.
  writeFileSync(join(build, 'index.html'), 'Open the Vite URL printed by make dev.');
  writeFileSync(overlay, JSON.stringify({ Replace: { 'internal/web/dist/index.html': join(build, 'index.html') } }));

  let service: ChildProcess | undefined;
  let compiler: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopping = false;
  function stop() {
    stopping = true;
    clearTimeout(timer);
    compiler?.kill();
    service?.kill();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('exit', () => {
    stop();
    rmSync(build, { recursive: true, force: true });
  });

  async function compile() {
    console.log('Building the Go service…');
    const args = ['build', '-tags', 'copilot_no_inprocess', '-buildvcs=false', '-trimpath', '-overlay', overlay];
    compiler = spawn('go', [...args, '-o', bin + '.next', './cmd/uam'], {
      cwd: root,
      env: { ...process.env, CGO_ENABLED: '0' },
      stdio: 'inherit',
    });
    const [code] = await once(compiler, 'exit');
    compiler = undefined;
    if (code !== 0 || stopping) return false;
    renameSync(bin + '.next', bin);
    return true;
  }

  async function post(route: string, body: object, cookie = '') {
    // A second build can finish while the previous one is still restarting.
    const deadline = Date.now() + 30_000;
    while (!stopping) {
      try {
        const response = await fetch(api + route, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', cookie },
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(route + ' failed (' + response.status + ')');
        return response;
      } catch (err) {
        if (!(err instanceof TypeError) || Date.now() >= deadline) throw err;
        await delay(200);
      }
    }
    throw new Error('Stopping');
  }

  async function restart() {
    const login = await post('/api/login', { token: readFileSync(tokenPath, 'utf8').trim() });
    const cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    // UAM waits for work and backups to finish, then execs the new binary
    // in the same process. Never force a restart on save.
    const result = await post('/api/service/restart', {}, cookie);
    const status = await result.json();
    console.log(status.restart === 'pending' ? 'Go will restart when idle.' : 'Restarting Go…');
  }

  // Collect saves during the initial build or a rebuild into one more pass.
  let busy = true;
  let dirty = false;
  async function rebuild() {
    if (busy) return;
    busy = true;
    while (dirty && !stopping) {
      dirty = false;
      try {
        if (await compile()) await restart();
        else if (!stopping) console.error('Build failed. The previous service is still running.');
      } catch (err) {
        if (!stopping) console.error(err);
      }
    }
    busy = false;
  }

  function watchGo(server: ViteDevServer) {
    const inputs = ['cmd/uam', 'internal', 'go.mod', 'go.sum'];
    server.watcher.add(inputs.map((file) => join(root, file)));
    server.watcher.on('all', (event, path) => {
      if (stopping || event === 'addDir' || event === 'unlinkDir') return;
      const file = relative(root, path);
      if (file.startsWith('web/') || file.endsWith('_test.go')) return;
      // Also watch the files embedded by Go, except generated bundles.
      if (
        !file.endsWith('.go') &&
        !inputs.includes(file) &&
        !(file.startsWith('internal/web/') && !file.startsWith('internal/web/dist'))
      )
        return;
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(rebuild, 200);
    });
  }

  async function run(vite: ViteDevServer) {
    if (!(await compile())) {
      if (!stopping) process.exitCode = 1;
      return;
    }
    await vite.listen();
    if (stopping) return;
    // Cookies are shared across ports. Give each checkout its own browser
    // host, including in the links that the service generates.
    const origin = settings.origin ?? 'http://uam-' + worktree + '.localhost:' + vite.config.server.port;
    service = spawn(bin, ['__web', '--listen', listen, '--public-origin', origin], {
      cwd: settings.cwd,
      env: { ...settings.env, UAM_WEB_READY_FD: '3' },
      stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
    });
    const exited = once(service, 'exit');
    const ready = service.stdio[3] as NodeJS.ReadableStream;
    let report = '';
    ready.on('data', (chunk) => {
      report += chunk;
    });
    await Promise.race([once(ready, 'end'), exited]);
    if (stopping) return;
    if (report.trim().split('\n').at(-1) !== 'ok') throw new Error(report.trim() || 'Go service did not start');

    console.log('Open ' + origin + '/');
    console.log('Use the development token from ' + tokenPath);
    busy = false;
    void rebuild();
    const [code, signal] = await exited;
    if (!stopping) throw new Error('Go service stopped (' + (signal ?? code) + ')');
  }

  const vite = await createServer({
    clearScreen: false,
    server: {
      host: '127.0.0.1',
      port: settings.port,
      strictPort: !!settings.port,
      cors: false,
      allowedHosts: settings.origin ? [new URL(settings.origin).hostname] : [],
      proxy: { '/api': { target: api, ws: true } },
    },
    plugins: [{ name: 'uam-go-reload', configureServer: watchGo }],
  });
  try {
    await run(vite);
  } finally {
    stop();
    await vite.close();
  }
}

if (import.meta.main) await runDev(await localService());
