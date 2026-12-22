// What a message offers: Copy message, links that leave the app, rich blocks from exact Markdown shapes,
// the turn's steps (thoughts and tool calls) in the details under its end line, and a message too long to keep whole.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { conversation, expect, send, startThread, test, threadState } from './harness';
import { yolo } from './transcript-helpers';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('Copy message copies a message and the reply as written, and a link opens outside the app', async ({
  page,
  project,
  model,
  context,
}) => {
  const reply = 'Here is **bold**, `code` and [the docs](http://127.0.0.1:9/docs).\n\n- item one\n- item two';
  model.reply('copy **this** prompt', reply);
  const url = await startThread(page, project, 'copy **this** prompt');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.locator('[data-reply] strong')).toHaveText('bold');

  // The user's message: rendered as Markdown, copied as typed.
  const mine = conv.getByText('this', { exact: true });
  await expect(mine).toHaveJSProperty('tagName', 'STRONG');
  await mine.hover();
  await conv.getByRole('button', { name: 'Copy message' }).first().click();
  await expect(conv.getByRole('button', { name: 'Copied' })).toHaveCount(1);
  expect(await clipboard(page)).toBe('copy **this** prompt');

  // The end line copies the reply that ends the turn, its Markdown as written.
  const took = conv.locator('[data-turn-end]').last();
  await took.hover();
  const copyReply = conv.getByRole('button', { name: 'Copy message' }).last();
  await copyReply.click();
  await expect(conv.getByRole('button', { name: 'Copied' }).last()).toBeVisible();
  expect(await clipboard(page)).toBe(reply);

  // A link opens in a new tab with no way back to the app's window; the app stays where it was.
  const link = conv.getByRole('link', { name: 'the docs' });
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
  // Nothing listens there: the new tab gets a stand-in page, so the case stays on loopback.
  await context.route('http://127.0.0.1:9/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<title>Outside</title>' }),
  );
  const popup = context.waitForEvent('page');
  await link.click();
  const opened = await popup;
  await expect(opened).toHaveTitle('Outside');
  expect(opened.url()).toBe('http://127.0.0.1:9/docs');
  expect(await opened.evaluate(() => window.opener)).toBeNull();
  expect(page.url()).toBe(url);
  await opened.close();
});

