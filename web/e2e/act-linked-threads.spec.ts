// Threads that message each other (uam_send): the strip's linked threads badge and its reader.
import { expect, startThread, test, threadState } from './harness';
import { keepSettings } from './settings-helpers';

test('a held message shows on the strip badge; its reader allows it, then keeps its history after unlink', async ({ page, project, model, uam }) => {
  const restore = await keepSettings(uam, ['thread_messages']);
  try {
    await uam.api('PATCH', '/api/settings', { thread_messages: true });
    model.reply('wait for a message', 'Waiting.');
    const receiver = (await startThread(page, project, 'wait for a message')).split('#task=')[1];
    await expect(threadState(page, 'Finished')).toBeVisible();

    model.toolRound('ask the other thread', [{ id: 'call_send', name: 'uam_send', arguments: { id: receiver, message: 'what is your folder?' } }], 'Asked.');
    // Allowed, the message starts a turn in the receiver, whose reply starts one here.
    model.reply('what is your folder?', 'My folder is the project root.');
    model.reply('My folder is the project root.', 'Thanks.');
    await startThread(page, project, 'ask the other thread');
    await expect(threadState(page, 'Finished')).toBeVisible();

    // The first message between two threads waits for the owner: one badge on the strip, nothing in the conversation.
    const badge = page.getByRole('button', { name: 'Linked threads, 1, 1 waiting' });
    await expect(badge).toBeVisible();
    await expect(page.getByRole('log').getByText('Message waiting')).toHaveCount(0);
    await badge.click();
    const reader = page.getByRole('dialog', { name: 'Linked threads' });
    await expect(reader.getByText('what is your folder?')).toBeVisible();
    await reader.getByRole('group', { name: 'Deliveries to allow' }).getByRole('button', { name: 'More' }).click();
    const allow = page.waitForRequest((r) => r.method() === 'POST' && /\/api\/message-pairs\/[^/]+\/allow$/.test(r.url()));
    await reader.getByRole('button', { name: 'Allow 8' }).click();
    expect((await allow).postDataJSON()).toEqual({ link: false, limit: 8, message_id: expect.any(String) });

    // Allowed: the pair is a row with its deliveries, and the badge no longer says one waits.
    await expect(reader.getByText('Message waiting')).toHaveCount(0);
    await expect(reader.getByRole('group', { name: 'Deliveries allowed' })).toBeVisible();
    await reader.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: 'Linked threads, 1' })).toBeVisible();
    await expect(page.getByRole('log').getByText('Thanks.')).toBeVisible();
    await page.getByRole('button', { name: 'Linked threads, 1' }).click();
    await reader.getByRole('button', { name: 'Unlink', exact: true }).click();
    await reader.getByText('Ended', { exact: true }).click();
    await expect(reader.getByText('replied', { exact: true })).toBeVisible();
    await reader.getByRole('button', { name: 'Close' }).click();
    await page.reload();
    await page.getByRole('button', { name: 'Linked threads, 0' }).click();
    await reader.getByText('Ended', { exact: true }).click();
    await expect(reader.getByText('replied', { exact: true })).toBeVisible();
    await reader.getByRole('button', { name: 'Reset' }).click();
    await expect(page.getByRole('button', { name: /^Linked threads,/ })).toHaveCount(0);
    await expect(page.getByRole('log').getByText('Thanks.')).toBeVisible();
  } finally {
    await restore();
  }
});
