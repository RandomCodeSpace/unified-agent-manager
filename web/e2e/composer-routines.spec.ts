import { writeRoutines } from './state';
// Routines: a saved first message that starts its own Thread (Routines.tsx, internal/web/routines).
import type { Locator, Page } from '@playwright/test';
import path from 'node:path';
import {
  switchTarget,
  MOCK_MODEL,
  conversation,
  expect,
  newThread,
  openHome,
  openRoutines,
  send,
  test,
  toPhone,
} from './harness';
import { script } from './activity-helpers';
import { keepSettings } from './settings-helpers';
import { ownService } from './shell-helpers';
import { startYoloThread } from './workspace-helpers';

/** Opens or closes a routine's row: its limits, place, prompt and history. */
const toggleRow = (row: Locator, name: string) => row.getByRole('button', { name, exact: true }).click();
/** Picks an entry of a routine's row menu. */
async function choose(page: Page, row: Locator, item: string) {
  await row.getByRole('button', { name: /^Actions for / }).click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

test('a routine created in Routines starts a Thread with Run now; past its daily limit Run now is skipped with the reason', async ({
  page,
  uam,
  project,
  model,
}) => {
  // Autopilot keeps the turn going until the agent calls task_complete, which ends it without another model call.
  model.on(
    { userMessage: 'check deps' },
    {
      toolCalls: [
        {
          id: 'call_done',
          name: 'task_complete',
          arguments: JSON.stringify({ summary: 'Dependencies checked: all current.' }),
        },
      ],
    },
    {},
    'complete check deps',
  );
  const name = `Nightly ${Math.random().toString(36).slice(2, 6)}`;
  // Only their settings make the switches of the owner's computer and browser show in the form.
  const restore = await keepSettings(uam, ['my_computer', 'my_browser']);
  await uam.api('PATCH', '/api/settings', { my_computer: true, my_browser: true });
  await openHome(page);
  await openRoutines(page);
  await page.getByRole('button', { name: 'New routine', exact: true }).click();
  const dialog = page.getByRole('dialog');
  // Other cases of this worker leave Projects behind: with several the form asks which one.
  const pick = dialog.getByRole('combobox', { name: 'Project' });
  if (await pick.count()) {
    await pick.selectOption({ label: project.name });
    await expect(pick.locator('option:checked')).toHaveText(project.name);
  }
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('textbox', { name: 'What the agent should do' }).fill('check deps');
  await dialog.getByRole('spinbutton', { name: 'Daily run limit' }).fill('1');
  // Autopilot is the routine's own choice, off until chosen.
  await switchTarget(dialog.getByRole('switch', { name: 'Autopilot' })).click();
  // So are subagents.
  const subagents = dialog.getByRole('switch', { name: 'Subagents' });
  await expect(subagents).not.toBeChecked();
  await switchTarget(subagents).click();
  await expect(dialog.getByText('when the message asks for them')).toBeVisible();
  await switchTarget(subagents).click();
  // And the owner's own computer and browser.
  const computer = dialog.getByRole('switch', { name: 'My computer' });
  await expect(computer).not.toBeChecked();
  await expect(dialog.getByRole('switch', { name: 'My browser' })).not.toBeChecked();
  await switchTarget(computer).click();
  await expect(dialog.getByText('nobody watches')).toBeVisible();
  await dialog.getByRole('button', { name: 'Create routine' }).click();
  await expect(dialog).toBeHidden();
  try {
    const card = page.getByRole('region', { name });
    await expect(card).toContainText('Allow all with autopilot');
    await expect(card).toContainText('Not run yet');
    await expect(card).not.toContainText('At most 1 run a day');
    await card.getByRole('button', { name: 'Run now' }).click();
    await expect(card).toContainText('Finished');
    await card.getByRole('button', { name: 'Run now' }).click();
    await expect(card).toContainText(/Skipped .*limit/i);

    await toggleRow(card, name);
    await expect(card).toContainText('At most 1 run a day');
    await expect(card).toContainText('without subagents, with My computer');
    await card.getByRole('button', { name: 'Open thread' }).click();
    await expect(conversation(page).getByText('check deps', { exact: true })).toBeVisible();
    await expect(conversation(page).getByText('Dependencies checked: all current.')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
    // One run, one Thread, one model call: the skipped Run now started nothing.
    expect(model.served().map((s) => s.fixture)).toEqual(['complete check deps']);
    // The run was offered the owner's computer. That its browser is only the one on the server is in
    // internal/web/routine_devices_test.go: the model gets the names of these tools here, not what they do.
    const offered = JSON.stringify(model.served()[0].request);
    expect(offered).toContain('uam_powershell');
    expect(offered).toContain('uam_browser');
  } finally {
    await restore();
    const { routines } = (await uam.api('GET', '/api/routines')) as { routines: { id: string; name: string }[] };
    for (const r of routines.filter((x) => x.name === name)) await uam.api('DELETE', `/api/routines/${r.id}`);
  }
});

test("a routine's budget for each run is on its card and in its form, and the Thread a run starts has it from its first message", async ({
  page,
  uam,
  project,
  model,
}) => {
  model.on(
    { userMessage: 'sweep capped' },
    {
      toolCalls: [
        { id: 'call_done', name: 'task_complete', arguments: JSON.stringify({ summary: 'Swept within the budget.' }) },
      ],
    },
    {},
    'complete sweep capped',
  );
  const name = `Capped ${Math.random().toString(36).slice(2, 6)}`;
  await openHome(page);
  await openRoutines(page);
  await page.getByRole('button', { name: 'New routine', exact: true }).click();
  let dialog = page.getByRole('dialog');
  const pick = dialog.getByRole('combobox', { name: 'Project' });
  if (await pick.count()) {
    await pick.selectOption({ label: project.name });
    await expect(pick.locator('option:checked')).toHaveText(project.name);
  }
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('textbox', { name: 'What the agent should do' }).fill('sweep capped');
  const budget = dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' });
  await expect(budget).toHaveValue('');
  await budget.fill('7.5');
  // The scripted run ends with task_complete, which is autopilot's.
  await switchTarget(dialog.getByRole('switch', { name: 'Autopilot' })).click();
  await dialog.getByRole('button', { name: 'Create routine' }).click();
  await expect(dialog).toBeHidden();
  try {
    const card = page.getByRole('region', { name });
    await toggleRow(card, name);
    await expect(card).toContainText('budget 7.5 AI credits a run');
    await card.getByRole('button', { name: 'Run now' }).click();
    await expect(card).toContainText('Finished');
    const { routines } = (await uam.api('GET', '/api/routines')) as {
      routines: { id: string; name: string; budget?: { credits?: number }; runs: { task_id?: string }[] }[];
    };
    const routine = routines.find((r) => r.name === name)!;
    expect(routine.budget).toEqual({ credits: 7.5 });
    const thread = (await uam.api('GET', `/api/sessions/${routine.runs[0].task_id}`)) as {
      budget?: { credits?: number; spent: number; reached?: boolean };
    };
    expect(thread.budget).toMatchObject({ credits: 7.5, spent: 0 });
    expect(thread.budget?.reached).toBeFalsy();

    // A quota limit comes through the API only, here after the page read the routine: the form, whose copy has none,
    // changes the credits and leaves the quota limit as it is.
    const budgetOf = async () =>
      ((await uam.api('GET', '/api/routines')) as { routines: { name: string; budget?: unknown }[] }).routines.find(
        (r) => r.name === name,
      )!.budget;
    await uam.api('PATCH', `/api/routines/${routine.id}`, { budget: { quota_percent: 80 } });
    expect(await budgetOf()).toEqual({ credits: 7.5, quota_percent: 80 });
    await choose(page, card, 'Edit');
    dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' })).toHaveValue('7.5');
    await dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' }).fill('9');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(card).toContainText('budget 9 AI credits a run, stops at 80% of the account quota');
    expect(await budgetOf()).toEqual({ credits: 9, quota_percent: 80 });

    // Emptying the field removes the credit limit, and only that.
    await choose(page, card, 'Edit');
    dialog = page.getByRole('dialog');
    await dialog.getByRole('spinbutton', { name: 'Budget for each run (AI credits)' }).fill('');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toBeHidden();
    await expect(card).not.toContainText('budget');
    expect(await budgetOf()).toEqual({ quota_percent: 80 });
  } finally {
    const { routines } = (await uam.api('GET', '/api/routines')) as { routines: { id: string; name: string }[] };
    for (const r of routines.filter((x) => x.name === name)) await uam.api('DELETE', `/api/routines/${r.id}`);
  }
});

test('with Event triggers for routines on, When offers the repository events: an issue label routine shows its label and how it is checked; off, the choice is hidden and its card says so', async ({
  page,
  uam,
  project,
}) => {
  const restore = await keepSettings(uam, ['routine_events']);
  const name = `Triage ${Math.random().toString(36).slice(2, 6)}`;
  try {
    await openHome(page);
    await openRoutines(page);
    await page.getByRole('button', { name: 'New routine', exact: true }).click();
    let dialog = page.getByRole('dialog');
    const when = dialog.getByRole('combobox', { name: 'When' });
    await expect(when.getByRole('option', { name: 'Every few hours', exact: true })).toBeEnabled();
    await expect(when.getByRole('option', { name: 'When an issue gets a label' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();

    await uam.api('PATCH', '/api/settings', { routine_events: true });
    await page.reload();
    await page.getByRole('button', { name: 'New routine', exact: true }).click();
    dialog = page.getByRole('dialog');
    const pick = dialog.getByRole('combobox', { name: 'Project' });
    if (await pick.count()) {
      await pick.selectOption({ label: project.name });
    }
    await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
    await dialog.getByRole('textbox', { name: 'What the agent should do' }).fill('Reproduce the issue.');
    await dialog.getByRole('combobox', { name: 'When' }).selectOption({ label: 'When an issue gets a label' });
    await expect(
      dialog.getByText("Checked every 5 minutes with gh or glab for this Project's repository."),
    ).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Label' }).fill('bug');
    await dialog.getByRole('button', { name: 'Create routine' }).click();
    await expect(dialog).toBeHidden();
    const card = page.getByRole('region', { name });
    await expect(card).toContainText('When an issue gets the label bug');
    await expect(card).toContainText('Checked every 5 minutes');

    await uam.api('PATCH', '/api/settings', { routine_events: false });
    await page.reload();
    await expect(page.getByRole('region', { name })).toContainText(
      'Off: turn on Event triggers for routines in Settings',
    );
  } finally {
    const { routines } = (await uam.api('GET', '/api/routines')) as { routines: { id: string; name: string }[] };
    for (const r of routines.filter((x) => x.name === name)) await uam.api('DELETE', `/api/routines/${r.id}`);
    await restore();
  }
});

test('a Project is one card with a two-line row per routine: a press anywhere on the row opens the rest in place, the menu holds the rarer actions, and a phone stacks the parts', async ({
  page,
  uam,
  project,
}) => {
  const names = [1, 2].map((n) => `Row ${n} ${Math.random().toString(36).slice(2, 6)}`);
  for (const name of names)
    await uam.api('POST', `/api/projects/${project.id}/routines`, {
      name,
      prompt: `${'Read every page and list what changed. '.repeat(8)}Then stop.`,
      model: 'mock/mock-1',
      schedule: { kind: 'weekdays', time: '09:00' },
      enabled: true,
      mode: 'yolo',
      autopilot: false,
      max_runs_per_day: 1,
      max_minutes: 30,
    });
  try {
    await page.setViewportSize({ width: 1280, height: 600 });
    await openHome(page);
    await openRoutines(page);
    const card = page.getByRole('region', { name: project.name, exact: true });
    const [first, second] = names.map((name) => card.getByRole('region', { name, exact: true }));
    const height = async (row: Locator) => (await row.boundingBox())!.height;
    // It took about 260px: the prompt is cut to its line, not wrapped.
    for (const row of [first, second]) expect(await height(row)).toBeLessThanOrEqual(70);
    await expect(first).toContainText('Next in');
    await expect(first).not.toContainText('Runs in');

    // The end of the middle column is no control of its own.
    const box = (await first.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.6, box.y + 10);
    await expect(first).toContainText('At most 1 run a day, stopped after 30 min');
    await expect(first).toContainText('Runs in');
    await expect(first.getByText('Then stop.')).toBeInViewport();
    await page.mouse.click(box.x + box.width * 0.6, box.y + 10);
    await expect(first).not.toContainText('Runs in');

    await choose(page, first, 'Pause');
    await expect(first).toContainText('Paused');
    await expect(first).toContainText('No next run');
    // The chip took no room of the row's.
    expect(await height(first)).toBeLessThanOrEqual(70);

    await toPhone(page);
    const top = async (text: string | RegExp) => (await first.getByText(text).boundingBox())!;
    const parts = [await top('Every weekday at'), await top('Not run yet'), await top('Run now')];
    for (const part of parts) expect(part.x + part.width).toBeLessThanOrEqual(390);
    expect(parts.map((p) => p.y)).toEqual(parts.map((p) => p.y).toSorted((a, b) => a - b));
    // One column: no part stands beside another.
    for (const [above, below] of [parts.slice(0, 2), parts.slice(1)])
      expect(below.y).toBeGreaterThanOrEqual(above.y + above.height);

    await choose(page, second, 'Delete');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Delete routine' }).click();
    await expect(second).toHaveCount(0);
  } finally {
    const { routines } = (await uam.api('GET', '/api/routines')) as { routines: { id: string; name: string }[] };
    for (const r of routines.filter((x) => names.includes(x.name))) await uam.api('DELETE', `/api/routines/${r.id}`);
  }
});

test("an agent in Allow all makes a routine of its Project without a card; in Safe the owner's one card makes it", async ({
  page,
  uam,
  project,
  model,
}) => {
  const suffix = Math.random().toString(36).slice(2, 6);
  const routine = (id: string, name: string) => [
    {
      id,
      name: 'uam',
      arguments: {
        op: 'routine',
        args: { do: 'create', name, prompt: 'check deps', schedule: { kind: 'daily', time: '02:00' } },
      },
    },
  ];
  script(model, { userMessage: 'check nightly from now on' }, [
    routine('call_free', `Free ${suffix}`),
    'It runs every night.',
  ]);
  script(model, { userMessage: 'and check it safely' }, [
    routine('call_asked', `Asked ${suffix}`),
    'It runs every night too.',
  ]);
  try {
    await startYoloThread(page, project, 'check nightly from now on');
    await expect(conversation(page).getByText('It runs every night.')).toBeVisible();

    await newThread(page, project);
    await send(page, 'and check it safely');
    const card = page.getByRole('radiogroup', { name: /^Create the routine "Asked / });
    await expect(card).toHaveAccessibleName(
      `Create the routine "Asked ${suffix}" in this Project? It runs every day at 02:00, in Safe mode, on Mock, at most 24 times a day. Its first message: check deps`,
    );
    await card.getByRole('radio', { name: 'Create routine' }).check();
    await page.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect(conversation(page).getByText('It runs every night too.')).toBeVisible();

    await openRoutines(page);
    await expect(page.getByRole('region', { name: `Free ${suffix}` })).toContainText('Allow all');
    await expect(page.getByRole('region', { name: `Asked ${suffix}` })).toContainText('Safe');
  } finally {
    const { routines } = (await uam.api('GET', '/api/routines')) as { routines: { id: string; name: string }[] };
    for (const r of routines.filter((x) => x.name.endsWith(suffix))) await uam.api('DELETE', `/api/routines/${r.id}`);
  }
});

test('a one-time routine takes a date and a time and refuses one that has passed', async ({ page, uam, project }) => {
  const name = `Once ${Math.random().toString(36).slice(2, 6)}`;
  await openHome(page);
  await openRoutines(page);
  await page.getByRole('button', { name: 'New routine', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const pick = dialog.getByRole('combobox', { name: 'Project' });
  if (await pick.count()) {
    await pick.selectOption({ label: project.name });
  }
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  await dialog.getByRole('textbox', { name: 'What the agent should do' }).fill('Run the long tests.');
  await dialog.getByRole('combobox', { name: 'When' }).selectOption({ label: 'Once, on a date' });
  await dialog.getByLabel('At', { exact: true }).fill('02:00');
  await dialog.getByLabel('Date', { exact: true }).fill('2020-12-24');
  await dialog.getByRole('button', { name: 'Create routine' }).click();
  await expect(dialog.getByRole('alert')).toContainText('that time has passed');
  await dialog.getByLabel('Date', { exact: true }).fill('2099-12-24');
  await dialog.getByRole('button', { name: 'Create routine' }).click();
  await expect(dialog).toBeHidden();
  const saved = async () =>
    (
      (await uam.api('GET', '/api/routines')) as { routines: { id: string; name: string; schedule: unknown }[] }
    ).routines.find((r) => r.name === name)!;
  try {
    const row = page.getByRole('region', { name });
    await expect(row).toContainText(/Once on .*2099/);
    await expect(row).toContainText('Next in');
    expect((await saved()).schedule).toMatchObject({ kind: 'once', date: '2099-12-24', time: '02:00' });
  } finally {
    await uam.api('DELETE', `/api/routines/${(await saved()).id}`);
  }
});

test('one-time routines whose time came while UAM was off: one runs at the start, one is missed, each says so once, and a new time sets it again', async ({
  browser,
  uam,
  workdir,
  model,
}) => {
  model.reply('Run the long tests.', 'All long tests pass.');
  const own = await ownService(browser, uam.mock.url, workdir);
  const config = path.join(own.root, 'config');
  const due = (hours: number) => {
    const at = new Date(Date.now() - hours * 3_600_000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return {
      next_run: at.toISOString(),
      schedule: {
        kind: 'once',
        date: `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
        time: `${pad(at.getHours())}:${pad(at.getMinutes())}`,
      },
    };
  };
  const planned = (id: string, name: string, hours: number) => ({
    id,
    project_id: own.project.id,
    name,
    prompt: 'Run the long tests.',
    provider: 'copilot',
    model: `${MOCK_MODEL.name}/${MOCK_MODEL.modelId}`,
    enabled: true,
    mode: 'yolo',
    max_runs_per_day: 24,
    max_minutes: 30,
    created_at: '2026-12-01T00:00:00Z',
    ...due(hours),
  });
  type Saved = { id: string; enabled: boolean; next_run?: string; done_run?: string; runs: unknown[] };
  const saved = async (id: string) =>
    ((await (await own.context.request.get(`${own.url}/api/routines`)).json()) as { routines: Saved[] }).routines.find(
      (r) => r.id === id,
    )!;
  try {
    const { page } = own;
    await own.restart(() => {
      const web_routines = { r1: planned('r1', 'Ran late', 1), r2: planned('r2', 'Too late', 13) };
      writeRoutines(config, web_routines);
    });
    await page.goto('/#routines');
    const ran = page.getByRole('region', { name: 'Ran late' });
    const missed = page.getByRole('region', { name: 'Too late' });
    await expect(ran).toContainText(/Ran .*\d/);
    await expect(ran).toContainText('Finished');
    await expect(missed).toContainText(/Missed .*\d/);
    await expect(missed.getByText('UAM was off until more than 12 hours later')).toHaveCount(1);
    for (const row of [ran, missed]) await expect(row).not.toContainText('Paused');
    expect(await saved('r1')).toMatchObject({ enabled: false, done_run: expect.any(String) });

    // On a phone the date and the time are inside the sheet. A rename alone keeps it done.
    await toPhone(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await choose(page, ran, 'Edit');
    const dialog = page.getByRole('dialog');
    for (const label of ['Date', 'At']) {
      const box = (await dialog.getByLabel(label, { exact: true }).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Ran late, renamed');
    await dialog.getByRole('button', { name: 'Save' }).click();
    const renamed = page.getByRole('region', { name: 'Ran late, renamed' });
    await expect(renamed).toContainText(/Ran .*\d/);
    await choose(page, renamed, 'Edit');
    await dialog.getByLabel('Date', { exact: true }).fill('2098-01-02');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(renamed).toContainText(/Once on .*2098/);
    const again = await saved('r1');
    expect(again).toMatchObject({ enabled: true, next_run: expect.stringMatching(/^2098-01-0/) });
    expect(again.done_run).toBeUndefined();
    expect(again.runs).toHaveLength(1);
  } finally {
    await own.stop();
  }
});

test('in a low window the routine form shows that more fields follow, until its end is in view', async ({
  page,
  project,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await openHome(page);
  await openRoutines(page);
  await page.getByRole('button', { name: 'New routine', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New routine' });
  expect(project.name).not.toBe('');
  const edge = dialog.locator('[data-below]');
  await expect(edge).toHaveCount(1);
  const at = dialog.getByLabel('At', { exact: true });
  await expect(at).toBeVisible();
  const left = () =>
    at.evaluate((el) => {
      let part = el.parentElement!;
      while (!/auto|scroll/.test(getComputedStyle(part).overflowY)) part = part.parentElement!;
      return part.scrollHeight - part.clientHeight - part.scrollTop;
    });
  const more = dialog.getByText('More below', { exact: true });
  await expect(more).toBeInViewport({ ratio: 1 });
  expect(await left()).toBeGreaterThan(0);
  const budget = dialog.getByRole('spinbutton', { name: /^Budget for each run/ });
  await budget.scrollIntoViewIfNeeded();
  await budget.press('End');
  await at.evaluate((el) => {
    let part = el.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(part).overflowY)) part = part.parentElement!;
    part.scrollTo({ top: part.scrollHeight });
  });
  await expect(edge).toHaveCount(0);
  expect(await left()).toBeLessThanOrEqual(1);
  await expect(more).toBeHidden();
  await expect(budget).toBeInViewport({ ratio: 1 });
});

test('in the routine form Escape closes only an open choice list, and the keyboard stays at its field when the list closes', async ({
  page,
  project,
}) => {
  await openHome(page);
  await openRoutines(page);
  await page.getByRole('button', { name: 'New routine', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New routine' });
  expect(project.name).not.toBe('');
  const name = dialog.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Weekly check');
  const when = dialog.getByRole('combobox', { name: 'When', exact: true });
  const before = await when.inputValue();
  const open = async () => {
    await when.press('Alt+ArrowDown');
    await expect(when.locator('option:focus')).toHaveCount(1);
  };
  await open();
  await page.keyboard.press('Escape');
  await expect(when.locator('option:focus')).toHaveCount(0);
  await expect(name).toHaveValue('Weekly check');
  await expect(when).toBeFocused();
  await open();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(when).not.toHaveValue(before);
  await expect(when).toBeFocused();
});
