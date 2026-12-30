// Settings → GitHub Copilot with the pack's signed-out CLI: the account and Restart Copilot runtime.
import { conversation, expect, newThread, openHome, send, startThread, test, threadState } from './harness';
import { openSettings } from './settings-helpers';
import { ownService } from './shell-helpers';

test("signed-out Copilot shows a banner with Open Settings, and the account says Signed out with Copilot's reason", async ({
  page,
  uam,
}) => {
  await openHome(page);
  const banner = page
    .getByRole('main')
    .getByRole('status')
    .filter({ hasText: 'GitHub Copilot is signed out. Sign in in Settings.' });
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: 'Open Settings' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await expect(page).toHaveURL(/#settings$/);
  await expect(banner.getByRole('button', { name: 'Open Settings' })).toHaveCount(0);

  await openSettings(page, 'GitHub Copilot');
  const rail = page.getByRole('navigation', { name: 'Settings sections' });
  // The rail marks the page with a dot; a screen reader hears its words with the page's name.
  await expect(rail.getByRole('button', { name: 'GitHub Copilot' })).toHaveAccessibleDescription(/Signed out/);
  const account = page.getByRole('region', { name: 'GitHub Copilot' });
  const state = account.getByRole('status').filter({ hasText: 'Copilot says:' });
  await expect(state).toContainText('Signed out');
  await expect(state).toContainText(
    'Threads cannot start or run until Copilot is signed in. Copilot says: Not authenticated',
  );
  await expect(account.getByRole('button', { name: 'Sign in with GitHub' })).toBeEnabled();
  await expect(account.getByRole('textbox', { name: 'Or sign in with a token' })).toBeEditable();
  await expect(account.getByRole('button', { name: 'Sign in', exact: true })).toBeDisabled();

  await account.getByRole('button', { name: 'Check again' }).click();
  await expect(state).toContainText('Copilot says: Not authenticated');
  await expect(account.getByRole('alert')).toHaveCount(0);
  expect(await uam.api('GET', '/api/providers/copilot/account')).toMatchObject({ signed_in: false });
});

test('Restart Copilot runtime names the waiting Thread, stops it, and both Threads answer on a fresh runtime', async ({
  page,
  project,
  model,
}) => {
  model
    .reply('restart leaves this idle', 'Idle before the restart.')
    .title('restart leaves this idle', 'Idle thread title');
  // A file creation waits for permission, so the turn stays open.
  model.on(
    { userMessage: 'restart stops this waiting turn' },
    {
      toolCalls: [
        { id: 'call_hold', name: 'create', arguments: JSON.stringify({ path: 'held.txt', file_text: 'held' }) },
      ],
    },
  );
  model.title('restart stops this waiting turn', 'Waiting thread title');
  model.reply('after restart the waiting one', 'Waiting thread answers again.');
  model.reply('after restart the idle one', 'Idle thread answers again.');

  const idle = await startThread(page, project, 'restart leaves this idle');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Idle thread title' })).toBeVisible();
  await newThread(page, project);
  await send(page, 'restart stops this waiting turn');
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Waiting thread title' })).toBeVisible();
  const waiting = page.url();

  await openSettings(page, 'GitHub Copilot');
  await page.getByRole('button', { name: 'Restart Copilot runtime' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Restart the Copilot runtime?' });
  await expect(confirm.getByRole('listitem').filter({ hasText: 'Waiting thread title' })).toHaveCount(1);
  await expect(confirm.getByRole('listitem').filter({ hasText: 'Idle thread title' })).toHaveCount(0);
  await confirm.getByRole('button', { name: 'Restart', exact: true }).click();
  await expect(
    page
      .getByRole('group', { name: 'Copilot CLI' })
      .getByRole('status')
      .filter({ hasText: /^Copilot restarted\. \d+ threads? stopped; send their message again\.$/ }),
  ).toBeVisible({ timeout: 30_000 });

  await page.goto(waiting);
  // The header's state says what stopped it.
  await expect(
    threadState(page, 'Stopped').getByTitle('Copilot runtime restarted by the owner', { exact: true }),
  ).toBeVisible();
  await send(page, 'after restart the waiting one');
  await expect(conversation(page).getByText('Waiting thread answers again.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await page.goto(idle);
  await expect(conversation(page).getByText('Idle before the restart.')).toBeVisible();
  await send(page, 'after restart the idle one');
  await expect(conversation(page).getByText('Idle thread answers again.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await openHome(page);
});

test('a Copilot CLI too old for this uam says so in plain words and offers the update', async ({ page }) => {
  const tooOld = { installed: '1.0.120', latest: '1.0.121', update_available: true, minimum: '1.0.121', state: 'idle' };
  let cli: Record<string, unknown> = tooOld;
  await page.route(/\/api\/providers\/copilot\/cli(\?|$)/, (route) => route.fulfill({ json: cli }));
  let updates = 0;
  await page.route('**/api/providers/copilot/cli/update', (route) => {
    updates++;
    cli = { installed: '1.0.121', latest: '1.0.121', update_available: false, state: 'updated', target: '1.0.121' };
    return route.fulfill({ json: { ...tooOld, state: 'updating', target: '1.0.121' } });
  });

  await openHome(page);
  await openSettings(page, 'GitHub Copilot');
  const card = page.getByRole('group', { name: 'Copilot CLI' });
  await expect(
    card.getByText('Copilot CLI 1.0.120 is too old for this UAM. Update to 1.0.121 or newer.', { exact: true }),
  ).toBeVisible();
  await expect(card).not.toContainText('protocol');
  await card.getByRole('button', { name: 'Update to 1.0.121' }).click();
  await expect(card.getByRole('status').filter({ hasText: 'Copilot CLI updated to 1.0.121.' })).toBeVisible();
  await expect(card.getByText(/is too old for this UAM/)).toHaveCount(0);
  expect(updates).toBe(1);
});

test('without a Copilot CLI on the server, the first page, the first Send and Settings give the exact command and how to start again', async ({
  browser,
  uam,
  workdir,
}) => {
  const service = await ownService(browser, uam.mock.url, workdir, undefined, { PATH: '/nonexistent' });
  try {
    const { page, project } = service;
    const next =
      'GitHub Copilot CLI (copilot) is not installed or not on PATH. On the server, run curl -fsSL https://gh.io/copilot-install | bash, then start uam web again from that shell (uam web stop, then uam web)';
    await openHome(page);
    // The first page already says so, before a Thread is refused.
    const banner = page.getByRole('status').filter({ hasText: next });
    await expect(banner.getByRole('button', { name: 'Open Settings' })).toBeVisible();
    await newThread(page, project);
    await send(page, 'first message without a CLI');
    await expect(page.getByRole('alert').filter({ hasText: next })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('first message without a CLI');

    await openSettings(page, 'GitHub Copilot');
    await expect(
      page.getByRole('alert').filter({ hasText: `Could not read the Copilot sign-in: ${next}` }),
    ).toBeVisible();
  } finally {
    await service.stop();
  }
});
