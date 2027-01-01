import { conversation, expect, startThread, test, threadState, toggleDetails, turnDetails } from './harness';

test('a credentials error on a custom provider model shows one sentence, keeps the full text in the details, and opens Settings at Models', async ({
  page,
  project,
  model,
}) => {
  model.on(
    { userMessage: 'check credentials' },
    { status: 401, error: { message: 'Bad credentials', type: 'authentication_error' } },
    {},
    'fail 401 credentials',
  );
  // What a screen reader is told.
  await page.addInitScript(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const text = (target as Element).closest?.('[role="status"]')?.textContent;
        if (text) said.push(text);
      }
    }).observe(document, { subtree: true, childList: true });
  });
  await startThread(page, project, 'check credentials');
  await expect(threadState(page, 'Error')).toBeVisible({ timeout: 45_000 });
  // The harness runs Threads on its custom provider model: a Copilot sign-in cannot fix that provider's key.
  const cause =
    'The custom provider refused its API key; check the key in Settings, Models, then send your message again.';
  await expect(conversation(page).getByText(`Failed: ${cause}`, { exact: true })).toBeVisible();
  // A screen reader is told it one time. Its first words come a moment after the text.
  const told = async () =>
    (await page.evaluate(() => (window as unknown as { said: string[] }).said)).filter((text) => text.includes(cause));
  await expect.poll(told).toHaveLength(1);
  await expect(conversation(page).getByText(/HTTP 401/)).toBeHidden();
  await toggleDetails(turnDetails(page));
  await expect(conversation(page).getByText(/HTTP 401/)).toBeVisible();

  const check = page.getByRole('button', { name: 'Check provider' });
  const resend = page.getByRole('button', { name: 'Resend last prompt' });
  await expect(check).toBeVisible();
  await expect(resend).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in again' })).toHaveCount(0);
  expect(await told()).toHaveLength(1);
  const [checkBox, resendBox] = await Promise.all([check.boundingBox(), resend.boundingBox()]);
  expect(checkBox!.x).toBeLessThan(resendBox!.x);

  await check.click();
  await expect(page).toHaveURL(/#settings\/models$/);
  await expect(page.getByRole('region', { name: 'Models' })).toBeVisible();
});
