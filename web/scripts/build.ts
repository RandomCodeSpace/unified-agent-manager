// Run independent web build/check steps concurrently so the loop waits only for the slowest one.
// Usage:
//   node --experimental-strip-types scripts/build.ts           # typecheck (app + e2e + scripts + worker) in parallel with vite build + precompress
//   node --experimental-strip-types scripts/build.ts prebuild  # format check + lint + unit tests in parallel
//   node --experimental-strip-types scripts/build.ts bundle    # vite build + precompress alone, for CI
//   node --experimental-strip-types scripts/build.ts check     # format check + lint + typecheck in parallel, for CI
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const mode = process.argv[2] ?? 'build';

// Each tool's bin is a Node script, so it runs under this Node directly: no shell, and no
// node_modules/.bin shim (a .cmd on Windows, which only cmd.exe can run).
function node(pkg: string, binName: string, args: string[]) {
  const dir = resolve('node_modules', pkg);
  const { bin }: { bin: string | Record<string, string> } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const entry = typeof bin === 'string' ? bin : bin[binName];
  return run(process.execPath, [join(dir, entry), ...args], binName);
}

function run(cmd: string, args: string[], label = cmd) {
  return new Promise<void>((resolvePromise, reject) => {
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

async function runAll(tasks: (() => Promise<void>)[]) {
  const results = await Promise.allSettled(tasks.map((fn) => fn()));
  const failed = results.find((r) => r.status === 'rejected');
  if (failed) {
    console.error(failed.reason instanceof Error ? failed.reason.message : String(failed.reason));
    process.exit(1);
  }
}

const format = () => node('oxfmt', 'oxfmt', ['--check', '.']);
const lint = () => node('oxlint', 'oxlint', ['.']);
const typecheck = [
  () => node('typescript', 'tsc', ['--noEmit']),
  () => node('typescript', 'tsc', ['--noEmit', '-p', 'e2e']),
  () => node('typescript', 'tsc', ['--noEmit', '-p', 'tsconfig.scripts.json']),
  () => node('typescript', 'tsc', ['--noEmit', '-p', 'packages/ui/worker']),
];
const bundle = async () => {
  await node('vite', 'vite', ['build']);
  await run(process.execPath, ['--experimental-strip-types', 'scripts/precompress.ts', '../internal/web/dist']);
};

if (mode === 'prebuild') {
  await runAll([
    format,
    lint,
    () => run(process.execPath, ['--experimental-strip-types', '--test', 'packages/ui/tests/*.test.ts']),
  ]);
} else if (mode === 'build') {
  await runAll([...typecheck, bundle]);
} else if (mode === 'bundle') {
  await bundle();
} else if (mode === 'check') {
  await runAll([format, lint, ...typecheck]);
} else {
  throw new Error(`unknown mode: ${mode}`);
}
