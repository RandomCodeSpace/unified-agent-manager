// A failed Thread reads as one plain sentence on its last turn's end line, with the raw detail in that turn's
// details; it uses "Error" consistently and offers the real fix before Resend for known causes.
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { contentOf, endWords, firstLine, openerOf } from './details';
import { toneOf, onScreen } from './look';
import { OneTurn } from './talk';
import { log, openTask, renderApp, checked, wordsOf } from './render';
import { explains, openPage, openSettings } from './settings-page';

afterEach(() => vi.restoreAllMocks());

/** The mock with t4 changed by `change`. */
function withFailed(change: (task: ReturnType<typeof data.seed>['tasks'][number]) => void) {
  const state = data.seed();
  change(state.tasks.find((t) => t.id === 't4')!);
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

const row = () => onScreen('nav[aria-label="Threads"] [data-key="t4"]')[0]!;
/** The end line of the turn whose cause the notice above it says: its details hold what the provider said. */
const endOf = (cause: Element) => {
  const end = cause.nextElementSibling as HTMLElement;
  expect(end.matches('.nd-talk-turn')).toBe(true);
  return end;
};
/** The line in the conversation that says why the turn ended, in its tone. */
const causeLine = (words: string | RegExp) => log().getByText(words).closest<HTMLElement>('.nd-talk-news')!;
const endLine = () => openerOf(endOf(causeLine(/^Failed: /)));
const failure = async () => (await log().findByText(/^Failed: /)).textContent.replace(/^Failed: /, '');

test('a new failure is announced once and the recorded cause stays in the conversation', async () => {
  const sentence = 'The provider stopped with an error. Send your message again.';
  const ending = { word: 'Failed' as const, sentence };
  const view = render(<OneTurn live liveCard items={[]} />);
  await screen.findByText('Do it.');
  const failed = {
    id: 't',
    user_item_id: 'u',
    started_at: '2026-10-08T09:59:00Z',
    ended_at: '2026-10-08T10:09:00Z',
    state: 'failed' as const,
  };
  view.rerender(<OneTurn liveCard items={[]} turnTimings={[failed]} ending={ending} />);
  expect(await failure()).toBe(sentence);
  // The last words of the reply and the failure can share the same announcement.
  await waitFor(() => {
    const said = screen
      .getAllByRole('status')
      .map((el) => el.textContent)
      .join(' ');
    expect(said.split('Failed: ' + sentence)).toHaveLength(2);
  });
});

test('a rate limit reads as one plain sentence, folds raw detail into Details, and keeps Resend only', async () => {
  withFailed((t) => {
    t.failure_kind = 'rate_limit';
    t.state_detail = '429 user_weekly_rate_limited';
    t.items = t.items.filter((i) => i.kind !== 'notice');
  });
  const { user } = await openTask('t4');
  const sentence = await failure();
  expect(sentence).toBe('Rate limit reached; wait a moment, then send your message again.');
  // Said once: in the line above the last turn's end line, none under it.
  expect(causeLine(`Failed: ${sentence}`).dataset.tone).toBe('danger');
  expect(log().getAllByText(/wait a moment/)).toHaveLength(1);
  expect(screen.queryByText(/^Turn failed/)).toBeNull();
  expect(log().queryByText('429 user_weekly_rate_limited')).toBeNull();
  await user.click(endLine());
  expect(endLine().getAttribute('aria-expanded')).toBe('true');
  expect(log().getByText('429 user_weekly_rate_limited')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Sign in again|Check account/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Resend last prompt' })).toBeTruthy();
  // The header chip and the Thread's row say the cause on hover; the state stays "Error".
  const state = await screen.findByRole('group', { name: 'State: Error' });
  expect(within(state).getByText('Error').closest('[title]')?.getAttribute('title')).toBe('Rate limit reached');
  await user.hover(row());
  await waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Rate limit reached'));
});

test('mock t4 (401 Bad credentials) shows one sentence, folds the raw notice into Details, and offers Sign in again before Resend', async () => {
  const { user } = await openTask('t4');
  const sentence = await failure();
  expect(sentence).toBe('Sign in to your account in Settings, then send your message again.');
  // The failed command's text is not on the line: one red line for the one failure.
  expect(log().queryByText(/HTTP 401 Bad credentials/)).toBeNull();
  // The raw provider notice is in the turn's details rather than shown inline or deleted.
  await user.click(endLine());
  expect(log().getByText('Error: provider process exited (code 1).')).toBeTruthy();
  // Sign in again comes before Resend last prompt and opens Settings at GitHub Copilot.
  const signIn = screen.getByRole('button', { name: 'Sign in again' });
  const resend = screen.getByRole('button', { name: 'Resend last prompt' });
  expect(signIn.compareDocumentPosition(resend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.click(signIn);
  expect(await screen.findByRole('heading', { name: 'GitHub Copilot' })).toBeTruthy();
});

test('a backend-classified authentication failure offers Sign in again and opens the account section', async () => {
  withFailed((t) => {
    t.failure_kind = 'authentication';
    t.state_detail = 'GitHub Copilot is signed out.';
    t.items = t.items.filter((i) => i.kind === 'user');
  });
  const { user } = await openTask('t4');
  expect(await failure()).toBe('Sign in to your account in Settings, then send your message again.');
  const signIn = screen.getByRole('button', { name: 'Sign in again' });
  const resend = screen.getByRole('button', { name: 'Resend last prompt' });
  expect(signIn.compareDocumentPosition(resend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.click(signIn);
  expect(await screen.findByRole('heading', { name: 'GitHub Copilot' })).toBeTruthy();
});

test('on a custom provider model a refused key is worded for that provider, and Check provider opens Models', async () => {
  // The mock's custom model (Settings, Models): openrouter serving qwen/qwen3-coder.
  withFailed((t) => {
    t.model = 'openrouter/qwen/qwen3-coder';
    t.failure_kind = 'authentication';
    t.state_detail = '401 Unauthorized';
    t.items = t.items.filter((i) => i.kind === 'user');
  });
  const { user } = await openTask('t4');
  expect(await failure()).toBe(
    'The custom provider refused its API key; check the key in Settings, Models, then send your message again.',
  );
  const state = await screen.findByRole('group', { name: 'State: Error' });
  expect(within(state).getByText('Error').closest('[title]')?.getAttribute('title')).toBe('Provider key refused');
  // The Thread's row says the same cause on hover, not the Copilot "Sign-in needed".
  await user.hover(row());
  await waitFor(() =>
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Provider key refused'),
  );
  expect(document.querySelector('[role="tooltip"]')?.textContent).not.toContain('Sign-in needed');
  expect(screen.queryByRole('button', { name: /Sign in again|Check account/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Check provider' }));
  const models = await openPage('Models');
  expect(await models.findByRole('group', { name: 'openrouter' })).toBeTruthy();
});

// The CLI reports a custom provider's quota and context errors as provider (query) errors; their text says which.
test.each([
  {
    detail: '402 You exceeded your current quota, please check your plan and billing details.',
    cause: 'Out of quota',
    sentence: 'The custom provider is out of quota; check your plan and usage with that provider.',
    fix: true,
  },
  {
    detail: "400 This model's maximum context length is 8192 tokens. However, your messages resulted in 90000 tokens.",
    cause: 'Context full',
    sentence: 'Context is full; run /compact or start a new thread.',
    fix: false,
  },
  {
    detail: '500 The server had an error while processing your request.',
    cause: 'Provider error',
    sentence: 'The provider stopped with an error; send your message again.',
    fix: false,
  },
])("a custom provider model's provider error reads $cause", async ({ detail, cause, sentence, fix }) => {
  withFailed((t) => {
    t.model = 'openrouter/qwen/qwen3-coder';
    t.failure_kind = 'query';
    t.state_detail = detail;
    t.items = t.items.filter((i) => i.kind === 'user');
  });
  await openTask('t4');
  expect(await failure()).toBe(sentence);
  const state = await screen.findByRole('group', { name: 'State: Error' });
  expect(within(state).getByText('Error').closest('[title]')?.getAttribute('title')).toBe(cause);
  expect(!!screen.queryByRole('button', { name: 'Check provider' })).toBe(fix);
  expect(screen.queryByRole('button', { name: /Sign in again|Check account/ })).toBeNull();
});

test('Home words a custom provider failure for that provider, not as a Copilot sign-in', async () => {
  let title = '';
  withFailed((t) => {
    t.model = 'openrouter/qwen/qwen3-coder';
    t.failure_kind = 'authentication';
    t.state_detail = '401 Unauthorized';
    title = t.name;
    t.unread = true;
  });
  renderApp();
  await screen.findByRole('heading', { level: 1, name: /^All threads/ });
  const row = () =>
    within(screen.getByRole('region', { name: 'Needs you' }))
      .getByText(title)
      .closest('li')?.textContent;
  await waitFor(() => expect(row()).toContain('Provider key refused'));
  expect(row()).not.toContain('Sign-in needed');
});

test('a failure with no known cause uses the Error vocabulary, folds detail into Details, and keeps Resend only', async () => {
  withFailed((t) => {
    t.failure_kind = 'other';
    t.state_detail = 'Provider process exited (code 1)';
    t.items = t.items.filter((i) => i.kind === 'user');
  });
  const { user } = await openTask('t4');
  expect(await failure()).toBe('Stopped with an error.');
  expect(screen.queryByText(/^Turn failed/)).toBeNull();
  expect(log().queryByText(/Provider process exited \(code 1\)/)).toBeNull();
  // A short reason stands in the line itself.
  expect(endWords(firstLine())).toMatch(/^Failed: Stopped with an error/);
  await user.click(openerOf(firstLine()));
  // The line has the whole sentence, so the details hold what the provider said alone.
  expect(log().getByText('Provider process exited (code 1)')).toBeTruthy();
  expect(log().getAllByText(/Stopped with an error/)).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /Sign in again|Check account/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Resend last prompt' })).toBeTruthy();
});

test('while UAM retries by itself nothing reads as an error: the row, the header, the turn line and the composer', async () => {
  withFailed((t) => {
    t.failure_kind = 'rate_limit';
    t.state_detail = '429 too many requests';
    t.items = t.items.filter((i) => i.kind !== 'notice');
    t.retry = { at: new Date(Date.now() + 90_000).toISOString(), attempt: 1, of: 3 };
    // The failed turn paused its queue; it goes on after the retry.
    t.queued = 1;
    t.queue = [{ request_id: 'q', text: 'Then the docs.', queued_at: t.updated_at }];
    t.queue_paused = true;
    // Alone in the list: the short row of a group has a second line only for what asks the owner.
    delete t.thread_group;
  });
  const { user } = await openTask('t4');
  await log().findByText(/^Rate limit reached\./);
  const line = causeLine(/^Rate limit reached\./);
  // The clock shows whole minutes until the final minute.
  await waitFor(() => expect(line.textContent).toBe('Rate limit reached. Retrying in 1m (1 of 3).'));
  expect(within(line).getByRole('timer').textContent).toBe('1m');
  const end = endOf(line);
  expect(line.dataset.tone).toBe('warning');
  // No alert: it goes on by itself.
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(/send your message again/)).toBeNull();
  const head = await screen.findByRole('group', { name: 'State: Retrying' });
  const word = within(head).getByText('Retrying');
  expect(word.title).toBe('Rate limit reached');
  expect(toneOf(word)).toBe('warning');
  // It goes on by itself, so its row asks for nothing.
  expect(row().dataset.tone).toBeUndefined();
  expect(within(row()).getByText(/retrying: Rate limit reached$/i)).toBeTruthy();
  // Red is for what is lost.
  for (const el of [line, end, head, row()]) expect(el.querySelector('.text-error, [data-tone="danger"]')).toBeNull();
  await user.click(openerOf(end));
  expect(contentOf(end)!.textContent).toContain('429 too many requests');
  expect(screen.queryByRole('button', { name: 'Resend last prompt' })).toBeNull();
});

test('a due retry that waits for a place says why in place of the time, and leaves its queue paused', async () => {
  withFailed((t) => {
    t.failure_kind = 'rate_limit';
    t.state_detail = '429 too many requests';
    t.items = t.items.filter((i) => i.kind !== 'notice');
    t.retry = { at: new Date(Date.now() - 5_000).toISOString(), attempt: 1, of: 3 };
    t.queued = 1;
    t.queue_paused = true;
    t.queue = [{ request_id: 'q1', text: 'Then the docs.', queued_at: t.updated_at }];
    t.waiting = { reason: 'limit', limit: 1, retry: true };
  });
  await openTask('t4');
  expect(await log().findByText('Retrying: Rate limit reached. Waiting to start: 1 of 1 thread works.')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  // The queue's message is not what waits: no Start now, and why is said once.
  expect(screen.queryByRole('button', { name: 'Start now' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  expect(screen.queryByText('1 of 1 thread works')).toBeNull();
});

test('Retry failed turns is on by default and saves off', async () => {
  const { user } = await openSettings('Conversation');
  const toggle = await screen.findByRole('switch', { name: 'Retry failed turns' });
  expect(checked(toggle)).toBe('true');
  expect(await explains(user, 'failure-retry')).toMatch(/never sends your message again/);
  const fetch = vi.spyOn(window, 'fetch');
  await user.click(toggle);
  await waitFor(() =>
    expect(
      fetch.mock.calls.some(
        ([url, init]) => url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"failure_retry":false}',
      ),
    ).toBe(true),
  );
  await waitFor(() => expect(checked(toggle)).toBe('false'));
});

test('Offer Fusion when a model is rate-limited is off by default and saves on', async () => {
  const { user } = await openSettings('Conversation');
  const toggle = await screen.findByRole('switch', { name: 'Offer Fusion when a model is rate-limited' });
  expect(checked(toggle)).toBe('false');
  expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
    /UAM asks you first, every time/,
  );
  const fetch = vi.spyOn(window, 'fetch');
  await user.click(toggle);
  await waitFor(() =>
    expect(
      fetch.mock.calls.some(
        ([url, init]) =>
          url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"auto_mode_recovery":true}',
      ),
    ).toBe(true),
  );
  await waitFor(() => expect(checked(toggle)).toBe('true'));
});

test('Resume interrupted turns is Never, In Allow all or Always, with In Allow all as the default', async () => {
  const { user } = await openSettings('Conversation');
  const choices = within(await screen.findByRole('radiogroup', { name: 'Resume interrupted turns' }));
  expect(choices.getAllByRole('radio').map(wordsOf)).toEqual(['Never', 'In Allow all', 'Always']);
  const chosen = () =>
    choices
      .getAllByRole('radio')
      .filter((r) => checked(r) === 'true')
      .map(wordsOf)
      .join();
  expect(chosen()).toBe('In Allow all');
  const fetch = vi.spyOn(window, 'fetch');
  for (const [name, value] of [
    ['Always', 'always'],
    ['Never', 'never'],
    ['In Allow all', 'allow_all'],
  ]) {
    await user.click(choices.getByRole('radio', { name }));
    await waitFor(() => expect(chosen()).toBe(name));
    expect(fetch).toHaveBeenCalledWith(
      '/api/settings',
      expect.objectContaining({ method: 'PATCH', body: `{"resume_turns":"${value}"}` }),
    );
  }
});

test.each([
  ['the turn alone', 'the uam web service stopped while this turn was running', /it was not resumed or resent\.$/],
  [
    'background work',
    'UAM stopped while 2 subagents were running: writer, tester. They were not started again.',
    /^UAM stopped while 2 subagents were running: writer, tester\. They were not started again\.$/,
  ],
])('an interrupted Thread says what the restart stopped: %s', async (_, detail, sentence) => {
  const state = data.seed();
  const t = state.tasks.find((x) => x.id === 't4')!;
  Object.assign(t, { state: 'interrupted', state_detail: detail, failure_kind: undefined });
  t.items = t.items.filter((i) => i.kind !== 'notice');
  vi.spyOn(data, 'seed').mockReturnValue(state);
  await openTask('t4');
  // Once, in a line of its own over the end of the turn.
  const causes = () => [...document.querySelectorAll('.nd-talk-news')].map((line) => line.textContent);
  await waitFor(() => expect(causes().join('\n')).toMatch(/^Interrupted: UAM stopped/m));
  expect(causes().filter((cause) => sentence.test(cause.replace(/^Interrupted: /, '')))).toHaveLength(1);
  expect(screen.queryByText(/the uam web service stopped/)).toBeNull();
});
