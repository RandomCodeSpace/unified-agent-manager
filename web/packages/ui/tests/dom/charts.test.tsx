// The chart card: what UAM does around Nodaic's charts (src/components/Chart.tsx).
import { drawingOf, shapesOf, textsOf } from './drawing';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test, vi } from 'vitest';
import { api, ApiError, type Chart } from '../../src/api';
import { ChartCard } from '../../src/components/Chart';
import { openTask, wide, withMouse } from './render';
import { ascending, choose, ready } from './table';

const option = (title: string, options: unknown): Chart => ({
  title,
  kind: 'echarts',
  x: '',
  y: [],
  labels: [],
  series: [],
  at: '2026-10-03T12:00:00Z',
  options: options as Chart['options'],
});

/** The drawing of a card that has drawn: it has shapes, and it gives no fault. */
async function drawn(figure: ReturnType<typeof within>) {
  const image = await figure.findByRole('img');
  await waitFor(() => expect(shapesOf(image).length).toBeGreaterThan(0));
  return image;
}

const tool = async (user: ReturnType<typeof userEvent.setup>, figure: ReturnType<typeof within>) => {
  await user.click(figure.getByRole('button', { name: 'Chart tools' }));
  return within(await screen.findByRole('dialog', { name: 'Chart tools' }));
};
const closed = () => waitFor(() => expect(screen.queryByRole('dialog', { name: 'Chart tools' })).toBeNull());

