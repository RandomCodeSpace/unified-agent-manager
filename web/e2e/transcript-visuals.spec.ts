// Visuals in replies: Mermaid diagrams (the React Flow view and the Mermaid image), uam_chart cards, and what a reload brings back.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, send, startThread, test, threadState, toolResult } from './harness';
import { expectPinned, pageErrors, yolo } from './transcript-helpers';
import { systemText, useMockUtility } from './composer-helpers';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const COMMITS = {
  title: 'Commits per day',
  kind: 'bar',
  x: 'day',
  y: ['commits'],
  data: [
    { day: 'Mon', commits: 3 },
    { day: 'Tue', commits: 5 },
    { day: 'Wed', commits: 2 },
  ],
};

test('a Mermaid flowchart opens in the React Flow view, toggles to the Mermaid image and its code, and opens large', async ({
  page,
  project,
  model,
}) => {
  const errors = pageErrors(page);
  model.reply('draw a flow', 'A flow:\n\n```mermaid\ngraph TD; A[Start]-->|go| B{Ready?}\nB --> C[(Store)]\n```\n');
  await startThread(page, project, 'draw a flow');
  const conv = conversation(page);
  const view = conv.getByRole('group', { name: 'View' });
  await expect(view.getByRole('button', { name: 'Diagram' })).toHaveAttribute('aria-pressed', 'true', {
    timeout: 30_000,
  });
  const flow = conv.getByRole('figure', { name: 'Diagram' });
  for (const label of ['Start', 'Ready?', 'Store', 'go'])
    await expect(flow.getByText(label, { exact: true })).toBeVisible();
  // A node selected lights its edges; the label of an edge it does not touch dims.
  await flow.getByText('Store', { exact: true }).click();
  await expect(flow.locator('.flow-edge.is-hot')).toHaveCount(1);
  await expect(flow.locator('.flow-edge-label.is-dim')).toHaveText('go');
  // A dragged node takes its edges along, off ELK's route, until Reset layout puts it back.
  const store = await flow.locator('.react-flow__node', { hasText: 'Store' }).boundingBox();
  await page.mouse.move(store!.x + store!.width / 2, store!.y + store!.height / 2);
  await page.mouse.down();
  await page.mouse.move(store!.x + store!.width / 2 + 120, store!.y + store!.height / 2, { steps: 8 });
  await page.mouse.up();
  await flow.getByRole('button', { name: 'Reset layout' }).click();
  await expect(flow.getByRole('button', { name: 'Reset layout' })).toHaveCount(0);

  await view.getByRole('button', { name: 'Static' }).click();
  const diagram = conv.getByRole('img', { name: 'Diagram' });
  await expect(diagram).toBeVisible({ timeout: 30_000 });
  await expect(flow).toHaveCount(0);
  expect(await diagram.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
  await expect(page.locator('iframe[sandbox="allow-scripts"][src$="/diagram-frame.html"]')).toBeAttached();

  await view.getByRole('button', { name: 'Source' }).click();
  await expect(diagram).toHaveCount(0);
  await expect(conv.locator('pre')).toContainText('A[Start]-->|go| B{Ready?}');
  await view.getByRole('button', { name: 'Static' }).click();
  await expect(diagram).toBeVisible();

  await conv.getByRole('button', { name: 'Open diagram' }).click();
  const large = page.getByRole('dialog').or(page.getByRole('complementary', { name: 'Preview Diagram' }));
  await expect(large.getByRole('img', { name: 'Diagram' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(large).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a React Flow diagram fits its card again when the window narrows to a phone', async ({
  page,
  project,
  model,
}) => {
  const errors = pageErrors(page);
  model.reply(
    'draw a wide flow',
    'A flow:\n\n```mermaid\nflowchart LR\n  a[Browser] --> b[Sign-in proxy] --> c[uam web] --> d[Copilot CLI] --> e[Model API]\n```\n',
  );
  await startThread(page, project, 'draw a wide flow');
  const flow = conversation(page).getByRole('figure', { name: 'Diagram' });
  await expect(flow.getByText('Model API', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.setViewportSize({ width: 390, height: 844 });
  // Every node sits inside the card once the fit settles.
  await expect
    .poll(async () => {
      const card = (await flow.boundingBox())!;
      const boxes = await flow.locator('.react-flow__node').evaluateAll((nodes) =>
        nodes.map((n) => {
          const r = n.getBoundingClientRect();
          return { left: r.left, right: r.right };
        }),
      );
      return boxes.every((b) => b.left >= card.x - 1 && b.right <= card.x + card.width + 1);
    })
    .toBe(true);
  expect(errors).toEqual([]);
});

test('a state diagram opens in Mermaid and in React Flow through one Utility-model conversion, and one the model cannot convert falls back to Mermaid', async ({
  page,
  project,
  model,
  uam,
}) => {
  const errors = pageErrors(page);
  const restore = await useMockUtility(uam);
  try {
    const graph = {
      direction: 'TB',
      groups: [],
      nodes: [
        { id: 'Idle', label: 'Idle', kind: 'step', group: '' },
        { id: 'Busy', label: 'Busy', kind: 'decision', group: '' },
      ],
      edges: [{ from: 'Idle', to: 'Busy', label: 'start', dashed: false, thick: false, head: 'end' }],
    };
    let asked = 0;
    uam.scripts.push({
      match: { predicate: (req) => systemText(req).includes('You convert a Mermaid diagram') },
      response: (req) => {
        asked++;
        uam.served.push({ fixture: 'diagram graph', request: req });
        return {
          content: JSON.stringify(req).includes('stateDiagram') ? JSON.stringify(graph) : 'There is no graph here.',
        };
      },
    });
    uam.apply();
    model.reply('draw the states', 'States:\n\n```mermaid\nstateDiagram-v2\n  Idle --> Busy: start\n```\n');
    model.reply('draw a broken flow', 'Broken:\n\n```mermaid\ngraph TD; A-->\n```\n');
    await startThread(page, project, 'draw the states');
    const conv = conversation(page);
    const view = conv.getByRole('group', { name: 'View' });
    // Mermaid draws a state diagram's start marker and order, so it opens there; React Flow converts it on request.
    await expect(view.getByRole('button', { name: 'Static' })).toHaveAttribute('aria-pressed', 'true', {
      timeout: 30_000,
    });
    await expect(conv.getByRole('img', { name: 'Diagram' })).toBeVisible({ timeout: 30_000 });
    expect(asked).toBe(0);
    await view.getByRole('button', { name: 'Diagram' }).click();
    const flow = conv.getByRole('figure', { name: 'Diagram' });
    for (const label of ['Idle', 'Busy', 'start'])
      await expect(flow.getByText(label, { exact: true })).toBeVisible({ timeout: 60_000 });
    // Back and forth costs nothing more: the graph is kept per source.
    await view.getByRole('button', { name: 'Static' }).click();
    await view.getByRole('button', { name: 'Diagram' }).click();
    await expect(flow.getByText('Busy', { exact: true })).toBeVisible();
    expect(asked).toBe(1);

    // A flowchart neither Pele nor the model can read falls back to Mermaid, which says why it cannot draw it either; React Flow stays a click away.
    await send(page, 'draw a broken flow');
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(conv.getByText(/^Diagram view unavailable: \S/)).toBeVisible({ timeout: 60_000 });
    await expect(conv.getByText(/^Diagram could not be rendered: \S/)).toBeVisible({ timeout: 30_000 });
    await expect(conv.locator('pre', { hasText: 'graph TD; A-->' }).last()).toBeVisible();
    await expect(view.last().getByRole('button')).toHaveText(['Diagram', 'Static', 'Source']);
    await expect(view.last().getByRole('button', { name: 'Static' })).toHaveAttribute('aria-pressed', 'true');
    expect(asked).toBe(2);
    const log = (await uam.api('GET', '/api/utility')) as { calls: { purpose: string; valid?: boolean }[] };
    // Newest first: the broken flowchart's failed conversion, then the state diagram's.
    expect(log.calls.filter((c) => c.purpose === 'diagram-graph').map((c) => c.valid)).toEqual([false, true]);
  } finally {
    await restore();
  }
  expect(errors).toEqual([]);
});

test('a uam_chart card draws, shows its rows as a table, copies CSV, survives a reload and retries a failed read', async ({
  page,
  project,
  model,
}) => {
  model.toolRound(
    'chart the commits',
    [{ id: 'call_chart', name: 'uam_chart', arguments: COMMITS }],
    'Here is the chart.',
  );
  await startThread(page, project, 'chart the commits');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText('Here is the chart.')).toHaveCount(0);
  const card = conv.getByRole('figure', { name: 'Chart: Commits per day' });
  const drawn = card.locator('canvas, svg').first();
  await expect(drawn).toBeVisible();
  expect(
    await drawn.evaluate((el) => el.getBoundingClientRect().width * el.getBoundingClientRect().height),
  ).toBeGreaterThan(0);

  const tools = card.getByRole('button', { name: 'Chart tools' });
  await tools.click();
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  const rows = card.getByRole('region', { name: 'Rows of Commits per day' });
  await expect(rows.getByRole('row', { name: /Mon\s*3/ })).toBeVisible();
  await expect(rows.getByRole('row', { name: /Tue\s*5/ })).toBeVisible();
  await expect(rows.getByRole('row', { name: /Wed\s*2/ })).toBeVisible();
  // The tools stay open after Table; close them, then open them afresh.
  const copy = page.getByRole('button', { name: 'Copy CSV' });
  await page.keyboard.press('Escape');
  await expect(copy).toHaveCount(0);
  await page.mouse.move(0, 0);
  await tools.click();
  await copy.click();
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
  const csv = await page.evaluate(() => navigator.clipboard.readText());
  expect(csv.trim().split(/\r?\n/)).toEqual(['day,commits', 'Mon,3', 'Tue,5', 'Wed,2']);
  await page.getByRole('button', { name: 'Chart', exact: true }).click();
  await expect(rows).toHaveCount(0);
  await expect(drawn).toBeVisible();

  await page.reload();
  await expect(card.locator('canvas, svg').first()).toBeVisible();

  let failed = false;
  await page.route(/\/api\/sessions\/[^/]+\/chart\?/, (route) => {
    if (failed) return route.continue();
    failed = true;
    return route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'mock chart failure' }),
    });
  });
  await page.reload();
  const alert = conv.getByRole('alert').filter({ hasText: 'Could not load this chart:' });
  await expect(alert).toBeVisible();
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(card.locator('canvas, svg').first()).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test('a chart option the library rejects shows its reason in place, and the Thread carries on', async ({
  page,
  project,
  model,
}) => {
  const errors = pageErrors(page);
  model.toolRound(
    'chart something odd',
    [
      {
        id: 'call_odd',
        name: 'uam_chart',
        arguments: { title: 'Odd chart', kind: 'echarts', options: { series: [{ type: 'line', data: [1, 2, 3] }] } },
      },
    ],
    'after chart',
  );
  model.reply('carry on', 'Carried on fine.');
  await startThread(page, project, 'chart something odd');
  const conv = conversation(page);
  await expect(conv.getByText('after chart')).toBeVisible();
  await expect(conv.getByText(/^The chart could not be drawn: \S/)).toBeVisible();
  const card = conv.getByRole('figure', { name: 'Chart: Odd chart' });
  await card.getByRole('button', { name: 'Chart tools' }).click();
  await expect(page.getByRole('button', { name: 'Copy JSON' })).toBeVisible();
  await page.keyboard.press('Escape');

  await send(page, 'carry on');
  await expect(conv.getByText('Carried on fine.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(errors).toEqual([]);
});

test('a reload restores a finished rich conversation: table, diagram, code, chart and end line', async ({
  page,
  project,
  model,
}) => {
  model.reply(
    'rich turn one',
    [
      '| Name | Size |\n|---|---|\n| alpha | 1 |\n| beta | 2 |',
      '```mermaid\ngraph TD; A-->B\n```',
      '```go\nfunc main() {}\n```',
    ].join('\n\n'),
  );
  const readings = 'Mon: 3. Tue: 5. Wed: 2.';
  model.toolRound('rich turn two', [{ id: 'call_rich', name: 'uam_chart', arguments: COMMITS }], readings);
  await startThread(page, project, 'rich turn one');
  const conv = conversation(page);
  await expect(conv.getByRole('figure', { name: 'Diagram' }).getByText('A', { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'rich turn two');
  await expect(conv.getByRole('figure', { name: 'Chart: Commits per day' })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText(readings)).toHaveCount(0);
  await expect(conv.getByRole('button', { name: /^\S+\. Show this turn's details$/ }).last()).toBeVisible();

  await page.reload();
  await expect(conv.getByRole('row', { name: /alpha\s*1/ })).toBeVisible();
  await expect(conv.getByRole('row', { name: /beta\s*2/ })).toBeVisible();
  await expect(conv.getByRole('figure', { name: 'Diagram' }).getByText('B', { exact: true })).toBeAttached({
    timeout: 30_000,
  });
  await expect(conv.locator('pre', { hasText: 'func main() {}' })).toBeAttached();
  await expect(conv.getByRole('button', { name: 'Copy code' })).toHaveCount(2);
  await expect(conv.getByRole('figure', { name: 'Chart: Commits per day' })).toBeVisible();
  await expect(conv.getByText(readings)).toHaveCount(0);
  await expect(conv.getByRole('button', { name: /^\S+\. Show this turn's details$/ }).last()).toBeVisible();
  for (const prompt of ['rich turn one', 'rich turn two'])
    await expect(conv.getByText(prompt, { exact: true })).toHaveCount(1);
  await expectPinned(page);
  await conv
    .getByRole('button', { name: /Show this turn's details$/ })
    .last()
    .click();
  await expect(conv.getByText(readings)).toBeVisible();
});

test('uam_chart runs no command in Safe or Yolo mode and tells the agent to use its shell tool', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  const chart = (id: string, title: string, command: string) => ({
    id,
    name: 'uam_chart',
    arguments: { title, kind: 'bar', x: 'day', y: ['commits'], format: 'csv', command },
  });
  const rows = "printf 'day,commits\\nMon,3\\n'";
  model.toolRound(
    'chart in safe mode',
    [chart('call_safe', 'Safe commits', `touch ran-in-safe; ${rows}`)],
    'Safe refused it.',
  );
  model.toolRound(
    'chart in yolo mode',
    [chart('call_yolo', 'Yolo commits', `touch ran-in-yolo; ${rows}`)],
    'Yolo refused it.',
  );
  await startThread(page, project, 'chart in safe mode');
  const conv = conversation(page);
  await expect(conv.getByText('Safe refused it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await yolo(page, uam.api);
  await send(page, 'chart in yolo mode');
  await expect(conv.getByText('Yolo refused it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  for (const [id, file, title] of [
    ['call_safe', 'ran-in-safe', 'Safe commits'],
    ['call_yolo', 'ran-in-yolo', 'Yolo commits'],
  ]) {
    expect(toolResult(model, id)).toContain('uam_chart runs no commands. Run the command with your shell tool');
    expect(fs.existsSync(path.join(workdir, file))).toBe(false);
    await expect(conv.getByRole('figure', { name: `Chart: ${title}` })).toHaveCount(0);
  }
});

test('the Charts panel runs no command when it opens, and only a pin the owner made has Refresh', async ({
  page,
  project,
  model,
}) => {
  model.toolRound('chart to pin', [{ id: 'call_pin', name: 'uam_chart', arguments: COMMITS }], 'Ready to pin.');
  await startThread(page, project, 'chart to pin');
  const conv = conversation(page);
  await expect(conv.getByText('Ready to pin.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await conv
    .getByRole('figure', { name: 'Chart: Commits per day' })
    .getByRole('button', { name: 'Chart tools' })
    .click();
  await page.getByRole('button', { name: 'Pin to project' }).click();
  await page.getByRole('button', { name: 'Pin', exact: true }).click();

  // An older peer lists a stale command pin with no by_owner; the owner's pin says by_owner.
  const stale = new Date(Date.now() - 3 * 60 * 60_000).toISOString();
  const pin = (id: string, title: string, byOwner: boolean) => ({
    id,
    project_id: 'p',
    pinned_at: stale,
    at: stale,
    title,
    kind: 'bar',
    x: 'day',
    y: ['commits'],
    command: 'printf "day,commits\\nMon,3\\n"',
    format: 'csv',
    labels: ['Mon'],
    series: [{ name: 'commits', values: [3] }],
    ...(byOwner ? { by_owner: true } : {}),
  });
  await page.route(/\/api\/projects\/[^/]+\/charts$/, (route) =>
    route.fulfill({ json: { charts: [pin('legacy', 'Legacy pin', false), pin('owner', 'Owner pin', true)] } }),
  );
  const refreshes: string[] = [];
  await page.route(/\/api\/projects\/[^/]+\/charts\/[^/]+\/refresh$/, (route) => {
    refreshes.push(`${route.request().url().split('/').at(-2)} ${route.request().postData()}`);
    return route.fulfill({ json: { ...pin('owner', 'Owner pin', true), at: new Date().toISOString() } });
  });
  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: /^Pinned charts, \d+$/ }).click();
  const panel = page.getByRole('region', { name: /^Charts pinned to / });
  await expect(panel.getByRole('region', { name: 'Legacy pin' }).getByText(/^Snapshot, /)).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Refresh Legacy pin/ })).toHaveCount(0);
  await expect(panel.getByText('Opening this panel runs nothing.', { exact: false })).toBeVisible();
  await panel.getByRole('button', { name: /^Refresh Owner pin/ }).click();
  // Only the owner's click reached the server: opening the panel sent nothing.
  await expect.poll(() => refreshes).toEqual(['owner {}']);
});
