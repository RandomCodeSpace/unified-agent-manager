import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type ModelUsage } from '../../src/api';
import * as data from '../../src/mock/data';
import { renderApp, sidebar, taskRow } from './render';

// The mock's Threads with models_used (src/mock/data.ts):
// t1 Claude 12.4 and OpenAI 2.1; t2 Claude, OpenAI and Gemini 0.9; t3 Claude only;
// t8 OpenAI, Claude, Gemini 1.8 and DeepSeek 0.4; t15 Claude and ollama/local-coder (no brand, 12 requests).
const row = (id: string) => taskRow(id)!;
/** The end of the second line: how many logos, then "+N" for the others, and the name that tells all of them. */
const models = (id: string) => {
  const end = row(id).querySelector<HTMLElement>('.nd-items-last');
  return {
    logos: end?.querySelectorAll('svg:not(.nd-segment-meter)').length ?? 0,
    more: end?.textContent?.match(/\+\d+$/)?.[0],
    names: end?.getAttribute('aria-label'),
  };
};

/** The app, with one thread pinned. */
async function withIcons(pinned?: string) {
  const state = data.seed();
  for (const task of state.tasks) if (task.id === pinned) task.pinned = true;
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  const view = renderApp();
  await sidebar();
  return view;
}

/** Sends t1 again with `models` as its use. */
async function sendT1(mock: ReturnType<typeof renderApp>['mock'], models_used?: ModelUsage[]) {
  const summary = (await api.sessions()).find((s) => s.id === 't1')!;
  act(() => mock.broadcast('session', { session: { ...summary, models_used } }));
}

describe('the logos of the models on each thread', () => {
  test('0 to 4 brands: the chosen model, one, two logos, then +N; every Claude model is one Claude logo', async () => {
    const { mock } = await withIcons();
    // Nothing used yet: the brand of the model that the Thread is set to.
    expect(models('t5')).toEqual({ logos: 1, more: undefined, names: 'GitHub Copilot' });
    // The short row of a group has none: its tip has the models.
    expect(models('t3')).toEqual({ logos: 0, more: undefined, names: undefined });
    // Two brands, most AI units first.
    expect(models('t1')).toEqual({ logos: 2, more: undefined, names: 'Claude, OpenAI' });
    // Three and four brands: +1 and +2, and the name tells all of them, after the todos of a thread at work.
    expect(models('t2')).toEqual({ logos: 2, more: '+1', names: 'Claude, OpenAI, Gemini' });
    expect(models('t8')).toEqual({ logos: 2, more: '+2', names: '3 of 8, OpenAI, Claude, Gemini, DeepSeek' });
    // A model no brand matches has no logo: it counts in +N under its ID.
    expect(models('t15')).toEqual({ logos: 1, more: '+1', names: 'Claude, ollama/local-coder' });
    // Three Claude models: one logo, their AI units together ahead of OpenAI's.
    await sendT1(mock, [
      { model: 'gpt-5.5', ai_units: 3 },
      { model: 'claude-opus-5.5', ai_units: 2 },
      { model: 'claude-sonnet-4.6', ai_units: 1 },
      { model: 'claude-haiku-4.5', ai_units: 0.5 },
    ]);
    await waitFor(() => expect(models('t1')).toEqual({ logos: 2, more: undefined, names: 'Claude, OpenAI' }));
  });

  test('the tip of a thread lists every model with its AI units, by the pointer and by the keyboard', async () => {
    const { user } = await withIcons();
    const tip = async () => (await screen.findByRole('tooltip')).textContent;
    await user.hover(within(row('t8')).getByText('Accessibility pass on the post template'));
    await waitFor(async () =>
      expect(await tip()).toMatch(/OpenAI.+AI creditsClaude.+AI creditsGemini1\.8 AI creditsDeepSeek0\.40 AI credits$/),
    );
    await user.unhover(row('t8'));
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    // A model that reports no AI units has its requests.
    act(() => row('t14').focus());
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(row('t15'));
    expect(await tip()).toMatch(/ollama\/local-coder12 requests$/);
    // To look opens nothing.
    expect(location.hash).toBe('');
  });

  test('a pinned thread has the same logos', async () => {
    await withIcons('t2');
    expect(row('t2').closest('ul')?.getAttribute('aria-label')).toBe('Pinned');
    expect(models('t2')).toEqual({ logos: 2, more: '+1', names: 'Claude, OpenAI, Gemini' });
  });

  test('requests order brands whose AI units tie or are missing', async () => {
    const { mock } = await withIcons();
    await sendT1(mock, [
      { model: 'gemini-3-pro', requests: 2 },
      { model: 'gpt-5.5', requests: 5 },
      { model: 'claude-opus-5.5', requests: 3 },
    ]);
    await waitFor(() => expect(models('t1').names).toBe('OpenAI, Claude, Gemini'));
    await sendT1(mock, [
      { model: 'gemini-3-pro', ai_units: 2, requests: 9 },
      { model: 'claude-opus-5.5', ai_units: 2, requests: 1 },
      { model: 'gpt-5.5', ai_units: 1.5, requests: 20 },
    ]);
    await waitFor(() => expect(models('t1').names).toBe('Gemini, Claude, OpenAI'));
    await sendT1(mock, [{ model: 'ollama/local-coder', requests: 4 }]);
    await waitFor(() => expect(models('t1')).toEqual({ logos: 0, more: '+1', names: 'ollama/local-coder' }));
    // The focus stays on the row when its models change.
    act(() => row('t1').focus());
    await sendT1(mock, undefined);
    await waitFor(() => expect(models('t1').more).toBeUndefined());
    expect(document.activeElement).toBe(row('t1'));
  });
});
