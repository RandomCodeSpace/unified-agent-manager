import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type ModelUsage } from '../../src/api';
import * as data from '../../src/mock/data';
import { renderApp, sidebar, checked, rowAction, threadRow } from './render';

// The mock's Threads with models_used (src/mock/data.ts):
// t1 Claude 12.4 and OpenAI 2.1; t2 Claude, OpenAI and Gemini 0.9; t3 Claude only;
// t8 OpenAI, Claude, Gemini 1.8 and DeepSeek 0.4; t15 Claude and ollama/local-coder (no brand, 12 requests).
const row = (id: string) => document.querySelector<HTMLElement>(`nav [data-task-row="${id}"]`)!;
const marks = (id: string) => [...row(id).querySelectorAll<HTMLElement>('[data-brand]')].map((m) => m.dataset.brand);
const pill = (id: string) =>
  within(threadRow(id, document.querySelector('nav')!)).queryByRole('button', { name: /^\+\d/ });
/** The pills of every row. */
const pills = () => within(document.querySelector('nav')!).queryAllByRole('button', { name: /^\+\d/ });

/** The app with Show provider icons on threads stored on. */
async function withIcons(pinned?: string) {
  const state = data.seed();
  for (const task of state.tasks) if (task.id === pinned) task.pinned = true;
  state.settings.provider_icons = true;
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  const view = renderApp();
  await sidebar();
  await waitFor(() => expect(row('t1').querySelector('[data-providers]')).not.toBeNull());
  return view;
}

/** Sends t1 again with `models` as its use. */
async function sendT1(mock: ReturnType<typeof renderApp>['mock'], models?: ModelUsage[]) {
  const summary = (await api.sessions()).find((s) => s.id === 't1')!;
  act(() => mock.broadcast('session', { session: { ...summary, models_used: models } }));
}

