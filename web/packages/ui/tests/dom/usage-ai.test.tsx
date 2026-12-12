// The header allowance, the footer's AI and local activity, and the Now section that the Usage
// popover opens with. Mock: t8's main agent and t7's compaction call the model, t8's subagent and t22's three audits
// run after its turn, t1 runs a tool locally, and one Background AI call runs.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, type ModelCalls, type Quota, type SessionSummary } from '../../src/api';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { ModelCallsContext } from '../../src/components/ModelPhase';
import { TaskList } from '../../src/components/taskActions';
import { CallsStatus, UsageButton } from '../../src/components/UsageButton';
import { tokenPriceFixture, tokenUsageFixture } from '../../src/mock/token-usage';
import { renderApp, sidebar } from './render';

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
    <AppContext.Provider value={{ usage: { quotas: q, stale: false }, meta: null } as unknown as AppContextValue}>
      <TaskList.Provider value={{ sessions: SESSIONS, projects: [], openTask }}>
        <ModelCallsContext.Provider value={c}>
          <UsageButton variant={variant} />
          <CallsStatus rail={variant === 'rail'} />
        </ModelCallsContext.Provider>
      </TaskList.Provider>
    </AppContext.Provider>
  );
  const view = render(tree(calls, quotas));
  const button = () => screen.getByRole('button', { name: 'Usage', exact: true });
  const activity = () => screen.getByRole('group', { name: 'AI and local activity' });
  const said = () => document.getElementById(button().getAttribute('aria-describedby')!)!.textContent;
  return {
    view,
    button,
    said,
    activity,
    openTask,
    rerender: (c: ModelCalls | null, q: Quota[] = quotas) => view.rerender(tree(c, q)),
  };
}

describe('Usage and the AI and local status indicators', () => {
  test('the idle indicators remain visible and expose their status separately from the allowance', () => {
    const { button, said, activity } = setup();
    expect(button().textContent).toBe('96%');
    expect(button().hasAttribute('data-model-calls')).toBe(false);
    expect(said()).toMatch(/^AI credits: 96% left\./);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(activity().getAttribute('data-model-calls')).toBe('0');
    expect(activity().querySelectorAll('svg')).toHaveLength(2);
    expect(activity().textContent).toBe('');
    expect(document.getElementById(activity().getAttribute('aria-describedby')!)!.textContent).toBe(
      'No model calls now. No local tools running',
    );
    expect(document.querySelector('[data-spinner]')).toBeNull();
  });

  test('the model and local counts have their own badges and neither opens Usage', async () => {
    const { button, activity } = setup({ calls: BUSY });
    expect(activity().getAttribute('data-model-calls')).toBe('3');
    expect(Array.from(activity().children, (icon) => icon.textContent)).toEqual(['3', '1']);
    const user = userEvent.setup();
    for (const icon of Array.from(activity().children)) await user.click(icon);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('dialog', { name: 'Usage' })).toBeNull();
    expect(document.getElementById(activity().getAttribute('aria-describedby')!)!.textContent).toMatch(
      /Model working now\. 2 Threads · 1 subagent · Background AI idle\. Local: 1 Thread running a tool$/,
    );
  });

  test('spent, unlimited and unknown allowances have distinct descriptions', () => {
    const { button, rerender, said } = setup();
    rerender(IDLE, [{ ...QUOTA, used: 7000, remaining_percent: 0 }]);
    expect(button().textContent).toBe('0%');
    expect(said()).toContain('Allowance exhausted');
    rerender(IDLE, [{ ...QUOTA, unlimited: true, remaining_percent: 100 }]);
    expect(button().textContent).toBe('∞');
    expect(said()).toMatch(/unlimited/i);
    rerender(IDLE, []);
    expect(button().textContent).toBe('');
    expect(said()).toBe('Account usage unavailable');
  });

  test('an unknown activity count stays distinct from idle', () => {
    const { button, activity, said } = setup({ calls: null });
    expect(button().textContent).toBe('96%');
    expect(activity().hasAttribute('data-model-calls')).toBe(false);
    expect(activity().querySelectorAll('svg')).toHaveLength(2);
    expect(document.getElementById(activity().getAttribute('aria-describedby')!)!.textContent).toBe(
      'Activity unavailable',
    );
    expect(said()).not.toMatch(/model/i);
  });

  test('on the rail, activity updates leave the allowance unchanged', () => {
    const { button, activity, rerender } = setup({ variant: 'rail' });
    expect(button().textContent).toBe('96%');
    expect(activity().textContent).toBe('');
    rerender(BUSY);
    expect(button().textContent).toBe('96%');
    expect(Array.from(activity().children, (icon) => icon.textContent)).toEqual(['3', '1']);
  });

  test('Now names the Threads at work in the list’s order, each opening its Thread', async () => {
    const user = userEvent.setup();
    const { button, openTask } = setup({ calls: { ...BUSY, background: 2 } });
    await user.click(button());
    const now = within(await screen.findByRole('region', { name: 'Now' }));
    expect(now.getByText('Model working now')).toBeTruthy();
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
    expect(now.getByText('1 Thread · Background AI idle')).toBeTruthy();
    expect(now.getByText('Local: 1 Thread running a tool')).toBeTruthy();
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

  test('keeps Usage in the header and activity in the footer and rail, and opens a thread from Now', async () => {
    const { user } = renderApp();
    const nav = await sidebar();
    const foot = within(screen.getByRole('navigation', { name: 'Threads' }).querySelector('footer')!);
    const button = nav.getByRole('button', { name: 'Usage', exact: true });
    expect(button.closest('header')).toBeTruthy();
    const calls = foot.getByRole('group', { name: 'AI and local activity' });
    expect(foot.queryByRole('button', { name: /^AI/ })).toBeNull();
    await waitFor(() => expect(button.textContent).toBe('96%'));
    await waitFor(() => expect(Array.from(calls.children, (icon) => icon.textContent)).toEqual(['7', '1']));
    expect(document.getElementById(calls.getAttribute('aria-describedby')!)!.textContent).toMatch(
      /Model working now\. 2 Threads · 4 subagents · Background AI: 1 call\. Local: 1 Thread running a tool$/,
    );
    await user.click(button);
    const now = within(await screen.findByRole('region', { name: 'Now' }));
    expect(now.getByRole('button', { name: /^Audit every package for dead exports/ }).textContent).toMatch(
      /Subagents$/,
    );
    await user.click(now.getByRole('button', { name: /^Fix re-attach redraw regression/ }));
    await waitFor(() => expect(location.hash).toBe('#task=t1'));
    await user.click(nav.getByRole('button', { name: /^Hide sidebar/ }));
    const rail = within(screen.getByRole('navigation', { name: 'Sidebar' }));
    expect(rail.getAllByRole('button', { name: 'Usage' })).toHaveLength(1);
    expect(rail.getByRole('group', { name: 'AI and local activity' })).toBeTruthy();
    expect(rail.queryByRole('button', { name: /^AI/ })).toBeNull();
  });
});
