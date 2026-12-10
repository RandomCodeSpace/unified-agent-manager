import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, newThread, send, test, threadState } from './harness';
import { ownService } from './shell-helpers';

const REASON = 'The work you asked for looks finished, and nothing waits on you.';

// The pack runs signed out, so no decision model judges a turn: the verdict it would leave is written into the
// stored state while the service is down. What is under test is everything after the verdict.
test('a stored "done" verdict marks the Thread Can settle after a restart; a new turn clears it and the row\'s Settle settles it', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  model.title('write the first note', 'First note');
  model.reply('write the first note', 'The first note is written.');
  model.title('write the second note', 'Second note');
  model.reply('write the second note', 'The second note is written.');
  model.reply('add one more line', 'Added the line.');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const rows = page.getByRole('list', { name: 'Unsettled threads' });
    await page.goto('/');
    await expect(page.getByRole('region', { name: 'Home' })).toBeVisible();
    for (const [prompt, reply] of [
      ['write the first note', 'The first note is written.'],
      ['write the second note', 'The second note is written.'],
    ]) {
      await newThread(page, own.project);
      await send(page, prompt);
      await expect(conversation(page).getByText(reply)).toBeVisible();
      await expect(threadState(page, 'Finished')).toBeVisible();
    }
    // Without a decision model nothing is asked and nothing is marked.
    await expect(rows.getByRole('button', { name: / Finished (First|Second) note / })).toHaveCount(2);
    await expect(rows.getByRole('button', { name: /Can settle/ })).toHaveCount(0);

    await own.restart(() => {
      const file = path.join(own.root, 'config', 'sessions.json');
      const state = JSON.parse(fs.readFileSync(file, 'utf8')) as { sessions: Record<string, { web: object }> };
      for (const record of Object.values(state.sessions))
        Object.assign(record.web, { settle_verdict: { item_id: 'seeded', choice: 'done', score: 0.97 } });
      fs.writeFileSync(file, JSON.stringify(state));
    });
    const first = rows.getByRole('button', { name: / Can settle First note / });
    const second = rows.getByRole('button', { name: / Can settle Second note / });
    await expect(first).toBeVisible({ timeout: 30_000 });
    await expect(second).toBeVisible();
    // The open Thread says it once, in its header's state.
    await expect(threadState(page, 'Can settle')).toBeVisible();
    await first.hover();
    await expect(page.getByRole('tooltip')).toContainText(`Can settle: ${REASON}`);

    // A new turn clears the open Thread's verdict; the other Thread keeps its own.
    await send(page, 'add one more line');
    await expect(conversation(page).getByText('Added the line.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(rows.getByRole('button', { name: / Finished Second note / })).toBeVisible();
    await expect(second).toHaveCount(0);
    await expect(first).toBeVisible();

    // Acting on it is the row's existing Settle.
    await first.hover();
    await page.getByRole('button', { name: 'Settle First note', exact: true }).click();
    await expect(rows.getByRole('button', { name: /First note/ })).toHaveCount(0);
    await expect(rows.getByRole('button', { name: / Finished Second note / })).toHaveCount(1);
  } finally {
    await own.stop();
  }
});
