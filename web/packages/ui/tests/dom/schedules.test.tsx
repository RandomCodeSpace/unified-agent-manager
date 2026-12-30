import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BackProvider } from '@nodaic/ui';
import { afterEach, expect, test, vi } from 'vitest';
import { Schedules } from '../../src/components/Schedules';
import type { ScheduleSnapshot } from '../../src/api';
import { runTime } from '../../src/lib/routines';

afterEach(() => vi.restoreAllMocks());

const next = '2026-10-09T12:00:00Z';
const nextIn = (timeZone: string) =>
  new Date(next).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
// A zone whose time is not this machine's, wherever the test runs.
const elsewhere = nextIn('Asia/Singapore') === runTime(next) ? 'America/New_York' : 'Asia/Singapore';
const known: ScheduleSnapshot = {
  supported: true,
  known: true,
  entries: [
    { id: '7', recurring: true, interval_ms: 300000, next_run_at: next },
    { id: '9', recurring: true, cron: '0 9 * * 1-5', timezone: elsewhere, next_run_at: next },
    { id: '11', recurring: false, next_run_at: next },
    { id: '12', recurring: true, self_paced: true },
  ],
};

test('a known list shows its count and opens a read-only list of cadence, timezone and next run', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const user = userEvent.setup();
  render(<Schedules snapshot={known} open />);
  await user.click(screen.getByRole('button', { name: 'Scheduled in this thread: 4' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByText('Scheduled in this thread')).toBeTruthy();
  expect(within(dialog).getByText('Every 5m 0s')).toBeTruthy();
  expect(within(dialog).getByText('Cron 0 9 * * 1-5')).toBeTruthy();
  expect(within(dialog).getByText('Once')).toBeTruthy();
  expect(within(dialog).getByText('Self-paced')).toBeTruthy();
  expect(within(dialog).getByText('Next run not set')).toBeTruthy();
  // The next run is in the zone the line names, not the browser's.
  expect(nextIn(elsewhere)).not.toBe(runTime(next));
  expect(within(dialog).getByText(`Next run ${nextIn(elsewhere)} · ${elsewhere}`)).toBeTruthy();
  // Display only: nothing to create, cancel or re-arm, and no reads of its own.
  expect(within(dialog).queryAllByRole('button')).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
});

test('a partial list says so; unknown, unsupported, empty and closed Tasks show nothing', () => {
  const partial = { supported: true, known: false, truncated: true, entries: known.entries };
  const view = render(<Schedules snapshot={partial} open />);
  expect(screen.getByRole('button', { name: 'Scheduled in this thread: 4+' })).toBeTruthy();
  for (const snapshot of [
    null,
    undefined,
    { supported: true, known: false, reason: 'unavailable', entries: [] },
    { supported: false, known: false, reason: 'unsupported', entries: [] },
    { supported: true, known: true, entries: [] },
  ] as (ScheduleSnapshot | null | undefined)[]) {
    view.rerender(<Schedules snapshot={snapshot} open />);
    expect(screen.queryByRole('button')).toBeNull();
  }
  view.rerender(<Schedules snapshot={known} open={false} />);
  expect(screen.queryByRole('button')).toBeNull();
});

test('the list closes when the schedules go and updates in place by ID', async () => {
  const user = userEvent.setup();
  const view = render(<Schedules snapshot={known} open />);
  await user.click(screen.getByRole('button', { name: 'Scheduled in this thread: 4' }));
  await screen.findByRole('dialog');
  view.rerender(<Schedules snapshot={{ ...known, entries: known.entries.slice(1) }} open />);
  expect(screen.queryByText('Every 5m 0s')).toBeNull();
  expect(screen.getByRole('button', { name: 'Scheduled in this thread: 3' })).toBeTruthy();
  view.rerender(<Schedules snapshot={null} open />);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  view.rerender(<Schedules snapshot={known} open />);
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('on a phone Back closes the open list before it leaves the view', async () => {
  const real = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query.includes('pointer: coarse')
      ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
      : real(query),
  );
  const user = userEvent.setup();
  // As UamApp: the app's popups stand in Nodaic's one row for Back.
  render(
    <BackProvider>
      <Schedules snapshot={known} open />
    </BackProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Scheduled in this thread: 4' }));
  await screen.findByRole('dialog');
  await waitFor(() => expect(history.state).toMatchObject({ ndPopups: { depth: 1 } }));
  // The browser goes a step back in its history.
  await act(async () => {
    history.replaceState(null, '');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});
