// Autopilot behind its setting (Settings → Features): off, a Thread neither offers nor accepts it;
// on, every way into Allow all with Autopilot is confirmed first. A routine keeps its own Autopilot choice.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ChatCompletionRequest } from '@copilotkit/aimock';
import { pickMode, script } from './activity-helpers';
import {
  switchTarget,
  conversation,
  expect,
  lastUserText,
  newThread,
  openHome,
  openRoutines,
  send,
  startThread,
  test,
  threadState,
} from './harness';
import { keepSettings, openSettings } from './settings-helpers';

/** What the CLI sends the model between autopilot turns. */
const CONTINUE = 'You have not yet marked the task as complete';
const continued = (req: ChatCompletionRequest) => lastUserText(req).includes(CONTINUE);

const OFF = /Autopilot is off\. Turn it on in Settings/;

test('with the setting off a Thread offers no Autopilot and refuses it; Settings turns it on; off again, the Thread leaves it at its next message', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['autopilot']);
  try {
    await uam.api('PATCH', '/api/settings', { autopilot: false });
    model.reply('warm the switch', 'Ready.');
    model.reply('after the switch went off', 'One turn only.');
    model.on({ predicate: continued }, { content: 'Still going.' }, {}, 'continue');
    const url = await startThread(page, project, 'warm the switch');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const id = url.split('#task=')[1];
    const trigger = page.getByRole('button', { name: /^Permissions: / });
    const menu = page.getByRole('menu', { name: /^Permissions:/ });
    const box = page.getByRole('textbox', { name: 'Message' }).or(page.getByRole('combobox', { name: 'Message' }));

    // Not in the menu, not among the commands.
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);
    await trigger.click();
    await expect(menu.getByRole('menuitemradio', { name: /^Allow all\b/ })).toBeVisible();
    await expect(menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await box.fill('/');
    const list = page.getByRole('listbox', { name: 'Commands' });
    await expect(list.getByRole('option', { name: /^\/context/ })).toBeVisible();
    await expect(list.getByRole('option', { name: /autopilot/ })).toHaveCount(0);

    // Typed in Allow all: the refusal comes at once, with no question about a pair that cannot be entered.
    await uam.api('PATCH', `/api/sessions/${id}`, { mode: 'yolo' });
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Allow all$/);
    await box.fill('/autopilot on');
    await page.getByRole('button', { name: 'Run /autopilot', exact: true }).click();
    await expect(page.getByText(OFF)).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await uam.api('PATCH', `/api/sessions/${id}`, { mode: 'safe' });
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);

    // Typed, under its name or its alias, and asked of the service directly: refused, and nothing changes.
    for (const typed of ['/autopilot on', '/goal ship the release']) {
      await box.fill(typed);
      await page.getByRole('button', { name: 'Run /autopilot', exact: true }).click();
      await expect(page.getByText(OFF)).toBeVisible();
      // The service's reason ends its own sentence: one period before what happens next.
      await expect(page.getByText(OFF)).toContainText('→ Autopilot. Nothing will be retried automatically.');
    }
    for (const body of [
      { name: 'autopilot', arguments: 'on' },
      { name: 'goal', arguments: '' },
    ]) {
      await expect(
        uam.api('POST', `/api/sessions/${id}/command`, { request_id: randomUUID(), ...body }),
      ).rejects.toThrow(/403 .*Autopilot is off/);
    }
    expect(await uam.api('GET', `/api/sessions/${id}`)).toMatchObject({
      execution: { known: true, mode: 'interactive' },
    });
    await box.fill('');

    // Settings → Features turns it on, with the risk said beside the switch.
    await openSettings(page, 'Features');
    const risk = page.getByRole('region', { name: 'Features', exact: true });
    const toggle = risk.getByRole('switch', { name: 'Autopilot' });
    await expect(toggle).not.toBeChecked();
    await expect(risk).toContainText('keeps working, turn after turn, without waiting for you');
    await switchTarget(toggle).click();
    await expect(toggle).toBeChecked();
    await expect
      .poll(async () => ((await uam.api('GET', '/api/settings')) as { autopilot?: boolean }).autopilot)
      .toBe(true);

    // On: the Thread offers Autopilot again.
    await page.goto(url);
    await trigger.click();
    await menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ }).click();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · Autopilot$/);

    // Off while the Thread is in Autopilot: it keeps the switch, to leave it, and cannot be put back in.
    await uam.api('PATCH', '/api/settings', { autopilot: false });
    await expect(
      uam.api('POST', `/api/sessions/${id}/command`, { request_id: randomUUID(), name: 'autopilot', arguments: 'on' }),
    ).rejects.toThrow(/403/);
    await trigger.click();
    await expect(menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ })).toBeChecked();
    await expect(menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ })).toBeEnabled();
    await expect(menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ })).toContainText('Off in Settings');
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    // Its next message leaves Autopilot first: one turn, no continuation.
    await send(page, 'after the switch went off');
    await expect(conversation(page).getByText('One turn only.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);
    expect(model.served().filter((s) => s.fixture === 'continue')).toHaveLength(0);
    await trigger.click();
    await expect(menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
  } finally {
    await restore();
  }
});

