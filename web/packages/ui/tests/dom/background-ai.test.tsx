import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import type { UtilityLog } from '../../src/api';
import { isShown } from './look';
import { renderApp } from './render';

async function backgroundAI() {
  const rendered = renderApp('#settings');
  // The page sizes asked of GET /api/utility, in order.
  const reads: string[] = [];
  const mocked = window.fetch;
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), location.href);
    if (url.pathname === '/api/utility') reads.push(url.searchParams.get('limit') ?? '');
    return mocked(input, init);
  };
  await rendered.user.click(await screen.findByRole('button', { name: 'Background AI', exact: true }));
  const card = await waitFor(() => {
    const found = screen.getByRole('region', { name: 'Background AI' });
    within(found).getByRole('meter', { name: 'Background AI calls today' });
    return found;
  });
  return { ...rendered, reads, card: within(card) };
}

/** Opens the log and waits for its first page. */
async function openLog(
  card: Awaited<ReturnType<typeof backgroundAI>>['card'],
  user: Awaited<ReturnType<typeof backgroundAI>>['user'],
) {
  await user.click(card.getByRole('button', { name: 'Show log' }));
  await waitFor(() => expect(card.getAllByRole('listitem')).toHaveLength(25));
}

describe('Background AI', () => {
  test('the log starts collapsed and is read only once opened', async () => {
    const { card, user, reads } = await backgroundAI();
    expect(card.getByText('40 of 40')).toBeTruthy();
    expect(card.getByRole('status').textContent).toMatch(/^Background AI is paused until tomorrow/);
    expect(card.getByRole('spinbutton', { name: 'Daily limit (calls)' })).toBeTruthy();
    const toggle = card.getByRole('button', { name: 'Show log' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(card.queryByRole('region', { name: 'Today' })).toBeNull();
    expect(card.queryAllByRole('listitem')).toHaveLength(0);
    expect(card.queryByRole('button', { name: 'Show older calls' })).toBeNull();
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((limit) => limit === '1')).toBe(true);

    await openLog(card, user);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toBe('Hide log');
    expect(reads.at(-1)).toBe('25');

    await user.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(card.queryAllByRole('listitem')).toHaveLength(0);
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
    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    timers.mockClear();
    await user.click(rail.getByRole('button', { name: /^Conversation/ }));
    expect(cleared).toHaveBeenCalledWith(timer);
    expect(timers.mock.calls.filter(([, ms]) => ms === 15_000)).toHaveLength(0);
    vi.restoreAllMocks();
  });

  test('today against the limit and the log by day with totals', async () => {
    const { card, user } = await backgroundAI();
    await openLog(card, user);
    const today = within(card.getByRole('region', { name: 'Today' }));
    expect(today.getByText('40 calls · 2 skipped · 21.9K in, 926 out tokens · 0.07 credits')).toBeTruthy();
    expect(today.getAllByText('Skipped: daily limit')).toHaveLength(2);
    expect(today.getAllByRole('listitem')).toHaveLength(25);
    // A title made with the Task's own model says so; other calls name the Utility model alone.
    expect(today.getAllByText(/^gpt-6-luna \(the thread's model\) · /)).toHaveLength(1);
    expect(today.getAllByText(/^gpt-6-luna · /).length).toBeGreaterThan(0);
  });

  test('a press on a call opens its thread', async () => {
    const { card, user } = await backgroundAI();
    await openLog(card, user);
    const [call] = card.getAllByRole('button', { name: /Doctor: add terminal line/ });
    await user.click(call);
    await waitFor(() => expect(location.hash).toMatch(/^#task=/));
    expect(await screen.findByRole('heading', { level: 1, name: 'Doctor: add terminal line' })).toBeTruthy();
  });

  test('older calls load page by page until every call is shown', async () => {
    const { card, user } = await backgroundAI();
    await openLog(card, user);
    for (const shown of [50, 75, 85]) {
      await user.click(card.getByRole('button', { name: 'Show older calls' }));
      await waitFor(() => expect(card.getAllByRole('listitem')).toHaveLength(shown));
    }
    expect(card.queryByRole('button', { name: 'Show older calls' })).toBeNull();
    expect(card.getAllByRole('listitem')).toHaveLength(85);
    const yesterday = within(card.getByRole('region', { name: 'Yesterday' }));
    expect(yesterday.getByText('Failed')).toBeTruthy();
    expect(yesterday.getByText('copilot title: model request timed out')).toBeTruthy();
    expect(yesterday.getAllByText(/^gpt-6-luna · .*≈/).length).toBeGreaterThan(0);
  });

  test('a limit of 0 leaves nothing: the bar is full', async () => {
    const { card, user } = await backgroundAI();
    const input = card.getByRole('spinbutton', { name: 'Daily limit (calls)' });
    await user.clear(input);
    await user.type(input, '0');
    await user.click(card.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(card.getByText(/^Background AI is off/)).toBeTruthy());
    const bar = card.getByRole('meter', { name: 'Background AI calls today' });
    expect(bar.getAttribute('aria-valuenow')).toBe(bar.getAttribute('aria-valuemax'));
  });

  test('raising the limit lifts the pause', async () => {
    const { card, user } = await backgroundAI();
    const input = card.getByRole('spinbutton', { name: 'Daily limit (calls)' });
    await user.clear(input);
    await user.type(input, '-1');
    expect((card.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    // No ceiling: a limit past the old 1,000 saves.
    await user.clear(input);
    await user.type(input, '5000');
    await user.click(card.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(card.getByText('40 of 5,000')).toBeTruthy());
    expect(card.queryByRole('status')).toBeNull();
  });

  test('an empty limit means no limit: it lifts the pause; text that is no number is not saved as one', async () => {
    const { card, user } = await backgroundAI();
    const input = card.getByRole('spinbutton', { name: 'Daily limit (calls)' }) as HTMLInputElement;
    const save = card.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    // A browser reports unreadable text, such as "12e", as an empty value.
    const bad = vi.spyOn(input, 'validity', 'get').mockReturnValue({ badInput: true } as ValidityState);
    fireEvent.change(input, { target: { value: '' } });
    expect(save.disabled).toBe(true);
    bad.mockRestore();
    await user.type(input, '7');
    await user.clear(input);
    await user.click(save);
    await waitFor(() => expect(card.getByText('calls today · no daily limit')).toBeTruthy());
    expect(card.getByText('40')).toBeTruthy();
    expect(card.queryByRole('meter')).toBeNull();
    expect(card.queryByRole('status')).toBeNull();
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('No limit');

    await user.type(input, '40');
    await user.click(save);
    await waitFor(() => expect(card.getByText('40 of 40')).toBeTruthy());
    expect(card.getByRole('status').textContent).toMatch(/^Background AI is paused until tomorrow/);
  });

  test('each background model says what uses it; the pause notices name only the jobs UAM still runs', async () => {
    const { card, user } = await backgroundAI();
    const described = (name: string) =>
      card
        .getByRole('combobox', { name })
        .getAttribute('aria-describedby')!
        .split(' ')
        .map((id) => document.getElementById(id)!);
    const [uses, help] = described('GitHub Copilot utility model');
    expect(uses.textContent).toBe(
      'Writes titles, suggested replies, notes and, for messages in another alphabet, branch names. Also investigates failed GitLab pipelines.',
    );
    expect(isShown(uses)).toBe(true);
    expect(help.textContent).toBe(
      "Calls use the lowest supported reasoning effort. Left as Cheapest, or when the chosen model can no longer be used, the cheapest model is asked; a thread's own model is asked only when no model is priced. None makes no such calls: a new thread then keeps its first message as the title.",
    );
    const [decides, sends] = described('Decision model');
    expect(decides.textContent).toBe(
      'Checks titles and finished threads, names what failed in a GitLab pipeline and picks Project icons.',
    );
    expect(sends.textContent).toMatch(/a summary of the thread for a title.*the end of the log of a failed job/);
    expect(card.getByRole('status').textContent).toMatch(
      /^Background AI is paused until tomorrow \(midnight on the server, .+ here\)\. Until then new threads keep their first message as the title, and other background AI calls are skipped\. Raise the limit to resume now\.$/,
    );
    const input = card.getByRole('spinbutton', { name: 'Daily limit (calls)' });
    await user.clear(input);
    await user.type(input, '0');
    await user.click(card.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(card.getByRole('status').textContent).toBe(
        'Background AI is off. New threads keep their first message as the title, and other background AI calls are skipped. Set a daily limit above 0 to turn it on.',
      ),
    );
  });

  test('a purpose paused after unusable answers says so and when it resumes, here and on Composer', async () => {
    const { card, user } = await backgroundAI();
    const mocked = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await mocked(input, init);
      if (new URL(String(input instanceof Request ? input.url : input), location.href).pathname !== '/api/utility')
        return res;
      const page = (await res.json()) as UtilityLog;
      return new Response(JSON.stringify({ ...page, today: { ...page.today, paused_purposes: ['suggest-replies'] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    await openLog(card, user);
    expect(
      card.getByText(
        /^Paused until tomorrow \(midnight on the server, .+ here\) after repeated unusable answers: Suggested replies\./,
      ),
    ).toBeTruthy();
    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    await user.click(
      await rail.findByRole('button', { name: 'Conversation', description: 'Suggested replies are paused for today' }),
    );
    const composer = within(await screen.findByRole('region', { name: 'Conversation' }));
    expect(
      composer.getByText(
        /^Paused until tomorrow \(midnight on the server, .+ here\) after repeated unusable answers from the Utility model\./,
      ),
    ).toBeTruthy();
  });

  test('the first read of the rail does not take back what the page read after it', async () => {
    const rendered = renderApp('');
    await screen.findByRole('navigation', { name: 'Threads' });
    const mocked = window.fetch;
    // The first read, for the marks in the rail, is old when it comes at last.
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
    await rendered.user.click(await screen.findByRole('button', { name: 'Background AI', exact: true }));
    const mark = { name: 'Conversation', description: 'Suggested replies are paused for today' };
    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    await rail.findByRole('button', mark);
    await act(async () => {
      answer();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(rail.getByRole('button', mark)).toBeTruthy();
  });
});
