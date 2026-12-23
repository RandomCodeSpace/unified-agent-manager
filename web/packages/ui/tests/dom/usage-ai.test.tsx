// The Usage gauge and the reader's Now section. Mock: t8's main agent and t7's compaction call the model, t8's subagent and t22's three audits
// run after its turn, t1 runs a tool locally, and one Background AI call runs.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, type ModelCalls, type Quota, type SessionSummary } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { ModelCallsContext } from '../../src/components/ModelPhase';
import { TaskList } from '../../src/components/taskActions';
import { UsageButton } from '../../src/components/UsageButton';
import { tokenPriceFixture, tokenUsageFixture } from '../../src/mock/token-usage';
import { renderApp, sidebar } from './render';
import type { AccountUsage } from '../../src/api';

beforeEach(() => {
  // The usage pace depends on the day of the month: mid-month, 4% used is under pace and shows no pace chip.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-15T12:00:00Z'));
  vi.spyOn(api, 'tokenPrices').mockResolvedValue(tokenPriceFixture());
  vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const QUOTA: Quota = {
  provider: 'copilot',
  type: 'ai_credits',
  used: 280,
  entitlement: 7000,
  remaining_percent: 96,
  unlimited: false,
  overage: 0,
};
const IDLE: ModelCalls = {
  threads: 0,
  subagents: 0,
  background: 0,
  local: 0,
  busy: 0,
  model_threads: [],
  subagent_threads: [],
  local_threads: [],
};
const BUSY: ModelCalls = {
  threads: 2,
  subagents: 1,
  background: 0,
  local: 1,
  busy: 3,
  model_threads: ['b', 'a'],
  subagent_threads: ['a'],
  local_threads: ['c'],
};
const SESSIONS = [
  { id: 'a', name: 'Fix the login page', title: '' },
  { id: 'b', name: '', title: 'Survey the docs' },
  { id: 'c', name: 'Run the suite', title: '' },
  { id: 'd', name: 'Quiet thread', title: '' },
] as unknown as SessionSummary[];

function setup({
  calls = IDLE as ModelCalls | null,
  quotas = [QUOTA],
  variant = 'chip' as 'chip' | 'rail',
  openTask = vi.fn(),
} = {}) {
  const tree = (c: ModelCalls | null, q: Quota[]) => (
    <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas: q, stale: false } as AccountUsage}>
      <TaskList.Provider value={{ sessions: SESSIONS, projects: [], openTask }}>
        <ModelCallsContext.Provider value={c}>
          <UsageButton variant={variant} />
        </ModelCallsContext.Provider>
      </TaskList.Provider>
    </AppProvider>
  );
  const view = render(tree(calls, quotas));
  const button = () => screen.getByRole('button', { name: /^Usage/ });
  const said = () => document.getElementById(button().getAttribute('aria-describedby')!)!.textContent;
  return {
    view,
    button,
    said,
    openTask,
    rerender: (c: ModelCalls | null, q: Quota[] = quotas) => view.rerender(tree(c, q)),
  };
}

