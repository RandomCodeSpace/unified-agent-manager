// What a message offers: Copy message, links that leave the app, rich blocks from exact Markdown shapes,
// the turn's steps (thoughts and tool calls) in the details under its end line, and a message too long to keep whole.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  contentOf,
  panelShows,
  conversation,
  expect,
  send,
  startThread,
  stepsIn,
  test,
  threadState,
  toPhone,
} from './harness';
import { bring, yolo } from './transcript-helpers';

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
  await expect(conv.locator('.nd-talk-words strong')).toHaveText('bold');

  // The user's message: rendered as Markdown, copied as typed.
  const mine = conv.getByText('this', { exact: true });
  await expect(mine).toHaveJSProperty('tagName', 'STRONG');
  await mine.hover();
  const user = conv.getByRole('article', { name: 'Your message' });
  await user.getByRole('button', { name: 'Copy message' }).click();
  // One message for all copy buttons of the page; it goes away, so the next copy says it again.
  const copied = page.getByRole('status').filter({ hasText: /^Copied$/ });
  await expect(copied).toBeVisible();
  expect(await clipboard(page)).toBe('copy **this** prompt');
  await expect(copied).toHaveCount(0);

  // The end line copies the reply that ends the turn, its Markdown as written.
  const took = conv.locator('.nd-talk-turn').last();
  await took.hover();
  const copyReply = took.getByRole('button', { name: 'Copy message' });
  await copyReply.click();
  await expect(copied).toBeVisible();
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

