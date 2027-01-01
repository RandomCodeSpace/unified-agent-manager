// A question on a low window: the composer's block takes the free height, so the options show, and the conversation and the answer row stay.
import type { Locator, Page } from '@playwright/test';
import { askArgs, conversation, expect, request, startThread, test } from './harness';

const part =
  'The importer reads three kinds of record and each one can fail in its own way. A record without a date is kept today with the date of the file. A record with two owners is written two times, one for each owner. A record that names a project we do not know stops the whole run, and the owner sees only the last line of the log.';
const ASK = 'Which one do you want first?';
const CHOICES = ['The date of the file', 'The two owners', 'The unknown project', 'None of them'];

/** How many options are whole in the question's box, and what is left of the conversation above the composer. */
const fit = (page: Page) =>
  page.evaluate(() => {
    const options = [...document.querySelectorAll('form .nd-offer')];
    const box = options[0].closest('.nd-composer-above')!.getBoundingClientRect();
    const whole = options.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    }).length;
    const form = options[0].closest('form')!.getBoundingClientRect();
    const view = document.querySelector('[aria-label="Conversation"]')!.getBoundingClientRect();
    return { whole, conversation: Math.round(form.top - view.top) };
  });

const ask = (id: string, name: string, args: unknown) => ({
  toolCalls: [{ id, name, arguments: JSON.stringify(args) }],
});

/** Puts bars over the pane, as high as the one of a signed-out runtime, a full disk or news of an update. */
const addBars = (page: Page, n: number) =>
  page.evaluate((count) => {
    const pane = document.querySelector('main > .flex-1')!;
    for (let i = 0; i < count; i++) {
      const bar = document.createElement('div');
      bar.style.cssText = 'height: 44px; flex-shrink: 0';
      pane.before(bar);
    }
  }, n);

test('a long question shows its options on a low laptop screen and on a phone held sideways', async ({
  page,
  uam,
  project,
  model,
}) => {
  // News that an earlier case brought to the pages takes a bar of its own.
  await uam.api('POST', '/api/worktrees/remote-notice', { closed: true });
  model.on(
    { userMessage: 'ask at length' },
    ask('call_long', 'ask_user', askArgs(`${part} ${part} ${part} ${ASK}`, CHOICES)),
  );
  model.on({ userMessage: 'ask shorter' }, ask('call_short', 'ask_user', askArgs(`${part} ${ASK}`, CHOICES)));
  await page.setViewportSize({ width: 1280, height: 600 });
  await startThread(page, project, 'ask at length');
  const options = page.locator('.nd-offer');
  const answer = page.getByRole('button', { name: /^Answer/ });
  await expect(options).toHaveCount(4);
  await expect.poll(() => fit(page).then((f) => f.whole)).toBe(4);
  expect((await fit(page)).conversation).toBeGreaterThanOrEqual(72);
  await expect(answer).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#composer-text')).toBeInViewport({ ratio: 1 });
  // Bars over the pane take from the question too, not from the conversation alone.
  await addBars(page, 2);
  expect((await fit(page)).conversation).toBeGreaterThanOrEqual(72);
  await expect(answer).toBeInViewport({ ratio: 1 });
  await page.reload();

  await startThread(page, project, 'ask shorter');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(options).toHaveCount(4);
  await expect.poll(() => fit(page).then((f) => f.whole)).toBeGreaterThanOrEqual(1);
  expect((await fit(page)).conversation).toBeGreaterThanOrEqual(40);
  await expect(answer).toBeInViewport({ ratio: 1 });
  await expect(conversation(page)).toBeVisible();
  await addBars(page, 2);
  await expect(answer).toBeInViewport({ ratio: 1 });
});

test('two more bars leave a part of the conversation on a phone held sideways', async ({ page, project, model }) => {
  model.on({ userMessage: 'ask shorter' }, ask('call_short', 'ask_user', askArgs(`${part} ${ASK}`, CHOICES)));
  await startThread(page, project, 'ask shorter');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.locator('.nd-offer')).toHaveCount(4);
  await addBars(page, 2);
  await expect.poll(() => fit(page).then((f) => f.conversation)).toBeGreaterThanOrEqual(40);
  await expect(page.getByRole('button', { name: /^Answer/ })).toBeInViewport({ ratio: 1 });
  await expect(conversation(page)).toBeVisible();
});

