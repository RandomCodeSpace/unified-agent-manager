// Settings → Session stats: the server's key=value counts as charts (Work, Spend) and listed whole (Every counter).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type SessionStats } from '../../src/api';
import { SessionStatsSettings } from '../../src/components/settings/session-stats';
import { renderApp } from './render';

describe('Settings → Session stats', () => {
  test('Work draws tool calls into succeeded and failed, and the 7-day window swaps the counts', async () => {
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(screen.getByRole('button', { name: 'Session stats', exact: true }));
    expect(await screen.findByRole('img', { name: '1,711 tool calls, 137 failed' })).toBeTruthy();
    expect(screen.getByText('web_fetch')).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Last 7 days' }));
    expect(await screen.findByRole('img', { name: '330 tool calls, 19 failed' })).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Spend' }));
    expect(screen.getByRole('img', { name: '255 AI credits' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'AI credits by model' })).toBeTruthy();
    expect(screen.getByText('255 AI credits, by model')).toBeTruthy();
  });

  test('QR codes shows all the counts in four codes for one picture', async () => {
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(screen.getByRole('button', { name: 'Session stats', exact: true }));
    await user.click(await screen.findByRole('button', { name: 'QR codes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Session stats as QR codes' });
    expect(await within(dialog).findByRole('img', { name: 'Code 1 of 4' })).toBeTruthy();
    expect(within(dialog).getAllByRole('img')).toHaveLength(4);
    await user.click(within(dialog).getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Session stats as QR codes' })).toBeNull());
  });

  test('QR codes says why there are none', async () => {
    const stats = [{ key: 'work.prompts', value: '3' }];
    const client = { ...api, sessionStats: async () => ({ path: '/p', stats }) };
    vi.stubGlobal('CompressionStream', undefined);
    try {
      render(
        <ApiContext.Provider value={client}>
          <SessionStatsSettings />
        </ApiContext.Provider>,
      );
      await userEvent.click(await screen.findByRole('button', { name: 'QR codes' }));
      expect((await screen.findByRole('alert')).textContent).toMatch(/^Could not make the codes: /);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('a narrow tool flow leaves room for successes beside five one-call failures', async () => {
    const stats = [
      { key: 'work.tool_calls', value: '105' },
      { key: 'friction.tool_failures', value: '5' },
      ...Array.from({ length: 5 }, (_, i) => [
        { key: `tools.tool${i}`, value: '1' },
        { key: `tool_failures.tool${i}`, value: '1' },
      ]).flat(),
    ];
    const client = { ...api, sessionStats: async () => ({ path: '/p', stats }) };
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly report: (entries: { contentRect: { width: number } }[]) => void) {}
        observe() {
          this.report([{ contentRect: { width: 360 } }]);
        }
        disconnect() {}
      },
    );
    try {
      render(
        <ApiContext.Provider value={client}>
          <SessionStatsSettings />
        </ApiContext.Provider>,
      );
      const flow = await screen.findByRole('img', { name: '105 tool calls, 5 failed' });
      expect(flow.getAttribute('width')).toBe('360');
      const success = flow.querySelector('g:last-of-type path')!;
      expect(success.getAttribute('d')).not.toMatch(/-|NaN/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("a phone's tool flow fits its card: the chart takes the card's width and its right labels end inside it", async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly report: (entries: { contentRect: { width: number } }[]) => void) {}
        observe() {
          this.report([{ contentRect: { width: 293 } }]);
        }
        disconnect() {}
      },
    );
    try {
      renderApp('#settings');
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: 'Session stats', exact: true }));
      const flow = await screen.findByRole('img', { name: '1,711 tool calls, 137 failed' });
      expect(flow.getAttribute('width')).toBe('293');
      // The right labels start where their 96px slot does, so about 80px of "1,574 · 92.0%" stays inside 293.
      const share = within(flow as unknown as HTMLElement).getByText('1,574 · 92.0%');
      expect(Number(share.getAttribute('x'))).toBeLessThanOrEqual(293 - 88);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test('Every counter lists every count under its group with the file it was written to', async () => {
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(screen.getByRole('button', { name: 'Session stats', exact: true }));
    await user.click(await screen.findByRole('radio', { name: 'Every counter' }));
    const friction = within(await screen.findByRole('region', { name: 'friction' }));
    expect(friction.getByText('tool_failure_pct').nextSibling?.textContent).toBe('8');
    const sessions = within(screen.getByRole('region', { name: 'sessions' }));
    expect(sessions.getByText('total').nextSibling?.textContent).toBe('214');
    expect(screen.getByText('/home/user/.config/uam/session-stats.txt')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Scan again' })).toBeTruthy();
  });

  test('Copy puts the key=value lines on the clipboard', async () => {
    const { user } = renderApp('#settings');
    // After renderApp: its user-event setup installs a clipboard of its own.
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (t: string) => {
          written.push(t);
        },
      },
    });
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(screen.getByRole('button', { name: 'Session stats', exact: true }));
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
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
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
    await user.click(screen.getByRole('button', { name: 'Session stats', exact: true }));
    expect(await screen.findByText('Reading every session…')).toBeTruthy();
    // It asks again while the server scans.
    const first = asked.length;
    await waitFor(() => expect(asked.length).toBeGreaterThan(first), { timeout: 5000 });
    scanning = false;
    expect(await screen.findByRole('img', { name: '1,711 tool calls, 137 failed' }, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText(/· read 6 of 214 sessions/)).toBeTruthy();
    expect(asked.every((search) => search === '')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Scan again' }));
    await waitFor(() => expect(asked.at(-1)).toBe('?scan=1'));

    // Every counter opens over the whole screen with the same controls; closing it returns to the chart it was opened from.
    await user.click(screen.getByRole('radio', { name: 'Every counter' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Session stats' }));
    expect(sheet.getByRole('region', { name: 'sessions' }).parentElement!.className).toContain('[column-fill:auto]');
    expect(sheet.getByRole('button', { name: 'Scan again' })).toBeTruthy();
    await user.click(sheet.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Settings'));
    expect(screen.getByRole('img', { name: '1,711 tool calls, 137 failed' })).toBeTruthy();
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
          <SessionStatsSettings />
        </ApiContext.Provider>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      const scanAgain = screen.getByRole<HTMLButtonElement>('button', { name: 'Scan again' });
      expect(scanAgain.disabled).toBe(true);

      // First scheduled poll fails transiently: error shows, and polling restarts instead of stopping.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(sessionStats).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('alert').textContent).toContain('temporary outage');
      expect(scanAgain.disabled).toBe(true);

      // Next poll succeeds with scanning=false: error clears and Scan again re-enables.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(sessionStats).toHaveBeenCalledTimes(3);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(scanAgain.disabled).toBe(false);

      // Clicking Scan again when the request rejects surfaces the error and re-enables the button.
      vi.useRealTimers();
      const user = userEvent.setup();
      await user.click(scanAgain);
      expect(sessionStats).toHaveBeenLastCalledWith(true);
      await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('scan request failed'));
      expect(scanAgain.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
