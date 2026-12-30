// Visuals in replies: Mermaid diagrams and uam_chart cards (both drawn by Nodaic), what a reload brings back, and
// that a hostile diagram or chart option gets nothing past the service's content policy.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { conversation, expect, send, startThread, test, threadState, toolResult, turnDetails } from './harness';
import { expectPinned, pageErrors, yolo } from './transcript-helpers';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

/** The drawing of a chart card, which is in the shadow root of its image. The first svg marks the chosen row. */
const chartImage = (card: Locator) => card.getByRole('img', { name: / points?$/ });
const chartDrawing = (card: Locator) => chartImage(card).locator('div svg');
async function expectDrawn(card: Locator) {
  const drawn = chartDrawing(card);
  await expect(drawn).toBeVisible();
  await expect(drawn.locator('path')).not.toHaveCount(0);
  const box = (await drawn.boundingBox())!;
  expect(box.width * box.height).toBeGreaterThan(0);
}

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

/** A drawn diagram: a live graph, or a picture. A screen reader hears its kind, its title and its number of steps. */
const drawings = (conv: Locator) => {
  const figure = conv.getByRole('figure');
  const name = /^(?:Flowchart|(?:Sequence|Class|State|Block) diagram|Data model|System context|Mind map|Schedule)\b/;
  return figure
    .getByRole('application', { name })
    .or(figure.getByRole('img', { name }))
    .or(figure.getByRole('group', { name }));
};
const NOT_DRAWN = /^The diagram could not be drawn: \S/;
const views = (conv: Locator) => conv.getByRole('radiogroup', { name: 'Show the diagram as' });

/**
 * How many of the reply's diagrams are drawn or refused with a reason. A card draws when its reader comes to it, so
 * each one is brought into the view first, long enough for the page to see it.
 */
async function walkDiagrams(page: Page) {
  const conv = conversation(page);
  await views(conv).evaluateAll(async (cards) => {
    // Refused diagrams may leave the DOM. Keep the other cards by identity as the list changes.
    for (const card of cards) {
      if (!card.isConnected) continue;
      card.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    }
  });
  return (await drawings(conv).count()) + (await conv.getByText(NOT_DRAWN).count());
}

