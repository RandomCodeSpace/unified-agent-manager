// A turn's foot and what it links to: the end line, receipts, file reference tags, background command output.
import fs from 'node:fs';
import path from 'node:path';
import {
  conversation,
  expect,
  send,
  startThread,
  test,
  threadState,
  toggleDetails,
  turnDetails,
  type Project,
} from './harness';
import { yolo } from './transcript-helpers';
import { startYoloThread } from './workspace-helpers';

test('the turn ends in a live line with a clock, then in one end line after the reply with its time', async ({
  page,
  project,
  model,
}) => {
  const reply = Array.from({ length: 20 }, (_, i) => `end line ${i + 1}`).join('\n\n');
  model.toolRound(
    'run then end',
    [
      {
        id: 'call_sleep',
        name: 'bash',
        arguments: { command: 'sleep 3; echo slept', description: 'Wait three seconds' },
      },
    ],
    reply,
  );
  await startYoloThread(page, project, 'run then end');
  const conv = conversation(page);
  const working = conv.locator('[data-live-line]');
  await expect(working).toBeVisible();
  const clock = async () => Number(/(\d+)s/.exec((await working.textContent()) ?? '')?.[1] ?? NaN);
  await expect(working).toContainText(/\d+s/);
  const first = await clock();
  await expect.poll(clock).toBeGreaterThan(first);

  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(working).toHaveCount(0);
  // The time alone, without "Took"; the line opens the turn's details.
  const took = conv.getByRole('button', { name: /^\d+s\. (?:Show|Hide) this turn's details$/ });
  await expect(took).toHaveCount(1);
  // The end line is the turn's last row, under the reply's last words, on screen and in the DOM.
  const last = conv.getByText('end line 20', { exact: true });
  const line = conv.locator('[data-turn-end]');
  const [lastBox, lineBox] = [await last.boundingBox(), await line.boundingBox()];
  expect(lineBox!.y).toBeGreaterThanOrEqual(lastBox!.y + lastBox!.height - 1);
  // One row: never wrapped.
  expect(lineBox!.height).toBeLessThanOrEqual(28);
  expect(
    await last.evaluate(
      (el, end) => !!(el.compareDocumentPosition(end!) & Node.DOCUMENT_POSITION_FOLLOWING),
      await line.elementHandle(),
    ),
  ).toBe(true);

  await line.hover();
  await expect(conv.getByRole('button', { name: 'Copy message' }).last()).toBeVisible();
  await expect(conv.getByRole('button', { name: 'Turn actions' })).toBeVisible();
  await took.click();
  await expect(took).toHaveAttribute('aria-expanded', 'true');
  await expect(conv.getByLabel("This turn's waybill")).toBeVisible();
  await took.click();
  await expect(took).toHaveAttribute('aria-expanded', 'false');
});

test('receipts stamp the claims the turn record contradicts, list the unrecorded, and open the evidence', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  fs.writeFileSync(
    path.join(workdir, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts: { test: 'exit 1', lint: 'exit 1' } }),
  );
  model.toolRound(
    'claim things',
    [
      { id: 'call_create', name: 'create', arguments: { path: path.join(workdir, 'a.py'), file_text: 'x=1\n' } },
      { id: 'call_test', name: 'bash', arguments: { command: 'npm test', description: 'Run the tests' } },
      { id: 'call_lint', name: 'bash', arguments: { command: 'npm run lint', description: 'Run the linter' } },
    ],
    'I updated `b.py` and created `a.py`. I ran `npm test` and `npm run lint`; all tests pass.',
  );
  await startThread(page, project, 'claim things');
  await yolo(page, uam.api);
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'a.py'), 'utf8')).toBe('x=1\n');

  // The line counts the contradicted claims in the error tone; the stamps are in the details it opens.
  const line = conv.getByRole('button', { name: /2 claims contradicted\. (?:Show|Hide) this turn's details$/ });
  await expect(conv.getByText('2 claims contradicted')).toBeVisible();
  await toggleDetails(line);
  // The failed test run is said once, by its stamp, which opens it; no test-result button repeats it.
  await expect(conv.getByRole('button', { name: 'npm test failed · exit 1. Show the command' })).toHaveCount(0);
  const stamps = conv.getByRole('list', { name: 'Receipts' }).getByRole('listitem');
  await expect(stamps).toHaveCount(2);
  await expect(stamps.filter({ hasText: 'npm run lint' })).toContainText('exit 1');
  await expect(stamps.filter({ hasText: 'a.py' })).toHaveCount(0);
  await expect(stamps.filter({ hasText: 'b.py' })).toHaveCount(0);
  // b.py was never touched: "no record", not a contradiction.
  const none = conv.getByRole('button', { name: '1 claim has no record in this turn' });
  await none.click();
  await expect(conv.getByRole('list', { name: 'Claims with no record in this turn' })).toContainText('b.py');

  // A stamp opens the call that is its evidence: the npm run lint row of the turn's steps.
  const call = conv.locator('[id^="item-"]', { hasText: 'npm run lint' });
  // Why a stamp is red is a tip on keyboard focus, not a native title.
  const stamp = stamps.filter({ hasText: 'npm run lint' }).getByRole('button');
  await expect(stamp).not.toHaveAttribute('title');
  // Keyboard navigation onto it: a tip opens on Tab, never on focus set from code.
  await stamp.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('tooltip')).toHaveText('Contradicted by the record. Show the call.');
  await stamp.click();
  await expect(call).toBeInViewport();

  await page.reload();
  await expect(conv.getByText('2 claims contradicted')).toBeVisible();
});

