// The sidebar's foot and the collapsed rail: the Usage gauge, the Threads at work and the version. Mock: t8's main agent
// and t7's compaction call the model, t8's subagent and t22's three audits run after its turn, t1 runs a tool, and one
// Background AI call runs.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, type AccountUsage, type ModelCalls, type Project, type Quota, type SessionSummary } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { ModelCallsContext } from '../../src/components/ModelPhase';
import { WorkingButton } from '../../src/components/sidebar/working';
import { TaskList } from '../../src/components/taskActions';
import { UsageButton } from '../../src/components/UsageButton';
import { threadActivity } from '../../src/lib/tasks';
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

describe('Usage', () => {
  const gauge = (quotas: Quota[]) => {
    render(
      <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas, stale: false } as AccountUsage}>
        <UsageButton />
      </AppProvider>,
    );
    return screen.getByRole('button', { name: /^Usage/ });
  };

  test('the button shows what is left; its tip and its description say of what, and Enter opens Usage', async () => {
    const user = userEvent.setup();
    const button = gauge([QUOTA]);
    expect(button.textContent).toBe('Usage96%');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toMatch(
      /^AI credits: 96% left\. .*Resets in \d+ days$/,
    );
    await user.tab();
    const tip = within(await screen.findByRole('tooltip'));
    expect(tip.getByText('AI credits: 96% left')).toBeTruthy();
    expect(tip.getByText(/Resets in/)).toBeTruthy();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog', { name: 'Usage' });
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  });

  test('an unknown allowance says so', () => {
    const button = gauge([]);
    expect(button.textContent).toBe('UsageN/A');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)!.textContent).toBe(
      'Account usage unavailable',
    );
  });
});

describe('the Threads at work', () => {
  const PROJECTS = [{ id: 'p', name: 'Shop', badge: { text: 'S' } }] as unknown as Project[];
  const at = (id: string, name: string, state = 'working') => ({ id, name, state, project_id: 'p' });
  const SESSIONS = [
    at('a', 'Fix the login page'),
    at('b', 'Survey the docs'),
    at('c', 'Run the suite'),
    at('d', 'Audit the pages'),
    at('e', 'Between two steps'),
    at('f', 'Quiet thread', 'completed'),
  ] as unknown as SessionSummary[];
  const CALLS: ModelCalls = {
    threads: 2,
    subagents: 2,
    background: 0,
    local: 1,
    busy: 4,
    model_threads: ['b', 'a'],
    subagent_threads: ['a', 'd'],
    local_threads: ['c'],
  };

  function setup(calls: ModelCalls | null, sessions = SESSIONS) {
    const openTask = vi.fn();
    const view = render(
      <TaskList.Provider value={{ sessions, projects: PROJECTS, openTask }}>
        <ModelCallsContext.Provider value={calls}>
          <WorkingButton activity={threadActivity(PROJECTS, sessions)} />
        </ModelCallsContext.Provider>
      </TaskList.Provider>,
    );
    return { view, openTask, user: userEvent.setup() };
  }
  const rows = async () =>
    within(await screen.findByRole('dialog', { name: 'Working now' }))
      .getAllByRole('listitem')
      .map((row) => row.textContent!.replace(/\s+/g, ' ').trim());

  test('nothing is there while no thread works', () => {
    expect(setup({ ...CALLS, background: 2 }, SESSIONS.slice(5)).view.container.textContent).toBe('');
  });

  test('the list says what each thread does now, and a press opens the thread', async () => {
    const { user, openTask } = setup({ ...CALLS, background: 2 });
    await user.click(screen.getByRole('button', { name: '5 working' }));
    const dialog = await screen.findByRole('dialog', { name: 'Working now' });
    expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe('5 threads');
    expect(await rows()).toEqual([
      expect.stringMatching(/^Fix the login page .*Shop Thinking · subagents$/),
      expect.stringMatching(/^Survey the docs .*Shop Thinking$/),
      expect.stringMatching(/^Run the suite .*Shop Running a tool$/),
      expect.stringMatching(/^Audit the pages .*Shop Subagents at work$/),
      expect.stringMatching(/^Between two steps .*Shop Working$/),
      'Background AI 2 calls',
    ]);
    await user.click(screen.getByRole('button', { name: /^Run the suite/ }));
    expect(openTask).toHaveBeenCalledWith('c');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('a service that does not name the threads still has the list', async () => {
    const { user } = setup({ threads: 1, subagents: 0, background: 0, local: 1 } as ModelCalls);
    await user.click(screen.getByRole('button', { name: '5 working' }));
    expect((await rows())[0]).toMatch(/Shop Working$/);
  });
});

test('the foot has Usage, the count and the version; the rail has Usage and the count', async () => {
  const { user } = renderApp();
  const nav = await sidebar();
  const foot = within(nav.getByRole('button', { name: /^Usage/ }).closest('footer')!);
  await foot.findByText('96%');
  expect(foot.getByText('dev-mock').hasAttribute('data-version')).toBe(true);
  await user.click(foot.getByRole('button', { name: '4 working' }));
  const list = within(await screen.findByRole('dialog', { name: 'Working now' }));
  expect(list.getByRole('button', { name: /^Audit every package for dead exports/ }).textContent).toMatch(
    /Subagents at work\s*$/,
  );
  await user.click(list.getByRole('button', { name: /^Fix re-attach redraw regression/ }));
  await waitFor(() => expect(location.hash).toBe('#task=t1'));
  // Usage keeps to the allowance and the tokens.
  await user.click(foot.getByRole('button', { name: /^Usage/ }));
  await screen.findByRole('region', { name: 'Allowance' });
  expect(screen.queryByRole('region', { name: 'Now' })).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(nav.getByRole('button', { name: /^Hide sidebar/ }));
  const rail = within(screen.getByRole('navigation', { name: 'Sidebar' }));
  expect(within(rail.getByRole('button', { name: /^Usage/ })).getByText('96%')).toBeTruthy();
  expect(rail.getByRole('button', { name: '4 working' })).toBeTruthy();
});