test('rich blocks render from exact Markdown shapes, and a list that breaks its shape stays a list', async ({
  page,
  project,
  model,
}) => {
  model.reply(
    'show rich blocks',
    [
      '> [!WARNING]\n> The cache is stale.',
      '- **Branch:** `main`\n- **Owner:** the web team\n- **SDK:** v1.0.26 → v1.0.28',
      'Stats:',
      '- **Memory:** 742 MB\n- **Coverage:** 81%\n- **Time:** 1.2 s',
      '1. **Build** the binary\n2. **Deploy** it',
      'Tasks:',
      '- [x] write\n- [x] test\n- [ ] ship',
      'Checks:',
      '- ✅ Go tests\n- ❌ Sonar gate\n- ⚠️ Not tried live',
      'Findings:',
      '- **Medium:** retry has no cap\n- **High:** token in the log\n- **Low:** typo',
      'Risks:',
      '- **Medium — Negative sale amounts** (`inventory.py:25`): `sell` accepts a negative amount.\n- **Low — Duplicate SKU overwrites**: `add` replaces an item.',
      '| Severity | Risk |\n| --- | --- |\n| High | `restock` accepts a negative amount |\n| Low | money uses float |',
      'Timeline:',
      '- **2026-10-05 — `6b37ea6`:** Seeded the repository.\n- **2026-11-30 — `11d11bd`:** Added the probe test.',
      '**Pros**\n- no new dependency\n\n**Cons**\n- needs exact titles',
      'Files:',
      '- `src/a.ts` (+4 -6)\n- `src/longer-name.ts` (+18 -3)\n- `DESIGN.md`',
      'Plain:',
      '- **Label:** one\n- plain item',
    ].join('\n\n'),
  );
  await startThread(page, project, 'show rich blocks');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const reply = conv.locator('[data-reply]');

  // An alert is a titled callout, its marker gone.
  const note = reply.getByRole('note');
  await expect(note).toHaveAttribute('data-callout', 'warning');
  await expect(note).toHaveText(/^\s*Warning\s+The cache is stale\.\s*$/);
  await expect(reply).not.toContainText('[!WARNING]');

  // Bold labels make a label/value grid; a version change stays as written (only a change of figures in one unit shows old and new); short figures with units stay a grid.
  const [facts, stats] = [reply.locator('dl').nth(0), reply.locator('dl').nth(1)];
  await expect(facts.locator('dt')).toHaveText(['Branch', 'Owner', 'SDK']);
  await expect(facts.locator('dd').nth(0)).toHaveText('main');
  await expect(facts.locator('dd').nth(2)).toHaveText('v1.0.26 → v1.0.28');
  await expect(facts.locator('dd').nth(2).locator('del')).toHaveCount(0);
  await expect(stats).toHaveClass('md-facts');
  await expect(stats.locator('dd')).toHaveText(['742 MB', '81%', '1.2 s']);

  // A numbered list of bold leads is a step list.
  await expect(reply.locator('ol.md-steps > li')).toHaveCount(2);
  // A reply keeps the author's checkmarks. Only the native Todo tracks progress.
  await expect(reply.locator('.task-list-item')).toHaveText(['write, done', 'test, done', 'ship, to do']);
  await expect(reply.getByRole('progressbar')).toHaveCount(0);
  // Status marks: in the order written, each mark said in words; three rows read at a glance, so no count line.
  await expect(reply.locator('ul.md-status > li')).toHaveText([
    'Go tests, passed',
    'Sonar gate, failed',
    'Not tried live, warning',
  ]);
  await expect(reply.locator('.md-counts')).toHaveCount(0);
  // Severity labels: in the order written; a bold lead that opens with the level is a row too, the rest of it bold.
  await expect(reply.locator('ul.md-severity').nth(0).locator('li .md-level')).toHaveText(['Medium:', 'High:', 'Low:']);
  const risks = reply.locator('ul.md-severity').nth(1).locator('li');
  await expect(risks.locator('.md-level')).toHaveText(['Medium:', 'Low:']);
  await expect(risks.locator('strong')).toHaveText(['Negative sale amounts', 'Duplicate SKU overwrites']);
  // A Severity column takes the same tones.
  await expect(reply.locator('td span.text-error')).toHaveText('High');
  await expect(reply.locator('td span.text-muted')).toHaveText('Low');
  // Dated items and Pros/Cons read as written: no rail, no grid, no columns.
  await expect(reply.locator('.md-timeline, .md-pair, time')).toHaveCount(0);
  await expect(reply.locator('li', { hasText: 'Seeded the repository.' })).toHaveText(
    '2026-10-05 — 6b37ea6: Seeded the repository.',
  );

  // Every block spans the reading width, with one shared width for the rows in each list, so the hairlines and
  // counts line up at its edge.
  const blocks = reply.locator('.md-steps');
  await expect(blocks).toHaveCount(1);
  const width = await reply
    .locator('ul.md-severity')
    .first()
    .evaluate((el) => el.clientWidth);
  for (const block of await blocks.all()) {
    expect(await block.evaluate((el) => el.clientWidth)).toBe(width);
    const widths = await block.locator(':scope > li').evaluateAll((rows) => rows.map((row) => row.clientWidth));
    expect(new Set(widths).size).toBeLessThanOrEqual(1);
  }

  // One item without the shape keeps the whole list as written.
  const plain = reply.locator('ul').filter({ hasText: 'plain item' });
  await expect(plain.locator('li')).toHaveText(['Label: one', 'plain item']);
  await expect(reply.locator('dl')).toHaveCount(2);
});