test('a Thread reopened from Autopilot shows its last mode, and neither its Permissions menu nor its next message resumes Autopilot', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['autopilot']);
  try {
    await uam.api('PATCH', '/api/settings', { autopilot: true });
    model.reply('warm the reopen', 'Ready.');
    model.reply('after the reopen', 'One turn only.');
    model.on({ predicate: continued }, { content: 'Still going.' }, {}, 'continue');
    const url = await startThread(page, project, 'warm the reopen');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const id = url.split('#task=')[1];
    const trigger = page.getByRole('button', { name: /^Permissions: / });
    const menu = page.getByRole('menu', { name: /^Permissions:/ });
    await trigger.click();
    await menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ }).click();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · Autopilot$/);

    await uam.api('POST', `/api/sessions/${id}/settle`);
    await uam.api('POST', `/api/sessions/${id}/reopen`);
    await page.goto(url);
    // The last mode, as it was: the conversation is not open yet.
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · was Autopilot$/);
    // Opening the menu reads the commands, which opens the conversation: it opens Interactive.
    await trigger.click();
    await expect(menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ })).not.toBeChecked();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);
    await send(page, 'after the reopen');
    await expect(conversation(page).getByText('One turn only.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);
    expect(model.served().filter((s) => s.fixture === 'continue')).toHaveLength(0);
  } finally {
    await restore();
  }
});

test('a lost connection shows Autopilot as it was read, with no "was", and says nothing of Interactive', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['autopilot']);
  try {
    await uam.api('PATCH', '/api/settings', { autopilot: true });
    model.reply('warm the offline label', 'Ready.');
    await startThread(page, project, 'warm the offline label');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const trigger = page.getByRole('button', { name: /^Permissions: / });
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);
    const lost = page.getByRole('status').filter({ hasText: 'Connection lost, reconnecting.' });
    await page.context().setOffline(true);
    await expect(lost).toBeAttached({ timeout: 5000 });
    // Unread while the page is offline: Interactive goes without saying, as before.
    await expect(trigger).toHaveAccessibleName('Permissions: Safe');
    await page.context().setOffline(false);
    await expect(lost).toHaveCount(0);

    await pickMode(page, 'Autopilot');
    await expect(trigger).toHaveAccessibleName('Permissions: Safe · Autopilot');
    await page.context().setOffline(true);
    await expect(lost).toBeAttached({ timeout: 5000 });
    // The mode as it was read, in the warning tone of a reading that is no longer current.
    await expect(trigger).toHaveAccessibleName('Permissions: Safe · Autopilot');
    await expect(trigger.getByText('Autopilot')).toHaveClass(/text-warning/);
    await page.context().setOffline(false);
    await expect(lost).toHaveCount(0);
  } finally {
    await restore();
  }
});

