// What a uam restart leaves of a turn it cut: the Interrupted card of a call that had started, and of one that waited on permission.
// And of the subagents that outlived their turn: which stopped, and the agent told so that it can start them again.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, lastUserText, newThread, openHome, rowName, send, test, threadState } from './harness';
import { agentRow, pickMode, script, subagentAsked } from './activity-helpers';
import { sendBy } from './composer-helpers';
import { ownService } from './shell-helpers';

test('a restart mid-turn: a started call offers Run again, which sends and shows as the card run again; a call waiting on permission reads Not run and Ask again asks once; cards survive', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const surface = (...messages: object[]) => ({ messages: messages.map((m) => ({ version: '1.0', ...m })) });
  model.toolRound(
    'draw then wait',
    [
      {
        id: 'call_card',
        name: 'uam_surface',
        arguments: surface(
          { createSurface: { surfaceId: 'kept', catalogId: 'urn:uam:catalog:v1' } },
          {
            updateComponents: {
              surfaceId: 'kept',
              components: [
                { id: 'root', component: 'Column', children: ['title'] },
                { id: 'title', component: 'Text', text: 'Card kept over the restart', variant: 'title' },
              ],
            },
          },
        ),
      },
    ],
    'Card drawn.',
  );
  const asked = { command: 'printf asked > asked.txt', description: 'Write asked' };
  // uam's stop closes the client, the CLI denies the waiting call unasked, and it may ask the model once more before it exits.
  model.on({ toolCallId: 'call_asked' }, { content: 'Could not ask.' }, {}, 'after the unasked denial');
  model.on(
    { userMessage: 'now wait on permission' },
    { toolCalls: [{ id: 'call_asked', name: 'bash', arguments: JSON.stringify(asked) }] },
    {},
    'asks',
  );
  // The request quotes the command from the call's record; right after a restart that record can be unreadable (the item route
  // answered 404 in one run of five), and the request then names the call instead, as documented. Both are a request to run it again.
  const rerun = (command: string, call: string) => [
    `Re-run the interrupted command: \`${command}\``,
    `Re-run the shell command that was interrupted by the restart (call ${call}).`,
  ];
  model.on({ toolCallId: 'call_asked_again' }, { content: 'Asked and ran.' }, {}, 'asked again ran');
  model.on(
    { predicate: (req) => rerun(asked.command, 'call_asked').some((text) => lastUserText(req).includes(text)) },
    { toolCalls: [{ id: 'call_asked_again', name: 'bash', arguments: JSON.stringify(asked) }] },
    {},
    'asks again',
  );
  model.on(
    { predicate: (req) => rerun('sleep 120', 'call_sleep').some((text) => lastUserText(req).includes(text)) },
    { content: 'Slept again.' },
    {},
    'runs again',
  );
  model.on(
    { userMessage: 'run the sleeper' },
    {
      toolCalls: [
        { id: 'call_sleep', name: 'bash', arguments: JSON.stringify({ command: 'sleep 120', description: 'Sleep' }) },
      ],
    },
    {},
    'sleeps',
  );
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    // The cards are for a turn nobody continues.
    await own.context.request.patch(`${own.url}/api/settings`, { data: { resume_turns: 'never' } });
    await openHome(page);
    await newThread(page, own.project);
    await send(page, 'draw then wait');
    const conv = conversation(page);
    await expect(conv.getByText('Card drawn.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await send(page, 'now wait on permission');
    await expect(conv.getByRole('group', { name: 'Run shell command' })).toBeVisible();
    const waitingUrl = page.url();

    await newThread(page, own.project);
    await pickMode(page, 'Allow all');
    await send(page, 'run the sleeper');
    // The turn's live line names the running command.
    await expect(conv.getByRole('button', { name: /^Running sleep 120\b/ })).toBeVisible();

    await own.restart();
    await expect(threadState(page, 'Interrupted')).toBeVisible({ timeout: 30_000 });
    const served = model.served().length;
    const cut = conv.getByRole('region', { name: 'Interrupted', exact: true });
    await expect(cut).toContainText('This call had started and did not finish:');
    await expect(cut.getByRole('code')).toHaveText('sleep 120');
    await expect(cut.getByRole('button', { name: 'Ask again' })).toHaveCount(0);
    await cut.getByRole('button', { name: 'Run again' }).click();
    // Sent at once: the request shows as the card run again, never as a message bubble, and the composer stays empty.
    await expect(conv.getByText('Slept again.')).toBeVisible();
    const ran = conv.getByRole('region', { name: 'Interrupted, ran again' });
    await expect(ran).toContainText(/Ran again \d/);
    await expect(ran.getByRole('code')).toHaveText('sleep 120');
    await expect(conv.getByText(/^Re-run the /)).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('');
    expect(
      model
        .served()
        .slice(served)
        .filter((s) => s.fixture === 'runs again'),
    ).toHaveLength(1);

    await page.goto(waitingUrl);
    await expect(threadState(page, 'Interrupted')).toBeVisible();
    await expect(conv.getByRole('region', { name: 'Card kept over the restart' })).toBeVisible();
    await expect(cut).toContainText('Not run: it was waiting for your permission.');
    await expect(cut.getByRole('code')).toHaveText('printf asked > asked.txt');
    await expect(cut.getByRole('button', { name: 'Run again' })).toHaveCount(0);
    expect(fs.existsSync(path.join(workdir, 'asked.txt'))).toBe(false);
    await cut.getByRole('button', { name: 'Ask again' }).click();
    // The request is sent at once, and the permission prompt comes back as usual.
    const card = conv.getByRole('group', { name: 'Run shell command' });
    await expect(card).toContainText('printf asked > asked.txt');
    expect(fs.existsSync(path.join(workdir, 'asked.txt'))).toBe(false);
    await card.getByRole('button', { name: 'Allow once' }).click();
    await expect(conv.getByText('Asked and ran.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(fs.readFileSync(path.join(workdir, 'asked.txt'), 'utf8')).toBe('asked');
    expect(model.served().filter((s) => s.fixture === 'asks again')).toHaveLength(1);
  } finally {
    await own.stop();
  }
});

test('subagents still running after their turn: a restart names them and marks the Thread Interrupted; after a crash, with Resume interrupted turns on, the agent is told which stopped', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const task = (id: string, name: string) => ({
    id,
    name: 'task',
    arguments: { name, description: `Run ${name}`, prompt: `Work long as ${name}`, agent_type: 'general-purpose' },
  });
  for (const name of ['writer', 'tester', 'second']) {
    const wait = { command: 'sleep 90', description: 'Work' };
    script(
      model,
      subagentAsked(`Work long as ${name}`),
      [[{ id: `call_${name}_sleep`, name: 'bash', arguments: wait }], 'Never said.'],
      {},
      name,
    );
  }
  const told = 'UAM restarted while your background work was running.';
  model.on({ userMessage: told }, { content: 'Started what is still needed.' }, {}, 'told');
  script(
    model,
    { userMessage: 'delegate one more' },
    [[task('call_second', 'second')], 'Second is at work.'],
    {},
    'main2',
  );
  script(
    model,
    { userMessage: 'delegate two jobs' },
    [[task('call_writer', 'writer'), task('call_tester', 'tester')], 'Both are at work.'],
    {},
    'main',
  );
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const get = async (route: string) => (await own.context.request.get(own.url + route)).json();
    const state = async () => {
      const [thread] = (await get('/api/sessions')) as { state: string; subagents_running: number }[];
      return [thread.state, thread.subagents_running];
    };
    const row = page
      .getByRole('list', { name: 'Unsettled threads' })
      .getByRole('button', { name: rowName({ project: own.project.name, state: 'Interrupted' }) });
    const resumeTurns = async (value: string) => {
      const set = await own.context.request.patch(`${own.url}/api/settings`, { data: { resume_turns: value } });
      expect(set.ok()).toBe(true);
    };
    await resumeTurns('never');
    await openHome(page);
    await newThread(page, own.project);
    await pickMode(page, 'Allow all');
    await send(page, 'delegate two jobs');
    const conv = conversation(page);
    await expect(conv.getByText('Both are at work.')).toBeVisible();
    await expect(agentRow(page, 'Run writer', 'running')).toBeVisible();
    await expect(agentRow(page, 'Run tester', 'running')).toBeVisible();
    // The turn has ended; the subagents keep the Thread working.
    await expect.poll(() => state()).toEqual(['completed', 2]);
    // A deploy that waits for idle sees the work.
    expect((await get('/api/service')).busy_total).toBe(1);

    await own.restart();
    await expect(threadState(page, 'Interrupted')).toBeVisible({ timeout: 30_000 });
    // Named in the order they started, which the CLI chooses for calls of one step.
    await expect(
      conv.getByRole('button', {
        name: /^Interrupted: UAM stopped while 2 subagents were running: (Run writer, Run tester|Run tester, Run writer)\. They were not started again\./,
      }),
    ).toBeVisible();
    await expect(row).toBeVisible();
    expect(model.served().filter((s) => s.fixture === 'told')).toHaveLength(0);

    await resumeTurns('allow_all');
    await send(page, 'delegate one more');
    await expect(conv.getByText('Second is at work.')).toBeVisible();
    await expect.poll(() => state()).toEqual(['completed', 1]);
    // The running work and the end of its turn are on disk before the crash: without that end UAM continues the turn itself.
    const saved = () => {
      const { sessions } = JSON.parse(fs.readFileSync(path.join(own.root, 'config', 'sessions.json'), 'utf8')) as {
        sessions: Record<string, { web: { turn: string; running_work?: { agents?: { name: string }[] } } }>;
      };
      return Object.values(sessions).map(({ web }) => [web.turn, web.running_work?.agents?.map((a) => a.name)]);
    };
    await expect.poll(saved).toEqual([['completed', ['Run second']]]);
    await own.crash();
    await expect(conv.getByText('Started what is still needed.')).toBeVisible({ timeout: 30_000 });
    await expect(threadState(page, 'Finished')).toBeVisible();
    // It is uam's own prompt: a caption that opens to what the agent was told, once.
    await conv.getByRole('button', { name: /restarted.*asked the agent to continue the unfinished work/ }).click();
    await expect(conv.getByText(`${told} The restart stopped your subagent "second".`)).toBeVisible();
    expect(model.served().filter((s) => s.fixture === 'told')).toHaveLength(1);
  } finally {
    await own.stop();
  }
});