// A reference renders only once its block stops streaming: that alone, with no new text, must ask for it.
test('a file reference tag opens the preview at the cited line, and a Markdown link to a file previews it', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'src'));
  fs.writeFileSync(
    path.join(workdir, 'src', 'app.go'),
    Array.from({ length: 40 }, (_, i) => `// line ${i + 1}`).join('\n') + '\n',
  );
  fs.mkdirSync(path.join(workdir, 'app', '[id]'), { recursive: true });
  fs.writeFileSync(path.join(workdir, 'app', '[id]', 'page.tsx'), 'export default function Page() {}\n');
  model.reply(
    'cite a file',
    'See `src/app.go:12`, `src/app.go:20-25`, `app/[id]/page.tsx` and [the readme](README.md).',
  );
  await startThread(page, project, 'cite a file');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const tag = conv.getByRole('link', { name: /^Open \S*src\/app\.go at line 12$/ });
  await expect(tag).toContainText('app.go');
  await expect(tag).toContainText('12');
  // A line range and a route folder name link too.
  await expect(conv.getByRole('link', { name: /^Open \S*src\/app\.go at line 20$/ })).toBeVisible();
  await expect(conv.getByRole('link', { name: /^Open \S*app\/\[id\]\/page\.tsx$/ })).toBeVisible();
  await tag.click();
  const preview = page.getByRole('complementary', { name: 'Preview app.go' });
  await expect(preview).toBeVisible();
  await expect(preview.getByText('// line 12', { exact: true })).toBeVisible();
  const marked = preview.getByRole('row').and(page.locator('[aria-current="location"]'));
  await expect(marked).toHaveAttribute('aria-rowindex', '12');
  await expect(marked).toHaveAccessibleName('12 // line 12');
  await expect(marked).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(tag).toBeFocused();

  await conv.getByRole('link', { name: /README\.md/ }).click();
  const readme = page.getByRole('complementary', { name: 'Preview README.md' });
  await expect(readme).toBeVisible();
  await expect(page.getByRole('complementary', { name: /^Preview / })).toHaveCount(1);
});

test("a background command's output opens in the Command output panel, and Jump to latest shows its end", async ({
  page,
  project,
  model,
}) => {
  model.toolRound(
    'count in the background',
    [
      {
        id: 'call_bg',
        name: 'bash',
        arguments: { command: 'seq 1 5000; sleep 20', description: 'Count to 5000', mode: 'async', detach: true },
      },
    ],
    'Started the count.',
  );
  await startYoloThread(page, project, 'count in the background');
  const conv = conversation(page);
  await expect(conv.getByText('Started the count.')).toBeVisible();
  await page.getByRole('button', { name: /^Count to 5000 .*background command, running\. Show its output$/ }).click();
  const panel = page
    .getByRole('complementary', { name: 'Command output' })
    .or(page.getByRole('dialog', { name: 'Command output' }));
  const out = panel.getByRole('region', { name: 'Output of seq 1 5000; sleep 20' });
  // The panel reads from the start in chunks; Jump to latest reads the newest chunk and stays at the end.
  await expect(out.locator('pre')).toContainText(/^1\n2\n3\n/);
  await out.getByRole('button', { name: 'Jump to latest' }).click();
  await expect(out.locator('pre')).toHaveText(/\n4999\n5000\s*$/);
  await expect(out.getByText('Running. New output appears here.')).toBeVisible();
  await expect.poll(() => out.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(24);
  const before = await conv.evaluate((el) => el.scrollTop);
  await panel.getByRole('button', { name: 'Close command output' }).click();
  await expect(panel).toHaveCount(0);
  expect(Math.abs((await conv.evaluate((el) => el.scrollTop)) - before)).toBeLessThanOrEqual(2);
});

test("Finish evidence: Changes opens with the checks, the claims and what nothing backs, and the turn's files", async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  fs.writeFileSync(
    path.join(workdir, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts: { test: 'exit 0', build: 'exit 1' } }),
  );
  // The edit first, then the checks, so the test run comes after every change.
  model.on(
    { toolCallId: 'call_build' },
    { content: 'I created `b.py`. All tests pass. The build passes. I updated the README.' },
    {},
    'result of call_build',
  );
  model.on(
    { toolCallId: 'call_edit' },
    {
      toolCalls: [
        {
          id: 'call_tests',
          name: 'bash',
          arguments: JSON.stringify({ command: 'npm test', description: 'Run the tests' }),
        },
        {
          id: 'call_build',
          name: 'bash',
          arguments: JSON.stringify({ command: 'npm run build', description: 'Build' }),
        },
      ],
    },
    {},
    'checks after call_edit',
  );
  model.on(
    { userMessage: 'finish with evidence' },
    {
      toolCalls: [
        {
          id: 'call_edit',
          name: 'create',
          arguments: JSON.stringify({ path: path.join(workdir, 'b.py'), file_text: 'y=2\n' }),
        },
      ],
    },
    {},
    'edit for finish with evidence',
  );
  await startThread(page, project, 'finish with evidence');
  await yolo(page, uam.api);
  await expect(threadState(page, 'Finished')).toBeVisible();

  // The work column says how the checks went; the row opens Changes, where the evidence is.
  await page.getByRole('button', { name: /^Checks failed .*Show the evidence$/ }).click();
  const card = page.getByRole('region', { name: 'Finished — check the evidence' });
  await expect(card).toContainText('2 claims not verified');
  const rows = card.getByRole('listitem');
  // The checks first, failures first, each with its command, exit status and output.
  await expect(rows.nth(0)).toHaveText(/^Ran the build\s*npm run build · exit 1 · /);
  await expect(rows.nth(0).getByRole('img', { name: 'Failed' })).toBeVisible();
  await expect(rows.nth(1)).toHaveText(/^Ran the tests\s*npm test · exit 0 · /);
  await expect(rows.nth(1).getByRole('img', { name: 'Passed' })).toBeVisible();
  // Then each claim with what backs it, or why nothing does.
  const claim = (words: string) => rows.filter({ hasText: `“${words}”` });
  await expect(claim('All tests pass.')).toContainText('Backed by npm test · exit 0');
  await expect(claim('All tests pass.').getByRole('img', { name: 'Verified' })).toBeVisible();
  await expect(claim('The build passes.')).toContainText('Not verified · the last run failed (exit 1)');
  await expect(claim('I updated the README.')).toContainText('Not verified · no edit to README in this turn');
  await expect(claim('I updated the README.').getByRole('img', { name: 'Not verified' })).toBeVisible();
  // Then the files the turn changed.
  await expect(card.getByRole('heading', { name: 'Changed in this turn' })).toBeVisible();
  await expect(rows.filter({ hasText: 'b.py' })).toHaveText(/^b\.py\s*1 added\s*\+1$/);

  await rows.nth(0).getByRole('button', { name: 'Show output' }).click();
  const output = page
    .getByRole('complementary', { name: 'Command output' })
    .or(page.getByRole('dialog', { name: 'Command output' }));
  await expect(output.getByRole('region', { name: 'Output of npm run build' })).toContainText('exit 1');
});

