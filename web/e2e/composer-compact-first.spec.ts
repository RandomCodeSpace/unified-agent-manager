// "Compact first": once a Thread's prompt cache has expired, a message can compact the conversation before it is sent.
import type { Browser, Page } from '@playwright/test';
import { binary, conversation, expect, type Model, send, startThread, test, threadState } from './harness';
import { ownService, type OwnService } from './shell-helpers';

// A prompt cache lives 30 minutes, and the mock is a custom model, which reports no expiry. The case's own service
// gives every call's cache this lifetime instead (UAM_E2E_CACHE_TTL), so the same path runs in seconds.
const TTL = '20s';
const SUMMARY = 'Please create a detailed summary of the conversation so far';

/** Send while Compact first is offered: its main part compacts the conversation, then sends. */
const compactSend = (page: Page) => page.getByRole('button', { name: 'Compact and send', exact: true });

/** Types a message and sends it with Send's main part. */
async function compactAndSend(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await compactSend(page).click();
}

/**
 * A Thread past half the model's window whose last turn just ended: the offer needs a context large enough to pay
 * the compaction back, and the count includes a reply only from the call after it.
 */
async function largeThread(browser: Browser, mockURL: string, workdir: string, model: Model): Promise<OwnService> {
  const big = Array.from(
    { length: 2200 },
    (_, i) => `filler paragraph ${i} ${'lorem ipsum dolor sit amet '.repeat(3)}`,
  ).join('\n\n');
  model.reply('fill the context', big, { chunkSize: 1_000_000 });
  model.reply('note the size', 'Noted.');
  const own = await ownService(browser, mockURL, workdir, binary(), { UAM_E2E_CACHE_TTL: TTL });
  try {
    await startThread(own.page, own.project, 'fill the context');
    await expect(threadState(own.page, 'Finished')).toBeVisible({ timeout: 60_000 });
    await send(own.page, 'note the size');
    await expect(conversation(own.page).getByText('Noted.')).toBeVisible();
    await expect(threadState(own.page, 'Finished')).toBeVisible();
  } catch (err) {
    await own.stop();
    throw err;
  }
  return own;
}

test('Send becomes Compact and send when the prompt cache expires, with no reload; it compacts and then sends, and a reload meanwhile keeps the waiting message', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  test.setTimeout(240_000);
  // The summary takes 12 s: long enough to look at the Thread, and to reload it, while it compacts.
  model.reply(SUMMARY, '<overview>Filled.</overview><checkpoint_title>Fill</checkpoint_title>', {
    chaos: { latencyMs: 12_000 },
  });
  model.reply('after the break', 'Welcome back.');
  const own = await largeThread(browser, uam.mock.url, workdir, model);
  try {
    const { page } = own;
    const offer = compactSend(page);
    // The turn just ended: its cache is warm, and nothing is offered.
    await expect(offer).toHaveCount(0);
    await expect(offer).toBeVisible({ timeout: 60_000 });
    // The old switch row is gone.
    await expect(page.getByRole('switch', { name: 'Compact first' })).toHaveCount(0);

    await compactAndSend(page, 'after the break');
    const status = page
      .getByRole('main')
      .getByRole('status')
      .filter({ hasText: /^Compacting the conversation/ });
    await expect(status).toBeVisible();
    await expect(page.getByText('1 waiting', { exact: true })).toBeVisible();
    await expect(page.getByText('Sent after compacting', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop turn' })).toBeVisible();
    await expect(offer).toHaveCount(0);
    // The message is the service's now: a reload shows it still waiting, and it is not sent early.
    await page.reload();
    await expect(page.getByText('1 waiting', { exact: true })).toBeVisible();
    await expect(page.getByTitle('after the break', { exact: true })).toBeVisible();
    // The live line says so again; its live region speaks a change, not what the page loads with.
    await expect(conversation(page).locator('[data-live-line]')).toContainText('Compacting the conversation');
    expect(model.served().map((s) => s.fixture)).not.toContain('reply after the break');

    const conv = conversation(page);
    await expect(conv.getByText(/^Compacted the conversation/)).toBeVisible({ timeout: 60_000 });
    await expect(conv.getByText('Welcome back.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(page.getByText(/\d+ waiting/)).toHaveCount(0);
    // Compacted first, then sent; and a compacted context is too small to offer it again.
    const served = model.served().map((s) => s.fixture);
    expect(served.indexOf(`reply ${SUMMARY}`)).toBeGreaterThan(-1);
    expect(served.indexOf(`reply ${SUMMARY}`)).toBeLessThan(served.indexOf('reply after the break'));
    await expect(offer).toHaveCount(0);
  } finally {
    await own.stop();
  }
});

test('Stop while a message waits for its compaction holds it in the paused queue with its words; Resume sends it', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  test.setTimeout(240_000);
  model.reply(SUMMARY, '<overview>Filled.</overview><checkpoint_title>Fill</checkpoint_title>', {
    chaos: { latencyMs: 8_000 },
  });
  model.reply('keep these words', 'Kept.');
  const own = await largeThread(browser, uam.mock.url, workdir, model);
  try {
    const { page } = own;
    await expect(compactSend(page)).toBeVisible({ timeout: 60_000 });
    await compactAndSend(page, 'keep these words');
    await expect(page.getByText('Sent after compacting', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Stop turn' }).click();
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();
    await expect(page.getByTitle('keep these words', { exact: true })).toBeVisible();
    // The compaction that had started finishes; the message stays where it is.
    const conv = conversation(page);
    await expect(conv.getByText(/^Compacted the conversation/)).toBeVisible({ timeout: 60_000 });
    await expect(threadState(page, 'Stopped')).toBeVisible();
    await expect(page.getByText('1 waiting', { exact: true })).toBeVisible();
    expect(model.served().map((s) => s.fixture)).not.toContain('reply keep these words');

    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(conv.getByText('Kept.')).toBeVisible();
    await expect(page.getByText(/\d+ waiting/)).toHaveCount(0);
  } finally {
    await own.stop();
  }
});