test('desktop prompts align right and replies and tables fill the chat; LaTeX is typeset and prices stay text', async ({
  page,
  project,
  model,
}) => {
  const sentence = 'The cache keeps every reply it renders so a long reading session stays fast on a wide screen. ';
  model.reply(
    'show measure and math',
    [
      sentence.repeat(6).trim(),
      `| Step | Note |\n| --- | --- |\n| one | ${sentence.repeat(3).trim()} |`,
      'The roots are\n\n$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\n$$\n\nand Euler wrote \\(e^{i\\pi} + 1 = 0\\). It costs $5 and $10.',
    ].join('\n\n'),
  );
  // Typesetting stays within the page's Content Security Policy: no console error for an inline style. The favicon,
  // which openHome opens as a page, has a style element of its own.
  const refused: string[] = [];
  page.on('console', (m) => {
    if (
      m.type() === 'error' &&
      m.text().includes('Content Security Policy') &&
      !m.location().url.endsWith('/favicon.svg')
    )
      refused.push(m.text());
  });
  await page.setViewportSize({ width: 1920, height: 900 });
  await startThread(page, project, 'show measure and math');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const reply = conv.locator('[data-reply]');

  const paragraph = reply.locator('.md > p').first();
  const table = reply.locator('table').first();
  const [text, wide] = await paragraph.evaluate((p) => [
    p.getBoundingClientRect().width,
    (p.parentElement as HTMLElement).clientWidth,
  ]);
  // Full width is the default: on a wide screen the paragraph spans the whole pane, with no measure holding it short.
  expect(wide).toBeGreaterThan(1000);
  expect(text).toBeGreaterThanOrEqual(wide - 1);
  const bubble = conv.locator('.bg-bubble').first();
  const left = (await paragraph.boundingBox())!.x;
  const prompt = (await bubble.boundingBox())!;
  expect(prompt.x + prompt.width).toBeCloseTo(left + wide, 0);
  expect((await table.boundingBox())!.x).toBeCloseTo(left, 0);
  expect((await table.boundingBox())!.width).toBeCloseTo(wide, 0);

  // Hover hints have their own row. A prompt or reply must not move under the pointer.
  const copies = conv.getByRole('button', { name: 'Copy message' });
  await expect(copies).toHaveCount(2);
  const tableBox = await table.boundingBox();
  for (const copy of await copies.all()) {
    await copy.hover();
    await expect(copy.getByText('Copy', { exact: true })).toBeVisible();
    expect(await bubble.boundingBox()).toEqual(prompt);
    expect(await table.boundingBox()).toEqual(tableBox);
  }

  await expect(reply.locator('.md-math-block .katex-display')).toBeVisible();
  await expect(reply.locator('.md-math-block annotation')).toHaveText('x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}');
  await expect(reply.locator('p .md-math annotation')).toHaveText('e^{i\\pi} + 1 = 0');
  await expect(reply.locator('.md-math')).toHaveCount(1);
  await expect(reply).toContainText('It costs $5 and $10.');
  await expect(reply).not.toContainText('$$');
  expect(refused).toEqual([]);
});