test('the actions of my message have no box and stand in one line beside its words, and no scroll bar shows at rest', async ({
  page,
  project,
  model,
}) => {
  model.reply('show the actions', Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}.`).join('\n\n'));
  await page.setViewportSize({ width: 1600, height: 900 });
  await startThread(page, project, 'show the actions');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const mine = conversation(page).getByRole('article', { name: 'Your message' });
  await bring(page, mine);
  await mine.getByText('show the actions').hover();
  const copy = mine.getByRole('button', { name: 'Copy message' });
  await expect(copy).toBeVisible();
  await expect(mine.getByText(/^\d{1,2}:\d{2}/)).toBeVisible();
  const { middles, ground, isBeside } = await mine.evaluate((message) => {
    const row = message.querySelector('.nd-row-tools')!;
    const parts = [...row.children].map((el) => el.getBoundingClientRect());
    const text = document.createRange();
    text.selectNodeContents(message.querySelector('p')!);
    const [words, tools] = [text.getBoundingClientRect(), row.getBoundingClientRect()];
    return {
      middles: parts.map((box) => box.top + box.height / 2),
      ground: getComputedStyle(row).backgroundColor,
      isBeside: tools.right <= words.left || tools.left >= words.right || tools.top >= words.bottom,
    };
  });
  expect(middles.length).toBeGreaterThan(2);
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(2);
  expect(ground).toBe('rgba(0, 0, 0, 0)');
  expect(isBeside, 'the actions cover no words').toBe(true);

  // The design system draws the bar: one of the browser's own properties here would bring its native bar back.
  const bars = await conversation(page).evaluate((el) => {
    let box: Element = el;
    while (!(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight))
      box = box.parentElement!;
    const own = getComputedStyle(box);
    return [own.scrollbarWidth, own.scrollbarColor, getComputedStyle(box, '::-webkit-scrollbar').width];
  });
  expect(bars).toEqual(['auto', 'auto', '8px']);
});

test('a long name in one of two lists of facts stays on one line while the line has room', async ({
  page,
  project,
  model,
}) => {
  const names = ['Changed', 'Checked', 'Branches other than main', 'TestListenersRunInParallel'];
  const facts = [
    `- **${names[0]}:** the root file\n- **${names[1]}:** one real run`,
    `- **Branches other than \`main\`:** only when a file changed\n- **\`${names[3]}\`:** two listeners at the same time`,
  ];
  model.reply('two lists of facts', facts.join('\n\nNow in force:\n\n'));
  await page.setViewportSize({ width: 1280, height: 800 });
  await startThread(page, project, 'two lists of facts');
  const labels = conversation(page).locator('[data-nd-form="facts"] > li > strong');
  await expect(labels).toHaveText(names.map((name) => `${name}:`));
  // One line of the small text is 16 px high.
  const heights = await labels.evaluateAll((all) => all.map((label) => label.getBoundingClientRect().height));
  for (const height of heights) expect(height).toBeLessThan(26);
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
  const reply = conv.locator('.nd-talk-words');

  // An alert is a titled callout, its marker gone.
  const note = reply.locator('blockquote');
  await expect(note).toHaveAttribute('data-tone', 'warning');
  await expect(note).toHaveText(/^\s*Warning\s+The cache is stale\.\s*$/);
  await expect(reply).not.toContainText('[!WARNING]');

  // Bold labels are facts in two columns; a version change stays as written (only a change of figures in one unit shows old and new).
  const facts = reply.locator('[data-nd-form="facts"]');
  await expect(facts).toHaveCount(2);
  await expect(facts.nth(0).locator('li')).toHaveText([
    /^Branch:\s*main$/,
    /^Owner:\s*the web team$/,
    /^SDK:\s*v1\.0\.26 → v1\.0\.28$/,
  ]);
  await expect(facts.locator('del')).toHaveCount(0);
  await expect(facts.nth(1).locator('li')).toHaveText([/^Memory:\s*742 MB$/, /^Coverage:\s*81%$/, /^Time:\s*1\.2 s$/]);

  const steps = reply.locator('ol');
  await expect(steps.locator(':scope > li')).toHaveText(['Build the binary', 'Deploy it']);
  await expect(steps.locator('strong')).toHaveText(['Build', 'Deploy']);
  const rowWidths = await steps.locator(':scope > li').evaluateAll((rows) => rows.map((row) => row.clientWidth));
  expect(new Set(rowWidths).size).toBe(1);

  // A reply keeps the author's checkmarks. Only the native Todo tracks progress.
  const boxes = reply.getByRole('img', { name: /^(?:Done|Not done)$/ });
  await expect(boxes).toHaveCount(3);
  for (const [i, done] of [true, true, false].entries()) {
    await expect(boxes.nth(i)).toHaveAccessibleName(done ? 'Done' : 'Not done');
    await expect(boxes.nth(i)).toHaveAttribute('data-state', done ? 'done' : 'open');
  }
  await expect(reply.getByRole('progressbar')).toHaveCount(0);
  // Status marks: in the order written; three rows read at a glance, so no count line.
  await expect(reply.locator('[data-nd-form="marks"] > li')).toHaveText([
    /Go tests$/,
    /Sonar gate$/,
    /Not tried live$/,
  ]);
  await expect(reply.locator('.nd-markdown-counts')).toHaveCount(0);
  // Severity labels: in the order written; a bold lead that opens with the level is a row too, the rest of it bold.
  const levels = reply.locator('[data-nd-form="words"]');
  await expect(levels.nth(0).locator('.nd-markdown-state')).toHaveText(['Medium:', 'High:', 'Low:']);
  await expect(levels.nth(1).locator('.nd-markdown-state')).toHaveText([/^Medium/, /^Low/]);
  await expect(levels.nth(1).locator('strong')).toHaveText([/Negative sale amounts$/, /Duplicate SKU overwrites$/]);
  // A Severity column takes the same tones.
  await expect(reply.getByRole('rowheader', { name: 'High', exact: true }).locator('span.text-error')).toHaveText(
    'High',
  );
  await expect(reply.getByRole('rowheader', { name: 'Low', exact: true }).locator('span.text-muted')).toHaveText('Low');
  // Dated items and Pros/Cons read as written: no rail, no grid, no columns.
  await expect(reply.locator('ul > li').filter({ hasText: /^(no new dependency|needs exact titles)$/ })).toHaveText([
    'no new dependency',
    'needs exact titles',
  ]);
  await expect(reply.locator('li', { hasText: 'Seeded the repository.' })).toHaveText(
    '2026-10-05 — 6b37ea6: Seeded the repository.',
  );

  // One item without the shape keeps the whole list as written.
  const plain = reply.locator('ul').filter({ hasText: 'plain item' });
  await expect(plain.locator('li')).toHaveText(['Label: one', 'plain item']);
  await expect(plain).not.toHaveAttribute('data-nd-form');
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
  const reply = conv.locator('.nd-talk-words');

  const paragraph = reply.locator('p').filter({ hasText: sentence.repeat(6).trim() });
  const table = reply.getByRole('table');
  const [text, wide] = await paragraph.evaluate((p) => [
    p.getBoundingClientRect().width,
    (p.parentElement as HTMLElement).clientWidth,
  ]);
  // Full width is the default: on a wide screen the paragraph spans the whole pane, with no measure holding it short.
  expect(wide).toBeGreaterThan(1000);
  expect(text).toBeGreaterThanOrEqual(wide - 1);
  const bubble = conv.getByRole('article', { name: 'Your message' }).locator('.nd-talk-card');
  const left = (await paragraph.boundingBox())!.x;
  const prompt = (await bubble.boundingBox())!;
  expect(prompt.x + prompt.width).toBeCloseTo(left + wide, 0);
  expect((await table.boundingBox())!.x).toBeCloseTo(left, 0);
  expect((await table.boundingBox())!.width).toBeCloseTo(wide, 0);

  // Hover hints have their own row. A prompt or reply must not move under the pointer.
  const tableBox = await table.boundingBox();
  for (const message of [conv.getByRole('article', { name: 'Your message' }), conv.locator('.nd-talk-turn')]) {
    await message.hover();
    const copy = message.getByRole('button', { name: 'Copy message', exact: true });
    await copy.hover();
    // The browser displays the button's title as its hover hint.
    await expect(copy).toHaveAttribute('title', 'Copy message');
    expect(await bubble.boundingBox()).toEqual(prompt);
    expect(await table.boundingBox()).toEqual(tableBox);
  }

  await expect(reply.locator('div.nd-markdown-math math')).toBeVisible();
  await expect(reply.locator('div.nd-markdown-math annotation')).toHaveText(
    'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}',
  );
  await expect(reply.locator('p .nd-markdown-math annotation')).toHaveText('e^{i\\pi} + 1 = 0');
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
          id: 'call_long_count',
          name: 'bash',
          arguments: JSON.stringify({ command: 'seq 1 60', description: 'Count to sixty' }),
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
  const counts = conv.locator('.nd-talk-open');
  await expect(counts).toHaveAttribute('aria-expanded', 'false');
  await counts.click();
  await expect(counts).toHaveAttribute('aria-expanded', 'true');
  const steps = stepsIn(page);
  await expect(steps).toHaveCount(5);
  // Each call is one line: what ran and its result.
  const ok = steps.nth(1).getByRole('button', { name: /^Ran seq 1 10/ });
  const long = steps.nth(2).getByRole('button', { name: /^Ran seq 1 60/ });
  const failed = steps.nth(3).getByRole('button', { name: 'Ran ls /no-such-dir Failed' });
  await expect(ok).toBeVisible();
  await expect(failed).toBeVisible();
  await expect(steps.nth(3)).toContainText('exit 2');
  const [thinking, few, sixty, wrong] = await Promise.all([0, 1, 2, 3].map((n) => contentOf(steps.nth(n))));
  const input = few.getByRole('group', { name: 'command', exact: true });
  await expect(input).toHaveCount(0);

  // A thought opens onto its text.
  const thought = steps.nth(0).getByRole('button', { name: /\bThought\b/ });
  await expect(thinking).toHaveCount(0);
  await thought.click();
  await expect(thought).toHaveAttribute('aria-expanded', 'true');
  await expect(thinking).toContainText('I should count first. Then list the folder.');
  await steps.nth(0).hover();
  await conv.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Copy thinking' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Ten lines are short enough to read in full.
  await ok.click();
  await expect(ok).toHaveAttribute('aria-expanded', 'true');
  await expect(input.getByRole('code')).toHaveText('seq 1 10');
  await expect(few).toContainText('exit 0');
  const output = few.getByRole('group', { name: 'output', exact: true });
  const showAll = (step: Locator) => step.getByRole('button', { name: /^Show all \d+ lines$/ });
  const clipped = (block: Locator) =>
    block.evaluate((el) => {
      const code = el.querySelector('code')!.getBoundingClientRect();
      for (
        let parent: Element | null = el;
        parent && !parent.classList.contains('nd-talk-detail');
        parent = parent.parentElement
      ) {
        if (getComputedStyle(parent).overflowY !== 'visible' && code.bottom > parent.getBoundingClientRect().bottom + 1)
          return true;
      }
      return false;
    });
  await expect(output).toContainText(/^1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n/);
  await expect(showAll(few)).toHaveCount(0);
  expect(await clipped(output)).toBe(false);
  await long.click();
  await expect(long).toHaveAttribute('aria-expanded', 'true');
  const many = sixty.getByRole('group', { name: 'output', exact: true });
  const more = showAll(sixty);
  await expect(more).toBeVisible();
  expect(await clipped(many)).toBe(true);
  await more.click();
  await expect.poll(() => clipped(many)).toBe(false);
  expect((await many.textContent())!.split('\n').slice(0, 60)).toEqual(
    Array.from({ length: 60 }, (_, i) => String(i + 1)),
  );

  await failed.click();
  await expect(wrong.getByRole('group', { name: 'command', exact: true }).getByRole('code')).toHaveText(
    'ls /no-such-dir',
  );
  await expect(wrong).toContainText('No such file or directory');
});

