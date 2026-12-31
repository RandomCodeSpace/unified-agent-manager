import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { api, type UtilityLog } from '../../src/api';
import { off, pickOption, renderApp, type User } from './render';
import { pageList, pageRow, setting, toPage } from './settings-page';

async function backgroundAI() {
  const app = renderApp('#settings');
  // The page sizes asked of GET /api/utility, in order.
  const reads: string[] = [];
  const mocked = window.fetch;
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), location.href);
    if (url.pathname === '/api/utility') reads.push(url.searchParams.get('limit') ?? '');
    return mocked(input, init);
  };
  const page = await toPage(app.user, 'Background AI');
  await page.findByRole('spinbutton', { name: 'Daily limit' });
  return { ...app, reads, page };
}
type Page = Awaited<ReturnType<typeof backgroundAI>>['page'];

const log = (page: Page) => page.getByText('Log of the last 30 days').closest('summary')!;
const calls = (page: Page) => page.queryAllByRole('listitem');

/** Opens the log and waits for its first page. */
async function openLog(page: Page, user: User) {
  await user.click(log(page));
  await waitFor(() => expect(calls(page)).toHaveLength(25));
}
const saveButton = () => within(setting('utility-limit')).getByRole('button', { name: 'Save' });

describe('Background AI', () => {
  test('the log is one closed line with the count of today, and is read only once opened', async () => {
    const { page, user, reads } = await backgroundAI();
    expect(within(log(page)).getByText('40 of 40 calls today')).toBeTruthy();
    expect(page.getByRole('status').textContent).toMatch(/^Paused until midnight/);
    expect(calls(page)).toHaveLength(0);
    expect(page.queryByRole('button', { name: 'Show older calls' })).toBeNull();
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((limit) => limit === '1')).toBe(true);

    await openLog(page, user);
    expect(reads.at(-1)).toBe('25');
    await user.click(log(page));
    await waitFor(() => expect(calls(page)).toHaveLength(0));
  });

  test('it is read again and again only while its page and the tab show', async () => {
    const timers = vi.spyOn(window, 'setInterval');
    const cleared = vi.spyOn(window, 'clearInterval');
    const { user, reads } = await backgroundAI();
    const at = timers.mock.calls.findLastIndex(([, ms]) => ms === 15_000);
    const tick = timers.mock.calls[at][0] as () => void;
    const timer = timers.mock.results[at].value as number;
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const before = reads.length;
    tick();
    expect(reads).toHaveLength(before);
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(reads).toHaveLength(before + 1);
    timers.mockClear();
    await user.click(await pageRow('Conversation'));
    expect(cleared).toHaveBeenCalledWith(timer);
    expect(timers.mock.calls.filter(([, ms]) => ms === 15_000)).toHaveLength(0);
    vi.restoreAllMocks();
  });

  test('today against the limit and the log by day with totals', async () => {
    const { page, user } = await backgroundAI();
    await openLog(page, user);
    const today = within(page.getByRole('region', { name: 'Today' }));
    expect(today.getByText('40 calls · 2 skipped · 21.9K in, 926 out tokens · 0.07 credits')).toBeTruthy();
    expect(today.getAllByText('Skipped: daily limit')).toHaveLength(2);
    expect(today.getAllByRole('listitem')).toHaveLength(25);
    // A title made with the Task's own model says so; other calls name the Utility model alone.
    expect(today.getAllByText(/^gpt-6-luna \(the thread's model\) · /)).toHaveLength(1);
    expect(today.getAllByText(/^gpt-6-luna · /).length).toBeGreaterThan(0);
  });

  test('a press on a call opens its thread', async () => {
    const { page, user } = await backgroundAI();
    await openLog(page, user);
    const [call] = page.getAllByRole('button', { name: /Doctor: add terminal line/ });
    await user.click(call);
    await waitFor(() => expect(location.hash).toMatch(/^#task=/));
    expect(await screen.findByRole('heading', { level: 1, name: 'Doctor: add terminal line' })).toBeTruthy();
  });

  test('older calls load page by page until every call is shown', async () => {
    const { page, user } = await backgroundAI();
    await openLog(page, user);
    for (const shown of [50, 75, 85]) {
      await user.click(page.getByRole('button', { name: 'Show older calls' }));
      await waitFor(() => expect(calls(page)).toHaveLength(shown));
    }
    expect(page.queryByRole('button', { name: 'Show older calls' })).toBeNull();
    expect(calls(page)).toHaveLength(85);
    const yesterday = within(page.getByRole('region', { name: 'Yesterday' }));
    expect(yesterday.getByText('Failed')).toBeTruthy();
    expect(yesterday.getByText('copilot title: model request timed out')).toBeTruthy();
    expect(yesterday.getAllByText(/^gpt-6-luna · .*≈/).length).toBeGreaterThan(0);
  });

  test('a limit of 0 turns it off, and the page says so', async () => {
    const { page, user } = await backgroundAI();
    const input = page.getByRole('spinbutton', { name: 'Daily limit' });
    await user.clear(input);
    await user.type(input, '0{Enter}');
    expect(await page.findByText('Background AI is off: the daily limit is 0')).toBeTruthy();
    expect(
      page.getByText(
        'New threads keep their first message as the title. Suggested replies, settle checks and all other calls wait.',
      ),
    ).toBeTruthy();
    expect(within(log(page)).getByText('40 of 0 calls today')).toBeTruthy();
  });

  test('a higher limit ends the pause; Raise the limit leads to its field', async () => {
    const { page, user } = await backgroundAI();
    await user.click(page.getByRole('button', { name: 'Raise the limit' }));
    const input = page.getByRole('spinbutton', { name: 'Daily limit' });
    expect(document.activeElement).toBe(input);
    await user.clear(input);
    await user.type(input, '-1');
    expect(off(saveButton())).toBe(true);
    // There is no highest number.
    await user.clear(input);
    await user.type(input, '5000');
    await user.click(saveButton());
    await waitFor(() => expect(within(log(page)).getByText('40 of 5000 calls today')).toBeTruthy());
    expect(page.queryByText(/^Paused until/)).toBeNull();
  });

  test('an empty limit means no limit; text that is no number is not saved as one', async () => {
    const { page, user } = await backgroundAI();
    const input = page.getByRole('spinbutton', { name: 'Daily limit' }) as HTMLInputElement;
    // A browser reports text that it cannot read, such as "12e", as an empty value.
    const bad = vi.spyOn(input, 'validity', 'get').mockReturnValue({ badInput: true } as ValidityState);
    fireEvent.change(input, { target: { value: '' } });
    expect(off(saveButton())).toBe(true);
    bad.mockRestore();
    await user.type(input, '7');
    await user.clear(input);
    await user.click(saveButton());
    await waitFor(() => expect(within(log(page)).getByText('40 calls today, no limit')).toBeTruthy());
    expect(page.queryByText(/^Paused until/)).toBeNull();
    expect([input.value, input.placeholder]).toEqual(['', 'No limit']);

    await user.type(input, '40');
    await user.click(saveButton());
    await waitFor(() => expect(within(log(page)).getByText('40 of 40 calls today')).toBeTruthy());
    expect(page.getByText(/^Paused until midnight/)).toBeTruthy();
  });

  test('each background model says what uses it and what it gets', async () => {
    const { page, user } = await backgroundAI();
    const utility = within(setting('utility-model-copilot'));
    expect(
      utility.getByText('Writes titles, suggested replies and notes. Also investigates failed GitLab pipelines.'),
    ).toBeTruthy();
    await user.click(utility.getByRole('button', { name: 'More Utility model' }));
    expect(
      utility.getByText(/None makes no such calls: a new thread then keeps its first message as the title\.$/),
    ).toBeTruthy();
    const decision = within(setting('decision-model'));
    expect(
      decision.getByText(
        'Checks titles and finished threads, names what failed in a pipeline and picks project icons.',
      ),
    ).toBeTruthy();
    await user.click(decision.getByRole('button', { name: 'More Decision model' }));
    expect(decision.getByText(/a summary of the thread for a title.*the end of the log of a failed job/)).toBeTruthy();
    expect(page.getByText(/^Paused until midnight.*: 40 of 40 calls are used$/)).toBeTruthy();
  });

  test('the Utility model says why it is another one, and a choice reads the catalog again', async () => {
    const real = api.meta.bind(api);
    const note = 'GPT-6 Luna, the cheapest model, is hidden in Settings, so Background AI uses GPT-5 mini.';
    const meta = vi.spyOn(api, 'meta').mockImplementation(async () => {
      const answer = structuredClone(await real());
      answer.providers.find((p) => p.name === 'copilot')!.utility_note = note;
      return answer;
    });
    const { user } = await backgroundAI();
    const utility = within(setting('utility-model-copilot'));
    expect(utility.getByText(note)).toBeTruthy();
    const save = vi.spyOn(api, 'updateWebSettings');
    for (const [choice, saved] of [
      [/^GPT-5 mini/, 'gpt-5-mini'],
      ['None (no utility AI)', 'none'],
    ] as const) {
      const before = meta.mock.calls.length;
      await pickOption(user, utility.getByRole('combobox'), choice);
      await waitFor(() => expect(save).toHaveBeenLastCalledWith({ title_model: { copilot: saved } }));
      await waitFor(() => expect(meta.mock.calls.length).toBeGreaterThan(before));
    }
    vi.restoreAllMocks();
  });

  test('the Decision model is saved, and Account default takes it back', async () => {
    const { user } = await backgroundAI();
    const picker = within(setting('decision-model')).getByRole('combobox');
    await pickOption(user, picker, 'GitHub Copilot, Large');
    await waitFor(async () => expect((await api.webSettings()).decision_model).toBe('copilot/large'));
    await pickOption(user, picker, /^Account default/);
    await waitFor(async () => expect((await api.webSettings()).decision_model).toBeFalsy());
  });

  test('a purpose paused after unusable answers says so and when it resumes, here and at Conversation', async () => {
    const { page, user } = await backgroundAI();
    const mocked = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await mocked(input, init);
      if (new URL(String(input instanceof Request ? input.url : input), location.href).pathname !== '/api/utility')
        return res;
      const answer = (await res.json()) as UtilityLog;
      return Response.json({
        ...answer,
        today: { ...answer.today, paused: false, paused_purposes: ['suggest-replies'] },
      });
    };
    await openLog(page, user);
    expect(page.getByText(/^Paused until midnight.*: Suggested replies$/)).toBeTruthy();
    const row = await pageRow('Conversation');
    expect(within(row).getByTitle('Suggested replies are paused for today').textContent).toBe('Paused');
    const conversation = await toPage(user, 'Conversation');
    expect(conversation.getByText(/^Suggested replies are paused until midnight/)).toBeTruthy();
  });

  test('the first read of the list does not take back what the page read after it', async () => {
    const rendered = renderApp('');
    await screen.findByRole('navigation', { name: 'Threads' });
    const mocked = window.fetch;
    // The first read, for the words in the list, is old when it comes at last.
    let answer = () => {};
    let asked = 0;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await mocked(input, init);
      if (new URL(String(input instanceof Request ? input.url : input), location.href).pathname !== '/api/utility')
        return res;
      const first = asked++ === 0;
      const page = (await res.json()) as UtilityLog;
      if (first) await new Promise<void>((go) => (answer = go));
      return Response.json({ ...page, today: { ...page.today, paused_purposes: first ? [] : ['suggest-replies'] } });
    };
    await rendered.user.click(screen.getByRole('button', { name: 'Settings' }));
    await toPage(rendered.user, 'Background AI');
    const paused = 'Suggested replies are paused for today';
    const list = await pageList();
    await list.findByTitle(paused);
    await act(async () => {
      answer();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(list.getByTitle(paused)).toBeTruthy();
  });
});