test('a new thread draft chooses Autopilot and a budget where a running Thread does, and its launch starts with both and gets a generated title', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['autopilot']);
  try {
    await uam.api('PATCH', '/api/settings', { autopilot: true });
    model.title('launch in autopilot', 'Autopilot launch title').reply('launch in autopilot', 'First pass done.');
    script(
      model,
      { predicate: continued },
      [[{ id: 'call_done', name: 'task_complete', arguments: { summary: 'Both passes done.' } }], 'Second pass done.'],
      {},
      'continue',
    );
    await openHome(page);
    await newThread(page, project);
    const trigger = page.getByRole('button', { name: /^Permissions: / });
    const menu = page.getByRole('menu', { name: /^Permissions:/ });
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe$/);
    await trigger.click();
    await menu.getByRole('menuitemcheckbox', { name: /^Autopilot\b/ }).click();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · Autopilot$/);

    await page.getByRole('button', { name: /^Agent: / }).click();
    const tools = page.getByRole('dialog', { name: 'Agent, style, skills and budget' });
    const budget = tools.getByRole('region', { name: 'Budget' });
    await expect(budget).toContainText('Starts with the first message');
    await budget.getByRole('button', { name: 'Set a budget' }).click();
    await budget.getByLabel('Stop after').fill('40');
    await budget.getByRole('button', { name: 'Set budget' }).click();
    await expect(budget).toContainText('stops at 40');
    await page.keyboard.press('Escape');
    await expect(tools).toBeHidden();

    await send(page, 'launch in autopilot');
    await expect(page).toHaveURL(/#task=[0-9a-f-]{36}$/);
    const id = page.url().split('#task=')[1];
    // Autopilot was on before the first message: the run went on past its first reply.
    await expect(conversation(page).getByText('Autopilot continued.')).toBeVisible();
    expect(await uam.api('GET', `/api/sessions/${id}`)).toMatchObject({ budget: { credits: 40 } });
    // The launch's `/autopilot on` is no message: the first message is titled (F-07).
    await expect(page.getByRole('heading', { level: 1, name: 'Autopilot launch title' })).toBeVisible();
  } finally {
    await restore();
  }
});

test('an automatic continuation that gives no reply ends the Autopilot run instead of continuing to the limit', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['autopilot']);
  try {
    await uam.api('PATCH', '/api/settings', { autopilot: true });
    model.reply('reply ok then stop', 'ok');
    model.on({ predicate: continued }, { content: '' }, {}, 'continue');
    await openHome(page);
    await newThread(page, project);
    const trigger = page.getByRole('button', { name: /^Permissions: / });
    await trigger.click();
    await page
      .getByRole('menu', { name: /^Permissions:/ })
      .getByRole('menuitemcheckbox', { name: /^Autopilot\b/ })
      .click();
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · Autopilot$/);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    await send(page, 'reply ok then stop');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const log = conversation(page);
    await expect(log.getByText(/^Autopilot stopped: its last automatic continuation gave no reply/)).toBeVisible();
    // uam aborts the run at the empty continuation's idle. The CLI may have started its next continuation by then:
    // the abort ends that one before it asks the model, and the transcript counts both.
    await expect(log.getByText(/^Autopilot continued( 2 times)?\.$/)).toHaveCount(1);
    expect(model.served().filter((s) => s.fixture === 'continue')).toHaveLength(1);
    await expect(log.getByText(/automatic continuations before the task was marked complete/)).toHaveCount(0);
  } finally {
    await restore();
  }
});

