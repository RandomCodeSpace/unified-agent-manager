// Where the agent needs the user: questions, Needs you across Threads, one Thread in two pages.
import fs from 'node:fs';
import path from 'node:path';
import {
  askArgs,
  conversation,
  enterOnRequest,
  expect,
  newThread,
  openHome,
  send,
  startThread,
  tally,
  test,
  threadState,
  toggleDetails,
  toolResult,
  turnDetails,
  type Model,
  rowName,
  stepCalled,
  openStep,
} from './harness';
import { script } from './activity-helpers';

test('questions: the recommended choice arrives staged, Enter sends it, several choices go together, and Decline declines', async ({
  page,
  project,
  model,
}) => {
  const ask = (id: string, question: string, choices: string[]) => [
    { id, name: 'ask_user', arguments: askArgs(question, choices) },
  ];
  script(model, { userMessage: 'ask the colour' }, [
    ask('call_colour', 'The theme needs a colour. Which colour?', ['Blue (Recommended)', 'Red']),
    'Colour noted.',
  ]);
  script(model, { userMessage: 'ask the files' }, [
    ask('call_files', 'Three files match the pattern. Which files? (Choose any that apply)', [
      'a.txt',
      'b.txt',
      'c.txt',
    ]),
    'Files noted.',
  ]);
  script(model, { userMessage: 'ask the size' }, [
    ask('call_size', 'The order needs a size. Which size?', ['Small', 'Large']),
    'No size then.',
  ]);
  await startThread(page, project, 'ask the colour');
  const answer = page.getByRole('textbox', { name: 'Your answer' });
  const blue = page.getByRole('radiogroup', { name: 'Which colour?' }).getByRole('radio', { name: 'Blue Recommended' });
  // The recommended option arrives staged (owner, 2026-12-17): Enter in the empty box sends it.
  await expect(blue).toBeChecked();
  await expect(answer).toBeFocused();
  await enterOnRequest(page, (timeout) => expect(blue).toHaveCount(0, { timeout }));
  await expect(conversation(page).getByText('Colour noted.')).toBeVisible();
  expect(toolResult(model, 'call_colour')).toContain('Blue');

  await send(page, 'ask the files');
  const files = page.getByRole('group', { name: 'Which files?' });
  await files.getByRole('checkbox', { name: 'a.txt' }).check();
  await files.getByRole('checkbox', { name: 'c.txt' }).check();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Files noted.')).toBeVisible();
  const picked = toolResult(model, 'call_files') ?? '';
  expect(picked).toContain('a.txt');
  expect(picked).toContain('c.txt');
  expect(picked).not.toContain('b.txt');

  await send(page, 'ask the size');
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  // Without a recommended option nothing is staged: Enter in the empty box sends nothing.
  await expect(page.getByRole('button', { name: /^Answer/ })).toHaveAttribute('aria-disabled', 'true');
  await answer.press('Enter');
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  expect(toolResult(model, 'call_size')).toBeUndefined();
  await page.getByRole('button', { name: 'Decline' }).click();
  await expect(conversation(page).getByText('No size then.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(toolResult(model, 'call_size')).not.toMatch(/Small|Large/);
});

/** Answers `ask three things` with a form: two choices with a recommendation, then an optional note. */
function askThreeThings(model: Model) {
  const choice = (value: string, title: string) => ({ const: value, title });
  script(model, { userMessage: 'ask three things' }, [
    [
      {
        id: 'call_form',
        name: 'ask_user',
        arguments: {
          message: 'Three choices before I push the fix.',
          requestedSchema: {
            properties: {
              a_approach: {
                type: 'string',
                title: 'Approach',
                description: 'How should I bring the branch up to date?',
                oneOf: [
                  choice('rebase', 'Rebase onto main (Recommended)'),
                  choice('merge', 'Merge main into the branch'),
                ],
              },
              b_target: {
                type: 'string',
                title: 'Target',
                description: 'Where should it deploy?',
                oneOf: [choice('staging', 'staging (Recommended)'), choice('production', 'production')],
              },
              c_notes: { type: 'string', title: 'Notes', description: 'Anything the commit message should mention?' },
            },
          },
        },
      },
    ],
    'Form noted.',
  ]);
}

test('a form of several questions: a tab each on the composer, recommended picks, a click moves on, a double click confirms', async ({
  page,
  project,
  model,
}) => {
  askThreeThings(model);
  await startThread(page, project, 'ask three things');
  const tabs = page.getByRole('tablist', { name: 'Questions' }).getByRole('tab');
  await expect(tabs).toHaveText(['Approach, answered', 'Target, Recommended picked', 'Notes, not answered']);
  await expect(page.getByText('1 of 3 answered')).toBeVisible();
  // A click picks and the next question to answer opens; a double click confirms, opening the one still unopened.
  await page.getByRole('radio', { name: 'Merge main into the branch' }).click();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs).toHaveText(['Approach, answered', 'Target, answered', 'Notes, not answered']);
  // Clicks right after a question opens are ignored: try until the double click lands.
  await expect(async () => {
    await page.getByRole('radio', { name: 'production' }).dblclick();
    await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true', { timeout: 500 });
  }).toPass();
  expect(toolResult(model, 'call_form')).toBeUndefined();
  await page.getByRole('textbox', { name: 'Your answer' }).fill('Mention the rollout');
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Form noted.')).toBeVisible();
  const result = toolResult(model, 'call_form') ?? '';
  expect(result).toContain('a_approach=merge');
  expect(result).toContain('b_target=production');
  expect(result).toContain('c_notes=Mention the rollout');
});

test('Enter in a form of several questions opens each question never opened, then sends', async ({
  page,
  project,
  model,
}) => {
  askThreeThings(model);
  await startThread(page, project, 'ask three things');
  const tabs = page.getByRole('tablist', { name: 'Questions' }).getByRole('tab');
  const answer = page.getByRole('button', { name: 'Answer', exact: true });
  await expect(tabs).toHaveText(['Approach, answered', 'Target, Recommended picked', 'Notes, not answered']);
  await expect(page.getByRole('textbox', { name: 'Your answer' })).toBeFocused();
  // The button names Enter as its key only once Enter sends.
  await expect(answer).not.toHaveAttribute('aria-keyshortcuts', 'Enter');
  for (const next of [1, 2]) {
    await enterOnRequest(page, (timeout) =>
      expect(tabs.nth(next)).toHaveAttribute('aria-selected', 'true', { timeout }),
    );
    expect(toolResult(model, 'call_form')).toBeUndefined();
  }
  await expect(answer).toHaveAttribute('aria-keyshortcuts', 'Enter');
  await enterOnRequest(page, (timeout) => expect(tabs).toHaveCount(0, { timeout }));
  await expect(conversation(page).getByText('Form noted.')).toBeVisible();
  const result = toolResult(model, 'call_form') ?? '';
  expect(result).toContain('a_approach=rebase');
  expect(result).toContain('b_target=staging');
});

test('Needs you: a Thread waiting on permission is flagged in the sidebar while another Thread is open, and clears once answered', async ({
  page,
  project,
  model,
  workdir,
}) => {
  model
    .toolRound(
      'needs a permission',
      [{ id: 'call_perm', name: 'bash', arguments: { command: 'printf hi > hi.txt', description: 'Say hi' } }],
      'Said hi.',
    )
    .title('needs a permission', 'Waiting thread');
  model.reply('meanwhile hello', 'Hello meanwhile.').title('meanwhile hello', 'Other thread');
  // Another case can leave a Thread that needs you on this service.
  await openHome(page);
  await expect(page.getByRole('status').filter({ hasText: /^Connected$/ })).toBeAttached();
  const inbox = tally(page, 'need you');
  const others = (await inbox.count()) ? Number.parseInt(await inbox.innerText(), 10) : 0;
  await startThread(page, project, 'needs a permission');
  await expect(threadState(page, 'Needs permission')).toBeVisible();

  await newThread(page, project);
  await send(page, 'meanwhile hello');
  await expect(conversation(page).getByText('Hello meanwhile.')).toBeVisible();
  const rows = page
    .getByRole('list', { name: 'Unsettled threads' })
    .getByRole('button', { name: rowName({ project: project.name }) });
  const waiting = rows.filter({ hasText: 'Waiting thread' });
  await expect(waiting).toHaveAccessibleName(rowName({ title: 'Waiting thread', state: 'Needs permission' }));
  await expect(rows.filter({ hasText: 'Other thread' })).toHaveAccessibleName(
    rowName({ title: 'Other thread', state: 'Finished' }),
  );
  await expect(inbox).toHaveText(others ? `${others + 1} need you` : '1 needs you');

  await waiting.click();
  await conversation(page)
    .getByRole('group', { name: 'Run shell command' })
    .getByRole('button', { name: 'Allow once' })
    .click();
  await expect(conversation(page).getByText('Said hi.')).toBeVisible();
  await expect(waiting).toHaveAccessibleName(rowName({ title: 'Waiting thread', state: 'Finished' }));
  if (others) await expect(inbox).toHaveText(new RegExp(`^${others} needs? you$`));
  else await expect(inbox).toHaveCount(0);
  expect(fs.readFileSync(path.join(workdir, 'hi.txt'), 'utf8')).toBe('hi');
});

// Product bug: once allowed, the older Thread's row jumps above the newer one until a reload (DESIGN.md "Sidebar": creation order, whatever their state).
test.fixme('a sidebar row keeps its creation-order place when its Thread starts working again', async ({
  page,
  project,
  model,
}) => {
  model
    .toolRound(
      'older needs a permission',
      [{ id: 'call_older', name: 'bash', arguments: { command: 'printf hi > older.txt', description: 'Say hi' } }],
      'Older done.',
    )
    .title('older needs a permission', 'Older thread');
  model.reply('newer hello', 'Newer done.').title('newer hello', 'Newer thread');
  await startThread(page, project, 'older needs a permission');
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  await newThread(page, project);
  await send(page, 'newer hello');
  await expect(conversation(page).getByText('Newer done.')).toBeVisible();
  const rows = page
    .getByRole('list', { name: 'Unsettled threads' })
    .getByRole('button', { name: rowName({ project: project.name }) });
  await expect(rows.nth(0)).toContainText('Newer thread');
  await rows.filter({ hasText: 'Older thread' }).click();
  await page.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Older done.')).toBeVisible();
  await expect(rows.nth(0)).toContainText('Newer thread');
  await expect(rows.nth(1)).toContainText('Older thread');
});

test('the same Thread in two pages: both stream, a permission answered in one leaves the other, and a third page still loads', async ({
  page,
  context,
  project,
  model,
}) => {
  const lines = Array.from({ length: 12 }, (_, i) => `shared line ${i + 1}`);
  model.reply('warm both', 'Both open.');
  model.on(
    {
      predicate: (req) =>
        req.messages.findLast((m) => m.role === 'assistant')?.tool_calls?.some((c) => c.id === 'call_both') ?? false,
    },
    { content: 'Both done.' },
    {},
    'after both',
  );
  model.on(
    { userMessage: 'stream to both' },
    {
      content: lines.join('\n\n'),
      toolCalls: [
        {
          id: 'call_both',
          name: 'bash',
          arguments: JSON.stringify({ command: 'printf both > both.txt', description: 'Write both' }),
        },
      ],
    },
    { latency: 300, chunkSize: lines[0].length + 2 },
    'stream to both',
  );
  const url = await startThread(page, project, 'warm both');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const other = await context.newPage();
  await other.goto(url);
  await expect(conversation(other).getByText('Both open.')).toBeVisible();

  await send(page, 'stream to both');
  // The second page shows the reply while it still streams.
  await expect(conversation(other).getByText('shared line 3', { exact: true })).toBeVisible();
  await expect(conversation(other).getByText('shared line 12', { exact: true })).toHaveCount(0);
  const card = (p: typeof page) => conversation(p).getByRole('group', { name: 'Run shell command' });
  await expect(card(page)).toBeVisible();
  await card(other).getByRole('button', { name: 'Allow once' }).click();
  await expect(card(page)).toHaveCount(0);
  for (const p of [page, other]) {
    await expect(conversation(p).getByText('Both done.')).toBeVisible();
    // Only an ended turn has details to open.
    await expect(threadState(p, 'Finished')).toBeVisible();
    // The text before the answer is in the details now, once: a step that opens to all of it.
    await toggleDetails(turnDetails(p));
    await expect(conversation(p).getByText('shared line 12', { exact: true })).toHaveCount(0);
    await openStep(stepCalled(p, /^shared line 1$/));
    await expect(conversation(p).getByText('shared line 12', { exact: true })).toHaveCount(1);
  }
  const answers = model
    .served()
    .flatMap((s) => s.request.messages.filter((m) => m.role === 'tool' && m.tool_call_id === 'call_both'));
  expect(answers).toHaveLength(1);

  const third = await context.newPage();
  await third.goto('/#settings');
  await expect(third.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();
  await third.close();
  await other.close();
});

test('a draft typed before a question comes back once it is answered, and a pasted file is refused while it waits', async ({
  page,
  project,
  model,
}) => {
  // The question takes 3 s to arrive: time to type a draft into the message box.
  model.toolRound(
    'ask after a while',
    [
      {
        id: 'call_late',
        name: 'ask_user',
        arguments: askArgs('Two services can use these ports. Which port?', ['8080 (Recommended)', '9090']),
      },
    ],
    'Port noted.',
    { latency: 3000, chunkSize: 100_000 },
  );
  await startThread(page, project, 'ask after a while');
  await expect(threadState(page, 'Working')).toBeVisible();
  await page.getByRole('textbox', { name: 'Message' }).fill('my kept draft');
  // The question leaves the field to the draft until the owner goes to it.
  await page.getByRole('button', { name: 'Answer it' }).click();
  const answer = page.getByRole('textbox', { name: 'Your answer' });
  await expect(answer).toBeVisible();
  await expect(answer).toHaveValue('');
  await expect(threadState(page, 'Needs answer')).toBeVisible();

  await answer.evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(['pasted'], 'pasted.txt', { type: 'text/plain' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.getByText('Answer the question first.')).toBeVisible();

  await page.getByRole('radio', { name: '8080 Recommended' }).click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Port noted.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('my kept draft');
  expect(toolResult(model, 'call_late')).toContain('8080');
  expect(toolResult(model, 'call_late')).not.toContain('my kept draft');
});