describe('Show provider icons on threads', () => {
  test('off by default: no row shows marks', async () => {
    renderApp();
    await sidebar();
    expect(row('t1')).not.toBeNull();
    expect(document.querySelector('nav [data-providers]')).toBeNull();
    expect(pills()).toEqual([]);
  });

  test('the switch in Conversation is off by default, saves on, and the rows show their marks at once', async () => {
    const { user } = renderApp('#settings');
    await user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }, { timeout: 5000 }));
    const section = within(await screen.findByRole('region', { name: 'Conversation' }));
    const toggle = section.getByRole('switch', { name: 'Show provider icons on threads' });
    expect(checked(toggle)).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /2 providers whose models used the most AI credits/,
    );
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"provider_icons":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(checked(toggle)).toBe('true'));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await sidebar();
    await waitFor(() => expect(marks('t1')).toEqual(['claude', 'openai']));
  });

  test('0 to 4 brands: none, one, two marks, then +N; every Claude model is one Claude mark', async () => {
    const { mock } = await withIcons();
    // No usage yet: nothing.
    expect(row('t5').querySelector('[data-providers]')).toBeNull();
    // One brand.
    expect(marks('t3')).toEqual(['claude']);
    expect(pill('t3')).toBeNull();
    // Two brands, most AI units first.
    expect(marks('t1')).toEqual(['claude', 'openai']);
    expect(pill('t1')).toBeNull();
    expect(row('t1').querySelector('[data-providers]')?.textContent).toBe(', used Claude, OpenAI');
    // Three brands: +1.
    expect(marks('t2')).toEqual(['claude', 'openai']);
    expect(pill('t2')?.textContent).toBe('+1');
    expect(pill('t2')?.getAttribute('aria-label')).toBe('+1, also used: Gemini');
    // Four brands: +2.
    expect(marks('t8')).toEqual(['openai', 'claude']);
    expect(pill('t8')?.textContent).toBe('+2');
    // The row's own words name all four.
    expect(row('t8').querySelector('[data-providers]')?.textContent).toMatch(/^, used OpenAI, Claude, [^,]+, [^,]+$/);
    // Three Claude models: one mark, their AI units together ahead of OpenAI's.
    await sendT1(mock, [
      { model: 'gpt-5.5', ai_units: 3 },
      { model: 'claude-opus-5.5', ai_units: 2 },
      { model: 'claude-sonnet-4.6', ai_units: 1 },
      { model: 'claude-haiku-4.5', ai_units: 0.5 },
    ]);
    await waitFor(() => expect(marks('t1')).toEqual(['claude', 'openai']));
    expect(pill('t1')).toBeNull();
  });

  test('the +N tip lists the hidden brands with their AI units, by hover, by a click and by Right', async () => {
    const { user } = await withIcons();
    // A click opens it without opening the Thread.
    await user.click(pill('t2')!);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Also usedGemini0.90 AI credits');
    expect(location.hash).not.toContain('t2');
    await user.click(pill('t2')!);
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    await user.unhover(pill('t2')!);

    await user.hover(pill('t8')!);
    expect((await screen.findByRole('tooltip')).textContent).toBe(
      'Also usedGemini1.8 AI creditsDeepSeek0.40 AI credits',
    );
    await user.unhover(pill('t8')!);
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());

    // A row without Settle: Right reaches +N at once.
    const t8 = row('t8');
    expect(rowAction('t8', /^Settle /)).toBeNull();
    act(() => t8.focus());
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(pill('t8'));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(t8);

    // A model no brand matches has no mark: it counts in +N under its ID, with its requests.
    // Right steps from the row to its Settle, then to +N; Left steps back.
    expect(marks('t15')).toEqual(['claude']);
    expect(pill('t15')?.textContent).toBe('+1');
    const nav = row('t15');
    const settle = rowAction('t15', /^Settle /)!;
    act(() => nav.focus());
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(settle);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(pill('t15'));
    expect((await screen.findByRole('tooltip')).textContent).toBe('Also usedollama/local-coder12 requests');
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(pill('t15'));
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(settle);
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(nav);
  });

  test('a pinned thread, on one line, tells the hidden brands too, and does not open for it', async () => {
    const { user } = await withIcons('t2');
    expect(row('t2').closest('ul')?.getAttribute('aria-label')).toMatch(/pinned/i);
    expect(pill('t2')?.textContent).toBe('+1');
    await user.click(pill('t2')!);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Also usedGemini0.90 AI credits');
    expect(location.hash).not.toContain('t2');
  });

  test('requests order brands whose AI units tie or are missing; only unknown models read "Models used"', async () => {
    const { mock, user } = await withIcons();
    await sendT1(mock, [
      { model: 'gemini-3-pro', requests: 2 },
      { model: 'gpt-5.5', requests: 5 },
      { model: 'claude-opus-5.5', requests: 3 },
    ]);
    await waitFor(() => expect(marks('t1')).toEqual(['openai', 'claude']));
    await sendT1(mock, [
      { model: 'gemini-3-pro', ai_units: 2, requests: 9 },
      { model: 'claude-opus-5.5', ai_units: 2, requests: 1 },
      { model: 'gpt-5.5', ai_units: 1.5, requests: 20 },
    ]);
    await waitFor(() => expect(marks('t1')).toEqual(['gemini', 'claude']));

    await sendT1(mock, [{ model: 'ollama/local-coder', requests: 4 }]);
    await waitFor(() => expect(pill('t1')?.getAttribute('aria-label')).toBe('+1, models used: ollama/local-coder'));
    expect(marks('t1')).toEqual([]);
    await user.hover(pill('t1')!);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Models usedollama/local-coder4 requests');
    await user.unhover(pill('t1')!);

    // +N leaving under focus hands focus to its row.
    const nav = row('t1');
    act(() => nav.focus());
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(pill('t1'));
    await sendT1(mock, undefined);
    await waitFor(() => expect(row('t1').querySelector('[data-providers]')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(nav));
  });
});
