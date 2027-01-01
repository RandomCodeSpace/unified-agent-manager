// What the owner reads when the agent waits on them: the question with the agent's reason and each option's consequence,
// Allow all with a waiting request, the session grants, and a turn a Deny ended.
import { closeModels, modelButton, modelMenu, openModels, permits, pressForm } from './composer-helpers';
import {
  stepCalled,
  contentOf,
  askedLines,
  openStep,
  askArgs,
  conversation,
  expect,
  freshPointer,
  openHome,
  send,
  startThread,
  test,
  threadState,
  toolResult,
  request,
  openPermissions,
  threadList,
} from './harness';
import { row, script } from './activity-helpers';

const ask = (id: string, question: string, choices: string[]) => ({
  id,
  name: 'ask_user',
  arguments: JSON.stringify(askArgs(question, choices)),
});

test("the agent's reason stays in the conversation, the question shows each option's consequence, stages nothing, and keeps a draft typed before it", async ({
  page,
  project,
  model,
}) => {
  model.on({ toolCallId: 'call_keep' }, { content: 'Kept the file.' }, {}, 'after the answer');
  // Held back, so a draft is typed before the question comes.
  model.on(
    { userMessage: 'clean the reports' },
    {
      content: 'The old job left `reports/low_stock.txt`. Nothing reads it any more.',
      toolCalls: [
        ask('call_keep', 'The old job left it behind. Should I delete reports/low_stock.txt?', [
          'Yes, delete it — The 12 Dec snapshot is gone.',
          'No, keep it (Recommended) — The file stays.',
        ]),
      ],
    },
    { latency: 1500, chunkSize: 100_000 },
    'ask',
  );
  model.reply('Also list the reports', 'Listed them.');
  await startThread(page, project, 'clean the reports');
  await page.getByRole('textbox', { name: 'Message' }).fill('Also list the reports');
  // The question leaves the field to the draft until the owner goes to it.
  await page.getByRole('button', { name: 'Answer it' }).click();
  const answer = page.getByRole('textbox', { name: 'Your answer' });
  await expect(answer).toBeVisible();
  const form = page.locator('form').filter({ has: answer });

  // The agent's text before the question shows in the conversation, and the question does not repeat it.
  await expect(conversation(page).getByText('Nothing reads it any more.')).toBeVisible();
  await expect(form.getByText('Nothing reads it any more.')).toHaveCount(0);
  const remove = form.getByRole('button', { name: 'Yes, delete it Destructive. The 12 Dec snapshot is gone.' });
  const keep = form.getByRole('button', { name: 'No, keep it Recommended The file stays.' });
  // Each says its effect in muted words, and nothing is chosen before.
  await expect(remove).toBeVisible();
  await expect(form.getByText('Destructive.', { exact: true })).toBeVisible();
  await expect(form.getByText('Recommended', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Answer', exact: true })).toHaveAttribute('aria-disabled', 'true');
  // The header keeps its pill while the question waits.
  await expect(threadState(page, 'Needs answer').getByText('Needs answer')).toBeVisible();

  // The draft typed before the question is kept, and can wait in the queue meanwhile.
  await expect(form.getByText('Draft kept: Also list the reports')).toBeVisible();
  await pressForm(form, 'Queue it');
  await expect(form.getByText(/^Draft kept/)).toHaveCount(0);

  await keep.click();
  await expect(conversation(page).getByText('Kept the file.')).toBeVisible();
  expect(toolResult(model, 'call_keep')).toContain('No, keep it');
  // The queued draft goes once the turn ends.
  await expect(conversation(page).getByText('Listed them.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
});

test('a batch without a required list waits for all the answers', async ({ page, project, model }) => {
  script(model, { userMessage: 'choose the build' }, [
    [
      {
        id: 'call_batch',
        name: 'ask_user',
        arguments: {
          message: 'The build needs two settings.',
          requestedSchema: {
            properties: {
              platform: { type: 'string', title: 'Platform', enum: ['Linux', 'Windows'] },
              region: { type: 'string', title: 'Region', enum: ['East', 'West'] },
            },
          },
        },
      },
    ],
    'Build choices saved.',
  ]);
  await startThread(page, project, 'choose the build');
  const answer = page.getByRole('button', { name: 'Answer', exact: true });
  const linux = page.getByRole('radio', { name: 'Linux' });
  await expect(linux).toBeVisible();
  await expect(answer).toBeDisabled();
  await linux.click();
  await expect(answer).toBeDisabled();
  await page.getByRole('radio', { name: 'West' }).click();
  await expect(answer).toBeEnabled();
  await answer.click();
  await expect(conversation(page).getByText('Build choices saved.')).toBeVisible();
  expect(toolResult(model, 'call_batch')).toContain('Linux');
  expect(toolResult(model, 'call_batch')).toContain('West');
});

test('an answered question shows the text of each choice, not the key the agent gave it', async ({
  page,
  project,
  model,
}) => {
  const list = (choices: Record<string, string>) =>
    Object.entries(choices).map(([key, title]) => ({ const: key, title }));
  const form = (id: string, properties: Record<string, unknown>, required?: string[]) => ({
    id,
    name: 'ask_user',
    arguments: { message: 'The plan leaves this open.', requestedSchema: { properties, required } },
  });
  script(model, { userMessage: 'plan the discount' }, [
    [
      form('call_one', {
        rule: { type: 'string', title: 'Which rule?', oneOf: list({ A: 'Ten percent', B: 'None' }) },
      }),
    ],
    [
      form('call_many', {
        os: {
          type: 'array',
          title: 'Which systems?',
          items: { anyOf: list({ k1: 'Linux', k2: 'macOS', k3: 'Windows' }) },
        },
      }),
    ],
    [form('call_yes', { ship: { type: 'boolean', title: 'Ship it?' } })],
    // Two fields, and an answer for one: Copilot hands on its value without the name of the field.
    [
      form(
        'call_part',
        {
          a_shape: { type: 'string', title: 'Shape', oneOf: list({ s1: 'Flat list', s2: 'Tree' }) },
          b_note: { type: 'string', title: 'Note' },
        },
        ['a_shape'],
      ),
    ],
    'All settled.',
  ]);
  await startThread(page, project, 'plan the discount');
  const answer = page.getByRole('button', { name: 'Answer', exact: true });
  const line = (question: string) => askedLines(page).filter({ hasText: question });

  await page.getByRole('button', { name: 'Ten percent' }).click();
  await expect(line('Which rule?')).toContainText('Ten percent');
  await page.getByRole('checkbox', { name: 'Linux' }).click();
  await page.getByRole('checkbox', { name: 'Windows' }).click();
  await answer.click();
  await expect(line('Which systems?')).toContainText('Linux, Windows');
  await page.getByRole('button', { name: 'Yes' }).click();
  await expect(line('Ship it?').locator('.nd-talk-result')).toHaveText('Answer: Yes');
  await expect(page.getByRole('radio', { name: 'Flat list' })).toBeVisible();
  await expect(answer).toBeDisabled();
  await page.getByRole('radio', { name: 'Flat list' }).click();
  await expect(answer).toBeEnabled();
  await answer.click();
  await expect(conversation(page).getByText('All settled.')).toBeVisible();
  await expect(line('2 questions')).toContainText('Shape: Flat list');

  // The agent gets its own keys, and the opened question marks the choice.
  expect(toolResult(model, 'call_one')).toContain('A');
  await openStep(line('Which rule?'));
  const choices = await contentOf(line('Which rule?'));
  await expect(choices.getByRole('listitem').filter({ hasText: 'Ten percent' })).toContainText('(chosen)');
});

test('an answered question that names code with slashes stays on one line, and its marks are small when it opens', async ({
  page,
  project,
  model,
}) => {
  const why = 'The registry lists `vendor-name/Large-Model-V4.1-Flash` and `other-vendor/Model3.8-27B` for the build.';
  const question = `${why} Which of them should the default input \`build/model\` name for all other projects?`;
  model.toolRound(
    'set the model',
    [{ id: 'call_model', name: 'ask_user', arguments: askArgs(question, ['The first', 'The second']) }],
    'The model is set.',
  );
  await startThread(page, project, 'set the model');
  await page.getByRole('button', { name: 'The second' }).click();
  await expect(conversation(page).getByText('The model is set.')).toBeVisible();
  const line = askedLines(page);
  await expect(line).toContainText('The second');
  // A break inside a name would make the line two lines high.
  expect((await line.boundingBox())!.height).toBeLessThan(40);

  await openStep(line);
  const block = await contentOf(line);
  const names = await block.locator('code').evaluateAll((all) => all.map((code) => code.getClientRects().length));
  expect(names.length).toBeGreaterThan(0);
  expect(names.every((lines) => lines === 1)).toBe(true);
  const marks = block.getByRole('listitem').locator('svg');
  await expect(marks).toHaveCount(2);
  for (const size of await marks.evaluateAll((all) => all.map((mark) => mark.getBoundingClientRect().width)))
    expect(size).toBeLessThanOrEqual(16);
});

test('a question that does not say why it asks goes back to the agent once, and the owner reads the one that does', async ({
  page,
  project,
  model,
}) => {
  const formats = ['CSV', 'Parquet'];
  const why = 'The folder is empty, so there is no config to copy. Which export format should payouts use?';
  model.on({ toolCallId: 'call_bare' }, { toolCalls: [ask('call_why', why, formats)] }, {}, 'asked again');
  model.on({ toolCallId: 'call_why' }, { content: 'Using CSV.' }, {}, 'answered');
  // Results first: the first fixture that matches answers, and the user message matches every later request too.
  model.on({ userMessage: 'set up payouts' }, { toolCalls: [ask('call_bare', 'Which export format?', formats)] });
  await startThread(page, project, 'set up payouts');
  const question = page.getByRole('group', { name: 'Which export format should payouts use?' });
  await expect(question).toBeVisible();
  // uam answered the bare question itself with what to add; it never reached the owner.
  expect(toolResult(model, 'call_bare')).toContain('does not say why you ask');
  await expect(page.getByRole('group', { name: 'Which export format?', exact: true })).toHaveCount(0);
  // Nor does the conversation show it as a question the owner answered.
  await expect(conversation(page).getByText('You wrote')).toHaveCount(0);
  await expect(conversation(page).getByText(/question answered/)).toHaveCount(0);
  await question.getByRole('button', { name: 'CSV' }).click();
  await expect(conversation(page).getByText('Using CSV.')).toBeVisible();
  expect(toolResult(model, 'call_why')).toContain('CSV');
});

test('on a phone Decline is a word, and Stop stays at the other end of the row', async ({ page, project, model }) => {
  model.toolRound(
    'ask on a phone',
    [
      {
        id: 'call_phone',
        name: 'ask_user',
        arguments: askArgs('The order needs a size. Which size?', ['Small', 'Large']),
      },
    ],
    'Size noted.',
  );
  await startThread(page, project, 'ask on a phone');
  await page.setViewportSize({ width: 390, height: 844 });
  const decline = page.getByRole('button', { name: 'Decline' });
  await expect(decline).toHaveText('Decline');
  await expect(page.getByRole('button', { name: 'Answer', exact: true })).toBeInViewport({ ratio: 1 });
  const [stop, no] = await Promise.all(
    [page.getByRole('button', { name: 'Stop turn' }), decline].map(async (one) => (await one.boundingBox())!),
  );
  expect(no.x - (stop.x + stop.width)).toBeGreaterThan(24);
  await page.getByRole('button', { name: 'Small' }).click();
  await expect(conversation(page).getByText('Size noted.')).toBeVisible();
});

test('Allow all names the request it also allows; session grants are listed in the picker and Clear all drops them in Copilot', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const write = (id: string, name: string) => [
    { id, name: 'create', arguments: { path: `${workdir}/${name}`, file_text: `${name}\n` } },
  ];
  const shell = (id: string, command: string) => [{ id, name: 'bash', arguments: { command, description: 'Run it' } }];
  script(model, { userMessage: 'grant and clear' }, [
    write('call_g1', 'g1.txt'),
    write('call_g2', 'g2.txt'),
    shell('call_wait', 'printf held > held.txt'),
    write('call_g3', 'g3.txt'),
    shell('call_switch', 'printf switched > switched.txt'),
    'All done.',
  ]);
  await startThread(page, project, 'grant and clear');
  const conv = conversation(page);
  await request(page, 'Write a file').getByRole('button', { name: 'Allow in this session' }).click();
  // The second write runs on the grant; the shell request waits.
  const held = request(page, 'Run a shell command');
  await expect(held).toBeVisible();
  await expect(modelButton(page)).toHaveAccessibleName(permits('Safe, 1 allowed'));
  await openModels(page);
  const menu = modelMenu(page);
  await expect(menu.getByText(/^1 request waits\. Allow all allows it too:/)).toContainText('printf held > held.txt');
  await expect(menu.getByText('1 request allowed in this session')).toBeVisible();
  await menu.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(menu.getByRole('list', { name: 'Allowed in this session' }).getByRole('listitem')).toHaveText([
    /^Every file write/,
  ]);
  await menu.getByRole('button', { name: 'Revoke', exact: true }).click();
  await expect(menu.getByText(/allowed in this session$/)).toHaveCount(0);
  await closeModels(page);
  // Beside a request the button stands on the row only while it has a risk to say.
  await expect(modelButton(page)).toHaveCount(0);
  await held.getByRole('button', { name: 'Allow once' }).click();

  // Copilot dropped the grant: the next write asks again.
  const again = request(page, 'Write a file');
  await expect(again).toBeVisible();
  await freshPointer(page);
  await again.getByRole('button', { name: 'Allow once' }).click();

  // A request waiting when the owner switches to Allow all is allowed by the switch, and its row says so.
  const shown = request(page, 'Run a shell command');
  await expect(shown).toBeVisible();
  const asked = Date.now();
  // The owner takes a moment over the request, so its wait is long enough to be named.
  await expect.poll(async () => Date.now() - asked > 1500 && (await shown.isVisible())).toBe(true);
  await openPermissions(page);
  await modelMenu(page).getByRole('radio', { name: 'Allow all' }).click();
  await expect(conv.getByText('All done.')).toBeVisible();
  await conv.locator('.nd-talk-open').last().click();
  // The turn's details keep the wait apart from its time.
  await expect(conv.getByText(/waiting on you \d+s/).last()).toBeVisible();
  await expect(conv.getByText('allowed when you switched to Allow all')).toBeVisible();
  // The request that waited while the picker was open says how long it waited for the owner.
  await expect(conv.getByText(/waited \d+s for you$/).first()).toBeVisible();
});

test('a turn a Deny ended says Stopped by you, names the command under the turn and in its row on Home, and Tell the agent why starts the reply', async ({
  page,
  project,
  model,
}) => {
  model.on(
    { userMessage: 'check the tree' },
    {
      toolCalls: [
        {
          id: 'call_status',
          name: 'bash',
          arguments: JSON.stringify({ command: 'git status --short', description: 'Check' }),
        },
      ],
    },
    {},
    'check',
  );
  model.title('check the tree', 'Tree check');
  model.reply('it is slow here', 'Understood.');
  await startThread(page, project, 'check the tree');
  const card = request(page, 'Run a shell command');
  await expect(card).toBeVisible();
  const thread = page.url();

  // Its row on Home names the command.
  await openHome(page);
  await expect(threadList(page).getByRole('button', { name: /^(Tree check|check the tree)/ })).toContainText(
    'git status --short',
  );
  await page.goto(thread);

  await card.getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Stopped').getByText('Stopped by you')).toBeVisible();
  await expect(threadState(page, 'Finished')).toHaveCount(0);
  await expect(row(page, project.name, 'Tree check').getByText('Finished')).toHaveCount(0);
  const conv = conversation(page);
  await expect(conv.getByText('Stopped: you denied')).toBeVisible();
  // The denied call is a decided request, not a failure: the turn's details count it.
  await conv.locator('.nd-talk-open').last().click();
  await expect(stepCalled(page, /^Ran\s*git status/)).toContainText('denied');
  await expect(conv).not.toContainText(/\b1 failed\b/);
  await conv.getByRole('button', { name: 'Tell the agent why' }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toHaveValue('I denied `git status --short` because ');
  await expect(message).toBeFocused();
  await send(page, 'I denied `git status --short` because it is slow here.');
  await expect(conv.getByText('Understood.')).toBeVisible();
  await expect(conv.getByText('Stopped: you denied')).toHaveCount(0);
});