test('a reply too long to keep whole shows its start and Show full message, which shows it all; Copy copies it all', async ({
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
  const start = conv.locator('.nd-talk-words p', { hasText: /^A long start\.$/ });
  await bring(page, start);
  await expect(start.locator('strong')).toHaveText('long');
  await page.getByRole('button', { name: 'Go to the newest message' }).click();
  await expect(conv.getByText('Shortened here to save memory.')).toBeVisible();
  await expect(conv.getByText('The very end.')).toHaveCount(0);

  // Copy reads the whole text first.
  await conv.locator('.nd-talk-turn').last().hover();
  await conv.getByRole('button', { name: 'Copy message' }).last().click();
  await expect(page.getByRole('status').filter({ hasText: /^Copied$/ })).toBeVisible();
  const copied = await clipboard(page);
  expect(copied.length).toBe(reply.length);
  expect(copied.endsWith('The very end.')).toBe(true);

  await conv.getByRole('button', { name: 'Show full message' }).click();
  await expect(conv.getByText('Shortened here to save memory.')).toHaveCount(0);
  await conv.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(conv.getByText(/The very end\.$/)).toBeInViewport();
  await bring(page, start);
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
  await conv.evaluate((el) => (el.scrollTop = 0));
  await page.getByRole('button', { name: 'Go to the newest message' }).click();
  await expect(conv.getByText('The newer turn.')).toBeInViewport();

  // The full text links the file it names, as the reply would.
  await conv.getByRole('button', { name: 'Show full message' }).click();
  await expect(conv.getByText('Shortened here to save memory.')).toHaveCount(0);
  const file = conv.locator('a[title="notes.txt"]');
  await expect(async () => {
    // Each try begins at the end: only the parts near the view are in the page.
    await conv.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(conv.getByText('The newer turn.')).toBeInViewport();
    await conv.evaluate((el) => (el.scrollTop -= el.clientHeight / 2));
    await file.click({ timeout: 2000 });
  }).toPass();
  await expect(panelShows(page, 'Files', 'notes.txt')).toBeVisible();
});

test('a phone table gives paths the width, and the conversation marks only keyboard focus', async ({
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
  // The theme's strong line in light and dark.
  const strongLine = () =>
    conv.evaluate((el) => {
      const probe = el.appendChild(document.createElement('i'));
      probe.style.outlineColor = 'var(--nd-line-strong)';
      const color = getComputedStyle(probe).outlineColor;
      probe.remove();
      return color;
    });
  const light = await strongLine();
  expect(await outline()).toEqual({ style: 'solid', width: '1px', offset: '-1px', color: light });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => strongLine()).not.toBe(light);
  await expect.poll(async () => (await outline()).color).toBe(await strongLine());
  await page.emulateMedia({ colorScheme: 'light' });

  // On a phone the figure columns take little of the width, so each path keeps one line.
  await toPhone(page);
  const table = conv.getByRole('table', { name: 'Table: File, Added, Removed' });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(2);
  for (const row of await rows.all()) {
    const path = row.locator(':scope > *').first();
    const lineHeight = await path.evaluate((td) => Number.parseFloat(getComputedStyle(td).lineHeight));
    expect((await path.locator('code').boundingBox())!.height).toBeLessThan(lineHeight * 1.5);
  }
  const [added, removed] = await table
    .locator('thead th')
    .evaluateAll((ths) => ths.slice(1).map((th) => th.getBoundingClientRect().width));
  expect(added + removed).toBeLessThan(200);
});

test('a long message of the owner shows two lines, until Show more, and again after Show less', async ({
  page,
  project,
  model,
}) => {
  const long = Array.from({ length: 12 }, (_, i) => `Point ${i + 1} of the list tells what the page must do.`).join(
    '\n\n',
  );
  model.reply('Point 1 of', 'Read.');
  await startThread(page, project, long);
  await expect(conversation(page).getByText('Read.')).toBeVisible();
  const message = conversation(page).getByRole('article', { name: 'Your message' });
  const last = message.getByText('Point 12 of the list');
  const lines = () =>
    message.getByText('Point 1 of the list').evaluate((first) => {
      const box = first.parentElement!;
      return Math.round(box.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(box).lineHeight));
    });
  await expect(message.getByRole('button', { name: 'Show more' })).toHaveAttribute('aria-expanded', 'false');
  expect(await lines()).toBe(2);
  await expect(last).not.toBeInViewport();
  await message.getByRole('button', { name: 'Show more' }).click();
  await expect(last).toBeInViewport();
  // The choice is still there after a visit to another page.
  const url = page.url();
  await page.evaluate(() => (location.hash = ''));
  await page.evaluate((to) => (location.href = to), url);
  await expect(last).toBeVisible();
  await message.getByRole('button', { name: 'Show less' }).click();
  await expect.poll(lines).toBe(2);
});

