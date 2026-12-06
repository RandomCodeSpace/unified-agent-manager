// Run independent web build/check steps concurrently so the loop waits only for the slowest one.
// Usage:
//   node scripts/build.mjs           # typecheck (app + e2e) in parallel with vite build + precompress
//   node scripts/build.mjs prebuild  # format check + lint + unit tests in parallel
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const mode = process.argv[2] ?? 'build';

// Each tool's bin is a Node script, so it runs under this Node directly: no shell, and no
// node_modules/.bin shim (a .cmd on Windows, which only cmd.exe can run).
function node(pkg, binName, args) {
  const dir = resolve('node_modules', pkg);
  const { bin } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const entry = typeof bin === 'string' ? bin : bin[binName];
  return run(process.execPath, [join(dir, entry), ...args], binName);
}

function run(cmd, args, label = cmd) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolvePromise();
      else
        reject(
          new Error(`${label} ${args.slice(label === cmd ? 0 : 1).join(' ')} failed (${signal ?? `exit ${code}`})`),
        );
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
    () => node('oxfmt', 'oxfmt', ['--check', '.']),
    () => node('oxlint', 'oxlint', ['.']),
    () => run(process.execPath, ['--experimental-strip-types', '--test', ...testFiles]),
  ]);
} else if (mode === 'build') {
  await runAll([
    () => node('typescript', 'tsc', ['--noEmit']),
    () => node('typescript', 'tsc', ['--noEmit', '-p', 'e2e']),
    async () => {
      await node('vite', 'vite', ['build']);
      await run(process.execPath, ['scripts/precompress.mjs', '../internal/web/dist']);
    },
  ]);
} else {
  throw new Error(`unknown mode: ${mode}`);
}
