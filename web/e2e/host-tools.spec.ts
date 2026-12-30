// uam's own tool that is gone: uam_surface drew cards until 2026-12-24. An old conversation can still call it, and holds
// the owner's presses of a card's button.
import { conversation, expect, send, startThread, test, threadState, toolResult } from './harness';

test('a call of the removed uam_surface gets an answer and the turn goes on; an old button press reads in words', async ({
  page,
  project,
  model,
}) => {
  const messages = [{ version: '1.0', createSurface: { surfaceId: 'load', catalogId: 'urn:uam:catalog:v1' } }];
  model.toolRound(
    'set up a load test',
    [{ id: 'call_card', name: 'uam_surface', arguments: { messages } }],
    'Here are the settings as text.',
  );
  await startThread(page, project, 'set up a load test');
  const conv = conversation(page);
  await expect(conv.getByText('Here are the settings as text.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(toolResult(model, 'call_card')).toContain('uam_surface');

  const action = {
    name: 'run',
    surfaceId: 'load',
    label: 'Run',
    title: 'Load test',
    context: { users: 250 },
    fields: { users: 'Concurrent users' },
  };
  model.reply('[uam_surface action]', 'The load test runs.');
  await send(page, `[uam_surface action] ${JSON.stringify({ version: '1.0', action })}`);
  await expect(conv.getByText('The load test runs.')).toBeVisible();
  const press = conv.getByRole('article', { name: 'Your message' }).filter({ hasText: 'Pressed Run · Load test' });
  await expect(press.getByRole('term')).toHaveText('Concurrent users');
  await expect(press.getByRole('definition')).toHaveText('250');

  await page.reload();
  await expect(press).toBeVisible();
  await expect(conv.getByText('[uam_surface action]')).toHaveCount(0);
  await conv
    .getByRole('button', { name: /this turn's details$/ })
    .first()
    .click();
  await expect(conv.getByRole('button', { name: /\bUAM Card · .* Failed\b/ })).toBeVisible();
});
