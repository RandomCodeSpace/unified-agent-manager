// Run independent web build/check steps concurrently so the loop waits only for the slowest one.
// Usage:
//   node scripts/build.mjs           # typecheck (app + e2e) in parallel with vite build + precompress
//   node scripts/build.mjs prebuild  # lint + unit tests in parallel
import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const mode = process.argv[2] ?? 'build';
const binExt = process.platform === 'win32' ? '.cmd' : '';
const bin = (name) => resolve('node_modules', '.bin', `${name}${binExt}`);

function run(cmd, args) {
  return new Promise((resolvePromise, reject) => {
    // Windows .cmd shims require cmd.exe; spawn directly on POSIX.
    const child = process.platform === 'win32' && cmd.endsWith('.cmd')
      ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', cmd, ...args], { stdio: 'inherit' })
      : spawn(cmd, args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${cmd} ${args.join(' ')} failed (${signal ?? `exit ${code}`})`));
    });
  });
}

async function runAll(tasks) {
  const results = await Promise.allSettled(tasks.map((fn) => fn()));
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) {
    console.error(failed.reason instanceof Error ? failed.reason.message : String(failed.reason));
    process.exit(1);
  }
}

if (mode === 'prebuild') {
  const testDir = join('packages', 'ui', 'tests');
  const testFiles = (await readdir(testDir))
    .filter((name) => name.endsWith('.test.mjs'))
    .sort()
    .map((name) => join(testDir, name));
  await runAll([
    () => run(bin('oxlint'), ['.']),
    () => run(process.execPath, ['--experimental-strip-types', '--test', ...testFiles]),
  ]);
} else if (mode === 'build') {
  await runAll([
    () => run(bin('tsc'), ['--noEmit']),
    () => run(bin('tsc'), ['--noEmit', '-p', 'e2e']),
    async () => {
      await run(bin('vite'), ['build']);
      await run(process.execPath, ['scripts/precompress.mjs', '../internal/web/dist']);
    },
  ]);
} else {
  throw new Error(`unknown mode: ${mode}`);
}
