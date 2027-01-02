// Permission requests: what the form shows, session approval, yolo.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import {
  stepCalled,
  conversation,
  expect,
  send,
  startThread,
  test,
  threadState,
  toolResult,
  freshPointer,
  request,
  openPermissions,
} from './harness';
import { script } from './activity-helpers';
import { modelButton, modelMenu, permits, pickMode } from './composer-helpers';
import { diffLine } from './workspace-helpers';

test('a file write asks with its diff and the path once; a long reason is cut', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const reason = `Because ${'the marker must exist '.repeat(30)}END-OF-REASON`;
  script(model, { userMessage: 'write then run' }, [
    [
      {
        id: 'call_write',
        name: 'create',
        arguments: {
          path: path.join(workdir, 'proposed.txt'),
          file_text: 'first proposed line\nsecond proposed line\n',
        },
      },
    ],
    [{ id: 'call_reason', name: 'bash', arguments: { command: 'printf r > reasoned.txt', description: reason } }],
    'Wrote and ran.',
  ]);
  await startThread(page, project, 'write then run');
  // Regression: the CLI's patch starts with a blank line, and the card showed it raw, headers and all.
  const card = request(page, 'Write a file');
  const change = card.getByRole('region', { name: 'Proposed change' });
  await expect(diffLine(change, 'added', /^first proposed line$/)).toBeVisible();
  await expect(diffLine(change, 'added', /^second proposed line$/)).toBeVisible();
  // The path stands once, as the diff's caption, relative to the Thread's folder, with none of the patch's own headers.
  await expect(card.getByText('proposed.txt', { exact: true })).toHaveCount(1);
  await expect(card).not.toContainText(workdir);
  await expect(card).not.toContainText('+++ b/');
  expect(fs.existsSync(path.join(workdir, 'proposed.txt'))).toBe(false);
  await card.getByRole('button', { name: 'Allow once' }).click();

  const shell = request(page, 'Run a shell command');
  const shown = shell.getByText(/^Because the marker must exist/);
  await expect(shown).toBeVisible();
  const text = (await shown.textContent()) ?? '';
  expect(text).not.toContain('END-OF-REASON');
  expect(text.length).toBeGreaterThan(250);
  expect(text.length).toBeLessThanOrEqual(310);
  // The button is where the last one was.
  await freshPointer(page);
  await shell.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Wrote and ran.')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'proposed.txt'), 'utf8')).toBe(
    'first proposed line\nsecond proposed line\n',
  );
});

