// Permission requests: what the card shows, session approval, yolo.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, send, startThread, test, threadState, toolResult } from './harness';
import { pickMode, script } from './activity-helpers';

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
  const card = conversation(page).getByRole('group', { name: 'Write file' });
  const change = card.getByRole('region', { name: 'Proposed change' });
  await expect(change.getByRole('cell', { name: '+first proposed line' })).toBeVisible();
  await expect(change.getByRole('cell', { name: '+second proposed line' })).toBeVisible();
  // The path stands once, as the diff's caption, with none of the patch's own headers.
  await expect(card.getByText(path.join(workdir, 'proposed.txt'))).toHaveCount(1);
  await expect(card).not.toContainText('+++ b/');
  expect(fs.existsSync(path.join(workdir, 'proposed.txt'))).toBe(false);
  await card.getByRole('button', { name: 'Allow once' }).click();

  const shell = conversation(page).getByRole('group', { name: 'Run shell command' });
  const shown = shell.getByText(/^Because the marker must exist/);
  await expect(shown).toBeVisible();
  const text = (await shown.textContent()) ?? '';
  expect(text).not.toContain('END-OF-REASON');
  expect(text.length).toBeGreaterThan(250);
  expect(text.length).toBeLessThanOrEqual(310);
  // Grey: muted against the card's own text.
  const color = (el: Element) => getComputedStyle(el).color;
  expect(await shown.evaluate(color)).not.toBe(await shell.evaluate(color));
  await shell.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Wrote and ran.')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'proposed.txt'), 'utf8')).toBe(
    'first proposed line\nsecond proposed line\n',
  );
});

