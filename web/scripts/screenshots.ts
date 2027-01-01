// Makes the README's pictures (docs/assets/screenshots) from the in-browser mock (`?mock`): no service, no model
// call, and only the mock's fictional projects and paths in them. Look at each picture before you commit it.
//
//   pnpm --dir web install --frozen-lockfile
//   pnpm --dir web exec playwright install chromium   # once
//   pnpm --dir web run screenshots
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';
import { createServer } from 'vite';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(web, '../docs/assets/screenshots');

const thread = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

/** Each picture: its file, the view it opens, and what must be on screen first. */
const shots: { file: string; hash: string; ready: (page: Page) => Promise<void> }[] = [
  {
    file: 'needs-you.png',
    hash: '',
    ready: (page) =>
      page
        .getByRole('button', { name: /^Allow once: / })
        .first()
        .waitFor(),
  },
  {
    file: 'conversation.png',
    hash: '#task=t8',
    ready: async (page) => {
      await thread(page, 'Accessibility pass on the post template').waitFor();
      await page.getByRole('textbox', { name: 'Message' }).waitFor();
    },
  },
  {
    file: 'changes.png',
    hash: '#task=t8',
    ready: async (page) => {
      await thread(page, 'Accessibility pass on the post template').waitFor();
      await page.getByRole('button', { name: 'Thread actions' }).click();
      await page.getByRole('menuitem', { name: /^Changes/ }).click();
      await page.getByRole('group', { name: 'Changed lines' }).first().waitFor();
    },
  },
];

const server = await createServer({
  root: web,
  configFile: path.join(web, 'vite.config.ts'),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 5190, open: false },
});
try {
  await server.listen();
  const base = server.resolvedUrls!.local[0];
  const browser = await chromium.launch();
  try {
    for (const { file, hash, ready } of shots) {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
        colorScheme: 'light',
        reducedMotion: 'reduce',
        locale: 'en-US',
        timezoneId: 'UTC',
      });
      page.setDefaultTimeout(30_000);
      await page.goto(`${base}?mock${hash}`);
      await ready(page);
      await page.evaluate(() => document.fonts.ready);
      // The mock's first frames, and a panel that slides in, come to rest.
      await page.waitForTimeout(1500);
      await page.screenshot({ path: path.join(out, file) });
      await page.close();
      console.log(path.join(out, file));
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
