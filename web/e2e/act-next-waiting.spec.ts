// After a reply, one quiet line leads to the next thread that waits. It lies over the conversation's foot: nothing moves for it.
import type { Page } from '@playwright/test';
import { askArgs, conversation, expect, startThread, test, threadState, type Model, type Project } from './harness';
import { lines } from './transcript-helpers';

const line = (page: Page) => page.getByRole('button', { name: /^Next: / });

/** Two threads that ask, then one that wants a permission and ends with a long reply; returns the address of one that asks. */
async function threeWait(page: Page, project: Project, model: Model) {
  for (const n of ['first', 'second']) {
    model.title(`ask the ${n} thing`, `The ${n} question`).toolRound(
      `ask the ${n} thing`,
      [
        {
          id: `call_${n}`,
          name: 'ask_user',
          arguments: askArgs(`Both ports are free. Which ${n} port?`, ['8080', '9090']),
        },
      ],
      'Noted.',
    );
    await startThread(page, project, `ask the ${n} thing`);
    await expect(threadState(page, 'Needs answer')).toBeVisible();
  }
  const asks = page.url();
  model
    .title('write it down', 'Write the file')
    .toolRound(
      'write it down',
      [{ id: 'call_write', name: 'bash', arguments: { command: 'printf ok > ok.txt', description: 'Write it' } }],
      lines(60),
    );
  await startThread(page, project, 'write it down');
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  return asks;
}

for (const [what, size, touch] of [
  ['on a desktop', { width: 1440, height: 900 }, false],
  ['on a phone', { width: 390, height: 780 }, true],
] as const)
  test.describe(what, () => {
    test.use({ hasTouch: touch });

    test(`a reply shows the way to the next thread that waits; typing takes it away, and the conversation does not move`, async ({
      page,
      project,
      model,
      uam,
    }) => {
      // Threads that earlier cases left waiting would be counted and named here.
      for (const { id } of (await uam.api('GET', '/api/sessions')) as { id: string }[])
        await uam.api('POST', `/api/sessions/${id}/cancel`).catch(() => {});
      const asks = await threeWait(page, project, model);
      await page.setViewportSize(size);
      const conv = conversation(page);
      await expect(line(page)).toHaveCount(0);
      await page.getByRole('button', { name: 'Allow once' }).click();
      const next = line(page);
      await expect(next).toHaveText(/^Next: The (first|second) question · 2 wait$/);
      await expect(threadState(page, 'Finished')).toBeVisible();
      await expect(next).toBeInViewport({ ratio: 1 });
      const box = (await next.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(touch ? 44 : 32);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );

      // Over the conversation, clear of its last row: with the line or without it, everything is where it was.
      const place = () =>
        conv.evaluate((el) => ({
          top: el.scrollTop,
          height: el.scrollHeight,
          foot: el.getBoundingClientRect().bottom,
        }));
      // The form can leave a moment after the header says Finished, and it takes its height with it.
      await expect(page.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
      // The counts of the files come after the end of the turn, on a line of their own.
      if (touch) await expect(page.locator('[data-counts]')).toBeAttached();
      // Steady: two equal reads in a row.
      let before = { top: 0, height: 0, foot: 0 };
      await expect
        .poll(async () => {
          const last = before;
          before = await place();
          return before.height > size.height && JSON.stringify(before) === JSON.stringify(last);
        })
        .toBe(true);
      // A phone has no room for both: the counts are back after it.
      const counts = page.getByRole('button', { name: /^\d+ files?\b.*Show them$/ });
      await expect(counts).toHaveCount(0);
      const message = page.getByRole('textbox', { name: 'Message' });
      await message.pressSequentially('a');
      await expect(next).toHaveCount(0);
      if (touch) await expect(counts).toBeVisible();
      await message.fill('');
      expect(await place()).toEqual(before);

      // Another reply brings it back; the press opens the thread it names, whose own question comes first.
      await page.goto(asks);
      await expect(threadState(page, 'Needs answer')).toBeVisible();
      await page.getByRole('radio', { name: '9090' }).click();
      await page.getByRole('button', { name: 'Answer', exact: true }).click();
      const last = line(page);
      await expect(last).toHaveText(/^Next: The (first|second) question$/);
      const title = (await last.textContent())!.slice('Next: '.length);
      if (touch) await last.tap();
      else await last.click();
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(threadState(page, 'Needs answer')).toBeVisible();
      await expect(line(page)).toHaveCount(0);
      // It was the last one: its answer leads nowhere.
      await page.getByRole('radio', { name: '8080' }).click();
      await page.getByRole('button', { name: 'Answer', exact: true }).click();
      await expect(threadState(page, 'Finished')).toBeVisible();
      await expect(line(page)).toHaveCount(0);
    });
  });