describe('Usage and live activity', () => {
  test('one Usage button shows the allowance and both idle counts', () => {
    const { button, said } = setup();
    expect(screen.getAllByRole('button')).toEqual([button()]);
    expect(button().hasAttribute('data-account-usage')).toBe(true);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(within(button()).getByText('96% left')).toBeTruthy();
    expect(within(button()).getByText('AI 0')).toBeTruthy();
    expect(within(button()).getByText('Local 0')).toBeTruthy();
    expect(said()).toMatch(/^AI credits: 96% left\..*Active AI calls · 0\. Local tools · 0 threads$/);
  });

  test('hover and keyboard focus show the breakdown, and Enter opens Usage', async () => {
    const user = userEvent.setup();
    const { button, said } = setup({ calls: { ...BUSY, background: 2 } });
    await user.hover(button());
    const tip = within(await screen.findByRole('tooltip'));
    expect(tip.getByText('AI credits: 96% left')).toBeTruthy();
    expect(tip.getByText(/Resets in/)).toBeTruthy();
    expect(tip.getByText('Active AI calls · 5')).toBeTruthy();
    expect(tip.getByText('2 threads · 1 subagent · 2 background')).toBeTruthy();
    expect(tip.getByText('Local tools · 1 thread')).toBeTruthy();
    expect(said()).toContain('2 threads · 1 subagent · 2 background');
    await user.unhover(button());
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    await user.tab();
    expect(document.activeElement).toBe(button());
    expect((await screen.findByRole('tooltip')).textContent).toContain('Active AI calls · 5');
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Usage' });
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  });

  test('unknown activity differs from idle and does not hide the allowance', () => {
    const { button, said } = setup({ calls: null });
    expect(within(button()).getByText('96% left')).toBeTruthy();
    expect(within(button()).getByText('AI ?')).toBeTruthy();
    expect(within(button()).getByText('Local ?')).toBeTruthy();
    expect(said()).toContain('Activity unavailable');
  });

  test('rail counts update independently of the allowance and open Usage', async () => {
    const { button, rerender, said } = setup({ variant: 'rail' });
    expect(within(button()).getByText('96%')).toBeTruthy();
    rerender(BUSY);
    expect(within(button()).getByText('96%')).toBeTruthy();
    expect(within(button()).getByText('AI 3')).toBeTruthy();
    expect(within(button()).getByText('Local 1')).toBeTruthy();
    rerender({ ...IDLE, local: 2 }, []);
    expect(within(button()).getByText('N/A')).toBeTruthy();
    expect(said()).toMatch(/^Account usage unavailable\. Active AI calls · 0\. Local tools · 2 threads$/);
    await userEvent.setup().click(within(button()).getByText('Local 2'));
    const now = within(await screen.findByRole('region', { name: 'Now' }));
    expect(now.getByText('0 AI calls · 2 local threads')).toBeTruthy();
  });

  test('Now names the Threads at work in the list’s order, each opening its Thread', async () => {
    const user = userEvent.setup();
    const { button, openTask } = setup({ calls: { ...BUSY, background: 2 } });
    await user.click(button());
    const now = within(await screen.findByRole('region', { name: 'Now' }));
    expect(now.getByText('5 AI calls · 1 local thread')).toBeTruthy();
    const rows = now.getAllByRole('button');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Fix the login pageModel · subagents',
      'Survey the docsModel',
      'Run the suiteLocal tool',
    ]);
    expect(now.getByText('Background AI').parentElement!.textContent).toBe('Background AI2 calls');
    await user.click(rows[2]);
    expect(openTask).toHaveBeenCalledWith('c');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull());
  });

  test('Now says "Nothing running" while idle; an older service’s counts in words, with no Threads named', async () => {
    const user = userEvent.setup();
    const { button, rerender } = setup();
    await user.click(button());
    const region = await screen.findByRole('region', { name: 'Now' });
    const now = within(region);
    // Beside the label, so idle Now is one row and the popover keeps the top five models without scrolling.
    expect(region.children).toHaveLength(1);
    expect(region.firstElementChild!.textContent).toBe('NowNothing running');
    rerender({ threads: 1, subagents: 0, background: 0, local: 1 });
    expect(now.queryByRole('button')).toBeNull();
    expect(now.getByText('1 AI call · 1 local thread')).toBeTruthy();
    expect(now.getByText('1 thread · Background AI idle')).toBeTruthy();
    expect(now.getByText('Local: 1 thread running a tool')).toBeTruthy();
  });

  test('Threads past the service’s list are counted, not dropped', async () => {
    const user = userEvent.setup();
    const { button } = setup({ calls: { ...IDLE, threads: 2, subagents: 1, busy: 3, model_threads: ['a'] } });
    await user.click(button());
    const now = within(await screen.findByRole('region', { name: 'Now' }));
    expect(now.getAllByRole('button')).toHaveLength(1);
    expect(now.getByText('2 more threads')).toBeTruthy();
  });

  test('a service with no model_calls opens Usage with no Now section', async () => {
    const user = userEvent.setup();
    const { button } = setup({ calls: null });
    await user.click(button());
    await screen.findByRole('region', { name: 'Allowance' });
    expect(screen.queryByRole('region', { name: 'Now' })).toBeNull();
  });

  test('the footer and rail each have one Usage button and Now opens a thread', async () => {
    const { user } = renderApp();
    const nav = await sidebar();
    const button = nav.getByRole('button', { name: /^Usage/ });
    expect(button.closest('footer')).toBeTruthy();
    await within(button).findByText('96% left');
    await within(button).findByText('AI 7');
    expect(within(button).getByText('Local 1')).toBeTruthy();
    await user.click(within(button).getByText('AI 7'));
    const now = within(await screen.findByRole('region', { name: 'Now' }));
    expect(now.getByRole('button', { name: /^Audit every package for dead exports/ }).textContent).toMatch(
      /Subagents$/,
    );
    await user.click(now.getByRole('button', { name: /^Fix re-attach redraw regression/ }));
    await waitFor(() => expect(location.hash).toBe('#task=t1'));
    await user.click(nav.getByRole('button', { name: /^Hide sidebar/ }));
    const rail = within(screen.getByRole('navigation', { name: 'Sidebar' }));
    const gauge = rail.getByRole('button', { name: /^Usage/ });
    expect(within(gauge).getByText('96%')).toBeTruthy();
    expect(within(gauge).getByText('AI 7')).toBeTruthy();
    expect(within(gauge).getByText('Local 1')).toBeTruthy();
  });
});