test('the turn line counts thoughts and calls; each step is one line with its result, opening onto its text or its input and output', async ({
  page,
  project,
  model,
  uam,
}) => {
  model.on({ toolCallId: 'call_fail' }, { content: 'Counted and listed.', reasoning: 'Both ran.' });
  model.on(
    { userMessage: 'think then run' },
    {
      reasoning: 'I should count first.\nThen list the folder.',
      toolCalls: [
        {
          id: 'call_count',
          name: 'bash',
          arguments: JSON.stringify({ command: 'seq 1 10', description: 'Count to ten' }),
        },
        {
          id: 'call_fail',
          name: 'bash',
          arguments: JSON.stringify({ command: 'ls /no-such-dir', description: 'List a missing folder' }),
        },
      ],
    },
    {},
    'tools for think then run',
  );
  await startThread(page, project, 'think then run');
  await yolo(page, uam.api);
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(conv.getByText('Counted and listed.')).toBeVisible();
  // Thinking is metadata: none of its text stands in the reply.
  await expect(conv.getByText(/I should count first/)).toHaveCount(0);

  // ls of a missing folder exits 2: the turn line counts it failed, as its step reads.
  const counts = conv.getByRole('button', { name: /Show this turn's details$/ });
  await expect(counts).toHaveAttribute('aria-expanded', 'false');
  await counts.click();
  await expect(counts).toHaveAttribute('aria-expanded', 'true');
  const steps = conv.getByRole('list', { name: 'Steps' }).getByRole('listitem');
  await expect(steps).toHaveCount(4);
  // Each call is one line: what ran and its result.
  const ok = steps.nth(1).getByRole('button', { name: 'Ran seq 1 10 , ok' });
  const failed = steps.nth(2).getByRole('button', { name: 'Ran ls /no-such-dir , exit 2' });
  await expect(ok).toBeVisible();
  await expect(failed).toBeVisible();
  await expect(steps.nth(1)).not.toContainText('$ seq 1 10');

  // A thought opens onto its text.
  const thought = steps.nth(0).getByRole('button', { name: 'Thought', exact: true });
  await expect(steps.nth(0)).not.toContainText('I should count first.');
  await thought.click();
  await expect(thought).toHaveAttribute('aria-expanded', 'true');
  await expect(steps.nth(0)).toContainText('I should count first. Then list the folder.');
  await expect(steps.nth(0).getByRole('button', { name: 'Copy thinking' })).toBeAttached();

  // A call opens onto its input and output: three lines until Show all.
  await ok.click();
  await expect(ok).toHaveAttribute('aria-expanded', 'true');
  await expect(steps.nth(1)).toContainText('$ seq 1 10');
  await expect(steps.nth(1)).toContainText('exit 0');
  const all = steps.nth(1).getByRole('button', { name: /^Show all \d+ lines$/ });
  await expect(all).toBeVisible();
  const output = steps.nth(1).locator('pre').last();
  const clipped = () => output.evaluate((el) => el.scrollHeight > el.clientHeight);
  await expect(output).toContainText(/^1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n/);
  expect(await clipped()).toBe(true);
  await all.click();
  await expect.poll(clipped).toBe(false);

  await failed.click();
  await expect(steps.nth(2)).toContainText('$ ls /no-such-dir');
  await expect(steps.nth(2)).toContainText('No such file or directory');
});

test('a reply too long to keep whole shows its start and Show full message, which shows it all as plain text; Copy copies it all', async ({
  page,
  project,
  model,
}) => {
  // Just over the service's 4 MiB bound on one message's text (internal/web/items.go, maxItemText).
  const body = Array.from({ length: 4400 }, (_, i) => `row ${String(i).padStart(5, '0')} ${'y'.repeat(1000)}`).join(
    '\n\n',
  );
  const reply = `A **long** start.\n\n${body}\n\nThe very end.`;
  model.reply('too long to keep', reply, { chunkSize: 1 << 20 });
  await startThread(page, project, 'too long to keep');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible({ timeout: 60_000 });
  const start = conv.locator('[data-reply] p', { hasText: /^A long start\.$/ });
  await expect(start.locator('strong')).toHaveText('long');
  await expect(conv.getByText('Shortened here to save memory.')).toBeVisible();
  await expect(conv.getByText('The very end.')).toHaveCount(0);

  // Copy reads the whole text first.
  await conv.locator('[data-turn-end]').last().hover();
  await conv.getByRole('button', { name: 'Copy message' }).last().click();
  await expect(conv.getByRole('button', { name: 'Copied' })).toBeVisible();
  const copied = await clipboard(page);
  expect(copied.length).toBe(reply.length);
  expect(copied.endsWith('The very end.')).toBe(true);

  await conv.getByRole('button', { name: 'Show full message' }).click();
  await expect(conv.getByText(/The very end\.$/)).toBeAttached();
  await expect(conv.getByText('Shortened here to save memory.')).toHaveCount(0);
  // Plain text now: the Markdown as written, not rendered.
  await expect(conv.getByText(/^A \*\*long\*\* start\./)).toBeAttached();
  await expect(start).toHaveCount(0);
});

test('a reply too long to keep leaves the newer turn in reach, and a file its full text names opens', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.writeFileSync(path.join(workdir, 'notes.txt'), 'notes\n');
  const body = Array.from({ length: 4400 }, (_, i) => `row ${String(i).padStart(5, '0')} ${'y'.repeat(1000)}`).join(
    '\n\n',
  );
  model.reply('long one first', `A **long** start.\n\n${body}\n\nSee \`notes.txt\` too.`, { chunkSize: 1 << 20 });
  model.reply('then a short one', 'The newer turn.');
  // The long reply fills the context: the CLI asks the model for a summary.
  model.reply(
    'Please create a detailed summary of the conversation so far',
    '<overview>A long reply.</overview><checkpoint_title>Long reply</checkpoint_title>',
  );
  await startThread(page, project, 'long one first');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible({ timeout: 60_000 });
  await send(page, 'then a short one');
  await expect(conv.getByText('The newer turn.')).toBeVisible();

  // Read again from the service: the newest turn, then the long reply above it, stay in the conversation.
  await page.reload();
  await expect(conv.getByText('Shortened here to save memory.')).toBeAttached();
  await expect(conv.getByText('The newer turn.')).toBeInViewport();
  await expect(conv.getByText('Scroll down for newer messages')).toHaveCount(0);
  await conv.locator('[data-reply]').first().scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Jump to bottom' }).click();
  await expect(conv.getByText('The newer turn.')).toBeInViewport();

  // The full text links the file it names, as the reply would.
  await conv.getByRole('button', { name: 'Show full message' }).click();
  await conv.locator('[data-file-reference="notes.txt"]').scrollIntoViewIfNeeded();
  await conv.getByRole('link', { name: 'Open notes.txt' }).click();
  await expect(page.getByRole('complementary', { name: 'Preview notes.txt' })).toBeVisible();
});

test('plain code in my message stays still under the pointer, a phone table gives paths the width, and the conversation marks only keyboard focus', async ({
  page,
  project,
  model,
}) => {
  const prompt = 'compare `src/inventory.py` with the old `src/inventory.py`';
  model.reply(
    'compare',
    [
      'Changed files:',
      '| File | Added | Removed |\n| --- | --- | --- |\n| `review-1201/README.md` | +42 | -7 |\n| `src/inventory.py` | 3 | 58 |',
    ].join('\n\n'),
  );
  await page.emulateMedia({ colorScheme: 'light' });
  await startThread(page, project, prompt);
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();

  // The echo marks the twin elsewhere in my message, never the code under the pointer.
  const own = conv.locator('.md-own code');
  await expect(own).toHaveCount(2);
  await own.first().hover();
  const marked = () =>
    page.evaluate(() => {
      const echo = CSS.highlights.get('echo');
      const first = document.querySelector('.md-own code');
      return echo ? [...echo].map((range) => (range as Range).startContainer === first) : [];
    });
  await expect.poll(marked).toEqual([false]);

  // A click and Home move the reader but draw no frame; arriving by Tab draws a 1px inset line.
  const outline = () =>
    conv.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        style: style.outlineStyle,
        width: style.outlineWidth,
        offset: style.outlineOffset,
        color: style.outlineColor,
      };
    });
  await conv.click({ position: { x: 8, y: 8 } });
  await page.keyboard.press('Home');
  await expect(conv).toBeFocused();
  expect((await outline()).style).toBe('none');
  await page.keyboard.press('Tab');
  await expect(conv).not.toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(conv).toBeFocused();
  // The theme's faint tone in light, its strong hairline in dark.
  const tone = (name: string) =>
    conv.evaluate((el, name) => {
      const probe = el.appendChild(document.createElement('i'));
      probe.style.color = `var(--color-${name})`;
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, name);
  const light = await tone('faint');
  expect(await outline()).toEqual({ style: 'solid', width: '1px', offset: '-1px', color: light });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => tone('faint')).not.toBe(light);
  await expect.poll(async () => (await outline()).color).toBe(await tone('hairline-strong'));
  await page.emulateMedia({ colorScheme: 'light' });

  // On a phone the figure columns take their content's width and cells keep a narrower gutter, so each path keeps one line.
  await page.setViewportSize({ width: 390, height: 844 });
  const table = conv.getByRole('region', { name: 'Table: File, Added, Removed' });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) {
    const path = row.locator('td').first();
    const lineHeight = await path.evaluate((td) => Number.parseFloat(getComputedStyle(td).lineHeight));
    expect((await path.locator('code').boundingBox())!.height).toBeLessThan(lineHeight * 1.5);
  }
  const [added, removed] = await table
    .locator('thead th')
    .evaluateAll((ths) => ths.slice(1).map((th) => th.getBoundingClientRect().width));
  expect(added + removed).toBeLessThan(200);
});

