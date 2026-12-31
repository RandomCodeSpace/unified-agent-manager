// A main-agent model request that never answers: uam cancels it and continues the turn once, with a note.
import { binary, conversation, expect, startThread, send, test, threadState } from './harness';
import { ownService } from './shell-helpers';

// The service's stall bound is 3 minutes for a request with no answer yet; its own service shortens it to 20 s
// (UAM_E2E_STALL_AFTER), so the case waits seconds, not minutes, for the same path.
const BOUND = '20s';

test('a model request with no answer is cancelled and retried once, and the transcript says so', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  test.setTimeout(150_000);
  model.reply('warm the stall watch', 'Warm.');
  // Silent for 5 s before the request is handled, then 25 s before each frame (the role, then
  // the text): past the bound however its silence is counted, also after a quick answer.
  model.reply('hang the model', 'Too late.', { chaos: { latencyMs: 5_000 }, latency: 25_000, chunkSize: 100 });
  model.reply('Your previous model request got no answer', 'Recovered after the stall.');
  const own = await ownService(browser, uam.mock.url, workdir, binary(), { UAM_E2E_STALL_AFTER: BOUND });
  try {
    const { page, project } = own;
    await startThread(page, project, 'warm the stall watch');
    await expect(threadState(page, 'Finished')).toBeVisible();

    await send(page, 'hang the model');
    const conv = conversation(page);
    const notice = conv.getByText('No answer from the model for 20 s; uam retried the request.', { exact: true });
    await expect(notice).toBeVisible({ timeout: 60_000 });
    await expect(notice.locator('.nd-markdown-icon > svg[aria-hidden="true"]')).toBeVisible();
    await expect(conv.getByText('Recovered after the stall.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(conv.getByText('Too late.')).toHaveCount(0);
    // The note stands for uam's continuation: the prompt it sent is not shown as the owner's message.
    await expect(conv.getByText(/^Your previous model request got no answer/)).toHaveCount(0);
  } finally {
    await own.stop();
  }
});
