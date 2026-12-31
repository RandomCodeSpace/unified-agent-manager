// A question on a low window: the composer's block takes the free height, so the options show, and the conversation and the answer row stay.
import type { Page } from '@playwright/test';
import { askArgs, conversation, expect, request, startThread, test } from './harness';

const part =
  'The importer reads three kinds of record and each one can fail in its own way. A record without a date is kept today with the date of the file. A record with two owners is written two times, one for each owner. A record that names a project we do not know stops the whole run, and the owner sees only the last line of the log.';
const ASK = 'Which one do you want first?';
const CHOICES = ['The date of the file', 'The two owners', 'The unknown project', 'None of them'];

/** How many options are whole in the question's box, and what is left of the conversation above the composer. */
const fit = (page: Page) =>
  page.evaluate(() => {
    const options = [...document.querySelectorAll('form input[type="radio"]')].map((el) => el.closest('label')!);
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
  const options = page.getByRole('radio');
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

// There is room for it only with the text line of the question beside its buttons. Nodaic cannot do that: `inline` of its
// Composer does nothing with `ask`.
test.fixme('two more bars leave a part of the conversation on a phone held sideways', async ({
  page,
  project,
  model,
}) => {
  model.on({ userMessage: 'ask shorter' }, ask('call_short', 'ask_user', askArgs(`${part} ${ASK}`, CHOICES)));
  await startThread(page, project, 'ask shorter');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByRole('radio')).toHaveCount(4);
  await addBars(page, 2);
  await expect.poll(() => fit(page).then((f) => f.conversation)).toBeGreaterThanOrEqual(40);
  await expect(page.getByRole('button', { name: /^Answer/ })).toBeInViewport({ ratio: 1 });
  await expect(conversation(page)).toBeVisible();
});

test('the head says a short question alone; one that it cuts is whole below it', async ({ page, project, model }) => {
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
  await expect(form.getByRole('radiogroup', { name: long })).toBeVisible();
  await expect(said).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(said).toHaveCount(2);
  await expect(said.last()).toBeInViewport({ ratio: 1 });
});