test('a phone table wraps a plain-text path after its separators, so the figures stay on screen; a desktop table keeps it on one line', async ({
  page,
  project,
  model,
}) => {
  const long = 'review-1201/inventory/reconciliation/report.md';
  model.reply(
    'list the plain paths',
    `| File | Added | Removed |\n| --- | --- | --- |\n| ${long} | +42 | -7 |\n| src/inventory.py | 3 | 58 |`,
  );
  await startThread(page, project, 'list the plain paths');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const table = conv.getByRole('region', { name: 'Table: File, Added, Removed' });
  const path = table.locator('tbody tr').first().locator('td').first();
  const lines = () =>
    path.evaluate((td) => {
      const range = document.createRange();
      range.selectNodeContents(td);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
  await expect(path).toHaveText(long);
  expect(await lines()).toBe(1);

  await page.setViewportSize({ width: 390, height: 844 });
  // The table fits its box, so Removed is on screen, and the path breaks only after a separator.
  await expect.poll(() => table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await lines()).toBeGreaterThan(1);
  // Each line starts at a folder or the file name, and no name is split.
  const segments = await path.evaluate((td) => {
    const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
    const out: { text: string; tops: number[] }[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      out.push({
        text: node.textContent ?? '',
        tops: [...new Set([...range.getClientRects()].map((r) => Math.round(r.top)))],
      });
    }
    return out;
  });
  expect(segments.map((s) => s.text)).toEqual(['review-1201/', 'inventory/', 'reconciliation/', 'report.md']);
  expect(segments.every((s) => s.tops.length === 1)).toBe(true);
  const removed = table.getByRole('columnheader', { name: /Removed/ });
  const box = (await table.boundingBox())!;
  const head = (await removed.boundingBox())!;
  expect(head.x + head.width).toBeLessThanOrEqual(box.x + box.width + 1);
});