test('one long paragraph keeps its two lines: it does not open and close by itself', async ({
  page,
  project,
  model,
}) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  const long = Array.from({ length: 8 }, (_, i) => `Sentence ${i + 1} says what the page must do for a reader.`);
  model.reply('Sentence 1 says', 'Read.');
  await startThread(page, project, long.join(' '));
  await expect(conversation(page).getByText('Read.')).toBeVisible();
  const message = conversation(page).getByRole('article', { name: 'Your message' });
  /** Each height that the message has in half a second. */
  const heights = () =>
    message.evaluate(async (element) => {
      const seen = new Set<number>();
      const end = performance.now() + 500;
      while (performance.now() < end) {
        seen.add(Math.round(element.getBoundingClientRect().height));
        await new Promise(requestAnimationFrame);
      }
      return seen.size;
    });
  await expect(message.getByRole('button', { name: 'Show more' })).toBeVisible();
  expect(await heights()).toBe(1);
  await message.getByRole('button', { name: 'Show more' }).click();
  await expect(message.getByRole('button', { name: 'Show less' })).toBeVisible();
  expect(await heights()).toBe(1);
  await message.getByRole('button', { name: 'Show less' }).click();
  await page.setViewportSize({ width: 900, height: 700 });
  await expect(message.getByRole('button', { name: 'Show more' })).toBeVisible();
  expect(await heights()).toBe(1);
});