test('a grant for the session, where Copilot offers it, names what it allows, stays secondary after two Allow once, and then covers the next request', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const write = (n: number) => [
    { id: `call_w${n}`, name: 'create', arguments: { path: path.join(workdir, `s${n}.txt`), file_text: `s${n}\n` } },
  ];
  script(model, { userMessage: 'four writes' }, [write(1), write(2), write(3), write(4), 'Four written.']);
  // The CLI ends the turn on a denial without asking the model again.
  model.on(
    { userMessage: 'fetch a page' },
    {
      toolCalls: [
        { id: 'call_fetch', name: 'web_fetch', arguments: JSON.stringify({ url: 'https://example.invalid/page' }) },
      ],
    },
    {},
    'fetch',
  );
  await startThread(page, project, 'fetch a page');
  const conv = conversation(page);
  // Copilot offers no session approval for a URL, and uam adds none.
  const fetch = request(page, 'Fetch a web page');
  await expect(fetch.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(fetch.getByRole('button', { name: /in this session$/ })).toHaveCount(0);
  await fetch.getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Stopped').getByText('Stopped by you')).toBeVisible();

  await send(page, 'four writes');
  const card = (n: number) => request(page, 'Write a file').filter({ hasText: `s${n}.txt` });
  for (const n of [1, 2]) {
    // What the wider yes allows is the name of its place, so a screen reader says it with that button alone.
    await expect(
      card(n)
        .getByRole('group', { name: 'In this session: every file write', exact: true })
        .getByRole('button', { name: 'Allow in this session' }),
    ).toBeVisible();
    // The main button stands last, at the right.
    await expect(card(n).getByRole('button').last()).toHaveText('Allow once');
    // The next request comes to the place of this one.
    await freshPointer(page);
    await card(n).getByRole('button', { name: 'Allow once' }).click();
  }
  await expect(card(3).getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(card(3).getByRole('button').last()).toHaveText('Allow once');
  await card(3).getByRole('button', { name: 'Allow in this session' }).click();
  // The session approval covers the fourth write: no card.
  await expect(conv.getByText('Four written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 's4.txt'), 'utf8')).toBe('s4\n');
});

test('a destructive shell request says why and has no main button; a harmless one gets no warning', async ({
  page,
  project,
  model,
}) => {
  script(model, { userMessage: 'touch then clean' }, [
    [{ id: 'call_touch', name: 'bash', arguments: { command: 'touch harmless.txt', description: 'Make a marker' } }],
    [
      {
        id: 'call_clean',
        name: 'bash',
        arguments: {
          command: 'chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*',
          description: 'Clean the zsh cache',
        },
      },
    ],
  ]);
  await startThread(page, project, 'touch then clean');
  const cards = request(page, 'Run a shell command');
  const background = (el: Element) => getComputedStyle(el).backgroundColor;

  const harmless = cards.filter({ hasText: 'touch harmless.txt' });
  await expect(harmless.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(harmless.getByText('Deletes files')).toHaveCount(0);
  await expect(harmless).not.toHaveAccessibleName(/outside the project/);
  // Allow once is the filled main button; Deny is neutral, not red.
  const deny = harmless.getByRole('button', { name: 'Deny' });
  expect(await harmless.getByRole('button', { name: 'Allow once' }).evaluate(background)).not.toBe(
    await deny.evaluate(background),
  );
  // The session option says what it allows and until when.
  const wider = harmless.getByRole('button', { name: 'Allow in this session' });
  await expect(
    harmless.getByRole('group', { name: 'In this session: every touch command', exact: true }).getByRole('button'),
  ).toHaveText(['Allow in this session']);
  await expect(harmless.getByText('In this session: every touch command')).toBeVisible();
  // No stands apart from the two that allow it.
  const [no, more, yes] = await Promise.all(
    [deny, wider, harmless.getByRole('button', { name: 'Allow once' })].map(async (one) => (await one.boundingBox())!),
  );
  expect(more.x - (no.x + no.width)).toBeGreaterThanOrEqual(24);
  expect(yes.x).toBeGreaterThan(more.x + more.width);
  await harmless.getByRole('button', { name: 'Allow once' }).click();

  const risky = cards.filter({ hasText: 'rm -f' });
  await expect(risky).toHaveAccessibleName('Permission: Run a shell command outside the project');
  await expect(risky.getByText('Deletes files · Changes file permissions')).toBeVisible();
  // The command wraps only at spaces, so no line break splits "rm -f".
  const flag = risky.locator('pre span', { hasText: /^-f$/ });
  // The code block keeps a word whole, also where the line is full: at each width its text is on one line.
  const parts = (word: Locator) =>
    word.evaluate((el) => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size;
    });
  const block = flag.locator('xpath=ancestor::pre');
  for (const width of [60, 80, 100, 120, 400]) {
    await block.evaluate((el, px) => (el.style.width = `${px}px`), width);
    expect(await parts(flag), `${width}px`).toBe(1);
    // A word that is longer than the line breaks, so nothing of the command is out of sight at the side.
    expect(await block.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px`).toBeLessThanOrEqual(1);
  }
  await block.evaluate((el) => el.style.removeProperty('width'));
  // No option is the main button: Allow once looks like Deny, and stays last.
  // The previous approval leaves the pointer over this button. Compare both buttons at rest.
  await page.mouse.move(0, 0);
  const once = risky.getByRole('button', { name: 'Allow once' });
  expect(await once.evaluate(background)).toBe(await risky.getByRole('button', { name: 'Deny' }).evaluate(background));
  await expect(risky.getByRole('button').last()).toHaveText('Allow once');
  await risky.getByRole('button', { name: 'Deny' }).click();
  // Copilot asked for it, and ends the turn on a denial.
  await expect(threadState(page, 'Stopped').getByText('Stopped by you')).toBeVisible();
});

async function watchPermissionCards(page: Page) {
  // A closing card is already absent from the accessibility tree. Wait for its
  // button to leave the DOM before observing every mutation during the next turn.
  await expect(page.locator('button').filter({ hasText: /^Allow once$/ })).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as { cardsSeen: number };
    w.cardsSeen = 0;
    new MutationObserver(() => {
      if ([...document.querySelectorAll('button')].some((b) => b.textContent === 'Allow once')) w.cardsSeen++;
    }).observe(document.body, { childList: true, subtree: true });
  });
}

test('switching to yolo allows the waiting request; later requests run with no card and read auto-approved', async ({
  page,
  project,
  model,
  workdir,
}) => {
  model.toolRound(
    'wait for yolo',
    [{ id: 'call_wait', name: 'bash', arguments: { command: 'printf one > one.txt', description: 'Write one' } }],
    'One written.',
  );
  model.toolRound(
    'run in yolo',
    [{ id: 'call_yolo', name: 'bash', arguments: { command: 'printf two > two.txt', description: 'Write two' } }],
    'Two written.',
  );
  await startThread(page, project, 'wait for yolo');
  const cards = request(page, 'Run a shell command');
  await expect(cards).toBeVisible();
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  // The model menu says what Allow all lets through now.
  await openPermissions(page);
  await expect(modelMenu(page).getByText(/^1 request waits\. Allow all allows it too:/)).toContainText(
    'printf one > one.txt',
  );
  await modelMenu(page).getByRole('radio', { name: 'Allow all' }).click();
  await expect(conversation(page).getByText('One written.')).toBeVisible();
  await expect(cards).toHaveCount(0);
  expect(fs.readFileSync(path.join(workdir, 'one.txt'), 'utf8')).toBe('one');

  await watchPermissionCards(page);
  await send(page, 'run in yolo');
  await expect(conversation(page).getByText('Two written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'two.txt'), 'utf8')).toBe('two');
  expect(await page.evaluate(() => (window as unknown as { cardsSeen: number }).cardsSeen)).toBe(0);
  await conversation(page).locator('.nd-talk-open').last().click();
  await expect(stepCalled(page, /^Ran\s*printf two > two\.txt/)).toContainText('ok · auto-approved');
});

test('Assisted is refused with the reason while its reviewer model is not offered; the Thread stays in Safe and still asks', async ({
  page,
  project,
  model,
  workdir,
}) => {
  model.reply('warm assisted', 'Warm.');
  // The CLI ends the turn on a denial without asking the model again.
  model.on(
    { userMessage: 'still asks me' },
    {
      toolCalls: [
        {
          id: 'call_asks',
          name: 'bash',
          arguments: JSON.stringify({ command: 'printf a > assisted.txt', description: 'Write it' }),
        },
      ],
    },
    {},
    'asks',
  );
  await startThread(page, project, 'warm assisted');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await pickMode(page, 'Assisted');
  await expect(
    page.getByRole('alert').filter({ hasText: /^GitHub Copilot is signed out; sign in to use the .+ reviewer model$/ }),
  ).toBeVisible();
  await expect(modelButton(page)).toHaveAccessibleName(permits('Safe'));

  await send(page, 'still asks me');
  const card = request(page, 'Run a shell command');
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await card.getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Stopped').getByText('Stopped by you')).toBeVisible();
  expect(fs.existsSync(path.join(workdir, 'assisted.txt'))).toBe(false);
});

test('a command that uses UAM waits and its form says why; Allow all holds none', async ({ page, project, model }) => {
  // The text names UAM's command, and the command itself only prints it.
  const uses = (id: string) => [
    { id, name: 'bash', arguments: { command: 'echo "uam web" MARKER', description: 'Name UAM' } },
  ];
  model.reply('warm for uam', 'Warm.');
  model.toolRound('name uam', uses('call_uam'), 'UAM named.');
  model.toolRound('name it once more', uses('call_uam_again'), 'UAM not named.');
  model.toolRound('name it in allow all', uses('call_uam_yolo'), 'UAM named in Allow all.');
  await startThread(page, project, 'warm for uam');
  await expect(threadState(page, 'Finished')).toBeVisible();

  // uam makes the CLI ask, and holds the request.
  await send(page, 'name uam');
  const card = request(page, 'Run a shell command').filter({ hasText: 'MARKER' });
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  // It says why uam asks; it once read "No reason provided".
  const why =
    "It names UAM's own command, port or address. UAM works with the owner's rights, so only the owner can allow this.";
  await expect(card).toContainText(why);
  await expect(card).not.toContainText('No reason provided');
  expect(toolResult(model, 'call_uam')).toBeUndefined();
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('UAM named.')).toBeVisible();
  expect(toolResult(model, 'call_uam')).toContain('MARKER');

  // Denied, the agent reads the same reason.
  await send(page, 'name it once more');
  await card.getByRole('button', { name: 'Deny' }).click();
  await expect(conversation(page).getByText('UAM not named.')).toBeVisible();
  expect(toolResult(model, 'call_uam_again')).toContain(why);

  // Allow all holds nothing for the owner: the command runs with no card.
  await expect(threadState(page, 'Finished')).toBeVisible();
  await pickMode(page, 'Allow all');
  await watchPermissionCards(page);
  await send(page, 'name it in allow all');
  await expect(conversation(page).getByText('UAM named in Allow all.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(toolResult(model, 'call_uam_yolo')).toContain('MARKER');
  expect(await page.evaluate(() => (window as unknown as { cardsSeen: number }).cardsSeen)).toBe(0);
});
