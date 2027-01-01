import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build, type Rollup } from 'vite';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** What the page needs before Home is up: the entry and all it imports, without what an `import()` brings. */
async function firstLoad() {
  const built = (await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'silent',
    define: { 'import.meta.env.VITE_UAM_MOCK': '""' },
    plugins: [
      {
        name: 'first-load-only',
        enforce: 'pre',
        resolveDynamicImport: (id) => ({ id: String(id), external: true }),
        // Styles are one file of their own.
        resolveId: (id) => (id.includes('fontsource') || id.endsWith('.css') ? '\0styles' : null),
        load: (id) => (id === '\0styles' ? '' : null),
      },
    ],
    build: { write: false, modulePreload: false, rolldownOptions: { input: `${root}src/main.tsx` } },
  })) as Rollup.RollupOutput;
  const chunks = built.output.filter((file) => file.type === 'chunk');
  return {
    bytes: chunks.reduce((sum, chunk) => sum + gzipSync(chunk.code).length, 0),
    modules: chunks.flatMap((chunk) => Object.keys(chunk.modules)).map((id) => id.replaceAll('\\', '/')),
  };
}

test('Home loads without the code of a Thread, of a menu and of Markdown', async () => {
  const { bytes, modules } = await firstLoad();
  const has = (path: string) => modules.some((id) => id.includes(path));
  assert.ok(has('/src/components/Home.tsx'), 'the build holds Home');
  // Each of these brings much more with it. App.tsx takes what they hold from components/behindHome.ts.
  for (const path of [
    '/src/components/Task.tsx',
    '/src/components/Composer.tsx',
    '/src/components/Transcript.tsx',
    '/src/components/common.tsx',
    '/src/lib/markdown.ts',
    // What runs only after a press or an event, and is there when the page is idle.
    '/src/components/app/CoverPages.tsx',
    '/src/components/app/RoutinesOver.tsx',
    '/src/components/app/ProjectPages.tsx',
    '/src/components/app/RareLines.tsx',
    '/src/components/app/SettingsWindow.tsx',
    '/src/components/app/ThreadDialogs.tsx',
    '/src/components/sidebar/RailList.tsx',
    '/src/components/sidebar/logoMenu.tsx',
    '/src/lib/createThread.ts',
    '/src/lib/failureWords.ts',
    '/src/lib/notifyPush.ts',
    '/src/lib/notifyShow.ts',
    // A dialog takes the menu's context, 256 bytes, to know a menu inside it; the menu itself is `root`.
    '/@base-ui/react/menu/root/',
    // The windows that Home opens load late (components/ui/windows.ts).
    '/@base-ui/react/dialog/',
    '/@base-ui/react/popover/',
    '/@nodaic/chat/',
  ])
    assert.ok(!has(path), `${path} is on the first load`);
  // 189 KB when this was written. The real build has more, for what other views share with Home, and the styles.
  assert.ok(bytes < 197_000, `the first load is ${(bytes / 1000).toFixed(1)} KB of gzip`);
});
