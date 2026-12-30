// How a reply's Markdown renders: structure, code highlighting and copy, unsafe HTML, wide and long tables, data fences as tables.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, newThread, openHome, startThread, test, threadState } from './harness';
import { pageErrors } from './transcript-helpers';

test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

test('Markdown structure renders, and a code block is highlighted and copies its text', async ({
  page,
  project,
  model,
}) => {
  model.reply(
    'show structure',
    [
      '# Title',
      '## Sub',
      '- first bullet\n- second bullet',
      '1. one\n2. two\n3. three',
      'Some **bold** words.',
      '> quoted words',
      'Inline `x` code.',
      'first half\nsecond half',
      '```python\ndef f():\n    return 1\n```',
    ].join('\n\n'),
  );
  await startThread(page, project, 'show structure');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const reply = conv.locator('[data-reply]');
  await expect(reply.getByRole('heading', { name: 'Title' })).toBeVisible();
  await expect(reply.getByRole('heading', { name: 'Sub' })).toBeVisible();
  await expect(reply.locator('ul > li')).toHaveText(['first bullet', 'second bullet']);
  await expect(reply.locator('ol > li')).toHaveText(['one', 'two', 'three']);
  await expect(reply.locator('strong')).toHaveText('bold');
  await expect(reply.locator('blockquote')).toHaveText('quoted words');
  await expect(reply.locator(':not(pre) > code', { hasText: /^x$/ })).toBeVisible();
  // A single newline does not start a paragraph.
  await expect(reply.locator('p', { hasText: 'first half' })).toContainText('second half');

  const block = reply.locator('pre');
  await expect(block).toHaveText('def f():\n    return 1');
  await expect(reply.getByText('python', { exact: true })).toBeVisible();
  // The highlighter is a lazy chunk.
  await expect(block.locator('[data-kind]')).not.toHaveCount(0);
  await reply.getByRole('button', { name: 'Copy code' }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Copied$/ })).toBeVisible();
  // The fence's text as written, with the newline that ends its last line.
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('def f():\n    return 1\n');
});

test('file rows draw one icon and a muted note, status rows keep the order written, and links are underlined at rest', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'src'));
  fs.writeFileSync(path.join(workdir, 'src', 'server.go'), 'package main\n');
  fs.writeFileSync(path.join(workdir, 'notes.md'), '# Notes\n');
  model.reply(
    'list files',
    [
      'Largest files:',
      '- `src/server.go` — 1,764 lines\n- `notes.md`: the guide',
      'Checks:',
      '- ✅ cloned the repo\n- ❌ first test run failed',
      'See [the docs](https://example.com/docs).',
    ].join('\n\n'),
  );
  await startThread(page, project, 'list files');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const rows = conv.locator('ul[data-rich="files"] > li');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().getByRole('link', { name: /^Open \S*src\/server\.go$/ })).toBeVisible();
  for (const row of await rows.all()) await expect(row.locator('svg:visible')).toHaveCount(1);
  await expect(conv.locator('[data-note]')).toHaveText(['1,764 lines', 'the guide']);
  await expect(conv.locator('ul[data-rich="status"] > li')).toHaveText([/cloned the repo/, /first test run failed/]);
  const link = conv.getByRole('link', { name: 'the docs' });
  await expect(link).toHaveCSS('text-decoration-line', 'underline');
});

test('unsafe HTML in a reply stays inert text', async ({ page, project, model }) => {
  const errors = pageErrors(page);
  model.reply(
    'show unsafe',
    [
      'Before <script>window.__x=1</script> after.',
      '<img src=x onerror="window.__x=2">',
      '[click](javascript:window.__x=3)',
      '<!-- secret-comment -->',
      'This is <b>bold?</b> text.',
    ].join('\n\n'),
  );
  await startThread(page, project, 'show unsafe');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const reply = conv.locator('[data-reply]');
  await expect(reply).toContainText('<script>window.__x=1</script>');
  await expect(reply).toContainText('<b>bold?</b>');
  await expect(reply.locator('b')).toHaveCount(0);
  await expect(reply.locator('script')).toHaveCount(0);
  await expect(reply.locator('img[src="x"]')).toHaveCount(0);
  await expect(page.locator('a[href^="javascript:"]')).toHaveCount(0);
  const link = reply.getByText('click', { exact: true });
  if (await link.count()) await link.click();
  await expect(page.locator('body')).not.toContainText('secret-comment');
  expect(await page.evaluate(() => (window as { __x?: number }).__x)).toBeUndefined();
  expect(errors).toEqual([]);
});