test('a message uam was sending as it ended: one the agent has is not sent again, one it never got waits in the paused queue and is sent once, one uam cannot check says so and waits; in Allow all one it never got is sent by uam', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  model.reply('the message on its way', 'Answered the message.');
  model.reply('a later message', 'Answered the later one.');
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    // The state a crash leaves while the provider has a message: its turn runs, its outcome is not known.
    // `after` is the last message uam knew before the send.
    const cut = (requestId: string, sentAt: string, after?: string) => () => {
      const file = path.join(own.root, 'config', 'sessions.json');
      const state = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        sessions: Record<string, { web: { model: string; updated_at: string } & Record<string, unknown> }>;
      };
      for (const { web } of Object.values(state.sessions))
        Object.assign(web, {
          turn: 'working',
          command_submissions: [{ request_id: requestId, status: 'uncertain', time: sentAt }],
          sent_prompt: {
            request_id: requestId,
            text: 'the message on its way',
            queued_at: sentAt,
            sent_at: sentAt,
            after,
            updated_at: web.updated_at,
            settings: { model: web.model, effort: '', context_size: 'default' },
          },
        });
      fs.writeFileSync(file, JSON.stringify(state));
    };
    const answered = () => model.served().filter((s) => s.fixture === 'reply the message on its way').length;
    const conv = conversation(page);
    const resume = page.getByRole('button', { name: 'Resume', exact: true });
    await openHome(page);
    await newThread(page, own.project);
    const before = new Date().toISOString();
    await send(page, 'the message on its way');
    await expect(conv.getByText('Answered the message.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    const detail = async () => {
      const [{ id }] = await (await own.context.request.get(`${own.url}/api/sessions`)).json();
      return (await own.context.request.get(`${own.url}/api/sessions/${id}`)).json();
    };
    const known = (await detail()).items.findLast((i: { kind: string }) => i.kind === 'user').id;

    // The journal has it: the turn was cut, nothing waits.
    await own.restart(cut('11111111-1111-4111-8111-111111111111', before));
    await expect(threadState(page, 'Interrupted')).toBeVisible({ timeout: 30_000 });
    await expect(
      conv.getByRole('button', { name: /^Interrupted: UAM stopped while this turn was running/ }),
    ).toBeVisible();
    await expect(resume).toHaveCount(0);
    await expect
      .poll(async () => (await detail()).last_submission)
      .toMatchObject({ request_id: '11111111-1111-4111-8111-111111111111', status: 'accepted' });

    // The same words sent again at once are not behind the first ones: that message waits for the owner.
    await own.restart(cut('22222222-2222-4222-8222-222222222222', before, known));
    await expect(resume).toBeVisible({ timeout: 30_000 });
    await expect(
      conv.getByRole('button', { name: /^Interrupted: UAM stopped before your last message reached the agent/ }),
    ).toBeVisible();
    expect(answered()).toBe(1);
    await resume.click();
    await expect(conv.getByText('Answered the message.')).toHaveCount(2);
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(answered()).toBe(2);

    // Nobody can read the journal: the message waits, marked, and so does the next one, until the owner decides.
    const sessions = path.join(own.root, 'home', '.copilot', 'session-state');
    const journals = fs
      .readdirSync(sessions, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.jsonl'));
    expect(journals.length).toBeGreaterThan(0);
    const mode = (bits: number) => journals.forEach((f) => fs.chmodSync(path.join(sessions, f), bits));
    const lost = cut('33333333-3333-4333-8333-333333333333', new Date().toISOString());
    await own.restart(() => {
      lost();
      mode(0o000);
    });
    const mark = page.getByText('UAM could not check if this message arrived.');
    await expect(mark).toBeVisible({ timeout: 30_000 });
    await send(page, 'a later message');
    await expect(page.getByRole('button', { name: '2 waiting' })).toBeVisible();
    expect(answered()).toBe(2);
    mode(0o600);
    await resume.click();
    await expect(mark).toHaveCount(0);
    await expect.poll(answered).toBe(3);
    await expect(conv.getByText('Answered the later one.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();

    // In Allow all the message goes without the owner, once.
    await pickMode(page, 'Allow all');
    const last = (await detail()).items.findLast((i: { kind: string }) => i.kind === 'user').id;
    await own.restart(cut('44444444-4444-4444-8444-444444444444', new Date().toISOString(), last));
    await expect(conv.getByText('Answered the message.')).toHaveCount(4, { timeout: 30_000 });
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(resume).toHaveCount(0);
    expect(answered()).toBe(4);
  } finally {
    await own.stop();
  }
});

test('two messages given with Send now and a crash before the agent has them: both wait in the paused queue; Resume sends each once, and what waited behind them goes on', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  const given = ['the first given', 'the second given', 'what waits behind'];
  for (const text of given) model.reply(text, `Heard ${text}.`);
  script(
    model,
    { userMessage: 'hold the turn' },
    [
      [
        {
          id: 'call_hold',
          name: 'create',
          arguments: { path: path.join(workdir, 'held.txt'), file_text: 'held\n' },
        },
      ],
      'Never said.',
    ],
    {},
    'hold',
  );
  const own = await ownService(browser, uam.mock.url, workdir);
  try {
    const { page } = own;
    const conv = conversation(page);
    await openHome(page);
    await newThread(page, own.project);
    await send(page, 'hold the turn');
    await expect(conv.getByRole('group', { name: 'Write file' })).toBeVisible();
    for (const text of ['what waits behind', 'the first given', 'the second given']) {
      await page.getByRole('textbox', { name: 'Message' }).fill(text);
      await sendBy(page, 'After this turn');
    }
    await page.getByRole('button', { name: '3 waiting' }).click();
    await page.getByRole('button', { name: 'Send now: the first given' }).click();
    await page.getByRole('button', { name: 'Send now: the second given' }).click();
    await expect(page.getByRole('button', { name: '1 waiting' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(conv.getByText('You (accepted, not delivered yet):')).toHaveCount(2);
    // Both are saved as messages that the agent may not have.
    const saved = () => fs.readFileSync(path.join(own.root, 'config', 'sessions.json'), 'utf8');
    await expect.poll(() => /"unchecked": ?true/.test(saved())).toBe(true);

    await own.crash();
    await expect(page.getByRole('button', { name: '3 waiting' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('Paused', { exact: true })).toBeVisible();
    expect(model.served().filter((s) => s.fixture.startsWith('reply '))).toHaveLength(0);
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    for (const text of given) await expect(conv.getByText(`Heard ${text}.`)).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(page.getByRole('button', { name: /waiting$/ })).toHaveCount(0);
    for (const text of given) expect(model.served().filter((s) => s.fixture === `reply ${text}`)).toHaveLength(1);
  } finally {
    await own.stop();
  }
});