test('a plan offers no autopilot action while the setting is off; on, approving one in Allow all, and /permissions on in Autopilot, ask first', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['autopilot']);
  try {
    await uam.api('PATCH', '/api/settings', { autopilot: false });
    model.reply('warm the plan', 'Ready to plan.');
    const url = await startThread(page, project, 'warm the plan');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const id = url.split('#task=')[1];
    const planFile = path.join(uam.home, '.copilot', 'session-state', id, 'plan.md');
    script(model, { userMessage: 'My request: add a hi script' }, [
      [{ id: 'call_write', name: 'create', arguments: { path: planFile, file_text: '# Plan\n\n- Add hi.sh\n' } }],
      [
        {
          id: 'call_plan',
          name: 'exit_plan_mode',
          arguments: { summary: '- Add hi.sh', recommendedAction: 'autopilot' },
        },
      ],
      'Left without changes.',
    ]);
    await page.getByRole('textbox', { name: 'Message' }).fill('/plan add a hi script');
    await page.getByRole('button', { name: 'Run /plan' }).click();
    const composer = page.locator('form').filter({ has: page.getByRole('textbox', { name: 'Your answer' }) });
    await expect(composer.getByText('Plan ready')).toBeVisible();
    const autopilotRow = composer.getByRole('radio', { name: 'Implement in autopilot' });

    // Off: the action the runtime offered and recommended is not a row, and the service refuses it.
    await expect(composer.getByRole('radio', { name: 'Implement interactively' })).toBeVisible();
    await expect(autopilotRow).toHaveCount(0);
    await expect(composer.getByRole('radio', { name: 'Implement with subagents' })).toHaveCount(0);
    await expect(composer.getByRole('radio', { checked: true })).toHaveCount(0);
    const detail = (await uam.api('GET', `/api/sessions/${id}`)) as {
      interactions: { id: string; kind: string; state: string; plan?: { actions?: string[] } }[];
    };
    const review = detail.interactions.find((i) => i.kind === 'plan_review' && i.state === 'pending')!;
    expect(review.plan?.actions).toContain('autopilot');
    await expect(
      uam.api('POST', `/api/sessions/${id}/interactions/${review.id}`, { plan: { action: 'autopilot' } }),
    ).rejects.toThrow(/403 .*Autopilot is off/);
    await expect(composer.getByText('Plan ready')).toBeVisible();

    // On, in Allow all: the row is back, and approving it asks first. Cancel keeps the review.
    await uam.api('PATCH', '/api/settings', { autopilot: true });
    await uam.api('PATCH', `/api/sessions/${id}`, { mode: 'yolo' });
    await expect(page.getByRole('button', { name: /^Permissions: (.+ · )?Allow all/ })).toBeVisible();
    await expect(autopilotRow).toBeVisible();
    await autopilotRow.click();
    await expect(autopilotRow).toBeChecked();
    // Select, then confirm (owner pick 3A): the composer's Approve plan sends the chosen action.
    await composer.getByRole('button', { name: 'Approve plan' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Switch to Allow all with Autopilot?' });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    await expect(composer.getByText('Plan ready')).toBeVisible();
    expect(
      ((await uam.api('GET', `/api/sessions/${id}`)) as typeof detail).interactions.find((i) => i.id === review.id)
        ?.state,
    ).toBe('pending');

    const leave = composer.getByRole('radio', { name: 'Leave planning' });
    await leave.click();
    await composer.getByRole('button', { name: 'Leave planning' }).click();
    await expect(threadState(page, 'Finished')).toBeVisible();

    // /permissions on in a Safe Thread in Autopilot lands on the same pair: asked first, as /permissions allow-all is.
    await uam.api('PATCH', `/api/sessions/${id}`, { mode: 'safe' });
    await uam.api('POST', `/api/sessions/${id}/command`, {
      request_id: randomUUID(),
      name: 'autopilot',
      arguments: 'on',
    });
    const trigger = page.getByRole('button', { name: /^Permissions: / });
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · Autopilot$/);
    for (const typed of ['/permissions on', '/permissions allow-all']) {
      await page.getByRole('textbox', { name: 'Message' }).fill(typed);
      await page.getByRole('button', { name: 'Run /permissions', exact: true }).click();
      await expect(confirm).toBeVisible();
      await confirm.getByRole('button', { name: 'Cancel' }).click();
      await expect(confirm).toHaveCount(0);
    }
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · Autopilot$/);
    expect(await uam.api('GET', `/api/sessions/${id}`)).toMatchObject({ mode: 'safe' });

    // A reading that is no longer current says so in the label, beside the glyph that still rates it.
    await uam.api('POST', `/api/sessions/${id}/close`);
    await expect(trigger).toHaveAccessibleName(/^Permissions: (.+ · )?Safe · was Autopilot/);
  } finally {
    await restore();
  }
});

