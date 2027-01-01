// Settings → Session stats: the server's key=value counts as charts (Work, Spend) and listed whole (Every counter).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type SessionStats } from '../../src/api';
import { AppProvider } from '../../src/components/common';
import { SessionStatsPage } from '../../src/components/settings/session-stats';
import { about } from './about';
import { off, renderApp } from './render';
import { appValue, openSettings, pageRow } from './settings-page';

describe('Settings → Session stats', () => {
  test('Work draws tool calls into succeeded and failed, and the 7-day window swaps the counts', async () => {
    const { user } = await openSettings('Session stats');
    expect(await screen.findByRole('table', { name: '1,711 tool calls, 137 failed' })).toBeTruthy();
    expect(screen.getByText('web_fetch')).toBeTruthy();
    const permissions = within(screen.getByRole('table', { name: 'Permission requests' }));
    expect(permissions.getByText('Approved without you')).toBeTruthy();
    expect(permissions.getByText('89.2%')).toBeTruthy();
    expect(permissions.getByText('Other')).toBeTruthy();
    expect(permissions.getByText('0.8%')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Last 7 days' }));
    expect(await screen.findByRole('table', { name: '330 tool calls, 19 failed' })).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Spend' }));
    expect(screen.getByRole('img', { name: '255 AI credits' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'AI credits by model' })).toBeTruthy();
  });

  test('QR codes shows all the counts in four codes for one picture', async () => {
    const { user } = await openSettings('Session stats');
    await user.click(await screen.findByRole('button', { name: 'QR codes' }));
    const part = await screen.findByRole('region', {
      name: 'Session stats as QR codes',
      description: /no text of a thread\.$/,
    });
    // What the codes hold is no line on the page: the mark at the title of the page has it.
    expect(
      within(part)
        .queryByText(/Take one picture/)
        ?.closest('[hidden]'),
    ).toBeTruthy();
    expect(await about(user, 'QR codes')).toMatch(/^Take one picture with all four codes\./);
    // One drawing on one white ground; its name counts the codes in it.
    expect(await within(part).findByRole('img', { name: '4 QR codes with the counts' })).toBeTruthy();
    expect(within(part).getAllByRole('img')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Full window' }));
    const full = within(await screen.findByRole('dialog', { name: 'Session stats as QR codes' }));
    expect(full.getByRole('img', { name: '4 QR codes with the counts' })).toBeTruthy();
    await user.click(full.getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Session stats as QR codes' })).toBeNull());
    await user.click(within(part).getByRole('button', { name: 'Enlarge code 3' }));
    expect(await screen.findByRole('img', { name: 'Code 3 of 4' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'Back to the stats' }));
    expect(await screen.findByRole('table', { name: 'Permission requests' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'QR codes' }));
  });

  test('QR codes says why there are none', async () => {
    const stats = [{ key: 'work.prompts', value: '3' }];
    const client = { ...api, sessionStats: async () => ({ path: '/p', stats }) };
    vi.stubGlobal('CompressionStream', undefined);
    try {
      render(
        <ApiContext.Provider value={client}>
          <AppProvider value={appValue()}>
            <SessionStatsPage />
          </AppProvider>
        </ApiContext.Provider>,
      );
      await userEvent.click(await screen.findByRole('button', { name: 'QR codes' }));
      expect((await screen.findByRole('alert')).textContent).toMatch(/^Could not make the codes: /);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('the tool flow keeps successes beside five one-call failures, each tool with its own words', async () => {
    const stats = [
      { key: 'work.tool_calls', value: '105' },
      { key: 'friction.tool_failures', value: '5' },
      ...Array.from({ length: 5 }, (_, i) => [
        { key: `tools.tool${i}`, value: '1' },
        { key: `tool_failures.tool${i}`, value: '1' },
      ]).flat(),
    ];
    const client = { ...api, sessionStats: async () => ({ path: '/p', stats }) };
    render(
      <ApiContext.Provider value={client}>
        <AppProvider value={appValue()}>
          <SessionStatsPage />
        </AppProvider>
      </ApiContext.Provider>,
    );
    expect(await screen.findByRole('table', { name: '105 tool calls, 5 failed' })).toBeTruthy();
    expect(screen.getByTitle('100 · 95.2%')).toBeTruthy();
    expect(screen.getByTitle('5 · 4.8%')).toBeTruthy();
    expect(screen.getAllByText('100.0%')).toHaveLength(5);
    expect(screen.getByText('0.0%')).toBeTruthy();
    expect(screen.getByTitle('tool0: 1 calls, 1 failed (100.0%)')).toBeTruthy();
    expect(screen.getByTitle('other tools: 100 calls, 0 failed (0.0%)')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/NaN/);
  });

  test('Spend says who started the AI credits and what was cached, in words and on hover', async () => {
    const { user } = await openSettings('Session stats');
    await user.click(await screen.findByRole('radio', { name: 'Spend' }));
    const credits = within(screen.getByRole('region', { name: 'AI credits, by who started the call' }));
    expect(credits.getByTitle(/^user: [\d,]+ AI credits over [\d,]+ calls$/)).toBeTruthy();
    expect(credits.getByTitle(/^subagent: [\d,]+ AI credits over [\d,]+ calls$/)).toBeTruthy();
    const cache = within(screen.getByRole('region', { name: 'Input tokens, cached or fresh' }));
    expect(cache.getByText(/of input tokens read from cache/).textContent).toMatch(/^\d+% of input/);
    expect(cache.getByTitle(/^user: [\d.]+M input, \d+% cached$/)).toBeTruthy();
    expect(cache.getByText('read from cache')).toBeTruthy();
    expect(cache.getByText('fresh')).toBeTruthy();
    // How to read them is behind the mark of each title, and not a line on the page.
    expect(await about(user, 'AI credits, by who started the call')).toMatch(
      /^As Copilot reports them\..*“other” is calls/,
    );
    expect(await about(user, 'Input tokens, cached or fresh')).toBe('Bar length is input tokens.');
    expect(credits.getByText(/^Per call: user /)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Bar length|As Copilot reports|no initiator/);
  });

  test('Every counter lists every count under its group with the file it was written to', async () => {
    const { user } = await openSettings('Session stats');
    await user.click(await screen.findByRole('radio', { name: 'Every counter' }));
    const friction = within(await screen.findByRole('region', { name: 'friction' }));
    expect(friction.getByText('tool_failure_pct').nextSibling?.textContent).toBe('8');
    const sessions = within(screen.getByRole('region', { name: 'sessions' }));
    expect(sessions.getByText('total').nextSibling?.textContent).toBe('214');
    expect(screen.getByText('/home/user/.config/uam/uam.db')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scan again' })).toBeTruthy();
  });

  test('Copy puts the key=value lines on the clipboard', async () => {
    const { user } = await openSettings('Session stats');
    // After the start of the app: its user-event setup installs a clipboard of its own.
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (t: string) => {
          written.push(t);
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Copy' }));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^scan\.at=.+\n/);
    expect(written[0]).toContain('\nfriction.tool_failure_pct=8\n');
    expect(written[0]).toContain('\n7d.work.tool_calls=330\n');
    expect(written[0]).not.toContain('7d.scan.');
  });

  test('the page waits for a background scan, then shows its counts; Scan again asks the server for one', async () => {
    const { user } = renderApp('#settings');
    await pageRow('Session stats');
    const mocked = window.fetch;
    const asked: string[] = [];
    let scanning = true;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), location.href);
      if (url.pathname !== '/api/session-stats') return mocked(input, init);
      asked.push(url.search);
      // Nothing stored yet: until the scan ends the answer has no counts and says one is running.
      if (scanning)
        return new Response(JSON.stringify({ path: '/p', stats: [], recent: [], scanning: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      return mocked(input, init);
    };
    await user.click(await pageRow('Session stats'));
    expect(await screen.findByText('Reading every session…')).toBeTruthy();
    // It asks again while the server scans.
    const first = asked.length;
    await waitFor(() => expect(asked.length).toBeGreaterThan(first), { timeout: 5000 });
    scanning = false;
    expect(await screen.findByRole('table', { name: '1,711 tool calls, 137 failed' }, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText(/6 of 214 sessions read on the last scan/)).toBeTruthy();
    expect(asked.every((search) => search === '')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Scan again' }));
    await waitFor(() => expect(asked.at(-1)).toBe('?scan=1'));

    // Every counter stands in the page, below the same controls.
    await user.click(screen.getByRole('radio', { name: 'Every counter' }));
    expect(await screen.findByRole('region', { name: 'sessions' })).toBeTruthy();
    expect(screen.getAllByRole('dialog')).toEqual([screen.getByRole('dialog', { name: 'Settings' })]);
    await user.click(screen.getByRole('radio', { name: 'Work' }));
    expect(screen.getByRole('table', { name: '1,711 tool calls, 137 failed' })).toBeTruthy();
  });

  test('a rejected background poll keeps polling until a later read succeeds, and a failed Scan again re-enables', async () => {
    vi.useFakeTimers();
    const base: SessionStats = {
      path: '/home/user/.config/uam/session-stats.txt',
      stats: [
        { key: 'scan.at', value: '2026-10-04T12:00:00Z' },
        { key: 'scan.journals', value: '10' },
        { key: 'scan.journals_read', value: '10' },
        { key: 'scan.skipped', value: '0' },
        { key: 'work.tool_calls', value: '10' },
        { key: 'friction.tool_failures', value: '1' },
      ],
      scanning: true,
    };
    const sessionStats = vi
      .fn<(scan?: boolean) => Promise<SessionStats>>()
      .mockResolvedValueOnce(base)
      .mockRejectedValueOnce(new Error('temporary outage'))
      .mockResolvedValueOnce({ ...base, scanning: false })
      .mockRejectedValueOnce(new Error('scan request failed'));
    const client = { ...api, sessionStats };
    try {
      render(
        <ApiContext.Provider value={client}>
          <AppProvider value={appValue()}>
            <SessionStatsPage />
          </AppProvider>
        </ApiContext.Provider>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      const scanAgain = screen.getByRole('button', { name: 'Scan again' });
      expect(off(scanAgain)).toBe(true);

      // First scheduled poll fails transiently: error shows, and polling restarts instead of stopping.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(sessionStats).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('alert').textContent).toContain('temporary outage');
      expect(off(scanAgain)).toBe(true);

      // Next poll succeeds with scanning=false: error clears and Scan again re-enables.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(sessionStats).toHaveBeenCalledTimes(3);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(off(scanAgain)).toBe(false);

      // Clicking Scan again when the request rejects surfaces the error and re-enables the button.
      vi.useRealTimers();
      const user = userEvent.setup();
      await user.click(scanAgain);
      expect(sessionStats).toHaveBeenLastCalledWith(true);
      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('scan request failed'));
      expect(off(scanAgain)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
