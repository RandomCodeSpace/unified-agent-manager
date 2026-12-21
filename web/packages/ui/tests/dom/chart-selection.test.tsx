import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getInstanceByDom } from 'echarts/core';
import { expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { ChartCard, ChartImage } from '../../src/components/Chart';
import { DataTable } from '../../src/components/DataTable';

const rowIds = ['before', 'after'];
const chart = {
  title: 'Retries',
  x: 'Stage',
  kind: 'bar' as const,
  labels: ['Test', 'Test'],
  series: [{ name: 'Seconds', values: [64, 29] }],
};
const look = { width: 360, height: 200 };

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
  await user.click(screen.getByRole('button', { name: 'Sort or filter Time' }));
  await user.click(screen.getByRole('button', { name: 'Sort ascending' }));
  const [first, second] = screen.getAllByRole('button', { name: 'Test' });
  expect(second.getAttribute('aria-pressed')).toBe('true');
  first.focus();
  await user.keyboard('{Enter}');
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('after');
  expect(first.getAttribute('aria-pressed')).toBe('false');
  view.rerender(table(['before', 'before']));
  expect(screen.queryByRole('button', { name: 'Test' })).toBeNull();
});

test('a mapped series click reports the source ID and a selection update preserves zoom', async () => {
  const onSelect = vi.fn();
  const image = (selectedId: string) => (
    <ChartImage chart={chart} look={look} rowIds={rowIds} selectedId={selectedId} onSelect={onSelect} />
  );
  const view = render(image('after'));
  const host = screen.getByRole('img');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Zoom in on chart' })).toBeTruthy());
  const drawing = getInstanceByDom(host)!;
  drawing.dispatchAction({ type: 'dataZoom', start: 10, end: 90 });
  const set = vi.spyOn(drawing, 'setOption');
  const actions = vi.spyOn(drawing, 'dispatchAction');
  act(() => {
    drawing.trigger('click', { componentType: 'series', dataIndex: 0 });
  });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith('before');
  view.rerender(image('before'));
  expect(actions).toHaveBeenCalledWith({ type: 'highlight', dataIndex: 0, highlightKey: 'uam-row' });
  expect(set).not.toHaveBeenCalled();
  expect(drawing.getOption().dataZoom).toMatchObject([{ start: 10, end: 90 }]);
  view.rerender(image('removed'));
  expect(actions).toHaveBeenLastCalledWith({ type: 'downplay', dataIndex: 0, highlightKey: 'uam-row' });
});

test('saved duplicate labels link by source position through the sorted table and reset in a new session', async () => {
  const read = vi.spyOn(api, 'chart').mockResolvedValue({ ...chart, y: ['Seconds'], at: '2026-12-21T10:10:00Z' });
  const user = userEvent.setup();
  const card = (sessionId: string) => <ChartCard sessionId={sessionId} callId="same-call" />;
  const switchTo = async (name: string) => {
    await user.click(await screen.findByRole('button', { name: 'Chart tools' }));
    await user.click(await screen.findByRole('button', { name }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  try {
    const view = render(card('alpha'));
    const host = await screen.findByRole('img');
    await waitFor(() => expect(host.querySelector('svg path')).toBeTruthy());
    await act(async () => {
      getInstanceByDom(host)!.trigger('click', { componentType: 'series', dataIndex: 1 });
    });
    await switchTo('Table');
    await user.click(screen.getByRole('button', { name: 'Sort or filter Seconds' }));
    await user.click(screen.getByRole('button', { name: 'Sort ascending' }));
    const rows = screen.getAllByRole('button', { name: 'Test' });
    expect(rows[0].closest('tr')?.textContent).toBe('Test29');
    expect(rows[0].getAttribute('aria-pressed')).toBe('true');
    await user.click(rows[1]);
    await switchTo('Chart');
    const next = screen.getByRole('img');
    await waitFor(() => expect(next.querySelector('svg path[stroke-width="2"]')).toBeTruthy());
    await switchTo('Table');
    expect(screen.getAllByRole('button', { name: 'Test' })[0].getAttribute('aria-pressed')).toBe('true');
    expect(read).toHaveBeenCalledTimes(1);
    view.rerender(card('beta'));
    await switchTo('Table');
    expect(screen.queryByRole('button', { name: 'Test', pressed: true })).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    read.mockRestore();
  }
});