describe('charts', () => {
  test('one header tool button opens by touch, hover and keyboard without redrawing or fetching', async () => {
    const chart: Chart = {
      title: 'Trend',
      kind: 'line',
      x: 'day',
      y: [],
      at: '2026-10-04T12:00:00Z',
      labels: Array.from({ length: 21 }, (_, i) => `day ${i}`),
      series: [{ name: 'commits', values: Array.from({ length: 21 }, (_, i) => i) }],
    };
    const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
    const user = withMouse(userEvent.setup());
    try {
      render(
        <>
          <ChartCard sessionId="chart-task" callId="trend" />
          <button>Outside</button>
        </>,
      );
      const figure = within(await screen.findByRole('figure', { name: 'Chart: Trend' }));
      const image = await drawn(figure);
      expect(figure.getAllByRole('button')).toHaveLength(1);
      const trigger = figure.getByRole('button', { name: 'Chart tools' });
      const element = drawingOf(image)!.querySelector('div svg');
      expect(element).toBeTruthy();
      await user.pointer([{ keys: '[TouchA>]', target: trigger }, { keys: '[/TouchA]' }]);
      const tools = within(await screen.findByRole('dialog', { name: 'Chart tools' }));
      expect(tools.getByRole('button', { name: 'Table', exact: true })).toBeTruthy();
      expect(tools.getByRole('button', { name: 'Copy CSV' })).toBeTruthy();
      const from = await tools.findByRole('slider', { name: 'From' });
      const to = tools.getByRole('slider', { name: 'To' });
      const range = () => [from.getAttribute('aria-valuetext'), to.getAttribute('aria-valuetext')];
      expect(range()).toEqual(['day 0', 'day 20']);
      // A native range: happy-dom does not move it with the arrow keys (Nodaic's browser test does).
      fireEvent.change(from, { target: { value: '1' } });
      expect(range()).toEqual(['day 1', 'day 20']);
      await user.click(tools.getByRole('button', { name: 'Show all' }));
      expect(range()).toEqual(['day 0', 'day 20']);
      // The controls in the popover move the card's drawing.
      expect(textsOf(image)).toContain('day 0');
      await user.click(tools.getByRole('button', { name: 'Zoom in' }));
      expect(range()).not.toEqual(['day 0', 'day 20']);
      await waitFor(() => expect(textsOf(image)).not.toContain('day 0'));
      await user.click(tools.getByRole('button', { name: 'Zoom out' }));
      expect(range()).toEqual(['day 0', 'day 20']);
      await user.click(tools.getByRole('button', { name: 'Zoom in' }));
      await user.click(tools.getByRole('button', { name: 'Show all' }));
      expect(range()).toEqual(['day 0', 'day 20']);
      await waitFor(() => expect(textsOf(image)).toContain('0'));
      await user.keyboard('{Escape}');
      await closed();
      expect(document.activeElement).toBe(trigger);
      await user.hover(trigger);
      await screen.findByRole('dialog', { name: 'Chart tools' });
      await user.click(screen.getByRole('button', { name: 'Outside' }));
      await closed();
      trigger.focus();
      await user.keyboard('{Enter}');
      await screen.findByRole('dialog', { name: 'Chart tools' });
      expect(figure.getByRole('img')).toBe(image);
      expect(drawingOf(image)!.querySelector('div svg')).toBe(element);
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  });

  test('a heatmap has a sortable table of its category labels and values without another request', async () => {
    const chart = option('Activity by day and hour', {
      xAxis: { type: 'category', name: 'Day', data: ['Mon', 'Tue'] },
      yAxis: { type: 'category', name: 'Hour', data: ['09:00'] },
      visualMap: { min: 0, max: 12 },
      series: [
        {
          type: 'heatmap',
          name: 'Count',
          data: [
            [0, 0, 12],
            [1, 0, 0],
          ],
        },
      ],
    });
    const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
    const user = withMouse(userEvent.setup());
    try {
      render(<ChartCard sessionId="chart-task" callId="heatmap" />);
      const figure = within(await screen.findByRole('figure', { name: 'Chart: Activity by day and hour' }));
      await user.click((await tool(user, figure)).getByRole('button', { name: 'Table', exact: true }));
      expect(figure.queryByRole('img')).toBeNull();
      await ready();
      const table = within(figure.getByRole('table'));
      expect(table.getByRole('columnheader', { name: /Day/ })).toBeTruthy();
      expect(table.getByRole('rowheader', { name: 'Mon' })).toBeTruthy();
      expect(table.getByText('0')).toBeTruthy();
      await choose(user, 'Count', ascending, table);
      expect(table.getAllByRole('rowheader')[0].textContent).toBe('Tue');
      await user.click((await tool(user, figure)).getByRole('button', { name: 'Chart', exact: true }));
      expect(figure.queryByRole('table')).toBeNull();
      expect(figure.getByRole('img')).toBeTruthy();
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  });

  test('a saved chart with malformed zoom entries still draws its data', async () => {
    const chart = option('Saved pie', JSON.parse('{"series":[{"type":"pie","data":[1]}],"dataZoom":[null]}'));
    const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
    const user = withMouse(userEvent.setup());
    try {
      render(<ChartCard sessionId="chart-task" callId="saved-pie" />);
      const figure = within(await screen.findByRole('figure', { name: 'Chart: Saved pie' }));
      expect((await drawn(figure)).getAttribute('aria-label')).toBe('Pie chart: Saved pie, 1 point');
      await user.click((await tool(user, figure)).getByRole('button', { name: 'Table', exact: true }));
      expect(within(figure.getByRole('table')).getByText('1', { selector: 'td, th, td *' })).toBeTruthy();
    } finally {
      read.mockRestore();
    }
  });

  test('an advanced chart renders its series and exposes original JSON without an empty row table', async () => {
    const chart = option('Files by language', {
      series: [
        {
          type: 'pie',
          data: [
            { name: 'Go', value: 8 },
            { name: 'TypeScript', value: 5 },
          ],
        },
      ],
    });
    const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
    const user = withMouse(userEvent.setup());
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    try {
      render(<ChartCard sessionId="chart-task" callId="pie" />);
      const figure = within(await screen.findByRole('figure', { name: 'Chart: Files by language' }));
      await drawn(figure);
      expect(figure.queryByText(/0 rows/)).toBeNull();
      expect(figure.queryByRole('group', { name: 'Zoom' })).toBeNull();
      const tools = await tool(user, figure);
      // A pie has nothing to zoom: its buttons do nothing.
      for (const name of ['Zoom in', 'Zoom out', 'Show all'])
        expect((tools.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
      expect(tools.queryByRole('slider')).toBeNull();
      await user.click(tools.getByRole('button', { name: 'Copy JSON' }));
      expect(copy).toHaveBeenCalledWith(JSON.stringify(chart.options, null, 2));
      await user.click(tools.getByRole('button', { name: 'Table', exact: true }));
      const table = within(figure.getByRole('table'));
      expect(table.getByRole('rowheader', { name: 'Go' })).toBeTruthy();
      expect(table.getByText('8')).toBeTruthy();
      expect(table.getAllByRole('rowheader')).toHaveLength(2);
    } finally {
      read.mockRestore();
      copy.mockRestore();
    }
  });

  test('a chart without a table of its own shows its data as JSON', async () => {
    const chart = option('Flights', {
      xAxis: {},
      yAxis: {},
      series: [
        {
          type: 'lines',
          coordinateSystem: 'cartesian2d',
          data: [
            {
              coords: [
                [1, 2],
                [3, 4],
              ],
            },
          ],
        },
      ],
    });
    const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
    const user = withMouse(userEvent.setup());
    try {
      render(<ChartCard sessionId="chart-task" callId="lines" />);
      const figure = within(await screen.findByRole('figure', { name: 'Chart: Flights' }));
      const tools = await tool(user, figure);
      expect(tools.queryByRole('button', { name: 'Table' })).toBeNull();
      await user.click(tools.getByRole('button', { name: 'Data' }));
      expect(figure.getByRole('group', { name: 'Data for Flights' }).textContent).toContain('"type": "lines"');
      expect(figure.queryByRole('table')).toBeNull();
    } finally {
      read.mockRestore();
    }
  });

  test('a chart the drawing library rejects says why, and its data still opens', async () => {
    // A circle in a flow: ECharts throws while it draws.
    const chart = option('Spend by day', {
      series: [
        {
          type: 'sankey',
          data: [{ name: 'a' }, { name: 'b' }],
          links: [
            { source: 'a', target: 'b', value: 1 },
            { source: 'b', target: 'a', value: 1 },
          ],
        },
      ],
    });
    const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
    const user = withMouse(userEvent.setup());
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    try {
      render(<ChartCard sessionId="chart-task" callId="broken" />);
      const figure = within(await screen.findByRole('figure', { name: 'Chart: Spend by day' }));
      expect((await figure.findByText(/^The chart could not be drawn: .+/)).textContent).toBeTruthy();
      const tools = await tool(user, figure);
      await user.click(tools.getByRole('button', { name: 'Copy JSON' }));
      expect(copy).toHaveBeenCalledWith(JSON.stringify(chart.options, null, 2));
      await user.click(tools.getByRole('button', { name: 'Table', exact: true }));
      expect(within(figure.getByRole('table')).getAllByRole('row')).toHaveLength(3);
    } finally {
      read.mockRestore();
      copy.mockRestore();
    }
  });

  test('a chart whose read failed says so and reads it again on Retry', async () => {
    const chart: Chart = {
      title: 'Sales',
      kind: 'bar',
      x: 'region',
      y: [],
      at: '2026-10-04T12:00:00Z',
      labels: ['North'],
      series: [{ name: 'total', values: [1] }],
    };
    const read = vi.spyOn(api, 'chart').mockRejectedValueOnce(new Error('injected failure')).mockResolvedValue(chart);
    const user = withMouse(userEvent.setup());
    try {
      render(<ChartCard sessionId="chart-task" callId="sales" />);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Could not load this chart: injected failure');
      await user.click(within(alert).getByRole('button', { name: 'Retry' }));
      expect(await screen.findByRole('figure', { name: 'Chart: Sales' })).toBeTruthy();
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls[1].slice(0, 2)).toEqual(['chart-task', 'sales']);
    } finally {
      read.mockRestore();
    }
  });

  test('a chart that is gone says that it is no longer kept, with nothing to retry', async () => {
    const read = vi.spyOn(api, 'chart').mockRejectedValue(new ApiError(404, 'chart not found'));
    try {
      render(<ChartCard sessionId="chart-task" callId="gone" />);
      expect(await screen.findByText('This chart is no longer kept.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(screen.queryByRole('figure')).toBeNull();
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      read.mockRestore();
    }
  });

  test('series controls toggle the actual drawing and keep their names available to the keyboard', async () => {
    const { user } = await openTask('t-chart');
    const figure = within(await screen.findByRole('figure', { name: 'Chart: Changes per week, by area' }));
    const image = await drawn(figure);
    const legend = within(figure.getByRole('group', { name: 'Series' }));
    const control = legend.getByRole('button', { name: 'web' });
    expect(control.getAttribute('aria-pressed')).toBe('true');
    const whole = shapesOf(image);
    await user.click(control);
    expect(control.getAttribute('aria-pressed')).toBe('false');
    await waitFor(() => expect(shapesOf(image)).not.toEqual(whole));
    control.focus();
    await user.keyboard('{Enter}');
    expect(control.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(shapesOf(image)).toEqual(whole));
    // Each series has its button. The legend is one Tab stop, and the arrow keys reach each of them.
    const keys = legend.getAllByRole('button');
    expect(keys).toHaveLength(4);
    expect(keys.filter((button) => button.tabIndex === 0)).toEqual([control]);
    for (const next of [...keys.slice(keys.indexOf(control) + 1), ...keys.slice(0, keys.indexOf(control) + 1)]) {
      await user.keyboard(next === keys[0] ? '{Home}' : '{ArrowRight}');
      expect(document.activeElement).toBe(next);
    }
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(keys[3]);
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(keys[2]);
    // Tab comes back to the key that had the focus last, and then leaves the legend.
    expect(keys.filter((button) => button.tabIndex === 0)).toEqual([keys[2]]);
    await user.tab();
    expect(legend.queryAllByRole('button')).not.toContain(document.activeElement);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(keys[2]);
    // The legend belongs to the drawing: Table view has none.
    await user.click((await tool(user, figure)).getByRole('button', { name: 'Table', exact: true }));
    expect(figure.queryByRole('group', { name: 'Series' })).toBeNull();
  });

  test('the legend of an option is a row of keyboard toggles, and a hidden series stays hidden', async () => {
    const chart = option('Spend by model', {
      legend: { top: 0 },
      xAxis: { type: 'category', data: ['a', 'b'] },
      yAxis: { type: 'value' },
      series: [
        { type: 'line', name: 'opus', data: [1, 2] },
        { type: 'line', name: 'astra', data: [2, 1] },
      ],
    });
    const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
    const user = withMouse(userEvent.setup());
    try {
      render(<ChartCard sessionId="chart-task" callId="legend" />);
      const figure = within(await screen.findByRole('figure', { name: 'Chart: Spend by model' }));
      const image = await drawn(figure);
      const astra = figure.getByRole('button', { name: 'astra' });
      expect(astra.getAttribute('aria-pressed')).toBe('true');
      const whole = shapesOf(image);
      astra.focus();
      await user.keyboard(' ');
      expect(astra.getAttribute('aria-pressed')).toBe('false');
      await waitFor(() => expect(shapesOf(image)).not.toEqual(whole));
      // The popover stays open over the switch from chart to table and back.
      const tools = await tool(user, figure);
      await user.click(tools.getByRole('button', { name: 'Table', exact: true }));
      await user.click(tools.getByRole('button', { name: 'Chart', exact: true }));
      expect(figure.getByRole('button', { name: 'astra' }).getAttribute('aria-pressed')).toBe('false');
    } finally {
      read.mockRestore();
    }
  });

  test('a name with HTML stays text in the legend and the drawing', async () => {
    const name = '<img src=x onerror=alert(1)>';
    const chart: Chart = {
      title: name,
      kind: 'bar',
      x: 'day',
      y: [],
      at: '2026-10-04T12:00:00Z',
      labels: [name],
      series: [
        { name, values: [2] },
        { name: 'plain', values: [3] },
      ],
    };
    const read = vi.spyOn(api, 'chart').mockResolvedValue(chart);
    try {
      const view = render(<ChartCard sessionId="chart-task" callId="html" />);
      const figure = within(await screen.findByRole('figure', { name: `Chart: ${name}` }));
      const image = await drawn(figure);
      expect(figure.getByRole('button', { name })).toBeTruthy();
      await waitFor(() => expect(textsOf(image).join('')).toContain('<img'));
      expect(drawingOf(image)!.querySelector('img, image, script')).toBeNull();
      expect(view.container.querySelector('img, script')).toBeNull();
    } finally {
      read.mockRestore();
    }
  });

  test('a chart call shows its card, and its rows as a table', async () => {
    wide();
    const { user } = await openTask('t-chart');
    const card = within(await screen.findByRole('figure', { name: 'Chart: Lines of code per file type' }));
    expect(card.getByText(/6 rows ·/)).toBeTruthy();
    expect(card.queryByText(/the agent gave/)).toBeNull();
    // A chart of an earlier version says that a command made it, without the code.
    expect(card.queryByText(/git ls-files/)).toBeNull();
    expect(card.getByText(/From a command/)).toBeTruthy();

    await user.click(card.getByRole('button', { name: 'Chart tools' }));
    const tools = within(await screen.findByRole('dialog', { name: 'Chart tools' }));
    await user.click(tools.getByRole('button', { name: 'Table' }));
    const rows = within(await card.findByRole('table', { name: 'Rows of Lines of code per file type' }));
    expect(rows.getByRole('rowheader', { name: 'go' })).toBeTruthy();
    expect(rows.getByText('41,280')).toBeTruthy();
  });
});
