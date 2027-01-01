import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp, wide } from './render';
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

test('a known list shows its count and has a read-only list of cadence, timezone and next run', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  const user = userEvent.setup();
  render(<Schedules snapshot={known} open />);
  const dialog = screen.getByRole('region', { name: 'Scheduled in this thread: 4' });
  expect(within(dialog).getByText('Scheduled')).toBeTruthy();
  expect(within(dialog).getByText('Every 5 minutes')).toBeTruthy();
  const weekdays = within(dialog).getByRole('button', { name: /Weekdays at .*9:00/ });
  await user.click(weekdays);
  expect(await screen.findByRole('tooltip')).toHaveProperty('textContent', 'Cron 0 9 * * 1-5');
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
  expect(dialog.isConnected).toBe(true);
  expect(within(dialog).getByText('Once')).toBeTruthy();
  expect(within(dialog).getByText('When the agent decides')).toBeTruthy();
  expect(within(dialog).getByText('Next run not set')).toBeTruthy();
  // The next run is in the zone the line names, not the browser's.
  expect(nextIn(elsewhere)).not.toBe(runTime(next));
  expect(within(dialog).getByText(`Next run ${nextIn(elsewhere)} · ${elsewhere}`)).toBeTruthy();
  // Display only: nothing to create, cancel or re-arm, and no reads of its own.
  expect(
    within(dialog)
      .getAllByRole('button')
      .map((b) => b.textContent)
      .filter(Boolean),
  ).toEqual(['Every 5 minutes', weekdays.textContent]);
  expect(fetch).not.toHaveBeenCalled();
});

test('a partial list says so; unknown, unsupported, empty and closed Tasks show nothing', () => {
  const partial = { supported: true, known: false, truncated: true, entries: known.entries };
  const view = render(<Schedules snapshot={partial} open />);
  expect(screen.getByRole('region', { name: 'Scheduled in this thread: 4+' }).textContent).toContain(
    'Only the first 4 show.',
  );
  for (const snapshot of [
    null,
    undefined,
    { supported: true, known: false, reason: 'unavailable', entries: [] },
    { supported: false, known: false, reason: 'unsupported', entries: [] },
    { supported: true, known: true, entries: [] },
  ] as (ScheduleSnapshot | null | undefined)[]) {
    view.rerender(<Schedules snapshot={snapshot} open />);
    expect(screen.queryByRole('region')).toBeNull();
  }
  view.rerender(<Schedules snapshot={known} open={false} />);
  expect(screen.queryByRole('region')).toBeNull();
});

test('the list closes when the schedules go and updates in place by ID', async () => {
  const view = render(<Schedules snapshot={known} open />);
  const entries = screen.getByRole('region', { name: 'Scheduled in this thread: 4' });
  view.rerender(<Schedules snapshot={{ ...known, entries: known.entries.slice(1) }} open />);
  expect(screen.queryByText('Every 5 minutes')).toBeNull();
  expect(screen.getByRole('region', { name: 'Scheduled in this thread: 3' })).toBeTruthy();
  view.rerender(<Schedules snapshot={null} open />);
  expect(entries.isConnected).toBe(false);
  view.rerender(<Schedules snapshot={known} open />);
  expect(screen.getByRole('region', { name: 'Scheduled in this thread: 4' })).toBeTruthy();
});

test('the thread lists its schedules in Work', async () => {
  wide();
  renderApp('#task=t1');
  const work = within(await screen.findByRole('complementary', { name: 'Work' }));
  const list = within(await work.findByRole('region', { name: 'Scheduled in this thread: 4' }));
  expect(list.getByText('Once, after 1 hour')).toBeTruthy();
  expect(list.getByText('When the agent decides')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});
test('on a phone the schedule count opens Work and Esc returns to the thread', async () => {
  wide(390, 844);
  const { user } = renderApp('#task=t1');
  await user.click(await screen.findByRole('button', { name: /4 schedules/ }));
  const sheet = await screen.findByRole('dialog', { name: 'Work' });
  expect(await within(sheet).findByRole('region', { name: 'Scheduled in this thread: 4' })).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Work' })).toBeNull());
  expect(location.hash).toBe('#task=t1');
});

test('the page Context and usage returns to Work with the opener focused', async () => {
  wide();
  const { user } = renderApp('#task=t3');
  const work = within(await screen.findByRole('complementary', { name: 'Work' }));
  const head = { name: /^Context and usage / };
  await user.click(await work.findByRole('button', head));
  expect(await work.findByRole('region', { name: 'This thread' })).toBeTruthy();
  await user.click(work.getByRole('button', { name: 'Back' }));
  expect(work.queryByRole('region', { name: 'This thread' })).toBeNull();
  expect(document.activeElement).toBe(work.getByRole('button', head));
});

test('an unrecognised rule stays exact and the next run falls back to local time for an unknown zone', () => {
  render(
    <Schedules
      open
      snapshot={{
        ...known,
        entries: [{ id: '1', recurring: true, cron: '0 9 * * MON,WED', timezone: 'No/Such_Zone', next_run_at: next }],
      }}
    />,
  );
  expect(screen.getByText('Cron 0 9 * * MON,WED')).toBeTruthy();
  expect(screen.getByText('Next run ' + runTime(next))).toBeTruthy();
});