test('a Mermaid flowchart draws in its card, shows and copies its source, and opens large', async ({
  page,
  project,
  model,
}) => {
  const errors = pageErrors(page);
  model.reply('draw a flow', 'A flow:\n\n```mermaid\ngraph TD; A[Start]-->|go| B{Ready?}\nB --> C[(Store)]\n```\n');
  await startThread(page, project, 'draw a flow');
  const conv = conversation(page);
  const view = views(conv);
  await expect(view.getByRole('radio', { name: 'Live' })).toBeChecked({ timeout: 30_000 });
  const flow = conv.getByRole('application', { name: 'Flowchart, 3 steps' });
  for (const label of ['Start', 'Ready?', 'Store', 'go'])
    await expect(flow.getByText(label, { exact: true })).toBeVisible();
  // The diagram is drawn in the page: no frame.
  await expect(page.locator('iframe')).toHaveCount(0);
  // A dragged node takes its edges along, until Reset layout puts it back.
  const stored = flow.getByRole('group', { name: 'Store, store' });
  await stored.click();
  await expect(flow.locator('g[data-far]')).toHaveCount(1);
  await expect(flow.locator('svg[data-far]')).toHaveText('go');
  await expect(flow.locator('g.nd-graph-edge:not([data-far])')).toHaveCount(1);
  await stored.scrollIntoViewIfNeeded();
  const store = (await stored.boundingBox())!;
  await page.mouse.move(store.x + store.width / 2, store.y + store.height / 2);
  await page.mouse.down();
  await page.mouse.move(store.x + store.width / 2 + 120, store.y + store.height / 2, { steps: 8 });
  await page.mouse.up();
  const reset = conv.getByRole('button', { name: 'Reset layout' });
  await reset.click();
  await expect(reset).toHaveCount(0);

  await view.getByRole('radio', { name: 'Picture' }).click();
  const picture = conv.getByRole('img', { name: 'Flowchart, 3 steps' });
  await expect(picture).toBeVisible();
  await expect(flow).toHaveCount(0);
  // The picture draws an edge label twice: once as its own backing.
  for (const label of ['Start', 'Ready?', 'Store'])
    await expect(picture.getByText(label, { exact: true })).toBeVisible();
  const edge = picture.getByText('go', { exact: true });
  await expect(edge).toHaveCount(2);
  await expect(edge.filter({ visible: true })).toBeVisible();

  await view.getByRole('radio', { name: 'Text' }).click();
  await expect(view.getByRole('radio', { name: 'Text' })).toBeChecked();
  await expect(picture).toHaveCount(0);
  await expect(conv.locator('pre')).toContainText('A[Start]-->|go| B{Ready?}');
  await conv.getByRole('button', { name: 'Copy the text of the diagram' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('A[Start]-->|go| B{Ready?}');
  await view.getByRole('radio', { name: 'Picture' }).click();
  await expect(picture).toBeVisible();

  const open = conv.getByRole('button', { name: 'Large view' });
  await open.click();
  const large = page.getByRole('dialog', { name: 'Flowchart' });
  const node = large.getByText('Store', { exact: true });
  const zoomIn = large.getByRole('button', { name: 'Zoom in' });
  await expect(zoomIn).toBeVisible();
  await expect(node).toBeVisible();
  const width = async () => (await node.boundingBox())?.width ?? 0;
  await expect.poll(width).toBeGreaterThan(0);
  const before = await width();
  await zoomIn.click();
  await expect.poll(width).toBeGreaterThan(before * 1.1);
  await page.keyboard.press('Escape');
  await expect(large).toHaveCount(0);
  await expect(open).toBeFocused();
  expect(errors).toEqual([]);
});

test('a wide diagram stays in its card on a phone, scrolls by keyboard, and opens inside the window', async ({
  page,
  project,
  model,
}) => {
  const errors = pageErrors(page);
  model.reply(
    'draw a wide flow',
    'A flow:\n\n```mermaid\nflowchart LR\n  a[Browser] --> b[Sign-in proxy] --> c[uam web] --> d[Copilot CLI] --> e[Model API] --> f[Usage ledger] --> g[Nightly report] --> h[Phone alert]\n```\n',
  );
  await startThread(page, project, 'draw a wide flow');
  const conv = conversation(page);
  const flow = conv.getByRole('application', { name: 'Flowchart, 8 steps' });
  await expect(flow.getByText('Phone alert', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(flow.getByText('Model API', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  const card = conv.getByRole('figure').filter({ has: page.getByRole('radiogroup', { name: 'Show the diagram as' }) });
  // Every node sits inside the card once the live graph fits itself again.
  const inside = async () => {
    const box = (await card.boundingBox())!;
    const nodes = await flow.getByRole('group').evaluateAll((all) =>
      all.map((n) => {
        const r = n.getBoundingClientRect();
        return { left: r.left, right: r.right };
      }),
    );
    return (
      box.x >= 0 &&
      box.x + box.width <= 390 &&
      nodes.length >= 8 &&
      nodes.every((n) => n.left >= box.x - 1 && n.right <= box.x + box.width + 1)
    );
  };
  await expect.poll(inside).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  // The picture is inside the card too.
  await views(conv).getByRole('radio', { name: 'Picture' }).click();
  const picture = conv.getByRole('img', { name: 'Flowchart, 8 steps' });
  await expect(picture).toBeVisible();
  await expect
    .poll(async () => {
      const [box, drawn] = [(await card.boundingBox())!, (await picture.boundingBox())!];
      return drawn.x >= box.x - 1 && drawn.x + drawn.width <= box.x + box.width + 1 && drawn.height > 0;
    })
    .toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await conv.getByRole('button', { name: 'Large view' }).click();
  const large = page.getByRole('dialog', { name: 'Flowchart' });
  await expect(large.getByRole('button', { name: 'Zoom in' })).toBeVisible();
  const box = (await large.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  await expect(large.getByText('Browser', { exact: true })).toBeVisible();
  // The keyboard moves the drawing.
  const drawing = large.getByRole('group', { name: 'Flowchart, 8 steps' });
  const at = async () => (await large.getByText('Browser', { exact: true }).boundingBox())!.x;
  const was = await at();
  await drawing.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(at).not.toBe(was);
  await large.getByRole('button', { name: 'Close' }).click();
  await expect(large).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('Mermaid draws the other types, and says why it cannot draw a broken one', async ({ page, project, model }) => {
  const errors = pageErrors(page);
  const sources = [
    'stateDiagram-v2\n  Idle --> Busy: start',
    'classDiagram\n  Animal <|-- Duck\n  Animal : +int age',
    'erDiagram\n  CUSTOMER ||--o{ ORDER : places',
    'C4Context\n  Person(owner, "Owner", "Uses it")\n  System(uam, "UAM", "Workspace")\n  Rel(owner, uam, "Uses")',
    'block-beta\n  columns 2\n  a["Client"] b["API"]\n  a --> b',
    'mindmap\n  root((UAM))\n    Threads\n    Projects',
    'sequenceDiagram\n  Owner->>UAM: ask',
    'gantt\n  dateFormat YYYY-MM-DD\n  section Work\n  Build :a1, 2026-01-01, 3d',
  ];
  model.reply('draw the types', sources.map((source) => `\`\`\`mermaid\n${source}\n\`\`\`\n`).join('\n'));
  model.reply('draw a broken flow', 'Broken:\n\n```mermaid\ngraph TD; A-->\n```\n');
  await startThread(page, project, 'draw the types');
  const conv = conversation(page);
  await expect.poll(() => walkDiagrams(page), { timeout: 60_000 }).toBe(sources.length);
  await expect(drawings(conv)).toHaveCount(sources.length);
  const state = conv.getByRole('figure').filter({ has: page.getByRole('img', { name: /^State diagram/ }) });
  const modes = views(state).getByRole('radio');
  await expect(modes).toHaveCount(2);
  await expect(modes.nth(0)).toHaveAccessibleName('Picture');
  await expect(modes.nth(0)).toBeChecked();
  await expect(modes.nth(1)).toHaveAccessibleName('Text');
  await expect(modes.nth(1)).not.toBeChecked();
  for (const drawing of await drawings(conv).all()) {
    const box = (await drawing.boundingBox())!;
    expect(box.width * box.height).toBeGreaterThan(0);
  }
  await expect(conv.getByText(NOT_DRAWN)).toHaveCount(0);

  await send(page, 'draw a broken flow');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText(NOT_DRAWN)).toBeVisible({ timeout: 30_000 });
  await expect(conv.locator('pre', { hasText: 'graph TD; A-->' }).last()).toBeVisible();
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
  await expectDrawn(card);

  const tools = card.getByRole('button', { name: 'Chart tools' });
  await tools.click();
  // A chart stays in its thread: the tools offer no pin to the project.
  await expect(page.getByRole('button', { name: 'Copy CSV' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Pin/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Table', exact: true }).click();
  const rows = card.getByRole('table', { name: 'Rows of Commits per day' });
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
  await expectDrawn(card);

  await page.reload();
  await expectDrawn(card);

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
  await expectDrawn(card);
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
        // A circle in a flow: the library throws while it draws.
        arguments: {
          title: 'Odd chart',
          kind: 'echarts',
          options: {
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
          },
        },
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
  const flow = conv.getByRole('application', { name: 'Flowchart, 2 steps' });
  await expect(flow.getByRole('group', { name: 'A', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'rich turn two');
  await expect(conv.getByRole('figure', { name: 'Chart: Commits per day' })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText(readings)).toHaveCount(0);
  await expect(turnDetails(page)).toBeVisible();
  await expect(turnDetails(page)).toHaveAccessibleName(/^\S+ ?\. (?:Show|Hide) this turn's details$/);

  await page.reload();
  await expect(conv.getByRole('row', { name: /alpha\s*1/ })).toBeVisible();
  await expect(conv.getByRole('row', { name: /beta\s*2/ })).toBeVisible();
  await expect(flow.getByRole('group', { name: 'B', exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(conv.locator('pre', { hasText: 'func main() {}' })).toBeAttached();
  await expect(conv.getByRole('button', { name: 'Copy code' })).toHaveCount(1);
  await expect(conv.getByRole('button', { name: 'Copy the text of the diagram' })).toHaveCount(1);
  await expect(conv.getByRole('figure', { name: 'Chart: Commits per day' })).toBeVisible();
  await expect(conv.getByText(readings)).toHaveCount(0);
  await expect(turnDetails(page)).toBeVisible();
  await expect(turnDetails(page)).toHaveAccessibleName(/^\S+ ?\. (?:Show|Hide) this turn's details$/);
  for (const prompt of ['rich turn one', 'rich turn two'])
    await expect(conv.getByText(prompt, { exact: true })).toHaveCount(1);
  await expectPinned(page);
  await conv
    .getByRole('button', { name: /this turn's details$/ })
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

/** Watches what a hostile visual must not do: run a script, leave the page, or break the content policy. */
async function watch(page: Page, origin: string) {
  const seen = { dialogs: [] as string[], requests: [] as string[], console: [] as string[] };
  page.on('dialog', (dialog) => {
    seen.dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  page.context().on('request', (request) => {
    const url = request.url();
    if (/^(data|blob):/.test(url)) return;
    if (new URL(url).origin !== origin || /\/(x|probe)(\.png)?$/.test(new URL(url).pathname)) seen.requests.push(url);
  });
  page.on('console', (message) => {
    // favicon.svg has a style of its own, which the service's policy refuses; no visual has a part in that.
    if (message.location().url.endsWith('/favicon.svg')) return;
    if (/Content Security Policy|Refused to/i.test(message.text())) seen.console.push(message.text());
  });
  await page.addInitScript(() => {
    const violations: string[] = [];
    Object.assign(window, { violations });
    addEventListener(
      'securitypolicyviolation',
      (event) => violations.push(`${event.violatedDirective} ${event.blockedURI}`),
      true,
    );
  });
  return seen;
}

/** Nothing of the hostile source is in the page as code, a handler, a picture or a style; also in shadow roots. */
async function expectClean(page: Page, seen: Awaited<ReturnType<typeof watch>>) {
  const conv = conversation(page);
  for (const selector of [
    'script',
    '[onerror], [onload], [onclick], [onmouseover]',
    'a[href^="javascript:" i], a[href^="data:" i]',
    'img[src="x"], img[src*="example."]',
    'image, iframe, object, embed',
    // Nodaic's own cards of a flowchart stand in a foreignObject; a drawing of the author's text has none.
    'svg[data-kind] foreignObject',
    'foreignObject :is(img, svg style, script)',
    'svg style',
    '[style*="url(" i]',
    '[fill*="example." i], [stroke*="example." i]',
    // The author's own colors.
    '[fill="#ff00ff" i], [stroke="#123456" i], [stroke="#fedcba" i]',
  ])
    await expect(conv.locator(selector), selector).toHaveCount(0);
  expect(await page.evaluate(() => (window as { pwned?: unknown }).pwned)).toBeUndefined();
  expect(await page.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual([]);
  expect(seen).toEqual({ dialogs: [], requests: [], console: [] });
}

const IMG = '<img src=x onerror=window.pwned=1>';
const SCRIPT = '<script>window.pwned=2</script>';
const INIT =
  '%%{init: {"themeCSS": "*{background:url(https://example.com/probe.png)}", "securityLevel": "loose", "fontFamily": "x;background:url(https://example.com/probe.png)"}}%%';

test('a hostile diagram runs nothing, loads nothing and leaves the reply readable', async ({
  page,
  project,
  model,
  uam,
}) => {
  const errors = pageErrors(page);
  const sources = [
    [
      INIT,
      'flowchart LR',
      `  a["${IMG}Alpha"] -->|"${SCRIPT}go"| b["Beta${SCRIPT}"]`,
      '  b --> c["<a href=https://example.com/label>Gamma</a>"]',
      '  click a "javascript:window.pwned=3"',
      '  click b "https://example.com/from-flow"',
      '  style a fill:#ff00ff,stroke:#123456',
      '  classDef bad fill:#ff00ff,stroke:red',
      '  class c bad',
      '  linkStyle 0 stroke:#fedcba',
    ],
    // url() in a style of a flowchart.
    [
      'flowchart LR',
      '  d[Delta] --> e[Epsilon]',
      '  style d fill:url(https://example.com/probe.png)',
      '  classDef bad fill:url(https://example.com/probe.png)',
      '  linkStyle 0 stroke:url(https://example.com/probe.png)',
    ],
    [INIT, 'sequenceDiagram', `  participant O as Owner${IMG}`, `  O->>UAM: asks ${SCRIPT}`],
    [
      'classDiagram',
      '  class Duck',
      '  class Animal',
      '  link Duck "javascript:window.pwned=4" "run"',
      '  link Animal "https://example.com/from-class" "read"',
      '  style Duck fill:url(https://example.com/probe.png)',
    ],
    [
      'stateDiagram-v2',
      '  [*] --> Ready',
      '  classDef bad fill:url(https://example.com/probe.png),background-image:url(https://example.com/probe.png)',
      '  class Ready bad',
    ],
  ];
  const seen = await watch(page, new URL(uam.url).origin);
  model.reply(
    'draw hostile diagrams',
    ['Before the diagrams.', ...sources.map((lines) => ['```mermaid', ...lines, '```'].join('\n')), 'After them.'].join(
      '\n\n',
    ),
  );
  await startThread(page, project, 'draw hostile diagrams');
  const conv = conversation(page);
  await expect(conv.getByText('After them.')).toBeVisible();
  // Each one is a drawing, or its source with the reason.
  await expect.poll(() => walkDiagrams(page), { timeout: 60_000 }).toBe(sources.length);
  await expect(conv.getByText('Before the diagrams.')).toBeAttached();
  for (const word of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Animal', 'Ready']) await expect(conv).toContainText(word);
  await expectClean(page, seen);

  // The large views too: the live graph and a drawing.
  const openers = conv.getByRole('button', { name: 'Large view', disabled: false });
  for (let i = 0; i < (await openers.count()); i++) {
    await openers.nth(i).click();
    const large = page.getByRole('dialog');
    await expect(large.locator('svg')).not.toHaveCount(0);
    await expect(large.locator('script, image, iframe, img, a[href^="javascript:" i], [onerror]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(large).toHaveCount(0);
  }
  await expectClean(page, seen);

  // A link of an author stays a link, only to the web, and nothing asks for it before a press. A flowchart has its
  // links in its picture, not in its live graph. The service's Referrer-Policy keeps the reader's address from the
  // other host.
  const linked = conv.getByRole('figure').filter({ hasText: 'Alpha' });
  await views(linked).getByRole('radio', { name: 'Picture' }).click();
  await expect(linked.getByRole('link')).toHaveCount(1);
  const links = await conv
    .locator('figure a:not([aria-label="React Flow attribution"])')
    .evaluateAll((all) => all.map((a) => a.getAttribute('href')));
  expect(links.sort()).toEqual(['https://example.com/from-class', 'https://example.com/from-flow']);
  expect((await page.request.get(uam.url)).headers()['referrer-policy']).toBe('no-referrer');
  expect(seen.requests).toEqual([]);

  // The watch is not blind: what the policy refuses is reported.
  await page.evaluate(() => {
    const probe = document.createElement('img');
    probe.src = 'http://example.invalid/refused.png';
    document.body.append(probe);
  });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { violations: string[] }).violations.length))
    .toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test('a link of a diagram opens beside UAM', async ({ page, project, model }) => {
  model.reply(
    'draw a link',
    'A link:\n\n```mermaid\nflowchart LR\n  a[Docs] --> b[End]\n  click a "https://example.com/from-flow"\n```\n',
  );
  await startThread(page, project, 'draw a link');
  const conv = conversation(page);
  // The live graph has no links of its own; the picture has them.
  await views(conv).getByRole('radio', { name: 'Picture' }).click({ timeout: 30_000 });
  const link = conv.locator('figure a');
  await expect(link).toHaveAttribute('href', 'https://example.com/from-flow');
  await expect(link).toHaveAttribute('target', '_blank');
});

test('a hostile chart option runs nothing and loads nothing', async ({ page, project, model, uam }) => {
  const errors = pageErrors(page);
  const options = {
    title: { text: `Title${IMG}` },
    tooltip: { trigger: 'axis', formatter: `${IMG}<a href="javascript:window.pwned=5">{b}</a>${SCRIPT}` },
    xAxis: { type: 'category', data: [`Mon${SCRIPT}`, `Tue${IMG}`] },
    yAxis: { type: 'value', name: IMG },
    series: [
      { type: 'bar', name: `First${IMG}`, data: [3, 5], label: { show: true, formatter: `${IMG}{c}` } },
      { type: 'line', name: `Second${SCRIPT}`, data: [2, 4] },
    ],
  };
  model.toolRound(
    'chart something hostile',
    [{ id: 'call_hostile', name: 'uam_chart', arguments: { title: `Hostile ${IMG}`, kind: 'echarts', options } }],
    'after the hostile chart',
  );
  const seen = await watch(page, new URL(uam.url).origin);
  await startThread(page, project, 'chart something hostile');
  const conv = conversation(page);
  await expect(conv.getByText('after the hostile chart')).toBeVisible();
  const card = conv.getByRole('figure', { name: /^Chart: Hostile/ });
  const hover = async () => {
    await expectDrawn(card);
    const image = chartImage(card);
    await image.scrollIntoViewIfNeeded();
    const box = (await image.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6);
    // The tooltip is drawn in the chart, as text.
    await expect.poll(() => chartDrawing(card).locator('text').count()).toBeGreaterThan(6);
  };
  await hover();
  await expectClean(page, seen);

  // The service refuses these keys; a saved chart that had them would still get nothing through the drawing.
  await page.route(/\/api\/sessions\/[^/]+\/chart\?/, async (route) => {
    const response = await route.fetch();
    const chart = (await response.json()) as { options: Record<string, unknown> };
    const picture = 'https://example.com/probe.png';
    chart.options = {
      ...options,
      title: { text: 'Saved', link: 'javascript:window.pwned=6', sublink: picture },
      tooltip: { renderMode: 'html', formatter: IMG, extraCssText: `background:url(${picture})` },
      graphic: [
        { type: 'image', style: { image: picture } },
        { type: 'text', style: { text: IMG } },
      ],
      toolbox: { show: true, feature: { saveAsImage: {}, dataView: {}, myTool: { icon: `image://${picture}` } } },
      backgroundColor: { image: picture },
      series: [
        {
          type: 'bar',
          name: IMG,
          data: [{ value: 3, symbol: `image://${picture}` }, 5],
          link: picture,
          itemStyle: { color: { image: picture } },
          label: { show: true, rich: { a: { backgroundColor: { image: picture } } } },
        },
        { type: 'line', name: 'x', symbol: `image://${picture}`, data: [2, 4] },
      ],
    };
    await route.fulfill({ response, json: chart });
  });
  await page.reload();
  // The saved option is the one that draws: its second series has a name of its own.
  await expect(card.getByRole('button', { name: 'x', exact: true })).toBeVisible();
  await hover();
  await expectClean(page, seen);
  await expect(conv.getByText('after the hostile chart')).toBeAttached();
  expect(errors).toEqual([]);
});
