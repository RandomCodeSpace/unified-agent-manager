// What the owner reads when the agent waits on them (UI review 2026-12-13, question and permission mocks): the question
// card with the agent's reason and each option's consequence, a subagent's question, Allow all with a waiting
// request, the session grants, and a turn a Deny ended.
import { conversation, expect, openHome, send, startThread, test, threadState, toolResult } from './harness';
import { delegate, row, script, subagentAsked } from './activity-helpers';

const ask = (id: string, question: string, choices: string[]) => ({
  id,
  name: 'ask_user',
  arguments: JSON.stringify({ question, choices }),
});

test("the agent's reason stays in the conversation, the question card shows each option's consequence, stages nothing, and keeps a draft typed before it", async ({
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
  const answer = page.getByRole('textbox', { name: 'Your answer' });
  await expect(answer).toBeVisible();
  const form = page.locator('form').filter({ has: answer });

  // The agent's text before the question shows in the conversation, and the card does not repeat it.
  await expect(conversation(page).getByText('Nothing reads it any more.')).toBeVisible();
  await expect(form.getByText('Nothing reads it any more.')).toHaveCount(0);
  const remove = form.getByRole('radio', { name: 'Yes, delete it — The 12 Dec snapshot is gone.' });
  const keep = form.getByRole('radio', { name: 'No, keep it (Recommended) — The file stays.' });
  await expect(remove).not.toBeChecked();
  await expect(keep).not.toBeChecked();
  await expect(form.getByText('Destructive')).toBeVisible();
  await expect(form.getByText('Recommended', { exact: true })).toBeVisible();
  await expect(form.getByText('The file stays.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Answer', exact: true })).toHaveAttribute('aria-disabled', 'true');
  // The header keeps its pill while the question waits.
  await expect(threadState(page, 'Needs answer').getByText('Needs answer')).toBeVisible();

  // The draft typed before the question is kept, and can wait in the queue meanwhile.
  await expect(form.getByText('Draft kept: Also list the reports')).toBeVisible();
  await form.getByRole('button', { name: 'Queue it' }).click();
  await expect(form.getByText(/^Draft kept/)).toHaveCount(0);

  await keep.click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Kept the file.')).toBeVisible();
  expect(toolResult(model, 'call_keep')).toContain('No, keep it');
  // The queued draft goes once the turn ends.
  await expect(conversation(page).getByText('Listed them.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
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
  const question = page.getByRole('group', { name: why });
  await expect(question).toBeVisible();
  // uam answered the bare question itself with what to add; it never reached the owner.
  expect(toolResult(model, 'call_bare')).toContain('does not say why you ask');
  await expect(page.getByRole('group', { name: 'Which export format?', exact: true })).toHaveCount(0);
  // Nor does the conversation show it as a question the owner answered.
  await expect(conversation(page).getByText('You wrote')).toHaveCount(0);
  await expect(conversation(page).getByText(/question answered/)).toHaveCount(0);
  await question.getByRole('radio', { name: 'CSV' }).click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Using CSV.')).toBeVisible();
  expect(toolResult(model, 'call_why')).toContain('CSV');
});

test('on a phone Decline is a word and Stop leaves the answer row', async ({ page, project, model }) => {
  model.toolRound(
    'ask on a phone',
    [
      {
        id: 'call_phone',
        name: 'ask_user',
        arguments: { question: 'The order needs a size. Which size?', choices: ['Small', 'Large'] },
      },
    ],
    'Size noted.',
  );
  await startThread(page, project, 'ask on a phone');
  await page.setViewportSize({ width: 390, height: 844 });
  const decline = page.getByRole('button', { name: 'Decline' });
  await expect(decline).toHaveText('Decline');
  await expect(page.getByRole('button', { name: 'Stop turn' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Small' }).click();
  await page.getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(conversation(page).getByText('Size noted.')).toBeVisible();
});

test("a subagent's question says who asks in the strip and the card, and stays in the main conversation once answered", async ({
  page,
  project,
  model,
}) => {
  delegate(
    model,
    { userMessage: 'total the regions' },
    [
      [
        {
          id: 'call_region_task',
          name: 'task',
          arguments: {
            name: 'region',
            description: 'Total by region',
            prompt: 'Ask which region, then total it',
            agent_type: 'general-purpose',
          },
        },
      ],
      'A subagent asks which region.',
    ],
    'region',
    'West total noted.',
  );
  // A subagent has no ask_user: it asks with uam's form, as subagents did in the review's runs.
  model.on({ toolCallId: 'call_region' }, { content: 'West total: 69,293.' }, {}, 'subagent answer');
  model.on(
    subagentAsked('Ask which region, then total it'),
    {
      toolCalls: [
        {
          id: 'call_region',
          name: 'uam_form',
          arguments: JSON.stringify({
            title: 'Which region should I total?',
            body: 'West has the most rows.',
            fields: [{ kind: 'ChoicePicker', name: 'region', label: 'Region', options: ['West', 'North'] }],
            actions: [{ name: 'total', label: 'Total' }],
          }),
        },
      ],
    },
    {},
    'subagent asks',
  );
  await startThread(page, project, 'total the regions');
  const form = conversation(page).getByRole('group', { name: 'Which region should I total?' });
  await expect(form).toBeVisible();
  await expect(form.getByText('Asked by')).toBeVisible();
  const live = page.locator('[data-live-progress]');
  await expect(live).toContainText('Waiting on you');
  await expect(live).toContainText(/asks/);
  await expect(threadState(page, 'Needs answer').getByText('Needs answer')).toBeVisible();
  await form.getByRole('radio', { name: 'West' }).check();
  await form.getByRole('button', { name: 'Total' }).click();
  await expect(conversation(page).getByText('West total noted.')).toBeVisible();
  // The answered question stays in the main conversation, naming who asked.
  const settled = conversation(page).getByRole('region', { name: 'Question' });
  await expect(settled).toContainText('asked');
  await expect(settled).toContainText(/Region|Which region should I total\?/);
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
  await conv.getByRole('group', { name: 'Write file' }).getByRole('button', { name: 'Allow for this session' }).click();
  // The second write runs on the grant; the shell request waits.
  const held = conv.getByRole('group', { name: 'Run shell command' });
  await expect(held).toBeVisible();
  const chip = page.getByRole('button', { name: /^Permissions and execution: Safe.* · 1 allowed$/ });
  await chip.click();
  const allowAll = page.getByRole('menuitemradio', { name: /^Allow all/ });
  await expect(allowAll).toContainText('Also allows 1 waiting request');
  await expect(allowAll).toContainText('printf held > held.txt');
  const grants = page.getByRole('group', { name: 'Allowed for this session' });
  await expect(grants.getByRole('menuitem', { name: /^Revoke Every file write/ })).toBeVisible();
  await grants.getByRole('menuitem', { name: 'Clear all' }).click();
  await expect(grants).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Permissions and execution: Safe(?!.*allowed)/ })).toBeVisible();
  await held.getByRole('button', { name: 'Allow once' }).click();

  // Copilot dropped the grant: the next write asks again.
  const again = conv.getByRole('group', { name: 'Write file' });
  await expect(again).toBeVisible();
  await again.getByRole('button', { name: 'Allow once' }).click();

  // A request waiting when the owner switches to Allow all is allowed by the switch, and its row says so.
  const shown = conv.getByRole('group', { name: 'Run shell command' });
  await expect(shown).toBeVisible();
  const asked = Date.now();
  // The owner takes a moment over the request, so its wait is long enough to be named.
  await expect.poll(async () => Date.now() - asked > 1500 && (await shown.isVisible())).toBe(true);
  await page.getByRole('button', { name: /^Permissions and execution/ }).click();
  await page.getByRole('menuitemradio', { name: /^Allow all/ }).click();
  await expect(conv.getByText('All done.')).toBeVisible();
  // The turn's sign-off keeps the wait apart from its time.
  await expect(conv.getByRole('button', { name: /^Took .*, waited \d+s for you/ })).toBeVisible();
  await conv
    .getByRole('button', { name: /Show the activity of this turn$/ })
    .last()
    .click();
  await expect(conv.getByText('allowed when you switched to Allow all')).toBeVisible();
  // The request that waited while the picker was open says how long it waited for the owner.
  await expect(conv.getByText(/^waited \d+s for you · /).first()).toBeVisible();
});

test('a turn a Deny ended says Stopped by you, names the command under the turn and in Needs you, and Tell the agent why starts the reply', async ({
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
  const card = conversation(page).getByRole('group', { name: 'Run shell command' });
  await expect(card).toBeVisible();
  const thread = page.url();

  // Needs you names the command under the request.
  await openHome(page);
  const permissions = page.getByRole('region', { name: 'Needs you' }).getByRole('region', { name: 'Permissions' });
  await expect(permissions.getByRole('button', { name: /Tree check|check the tree/ })).toContainText(
    'git status --short',
  );
  await page.goto(thread);

  await card.getByRole('button', { name: 'Deny' }).click();
  await expect(threadState(page, 'Stopped').getByText('Stopped by you')).toBeVisible();
  await expect(threadState(page, 'Finished')).toHaveCount(0);
  await expect(row(page, project.name, 'Tree check').getByText('Finished')).toHaveCount(0);
  const conv = conversation(page);
  await expect(conv.getByText('Stopped: you denied')).toBeVisible();
  // The denied call is a decided request, not a failure.
  await expect(conv).toContainText('1 request decided');
  await expect(conv).not.toContainText(/\b1 failed\b/);
  await conv.getByRole('button', { name: 'Tell the agent why' }).click();
  const message = page.getByRole('textbox', { name: 'Message' });
  await expect(message).toHaveValue('I denied `git status --short` because ');
  await expect(message).toBeFocused();
  await send(page, 'I denied `git status --short` because it is slow here.');
  await expect(conv.getByText('Understood.')).toBeVisible();
  await expect(conv.getByText('Stopped: you denied')).toHaveCount(0);
});