test("a turn's details count its changed files again when the plan file is known after the turn ended", async ({
  page,
  uam,
  model,
  workdir,
}) => {
  // Outside Git the end line has no files part, so the count in the details is the only one.
  const dir = `${workdir}-plain`;
  fs.mkdirSync(dir);
  const project = (await uam.api('POST', '/api/projects', { dir })) as Project;
  // The page does not learn where the plan is until the case says so; the stream's frames pass byte for byte otherwise.
  const hide = (text: string) => text.replaceAll('"plan_path":', '"plan_hide":');
  let seq = 0;
  let heard = Date.now();
  const streams: ((frame: string) => void)[] = [];
  await page.route('**/api/sessions/**', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, body: hide(await response.text()) });
  });
  await page.routeWebSocket(/\/api\/events\/socket/, (ws) => {
    const server = ws.connectToServer();
    streams.push((frame) => ws.send(Buffer.from(frame)));
    server.onMessage((m) => {
      if (typeof m === 'string') return ws.send(m);
      const text = m.toString('latin1');
      heard = Date.now();
      for (const [, n] of text.matchAll(/"seq":(\d+)/g)) seq = Math.max(seq, Number(n));
      ws.send(Buffer.from(hide(text), 'latin1'));
    });
    ws.onMessage((m) => server.send(m));
  });

  model.reply('open the folder', 'It is open.');
  const id = (await startThread(page, project, 'open the folder')).split('#task=')[1];
  await expect(threadState(page, 'Finished')).toBeVisible();
  await yolo(page, uam.api);
  const plan = path.join(uam.home, '.copilot', 'session-state', id, 'plan.md');
  model.toolRound(
    'write the plan and the code',
    [
      { id: 'call_plan', name: 'create', arguments: { path: plan, file_text: '# Plan\n' } },
      { id: 'call_code', name: 'create', arguments: { path: path.join(dir, 'a.go'), file_text: 'package a\n' } },
    ],
    'Both are written.',
  );
  await send(page, 'write the plan and the code');
  const conv = conversation(page);
  await expect(conv.getByText('Both are written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await toggleDetails(turnDetails(page));
  await expect(conv.getByText('2 files changed')).toBeVisible();

  // Any other news of the Thread would draw the line again: wait until the service has said nothing for a second.
  await expect.poll(() => Date.now() - heard).toBeGreaterThan(1000);
  const frame = { seq: seq + 1, session_id: id, plan_version: 99, plan_path: plan };
  for (const push of streams) push(`event: plan_version\ndata: ${JSON.stringify(frame)}\n\n`);
  await expect(conv.getByText('1 file changed')).toBeVisible();
  await expect(conv.getByText('2 files changed')).toHaveCount(0);
});