test('user messages and replies show the mark and keep the original spelling', async ({ page, project, model }) => {
  const prompt = 'Ask UAM and uam about UAM.md and uam version.';
  model.reply(prompt, 'UAM keeps the Thread. Ask uam again, run uam-deploy-web, read ~/.config/uam, or type `uam`.');
  await openHome(page);
  await newThread(page, project);
  const box = page.getByRole('textbox', { name: 'Message' });
  await page.setViewportSize({ width: 390, height: 844 });
  const mirror = box.locator('..').locator('.nd-composer-mirror');
  const marks = mirror.locator('[data-tone]');
  // The field scrolls around both layers. They must wrap and scroll together.
  await box.fill(Array(16).fill(prompt).join('\n'));
  await box.press('Control+End');
  const field = page.locator('.nd-composer-field').filter({ has: box });
  const size = await field.evaluate((el) => ({ content: el.scrollHeight, visible: el.clientHeight }));
  expect(size.content).toBeGreaterThan(size.visible);
  await expect(marks).toHaveCount(32);
  expect(await mirror.boundingBox()).toEqual(await box.boundingBox());
  await expect(marks.last()).toBeInViewport();
  await box.fill(prompt);
  await expect(marks).toHaveText(['UAM', 'uam']);
  for (const mark of await marks.all()) {
    await expect(mark).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(mark).not.toHaveCSS('box-shadow', 'none');
  }
  await expect(box).toHaveValue(prompt);
  // The field draws its own text. Selection and the marks must preserve the exact spelling.
  await expect(box).not.toHaveCSS('color', 'rgba(0, 0, 0, 0)');
  await box.selectText();
  expect(await box.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(
    prompt,
  );
  await box.press('ArrowRight');
  await expect(mirror).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
  const user = conversation(page).getByRole('article', { name: 'Your message' }).locator('[data-markdown]');
  await expect(user.locator('[data-uam-name]')).toHaveCount(2);
  expect(
    await user.evaluate((el) => {
      const selection = window.getSelection()!;
      selection.selectAllChildren(el);
      const text = selection.toString();
      selection.removeAllRanges();
      return text;
    }),
  ).toBe(prompt);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const reply = conversation(page).locator('[data-reply]');
  await expect(reply).toContainText('UAM keeps the Thread. Ask uam again, run uam-deploy-web, read ~/.config/uam');
  // Only prose gets the monochrome mark. Code, paths and executable names stay literal.
  await expect(reply.locator('[data-uam-name] > svg[aria-hidden="true"]')).toHaveCount(2);
});

test('a wide table scrolls in its own box, and a long table sorts, pages and filters', async ({
  page,
  project,
  model,
}) => {
  const heads = Array.from({ length: 20 }, (_, i) => `ColumnHeadingNumber${String(i + 1).padStart(2, '0')}`);
  const wide = [
    `| ${heads.join(' | ')} |`,
    `|${heads.map(() => '---').join('|')}|`,
    ...Array.from({ length: 5 }, (_, r) => `| ${heads.map((_, c) => `r${r}c${c}`).join(' | ')} |`),
  ].join('\n');
  // n = 1 to 150, out of order: 1, 76, 2, 77, ...
  const order = Array.from({ length: 150 }, (_, i) => (i % 2 ? 75 + (i + 1) / 2 : i / 2 + 1));
  const long = ['| id | n |', '|---|---|', ...order.map((n, i) => `| row${i} | ${n} |`)].join('\n');
  model.reply('show tables', `Wide:\n\n${wide}\n\nLong:\n\n${long}\n`);
  await startThread(page, project, 'show tables');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();

  // The table stands in its own box, which scrolls; the box is the table's parent.
  const wideTable = conv.getByRole('table', { name: /^Table: ColumnHeadingNumber01/ });
  await expect(wideTable).toBeVisible();
  expect(
    await page.evaluate(() => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth),
  ).toBe(true);
  expect(await conv.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await wideTable.locator('..').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // No heading breaks mid-word: each one is a single line box.
  const wrapped = await wideTable.locator('th').evaluateAll((ths) =>
    ths
      .filter((th) => {
        const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          if ([...range.getClientRects()].filter((r) => r.width > 0).length > 1) return true;
        }
        return false;
      })
      .map((th) => th.textContent),
  );
  expect(wrapped).toEqual([]);

  const longTable = conv.getByRole('table', { name: /^Table: id, n/ });
  const body = longTable.locator('tbody tr');
  await expect(body).toHaveCount(50);
  const pages = conv.getByRole('navigation', { name: 'Pages' });
  await expect(pages).toHaveText('1–50 of 150');
  await longTable.getByRole('button', { name: 'Sort and filter: n' }).click();
  await page.getByRole('menuitemradio', { name: 'Smallest first' }).click();
  await expect(body.first()).toContainText('row0');
  await expect(body.first().locator('td').last()).toHaveText('1');
  // Read to the bottom of the first page: the next page still opens at its first row.
  const box = longTable.locator('..');
  const offset = () => box.evaluate((el) => el.scrollTop);
  await box.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  await expect.poll(offset).toBeGreaterThan(0);
  await conv.getByRole('button', { name: 'Next page' }).click();
  await expect(pages).toHaveText('51–100 of 150');
  await expect(body.first().locator('td').last()).toHaveText('51');
  await expect.poll(offset).toBe(0);
  await conv.getByRole('button', { name: 'Next page' }).click();
  await expect(pages).toHaveText('101–150 of 150');
  await expect(body.first().locator('td').last()).toHaveText('101');
  await expect.poll(offset).toBe(0);

  // A column of numbers filters by a range.
  await longTable.getByRole('button', { name: 'Sort and filter: n' }).click();
  await page.getByRole('textbox', { name: 'From' }).fill('149');
  await page.getByRole('textbox', { name: 'To' }).fill('149');
  await page.keyboard.press('Escape');
  await expect(body).toHaveCount(1);
  await expect(body.first().locator('td').last()).toHaveText('149');
  await conv.getByRole('button', { name: 'Clear filters' }).click();
  await expect(body).toHaveCount(50);
  await expect(pages).toHaveText('1–50 of 150');
});

test('a csv fence and a json array of rows render as sortable tables; irregular data stays a code block', async ({
  page,
  project,
  model,
}) => {
  const csv = 'package,requests\nrouter,"48,210"\n"auth, core",864\nsearch, 9\n';
  const json = '[{"host":"a","up":true},{"host":"b","up":false}]';
  model.reply(
    'show data',
    [
      'Rows:',
      `\`\`\`csv\n${csv}\`\`\``,
      `\`\`\`json\n${json}\n\`\`\``,
      '```csv\nragged,row\n1,2,3\n```',
      '```json\n{"single":"object"}\n```',
    ].join('\n\n'),
  );
  await startThread(page, project, 'show data');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const reply = conv.locator('[data-reply]');

  const table = reply.getByRole('table', { name: 'Table: package, requests' });
  const body = table.locator('tbody tr');
  await expect(body).toHaveText(['router48,210', 'auth, core864', 'search9']);
  await table.getByRole('button', { name: 'Sort and filter: requests' }).click();
  await page.getByRole('menuitemradio', { name: 'Smallest first' }).click();
  await expect(body).toHaveText(['search9', 'auth, core864', 'router48,210']);
  await expect(reply.getByRole('table', { name: 'Table: host, up' }).locator('tbody tr')).toHaveText([
    'atrue',
    'bfalse',
  ]);

  // What does not read as one regular table is the code block it always was.
  await expect(reply.locator('pre')).toHaveText(['ragged,row\n1,2,3', '{"single":"object"}']);
  await expect(reply.getByRole('table')).toHaveCount(2);

  // The fence as written is one press away.
  await reply.getByRole('button', { name: 'Show JSON' }).click();
  await expect(reply.locator('pre').first()).toHaveText(json);
  await expect(reply.getByRole('table')).toHaveCount(1);
  await reply.getByRole('button', { name: 'Show table' }).click();
  await expect(reply.getByRole('table')).toHaveCount(2);

  // On a phone the table keeps to the conversation's width.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(table).toBeVisible();
  expect(
    await page.evaluate(() => document.scrollingElement!.scrollWidth <= document.scrollingElement!.clientWidth),
  ).toBe(true);
  expect(await conv.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