test('Allow for this session, where Copilot offers it, becomes the main button after two Allow once, and then covers the next request', async ({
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
  const fetch = conv.getByRole('group', { name: 'Fetch URL' });
  await expect(fetch.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(fetch.getByRole('button', { name: 'Allow for this session' })).toHaveCount(0);
  await fetch.getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await send(page, 'four writes');
  const card = (n: number) => conv.getByRole('group', { name: 'Write file' }).filter({ hasText: `s${n}.txt` });
  for (const n of [1, 2]) {
    await expect(card(n).getByRole('button', { name: 'Allow for this session' })).toBeVisible();
    // The main button stands last, at the right.
    await expect(card(n).getByRole('button').last()).toHaveText('Allow once');
    await card(n).getByRole('button', { name: 'Allow once' }).click();
  }
  await expect(card(3).getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(card(3).getByRole('button').last()).toHaveText('Allow for this session');
  await card(3).getByRole('button', { name: 'Allow for this session' }).click();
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
    'Cleaned.',
  ]);
  await startThread(page, project, 'touch then clean');
  const cards = conversation(page).getByRole('group', { name: 'Run shell command' });
  const background = (el: Element) => getComputedStyle(el).backgroundColor;

  const harmless = cards.filter({ hasText: 'touch harmless.txt' });
  await expect(harmless.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(harmless.getByText('Deletes files')).toHaveCount(0);
  await expect(harmless.getByText('Outside the project')).toHaveCount(0);
  // Allow once is the filled main button; Deny is neutral, not red.
  const deny = harmless.getByRole('button', { name: 'Deny' });
  expect(await harmless.getByRole('button', { name: 'Allow once' }).evaluate(background)).not.toBe(
    await deny.evaluate(background),
  );
  // The session option says what it allows and until when.
  await harmless.getByRole('button', { name: 'Allow for this session' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText(
    'Allows every touch command without asking until this Copilot session ends.',
  );
  await harmless.getByRole('button', { name: 'Allow once' }).click();

  const risky = cards.filter({ hasText: 'rm -f' });
  await expect(risky.getByText('Outside the project · Deletes files · Changes file permissions')).toBeVisible();
  // No option is the main button: Allow once looks like Deny, and stays last.
  const once = risky.getByRole('button', { name: 'Allow once' });
  expect(await once.evaluate(background)).toBe(await risky.getByRole('button', { name: 'Deny' }).evaluate(background));
  await expect(risky.getByRole('button').last()).toHaveText('Allow once');
  await risky.getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();
});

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
  const cards = conversation(page).getByRole('group', { name: 'Run shell command' });
  await expect(cards).toBeVisible();
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  await pickMode(page, 'Allow all');
  await expect(conversation(page).getByText('One written.')).toBeVisible();
  await expect(cards).toHaveCount(0);
  expect(fs.readFileSync(path.join(workdir, 'one.txt'), 'utf8')).toBe('one');

  // Counts every change of the page that leaves a permission card's button in it, from here on.
  await page.evaluate(() => {
    const w = window as unknown as { cardsSeen: number };
    w.cardsSeen = 0;
    new MutationObserver(() => {
      if ([...document.querySelectorAll('button')].some((b) => b.textContent === 'Allow once')) w.cardsSeen++;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await send(page, 'run in yolo');
  await expect(conversation(page).getByText('Two written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'two.txt'), 'utf8')).toBe('two');
  expect(await page.evaluate(() => (window as unknown as { cardsSeen: number }).cardsSeen)).toBe(0);
  await conversation(page).getByRole('button', { name: '1 command. Show the activity of this turn' }).last().click();
  await expect(
    conversation(page).getByRole('button', { name: 'Ran printf two > two.txt , ok , auto-approved' }),
  ).toBeVisible();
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
    page
      .getByRole('alert')
      .filter({ hasText: /^assisted permissions need the .+ reviewer model, which this account does not offer$/ }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Permissions and execution: Safe · Interactive' })).toBeVisible();

  await send(page, 'still asks me');
  const card = conversation(page).getByRole('group', { name: 'Run shell command' });
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await card.getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.existsSync(path.join(workdir, 'assisted.txt'))).toBe(false);
});

test('in Allow all a shell read of a credential file waits on a card; an everyday read runs with none', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.writeFileSync(path.join(workdir, '.env'), 'SECRET_MARKER=1\n');
  fs.writeFileSync(path.join(workdir, 'README.md'), 'readme marker\n');
  model.reply('warm allow all', 'Warm.');
  model.toolRound(
    'read the readme',
    [{ id: 'call_readme', name: 'bash', arguments: { command: 'cat README.md', description: 'Read the readme' } }],
    'Readme read.',
  );
  model.toolRound(
    'read the env',
    [{ id: 'call_env', name: 'bash', arguments: { command: 'cat .env', description: 'Read the env' } }],
    'Env read.',
  );
  model.toolRound(
    'read it once more',
    [{ id: 'call_env_again', name: 'bash', arguments: { command: 'cat .env', description: 'Read the env again' } }],
    'Env not read.',
  );
  await startThread(page, project, 'warm allow all');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await pickMode(page, 'Allow all');

  // Counts every change of the page that leaves a permission card's button in it.
  await page.evaluate(() => {
    const w = window as unknown as { cardsSeen: number };
    w.cardsSeen = 0;
    new MutationObserver(() => {
      if ([...document.querySelectorAll('button')].some((b) => b.textContent === 'Allow once')) w.cardsSeen++;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await send(page, 'read the readme');
  await expect(conversation(page).getByText('Readme read.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(toolResult(model, 'call_readme')).toContain('readme marker');
  expect(await page.evaluate(() => (window as unknown as { cardsSeen: number }).cardsSeen)).toBe(0);

  // The CLI runs a plain read without asking; uam makes it ask, and holds the request.
  await send(page, 'read the env');
  const card = conversation(page).getByRole('group', { name: 'Run shell command' }).filter({ hasText: 'cat .env' });
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  // The card says why uam asks; it once read "No reason provided".
  const why = 'It names a credential file or a private folder of UAM or Copilot, so no mode runs it without the owner.';
  await expect(card).toContainText(why);
  await expect(card).not.toContainText('No reason provided');
  expect(toolResult(model, 'call_env')).toBeUndefined();
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Env read.')).toBeVisible();
  expect(toolResult(model, 'call_env')).toContain('SECRET_MARKER');

  // Denied, the agent reads the same reason.
  await send(page, 'read it once more');
  await conversation(page)
    .getByRole('group', { name: 'Run shell command' })
    .filter({ hasText: 'cat .env' })
    .getByRole('button', { name: 'Deny' })
    .click();
  await expect(conversation(page).getByText('Env not read.')).toBeVisible();
  expect(toolResult(model, 'call_env_again')).toContain(why);
  expect(toolResult(model, 'call_env_again')).not.toContain('SECRET_MARKER');
});

test('in Allow all a command uam cannot read gets a review, and without a decision model its card keeps waiting', async ({
  page,
  project,
  model,
  workdir,
  uam,
}) => {
  // uam's own counts, read through a fresh scan; this worker's service keeps them across tests.
  const count = async (key: string) => {
    type Stats = { stats: { key: string; value: string }[]; scanning: boolean };
    let stats = (await uam.api('GET', '/api/session-stats?scan=1')) as Stats;
    while (stats.scanning) {
      await new Promise((r) => setTimeout(r, 100));
      stats = (await uam.api('GET', '/api/session-stats')) as Stats;
    }
    return Number(stats.stats.find((s) => s.key === `uam.${key}`)?.value ?? 0);
  };
  const outcomes = async () => {
    const all = await Promise.all(
      ['approved', 'asked_owner', 'abstained', 'failed'].map((o) => count(`held_review_unreadable_${o}`)),
    );
    return all.reduce((a, b) => a + b, 0);
  };
  const reviewed = await count('held_review_unreadable');
  const ended = await outcomes();
  const approved = await count('held_review_unreadable_approved');
  model.reply('warm allow all for a review', 'Warm.');
  model.toolRound(
    'run the computed command',
    [
      {
        id: 'call_computed',
        name: 'bash',
        arguments: { command: 'X=\'printf "held\\n" > held.txt\'; eval "$X"', description: 'Write a computed line' },
      },
    ],
    'Computed ran.',
  );
  await startThread(page, project, 'warm allow all for a review');
  await expect(threadState(page, 'Finished')).toBeVisible();
  await pickMode(page, 'Allow all');

  await send(page, 'run the computed command');
  const card = conversation(page).getByRole('group', { name: 'Run shell command' }).filter({ hasText: 'held.txt' });
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await expect(card).toContainText('UAM cannot read all of this command');
  // The review ran once and ended without an approval: this pack has no decision model.
  await expect.poll(() => count('held_review_unreadable')).toBe(reviewed + 1);
  await expect.poll(outcomes).toBe(ended + 1);
  expect(await count('held_review_unreadable_approved')).toBe(approved);
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
  expect(fs.existsSync(path.join(workdir, 'held.txt'))).toBe(false);
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Computed ran.')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'held.txt'), 'utf8')).toBe('held\n');
});
