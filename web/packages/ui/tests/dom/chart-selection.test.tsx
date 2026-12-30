// The chosen row is one for the card's chart and its table (src/components/Chart.tsx).
import { drawingOf, shapesOf } from './drawing';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { ChartCard } from '../../src/components/Chart';
import { DataTable } from '../../src/components/DataTable';
import { ascending, choose, ready } from './table';

const rowIds = ['before', 'after'];
const chart = {
  title: 'Retries',
  x: 'Stage',
  kind: 'bar' as const,
  labels: ['Test', 'Test'],
  series: [{ name: 'Seconds', values: [64, 29] }],
};
const saved = { ...chart, y: ['Seconds'], at: '2026-12-21T10:10:00Z' };

/** The boxes behind the drawing that mark the chosen category. */
const marks = (image: Element) => drawingOf(image)?.querySelector('svg')?.querySelectorAll('rect').length ?? 0;
const drawn = async () => {
  const image = await screen.findByRole('img');
  await waitFor(() => expect(shapesOf(image).length).toBeGreaterThan(0));
  return image;
};
const switchTo = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  await user.click(await screen.findByRole('button', { name: 'Chart tools' }));
  await user.click(await screen.findByRole('button', { name }));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
};

test('keyboard selection uses the original record after sorting identical labels and stays controlled', async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  const rows = chart.labels.map((label, id) => {
    const values = [label, chart.series[0].values[id]];
    return { id, values, cells: values };
  });
  const table = (ids: string[]) => (
    <DataTable
      columns={[{ name: 'Stage' }, { name: 'Time' }]}
      rows={rows}
      rowIds={ids}
      selectedId="before"
      onSelect={onSelect}
    />
  );
  const view = render(table(rowIds));
  await ready();
  await choose(user, 'Time', ascending);
  const [first, second] = screen.getAllByRole('button', { name: 'Test' });
  expect(second.getAttribute('aria-pressed')).toBe('true');
  first.focus();
  await user.keyboard('{Enter}');
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('after');
  expect(first.getAttribute('aria-pressed')).toBe('false');
  view.rerender(table(['before', 'before']));
  expect(screen.queryByRole('button', { name: 'Test' })).toBeNull();
});

test('a press on the drawing and the keyboard choose a row, and a selection keeps the zoom', async () => {
  const read = vi.spyOn(api, 'chart').mockResolvedValue({
    ...saved,
    labels: ['Lint', 'Build', 'Test', 'Scan', 'Ship'],
    series: [{ name: 'Seconds', values: [8, 12, 29, 41, 64] }],
  });
  const user = userEvent.setup();
  const ends = () => ['From', 'To'].map((name) => screen.getByRole('slider', { name }).getAttribute('aria-valuetext'));
  const tools = async () => {
    await user.click(screen.getByRole('button', { name: 'Chart tools' }));
    await screen.findByRole('slider', { name: 'From' });
  };
  const close = async () => {
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  const chosen = () =>
    screen
      .getAllByRole('button', { name: /^(Lint|Build|Test|Scan|Ship)$/ })
      .filter((row) => row.getAttribute('aria-pressed') === 'true')
      .map((row) => row.textContent);
  try {
    render(<ChartCard sessionId="alpha" callId="press" />);
    const image = await drawn();
    expect(marks(image)).toBe(0);
    // The middle of the drawing is the third category.
    const press = { button: 0, isPrimary: true, pointerId: 1, clientX: 260, clientY: 100 };
    fireEvent.pointerDown(image, press);
    fireEvent.pointerUp(image, press);
    await waitFor(() => expect(marks(image)).toBe(2));
    await switchTo(user, 'Table');
    expect(chosen()).toEqual(['Test']);
    await switchTo(user, 'Chart');

    const again = await drawn();
    await tools();
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    const zoomed = ends();
    expect(zoomed).not.toEqual(['Lint', 'Ship']);
    await close();
    // The category input of the drawing: what the keyboard and a screen reader use.
    const row = screen.getByRole('slider', { name: 'Chosen category' });
    expect(row.getAttribute('aria-valuetext')).toBe('Test: Seconds 29');
    fireEvent.change(row, { target: { value: '1' } });
    await waitFor(() => expect(row.getAttribute('aria-valuetext')).toBe('Build: Seconds 12'));
    expect(again.isConnected).toBe(true);
    await tools();
    expect(ends()).toEqual(zoomed);
    await close();
    await switchTo(user, 'Table');
    expect(chosen()).toEqual(['Build']);
  } finally {
    read.mockRestore();
  }
});

test('saved duplicate labels link by source position through the sorted table and reset in a new session', async () => {
  const read = vi.spyOn(api, 'chart').mockResolvedValue(saved);
  const user = userEvent.setup();
  const card = (sessionId: string) => <ChartCard sessionId={sessionId} callId="same-call" />;
  try {
    const view = render(card('alpha'));
    await drawn();
    // With nothing chosen, the first arrow key goes to the first row, the next one to the second.
    const row = screen.getByRole('slider', { name: 'Chosen category' });
    fireEvent.keyDown(row, { key: 'ArrowRight' });
    fireEvent.change(row, { target: { value: '1' } });
    await switchTo(user, 'Table');
    await ready();
    await choose(user, 'Seconds', ascending);
    const rows = screen.getAllByRole('button', { name: 'Test' });
    expect(rows[0].closest('tr')?.textContent).toBe('Test29');
    expect(rows[0].getAttribute('aria-pressed')).toBe('true');
    await user.click(rows[1]);
    await switchTo(user, 'Chart');
    const next = await drawn();
    expect(marks(next)).toBe(2);
    expect(screen.getByRole('slider', { name: 'Chosen category' }).getAttribute('aria-valuetext')).toBe(
      'Test: Seconds 64',
    );
    await switchTo(user, 'Table');
    expect(screen.getAllByRole('button', { name: 'Test' })[0].getAttribute('aria-pressed')).toBe('true');
    expect(read).toHaveBeenCalledTimes(1);
    // A fresh read clears the choice.
    view.rerender(card('beta'));
    await switchTo(user, 'Table');
    expect(screen.queryByRole('button', { name: 'Test', pressed: true })).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    read.mockRestore();
  }
});