test('a routine has Autopilot only by choice, shown with its risk, kept through an edit, and runs with it while the setting is off', async ({
  page,
  uam,
  project,
  model,
}) => {
  const restore = await keepSettings(uam, ['autopilot']);
  const tag = Math.random().toString(36).slice(2, 6);
  const [name, other] = [`Watched ${tag}`, `Other ${tag}`];
  try {
    await uam.api('PATCH', '/api/settings', { autopilot: false });
    // Autopilot keeps the run going after the first reply, until the agent completes the task.
    model.reply('sweep twice', 'First pass done.');
    script(
      model,
      { predicate: continued },
      [[{ id: 'call_done', name: 'task_complete', arguments: { summary: 'Both passes done.' } }], 'Second pass done.'],
      {},
      'continue',
    );
    await uam.api('POST', `/api/projects/${project.id}/routines`, {
      name: other,
      prompt: 'never run',
      schedule: { kind: 'daily', time: '09:00' },
      enabled: false,
    });
    await openHome(page);
    await openRoutines(page);
    // A create that says nothing of autopilot has none.
    await expect(page.getByRole('region', { name: other }).getByText('Allow all', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'New routine', exact: true }).click();
    let dialog = page.getByRole('dialog');
    const pick = dialog.getByRole('combobox', { name: 'Project' });
    if (await pick.count()) {
      await pick.selectOption({ label: project.name });
      await expect(pick.locator('option:checked')).toHaveText(project.name);
    }
    // Off until chosen, and the risk is said when it is.
    const autopilot = dialog.getByRole('switch', { name: 'Autopilot' });
    await expect(dialog.getByRole('radio', { name: 'Allow all' })).toBeChecked();
    await expect(autopilot).not.toBeChecked();
    await expect(dialog).toContainText('The run is one turn');
    await expect(dialog.getByText(/High risk/)).toHaveCount(0);
    await dialog.getByRole('radio', { name: 'Safe' }).click();
    await switchTarget(autopilot).click();
    await expect(autopilot).toBeChecked();
    await expect(dialog).toContainText(
      'High risk. The run keeps working, turn after turn, until the thread is done or the time limit stops it. Nobody is there to stop it sooner.',
    );
    await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
    await dialog.getByRole('textbox', { name: 'What the agent should do' }).fill('sweep twice');
    await dialog.getByRole('button', { name: 'Create routine' }).click();
    await expect(dialog).toBeHidden();
    const card = page.getByRole('region', { name });
    await expect(card).toContainText('Safe with autopilot');

    // An edit keeps both the mode and the Autopilot choice.
    const edit = async () => {
      await card.getByRole('button', { name: `Actions for ${name}` }).click();
      await page.getByRole('menuitem', { name: 'Edit' }).click();
    };
    await edit();
    dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('radio', { name: 'Safe' })).toBeChecked();
    await expect(dialog.getByRole('switch', { name: 'Autopilot' })).toBeChecked();
    await dialog.getByRole('spinbutton', { name: 'Daily run limit' }).fill('3');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    const routines = async () =>
      (
        (await uam.api('GET', '/api/routines')) as {
          routines: {
            id: string;
            name: string;
            mode: string;
            autopilot: boolean;
            max_runs_per_day: number;
            runs: { task_id?: string }[];
          }[];
        }
      ).routines;
    expect((await routines()).find((r) => r.name === name)).toMatchObject({
      mode: 'safe',
      autopilot: true,
      max_runs_per_day: 3,
    });

    // The form opened on another routine while the last one still closes shows that routine, never the last one's fields.
    await edit();
    await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Name' })).toHaveValue(name);
    await page.evaluate(async (second) => {
      const press = (el: Element | null | undefined) => (el as HTMLElement).click();
      const named = (selector: string, text: string) =>
        [...document.querySelectorAll(selector)].find((b) => b.textContent?.trim() === text);
      press(named('[role=dialog] button', 'Cancel'));
      press(document.querySelector(`[aria-label="Actions for ${second}"]`));
      // At least one frame: the menu can be here at once, but nobody presses in it before it shows.
      do await new Promise(requestAnimationFrame);
      while (!named('[role=menuitem]', 'Edit'));
      press(named('[role=menuitem]', 'Edit'));
    }, other);
    await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Name' })).toHaveValue(other);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // The setting is off: the routine's run is in Autopilot all the same, by the routine's own choice.
    await card.getByRole('button', { name: 'Run now' }).click();
    await expect(card).toContainText('Finished');
    const run = (await routines()).find((r) => r.name === name)!.runs[0];
    await card.getByRole('button', { name, exact: true }).click();
    await card.getByRole('button', { name: 'Open thread' }).click();
    const log = conversation(page);
    await expect(log.getByText('Both passes done.')).toBeVisible();
    const progress = log.getByText('First pass done.');
    await expect(progress).toBeHidden();
    await log
      .getByRole('button', { name: /this turn's details$/ })
      .last()
      .click();
    await expect(progress).toBeVisible();
    expect(model.served().filter((s) => s.fixture === 'continue step 0')).toHaveLength(1);
    expect(page.url()).toContain(run.task_id!);
  } finally {
    for (const r of (
      (await uam.api('GET', '/api/routines')) as { routines: { id: string; name: string }[] }
    ).routines.filter((x) => x.name === name || x.name === other))
      await uam.api('DELETE', `/api/routines/${r.id}`);
    await restore();
  }
});
