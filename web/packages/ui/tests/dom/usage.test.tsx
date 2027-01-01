import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { AppProvider, dateTime, timeAgo, type AppContextValue } from '../../src/components/common';
import { UsageView } from './usage-view';
import { tokenPriceFixture, tokenUsageFixture } from '../../src/mock/token-usage';
import { composer, renderApp, sidebar, checked, withMouse } from './render';
import { closeSettings, openPage, toPage } from './settings-page';
import type { AccountUsage } from '../../src/api';

beforeEach(() => {
  vi.spyOn(api, 'tokenPrices').mockResolvedValue(tokenPriceFixture());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const table = () => screen.findByRole('table', { name: 'Model usage' });
const summary = () => within(screen.getByText('All models').closest('tr')!);
/** What the mark beside the title says. */
const explanation = async (user: ReturnType<typeof withMouse>) => {
  await user.click(screen.getByRole('button', { name: 'About tokens and costs' }));
  return screen.getByRole('tooltip').textContent;
};
const row = (name: RegExp) => within(screen.getByRole('row', { name }));

describe('Usage page', () => {
  test.each([false, true])('/usage opens the account page with collapsed sidebar %s', async (collapsed) => {
    vi.spyOn(api, 'commands').mockResolvedValue([
      { name: 'usage', description: 'Show usage', kind: 'command', input_hint: '' },
    ]);
    vi.spyOn(api, 'command').mockResolvedValue({
      request_id: 'usage',
      status: 'accepted',
      time: new Date().toISOString(),
      command_result: { kind: 'action', action: 'usage' },
    });
    const { user } = renderApp('#task=t3');
    await screen.findByRole('region', { name: 'Conversation' });
    if (collapsed) await user.click(screen.getByRole('button', { name: /^Hide sidebar/ }));
    await user.type(composer(), '/usage');
    await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/usage/ });
    await user.keyboard('{Enter}{Enter}');
    expect(await screen.findByRole('region', { name: 'Allowance' })).toBeTruthy();
    const nav = within(screen.getByRole('navigation', { name: collapsed ? 'Sidebar' : 'Threads' }));
    expect(nav.getByRole('button', { name: /^Usage/ })).toBeTruthy();
    expect(window.location.hash).toBe('#usage');
    expect(screen.getByRole('heading', { name: 'Usage' })).toBeTruthy();
    expect(document.getElementById('composer-usage')).toBeNull();
  });

  test('moves the account allowance out of the composer and into Usage', async () => {
    // A weekday mid-month: before a month's first working day there is no pace to project.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-14T12:00:00Z') });
    const { user } = renderApp('#task=t20');
    const nav = await sidebar();
    const button = nav.getByRole('button', { name: /^Usage/ });
    // The gauge shows the remaining percentage. Its description carries the allowance, pace and reset.
    await within(button).findByText('96%');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toContain(
      'AI credits: 96% left',
    );
    expect(document.getElementById('composer-usage')).toBeNull();
    expect(button.querySelector('.lucide-gauge')).not.toBeNull();
    await user.click(button);
    const allowance = within(await screen.findByRole('region', { name: 'Allowance' }));
    expect(allowance.getByText('280')).toBeTruthy();
    expect(allowance.getByText(/of 7,000 AI credits used/)).toBeTruthy();
    expect(allowance.getByText(/^Resets on/)).toBeTruthy();
    expect(allowance.getByText(/^(At this pace about [\d,]+|Runs out around .+)/)).toBeTruthy();
  });

  test('a full allowance shows 100% left when stale but clears the pace assessment', async () => {
    // A weekday mid-month, so there is a pace to clear.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-14T12:00:00Z') });
    const user = withMouse(userEvent.setup());
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const quota = {
      provider: 'copilot',
      type: 'ai_credits',
      used: 0,
      entitlement: 7000,
      remaining_percent: 100,
      unlimited: false,
      overage: 0,
    };
    const renderQuota = (stale: boolean) => (
      <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas: [quota], stale } as AccountUsage}>
        <UsageView />
      </AppProvider>
    );
    const view = render(renderQuota(false));
    const button = screen.getByRole('button', { name: /^Usage/ });
    expect(within(button).getByText('100%')).toBeTruthy();
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toContain('100% left');
    expect(button.getAttribute('data-pace')).toBe('healthy');
    view.rerender(renderQuota(true));
    expect(button.getAttribute('data-pace')).toBe('muted');
    expect(within(button).getByText('100%')).toBeTruthy();
    await user.click(button);
    expect(await screen.findByText('Previous report. Refresh failed.')).toBeTruthy();
    expect(screen.queryByText(/On course/)).toBeNull();
  });

  test("the bar's legend says the reported count, not one rounded from the bar's share", async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-10-14T12:00:00Z') });
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    // 10.53% used of 1,500 is 157.95: the share alone would say 158.
    const quota = {
      provider: 'copilot',
      type: 'premium_interactions',
      used: 157,
      entitlement: 1500,
      remaining_percent: 89.47,
      unlimited: false,
      overage: 0,
      reset_at: '2026-11-01T00:00:00Z',
    };
    render(
      <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas: [quota], stale: false } as AccountUsage}>
        <UsageView />
      </AppProvider>,
    );
    await withMouse(userEvent.setup()).click(screen.getByRole('button', { name: /^Usage/ }));
    const allowance = within(await screen.findByRole('region', { name: 'Allowance' }));
    expect(allowance.getByText('157')).toBeTruthy();
    expect(allowance.getByText(/of 1,500 premium requests used/)).toBeTruthy();
    expect(allowance.getByRole('img').getAttribute('aria-label')).toMatch(/^157 used,/);
  });

  test('the gauge describes the allowance in words even when the percentage is unavailable', () => {
    const quota = {
      provider: 'copilot',
      type: 'premium_interactions',
      used: 1500,
      entitlement: 1500,
      remaining_percent: 0,
      unlimited: false,
      overage: 0,
    };
    const row = (quotas: (typeof quota)[]) => (
      <AppProvider value={{ meta: null } as AppContextValue} usage={{ quotas, stale: false } as AccountUsage}>
        <UsageView />
      </AppProvider>
    );
    const view = render(row([quota]));
    const button = screen.getByRole('button', { name: /^Usage/ });
    expect(within(button).getByText('0%')).toBeTruthy();
    expect(button.getAttribute('data-pace')).toBe('danger');
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /^Premium requests: 0% left\. Allowance exhausted\. Resets in /,
    );
    view.rerender(row([{ ...quota, remaining_percent: 8 }]));
    expect(within(button).getByText('8%')).toBeTruthy();
    view.rerender(row([{ ...quota, unlimited: true, remaining_percent: 100 }]));
    expect(within(button).getByText('∞')).toBeTruthy();
    view.rerender(row([]));
    expect(within(button).getByText('N/A')).toBeTruthy();
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Account usage unavailable',
    );
  });

  test.each([false, true])(
    'returns to the same trigger after closing and reopening, collapsed %s',
    async (collapsed) => {
      const { user } = renderApp('#task=t3');
      await screen.findByRole('region', { name: 'Conversation' });
      if (collapsed) await user.click(screen.getByRole('button', { name: /^Hide sidebar/ }));
      const trigger = screen.getByRole('button', { name: /^Usage/ });
      for (let attempt = 0; attempt < 2; attempt++) {
        await user.click(trigger);
        await table();
        expect(document.querySelector('[data-account-usage]')).toBe(trigger);
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Usage' })).toBeNull());
        expect(document.activeElement).toBe(trigger);
        expect(window.location.hash).toBe('#task=t3');
      }
    },
  );

  test('opens from the sidebar, switches periods and shows input, output, cache and totals', async () => {
    const { user } = renderApp();
    const nav = await sidebar();
    expect(nav.getByRole('button', { name: 'Settings' })).toBeTruthy();
    const button = nav.getByRole('button', { name: /^Usage/ });
    const read = vi.spyOn(api, 'tokenUsage');
    expect(read).not.toHaveBeenCalled();
    expect(api.tokenPrices).not.toHaveBeenCalled();
    await user.click(button);
    const page = within(await screen.findByRole('region', { name: 'Usage' }));
    const list = within(await table());
    expect(summary().getByText('$1.87 (partial)')).toBeTruthy();
    // One model has no price, so the saving is of a part, as the cost in the table.
    expect(await screen.findByText(/^The cache saved about \$2\.51 \(partial\)\./)).toBeTruthy();
    for (const label of ['Input', 'Output', 'Cache read', 'Cache written'])
      expect(list.getByRole('columnheader', { name: label })).toBeTruthy();
    for (const count of ['102.5K', '45.2K', '992K', '180K']) expect(summary().getByText(count)).toBeTruthy();
    const model = row(/sonnet/i);
    for (const count of ['90K', '42K', '980K', '180K']) expect(model.getByText(count)).toBeTruthy();
    expect(model.getByTitle('980,000 tokens')).toBeTruthy();
    // A model without a price says so with a dash, and the page asks for none.
    expect(row(/luna/).getAllByRole('cell').at(-1)!.textContent).toBe('—');
    expect(page.queryByText(/No price|no complete price|unavailable/)).toBeNull();
    expect(list.queryByText('copilot', { exact: true })).toBeNull();
    for (const period of ['7 days', '30 days', 'Lifetime']) {
      await user.click(page.getByRole('radio', { name: period, exact: true }));
      expect(checked(page.getByRole('radio', { name: period, exact: true }))).toBe('true');
      // The chosen fill replaces the ghost tint instead of losing to it (css.test.ts).
    }
    expect(page.getAllByText('1.6B').length).toBeGreaterThan(0);
    // It is a page, so the list stands beside it.
    await user.click((await sidebar()).getByRole('button', { name: /^Hide sidebar/ }));
    await user.click(page.getByRole('button', { name: 'Close usage' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Usage' })).toBeNull());
    location.hash = '#task=t3';
    // Home has a rail of its own: this is the one beside the thread.
    await screen.findByRole('heading', { level: 1, name: 'Doctor: add terminal line' });
    const rail = within(screen.getByRole('navigation', { name: 'Sidebar' }));
    // The rail stacks the share left, without its sign, over the work in flight.
    expect(rail.getByRole('button', { name: /^Usage/ }).textContent).toMatch(/^Usage96%/);
    await user.click(rail.getByRole('button', { name: /^Usage/ }));
    await screen.findByRole('region', { name: 'Usage' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Usage' })).toBeNull());
  });

  test('shows the server’s tokens', async () => {
    const { user } = renderApp();
    const nav = await sidebar();
    await user.click(nav.getByRole('button', { name: /^Usage/ }));
    const page = within(await screen.findByRole('region', { name: 'Usage' }));
    await page.findByRole('table', { name: 'Model usage' });
    expect(summary().getByText('$1.87 (partial)')).toBeTruthy();
  });

  test('shows loading, failure with retry, and an honest empty period', async () => {
    let reject!: (e: Error) => void;
    const read = vi.spyOn(api, 'tokenUsage').mockReturnValueOnce(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Loading usage…');
    reject(new Error('offline'));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('The tokens and costs cannot be read'),
    );
    const empty = tokenUsageFixture();
    empty.periods.today = {
      models: [],
      total: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
      cost_usd: 0,
      unpriced_models: 0,
    };
    read.mockResolvedValue(empty);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No models recorded for this period.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    // Without a model there is no cost to estimate: the table has no column for it, and no cost of zero.
    const list = within(await table());
    expect(list.getByRole('columnheader', { name: 'Input' })).toBeTruthy();
    expect(list.queryByRole('columnheader', { name: 'Estimated cost' })).toBeNull();
    expect(list.queryByText(/\$/)).toBeNull();
  });

  test.each([false, true])('opens Token costs from Usage after a prior Settings visit: %s', async (visited) => {
    const { user } = renderApp(visited ? '#settings' : '');
    if (visited) {
      await toPage(user, 'Conversation');
      await closeSettings(user);
    }
    const nav = await sidebar();
    await user.click(nav.getByRole('button', { name: /^Usage/ }));
    const page = within(await screen.findByRole('region', { name: 'Usage' }));
    const addPrices = await page.findByRole('link', { name: 'Token prices' });
    expect(addPrices.getAttribute('href')).toBe('#settings/models');
    await user.click(addPrices);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Usage' })).toBeNull());
    // The model without a price is not in the list, so its line opens.
    const models = await openPage('Models');
    const others = await models.findByRole('list', { name: 'Prices of other models' });
    expect(within(others).getByText('gpt-6-luna')).toBeTruthy();
  });

  test.each([
    ['starting', 'Reading local harness usage. Totals may be incomplete.'],
    ['partial', 'Some local harness usage is missing. Totals may be incomplete.'],
    ['unavailable', 'Local harness usage is unavailable. Showing available usage.'],
  ] as const)('shows fetch time for %s collection with details in the note', async (status, message) => {
    const report = tokenUsageFixture();
    report.collection = { status, copilot_since: '2026-10-03T10:30:00Z', updated_at: '2026-10-03T12:00:00Z' };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(screen.getByRole('status').textContent).toBe(`Updated ${timeAgo(report.collection.updated_at!)}`);
    expect(screen.getByRole('status').querySelector('time')?.getAttribute('title')).toBe(
      dateTime(report.collection.updated_at!),
    );
    // What is missing is in view, and not behind the mark.
    const note = screen.getByText((_, el) => el?.tagName === 'P' && el.textContent.includes(message));
    expect(note.closest('.sr-only')).toBeNull();
    expect(screen.getByRole('img', { name: /claude-sonnet-5 token split/ })).toBeTruthy();
  });

  test('explains prices, server time and cache limits behind one mark, and keeps what changes in view', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    const text = await explanation(user);
    for (const words of ['time of the server', 'reads only', 'leaves out what has no price', 'Your bill can differ'])
      expect(text).toContain(words);
    const facts = screen.getByText(/The cache saved about/);
    expect(facts.textContent).toMatch(/^The cache saved about/);
    expect(within(facts).getByRole('link', { name: 'Token prices' })).toBeTruthy();
  });

  test('a cache saving of all models has no mark of a part', async () => {
    const report = tokenUsageFixture();
    const priced = report.periods.today.models.filter((m) => m.cost_usd !== null);
    expect(priced).toHaveLength(1);
    report.periods.today = { ...report.periods.today, models: priced, total: priced[0]!, unpriced_models: 0 };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect((await screen.findByText(/^The cache saved about \$\d+\.\d\d\./)).textContent).not.toContain('partial');
  });

  test('keeps cost-only harness records, marks partial costs, and explains history limits', async () => {
    const report = tokenUsageFixture();
    const zero = { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 };
    report.collection = { status: 'ready', copilot_since: '2026-10-03T10:30:00Z', updated_at: '2026-10-03T12:00:00Z' };
    report.periods.today = {
      models: [{ ...zero, provider: 'crush', model: '', cost_usd: 2.5, cost_partial: true }],
      total: zero,
      cost_usd: 2.5,
      unpriced_models: 0,
    };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const list = within(await table());
    expect(list.queryByText('crush', { exact: true })).toBeNull();
    expect(list.getByText('Unspecified model')).toBeTruthy();
    // The row and the total say that a part is missing.
    expect(list.getAllByText('$2.50 (partial)')).toHaveLength(2);
    expect(screen.queryByText(/[Cc]ache saving|cache saved/)).toBeNull();
    expect(summary().getByText('$2.50 (partial)')).toBeTruthy();
    expect(screen.queryByText('No models recorded for this period.')).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(`Updated ${timeAgo(report.collection.updated_at!)}`);
    const text = await explanation(user);
    expect(text).toMatch(/since .*, in the time of the server/);
    expect(text).toContain(`Copilot outside of UAM: since ${dateTime(report.collection.copilot_since)}.`);
    expect(text).toContain('amounts that the tools reported');
  });

  test.each([
    [0, '$0.00'],
    [0.001, '<$0.01'],
    [0.01, '$0.01'],
    [2.5, '$2.50'],
    [12345.67, '$12,345.67'],
    [999999.99, '$999,999.99'],
    [1000000, '$1M'],
    [1234567, '$1.23M'],
    [1000000000, '$1B'],
    [1234567890, '$1.23B'],
  ] as const)(
    'keeps pricing caveats in the table and formats model and total costs consistently for %s',
    async (cost, expected) => {
      const report = tokenUsageFixture();
      const model = { ...report.periods.today.models[0], cost_usd: cost, cost_partial: true };
      report.periods.today = { models: [model], total: model, cost_usd: cost, unpriced_models: 0 };
      vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
      const user = withMouse(userEvent.setup());
      render(<UsageView />);
      await user.click(screen.getByRole('button', { name: /^Usage/ }));
      await table();
      const costCell = row(/claude-sonnet-5/)
        .getAllByRole('cell')
        .at(-1)!;
      expect(costCell.textContent).toBe(expected + ' (partial)');
      expect(summary().getByText(expected + ' (partial)')).toBeTruthy();
    },
  );

  test('says nothing of costs when no model has a price', async () => {
    const report = tokenUsageFixture();
    const model = { ...report.periods.today.models[0], cost_usd: null, cost_partial: true };
    report.periods.today = { models: [model], total: model, cost_usd: null, unpriced_models: 1 };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const list = within(await table());
    expect(row(/claude-sonnet-5/).getByText('90K')).toBeTruthy();
    expect(list.queryByRole('columnheader', { name: 'Estimated cost' })).toBeNull();
    expect(screen.queryByText(/\$|[Cc]ost|[Cc]ache sav|price(?!s)/)).toBeNull();
    // The prices are one press away.
    expect(screen.getByRole('link', { name: 'Token prices' })).toBeTruthy();
  });

  test('uses compact counts throughout billion-scale model rows, including the source discrepancy', async () => {
    const report = tokenUsageFixture();
    const model = {
      ...report.periods.today.models[0],
      input: 2300000000,
      output: 34500000,
      cache_read: 1800000000,
      cache_write: 300000000,
      total: 2600000000,
    };
    report.periods.today = { models: [model], total: model, cost_usd: model.cost_usd, unpriced_models: 0 };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    const modelRow = row(/claude-sonnet-5/);
    for (const count of ['200M', '34.5M', '1.8B', '300M', '2.6B']) expect(modelRow.getByText(count)).toBeTruthy();
    expect(modelRow.getByTitle('Of 2.3B input tokens, 2.1B used the cache.')).toBeTruthy();
    expect(modelRow.getByText(/split covers .* of 2.6B reported tokens/)).toBeTruthy();
    expect(modelRow.getByTitle('2,600,000,000 tokens')).toBeTruthy();
  });

  test('shows cache hit beside model cost and tokens and marks unknown input unavailable', async () => {
    const report = tokenUsageFixture();
    const model = {
      ...report.periods.today.models[0],
      input: 1000,
      output: 500,
      cache_read: 173,
      cache_write: 600,
      total: 1500,
      cost_usd: 2,
    };
    const unknown = { ...model, model: 'unknown-input', input: 0, cache_read: 0, cache_write: 0, total: 500 };
    report.periods.today.models = [model, unknown];
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    const modelRow = row(/claude-sonnet-5/);
    for (const value of ['$2.00', '1,500', '17.3%']) expect(modelRow.getByText(value)).toBeTruthy();
    expect(row(/unknown-input/).getByText('—')).toBeTruthy();
    expect(await explanation(user)).toMatch(/cache rate counts reads only/);
  });

  test('names models as the provider catalog does, keeping the ID findable', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const meta = { providers: [{ name: 'copilot', models: [{ id: 'claude-sonnet-5', name: 'Claude Sonnet 5' }] }] };
    const user = withMouse(userEvent.setup());
    render(
      <AppProvider value={{ meta } as AppContextValue} usage={{ quotas: [] } as AccountUsage}>
        <UsageView />
      </AppProvider>,
    );
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const overview = within(await table());
    expect(overview.getByTitle('Claude Sonnet 5 · claude-sonnet-5').textContent).toBe('Claude Sonnet 5');
    expect(overview.getByRole('img', { name: /^Claude Sonnet 5 token split/ })).toBeTruthy();
    // A model no catalog lists keeps its ID.
    expect(overview.getByText('gpt-6-luna').textContent).toBe('gpt-6-luna');
  });

  test('draws every model bar in ink, Cache as its lightest shade', async () => {
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const bars = within(await table()).getAllByRole('img', { name: /token split:/ });
    expect(bars.length).toBeGreaterThan(1);
    for (const bar of bars) {
      // Three shades of the one neutral colour, in the order Input, Output, Cache: the last is the lightest.
      const parts = [...bar.querySelectorAll('.nd-share-track > *')];
      expect(parts).toHaveLength(3);
      expect(parts.map((part) => [part.getAttribute('data-tone'), part.getAttribute('data-shade')])).toEqual([
        ['neutral', '1'],
        ['neutral', '2'],
        ['neutral', '3'],
      ]);
    }
  });

  test('combines the same model across tools, shows each model and all its tools in the same table', async () => {
    const report = tokenUsageFixture();
    const sonnet = report.periods.today.models[0];
    const models = [
      ...report.periods.today.models,
      {
        ...sonnet,
        provider: 'claude',
        input: 200000,
        output: 8000,
        cache_read: 100000,
        cache_write: 0,
        total: 208000,
        cost_usd: 1,
      },
      ...Array.from({ length: 5 }, (_, i) => ({
        provider: 'opencode',
        model: `model-${i + 1}`,
        input: 18000 - i * 1000,
        output: 2000,
        cache_read: 1000,
        cache_write: 0,
        total: 20000 - i * 1000,
        cost_usd: i + 1,
      })),
    ];
    report.periods.today = {
      models,
      total: models.reduce(
        (sum, row) => ({
          input: sum.input + row.input,
          output: sum.output + row.output,
          cache_read: sum.cache_read + row.cache_read,
          cache_write: sum.cache_write + row.cache_write,
          total: sum.total + row.total,
        }),
        { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
      ),
      cost_usd: models.reduce((sum, row) => sum + (row.cost_usd ?? 0), 0),
      unpriced_models: 1,
    };
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(report);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    const list = within(await table());
    expect(list.getAllByRole('img', { name: /claude-sonnet-5 token split/ })).toHaveLength(1);
    expect(list.getAllByRole('img', { name: /token split/ })).toHaveLength(7);
    const combined = row(/claude-sonnet-5/);
    for (const value of ['190K', '50K', '1.5M', '$2.87', '1.3M', '208K'])
      expect(combined.getByText(value)).toBeTruthy();
    expect(combined.getByText(/copilot/i)).toBeTruthy();
    expect(combined.getByText(/^claude$/i)).toBeTruthy();
    expect(list.getByText('model-5')).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getAllByRole('table')).toHaveLength(1);
  });

  test('keeps recorded usage available when the no-cache price lookup fails', async () => {
    vi.mocked(api.tokenPrices).mockRejectedValue(new Error('prices offline'));
    vi.spyOn(api, 'tokenUsage').mockResolvedValue(tokenUsageFixture());
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(await screen.findByText(/^Prices could not be read/)).toBeTruthy();
    expect(summary().getByText('$1.87 (partial)')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry prices' })).toBeTruthy();
  });

  test('keeps polling usage while token prices remain pending', async () => {
    let refresh!: () => void;
    const setInterval = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout, ...args) => {
      if (timeout === 15000) refresh = handler as () => void;
      return setInterval(handler, timeout, ...args);
    });
    vi.mocked(api.tokenPrices).mockReturnValue(new Promise(() => {}));
    const refreshed = tokenUsageFixture();
    refreshed.periods.today = refreshed.periods['7d'];
    const read = vi
      .spyOn(api, 'tokenUsage')
      .mockResolvedValueOnce(tokenUsageFixture())
      .mockResolvedValueOnce(refreshed);
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    expect(screen.queryByText(/cache saved/)).toBeNull();
    refresh();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(summary().getByText('9.2M')).toBeTruthy());
    expect(summary().getByText(/^\$13\.08/)).toBeTruthy();
    expect(api.tokenPrices).toHaveBeenCalledTimes(1);
  });

  test('retains the last report when refreshing fails', async () => {
    let refresh!: () => void;
    const setInterval = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout, ...args) => {
      if (timeout === 15000) refresh = handler as () => void;
      return setInterval(handler, timeout, ...args);
    });
    vi.spyOn(api, 'tokenUsage').mockResolvedValueOnce(tokenUsageFixture()).mockRejectedValueOnce(new Error('offline'));
    const user = withMouse(userEvent.setup());
    render(<UsageView />);
    await user.click(screen.getByRole('button', { name: /^Usage/ }));
    await table();
    refresh();
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      expect.stringContaining('Showing the last report'),
    );
    expect(screen.getByRole('img', { name: /claude-sonnet-5 token split/ })).toBeTruthy();
  });
});