test('the head says a short question alone and in full, also on a phone', async ({ page, project, model }) => {
  const long = 'Which of the settings pages should the first release of the new importer change now?';
  model.on(
    { userMessage: 'ask one thing' },
    ask('call_one', 'ask_user', {
      message: long,
      requestedSchema: {
        properties: { where: { type: 'string', title: long, oneOf: [{ const: 'all', title: 'All' }] } },
      },
    }),
  );
  await page.setViewportSize({ width: 1600, height: 900 });
  await startThread(page, project, 'ask one thing');
  const form = request(page, `Question: ${long}`);
  const said = form.getByText(long, { exact: true }).filter({ visible: true });
  await expect(form.getByRole('group', { name: long })).toBeVisible();
  await expect(said).toHaveCount(1);
  // Beside an open work column the head still has the room for it.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(said).toHaveCount(1);
  // On a phone it takes more lines there.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(said).toHaveCount(1);
  await expect(said).toBeInViewport({ ratio: 1 });
});

test('each choice with its reason stays on one line, and the foot has only what answers', async ({
  page,
  project,
  model,
}) => {
  const field = (title: string, choices: string[]) => ({
    type: 'string',
    title,
    oneOf: choices.map((choice) => ({ const: choice, title: choice })),
  });
  model.on(
    { userMessage: 'ask two things' },
    ask('call_two', 'ask_user', {
      message: 'The plan needs two answers.',
      requestedSchema: {
        properties: {
          a_time: field('When should story time start?', [
            '10:30 — Morning story time',
            '14:00 — Afternoon story time',
          ]),
          b_welcome: field('How should guests be welcomed?', ['Short tour', 'Welcome table']),
        },
      },
    }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await startThread(page, project, 'ask two things');
  const form = request(page, /^Question/);
  const group = form.getByRole('radiogroup', { name: /When should story time start/ });
  await expect(group.getByRole('radio')).toHaveCount(2);
  for (const width of [1440, 1100, 800, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const lines = () =>
      group.locator('label').evaluateAll((labels) =>
        labels.map((label) => {
          const words = document.createRange();
          words.selectNodeContents(label);
          const tops = [...words.getClientRects()].filter((r) => r.width > 1).map((r) => r.top + r.height / 2);
          return Math.max(...tops) - Math.min(...tops) < 12;
        }),
      );
    await expect.poll(lines, { message: `at ${width}px` }).toEqual([true, true]);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const [first, second] = await group
    .locator('label')
    .evaluateAll((all) => all.map((l) => l.getBoundingClientRect().top));
  expect(first).toBe(second);
  // The model and the permissions change nothing in an answer.
  await expect(form.locator('#composer-model')).toHaveCount(0);
  await form.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem')).toHaveText([/^Cancel/]);
});

/** The part of a request that scrolls. */
const box = (form: Locator) => form.locator('.nd-composer-above');

test('many questions in one request stay low: they scroll, and the answer row and the conversation stay', async ({
  page,
  project,
  model,
}) => {
  const properties = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [
      `q${i}`,
      { type: 'string', title: `Question ${i + 1}?`, oneOf: CHOICES.map((c) => ({ const: c, title: c })) },
    ]),
  );
  model.on(
    { userMessage: 'ask many' },
    ask('call_many', 'ask_user', { message: 'The plan needs answers.', requestedSchema: { properties } }),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await startThread(page, project, 'ask many');
  const form = request(page, /^Question/);
  const last = form.getByText('Question 7?');
  await expect(form.getByRole('radio')).toHaveCount(28);
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => box(form).evaluate((el) => el.clientHeight / window.innerHeight)).toBeLessThanOrEqual(0.36);
    await expect(last).not.toBeInViewport();
    await expect(form.getByRole('button', { name: /^Answer/ })).toBeInViewport({ ratio: 1 });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport();
    await box(form).evaluate((el) => el.scrollTo(0, 0));
  }

  // A press on the head folds the request to one line, to read the conversation, and the next one brings it back as it was.
  await page.setViewportSize({ width: 1440, height: 900 });
  await form.getByRole('radio').first().check();
  const fold = form.locator('.nd-live').getByRole('button').first();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(box(form)).toBeHidden();
  await expect(form.getByRole('button', { name: /^Answer/ })).toBeHidden();
  const below = () =>
    form.evaluate(
      (el) => el.getBoundingClientRect().bottom - el.querySelector('.nd-live')!.getBoundingClientRect().bottom,
    );
  await expect.poll(below).toBeLessThanOrEqual(1);
  await fold.click();
  await expect(form.getByRole('radio').first()).toBeChecked();
  await expect(form.getByRole('button', { name: /^Answer/ })).toBeInViewport({ ratio: 1 });
});
