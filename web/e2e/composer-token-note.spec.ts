// A token in a message: the note above the text, what holds and what sends, and the text box's own undo
// (Settings → Threads → Conversation → Warn before you send a token).
import { conversation, expect, startThread, test, threadState } from './harness';
import { keepSettings } from './settings-helpers';

/** Clearly false, and built from parts for the scanners of this repository. */
const TOKEN = `gl${'pat-'}UamFakeUamFakeUamFake`;
const TEXT = `publish it with ${TOKEN}`;

test('a token holds the message until it is taken out or sent anyway, and the undo of the text box gives it back', async ({
  page,
  project,
  model,
  uam,
}) => {
  const restore = await keepSettings(uam, ['token_warning']);
  try {
    model.reply('say ready', 'Ready.').reply('publish it with', 'Published.');
    await startThread(page, project, 'say ready');
    await expect(threadState(page, 'Finished')).toBeVisible();
    const box = page.getByRole('textbox', { name: 'Message' });
    const note = page.getByRole('alert').filter({ hasText: 'GitLab token in your message.' });

    // Off at first; the switch on the Conversation page turns it on for the page that is open too.
    await box.fill(TEXT);
    await expect(note).toHaveCount(0);
    await uam.api('PATCH', '/api/settings', { token_warning: true });
    await expect(note).toBeVisible();

    await box.press('Enter');
    // Send looks off and still takes a press, which sends nothing.
    await page.getByRole('button', { name: /^Send\. GitLab token in the text/ }).click({ force: true });
    await expect(box).toHaveValue(TEXT);

    // The caret goes with the words, and one undo gives the token back.
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(7, 7));
    await page.getByRole('button', { name: 'Take it out' }).click();
    await expect(box).toHaveValue('publish it with [GitLab token]');
    await expect(box).toBeFocused();
    expect(await box.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([7, 7]);
    await expect(note).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(box).toHaveValue(TEXT);
    await expect(note).toBeVisible();

    // On a phone the note, its buttons and Send stay in the page.
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of ['Take it out', 'Send anyway', /^Send\. /])
      await expect(page.getByRole('button', { name })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.setViewportSize({ width: 1280, height: 720 });

    expect(JSON.stringify(model.served())).not.toContain('publish it with');
    await page.getByRole('button', { name: 'Send anyway' }).click();
    await expect(conversation(page).getByText('Published.', { exact: true })).toBeVisible();
    await expect(box).toHaveValue('');
    expect(JSON.stringify(model.served())).toContain(TEXT);
  } finally {
    await restore();
  }
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the note holds the first message of a new thread, and its buttons take a finger', async ({
    page,
    project,
    model,
    uam,
  }) => {
    const restore = await keepSettings(uam, ['token_warning']);
    try {
      await uam.api('PATCH', '/api/settings', { token_warning: true });
      model.reply('publish it with', 'Published.');
      await page.goto(`${uam.url}/#new=${project.id}`);
      const box = page.getByRole('textbox', { name: 'Message' });
      await box.fill(TEXT);
      await box.press('Enter');
      await expect(page.getByRole('alert')).toContainText('GitLab token in your message.');
      for (const name of ['Take it out', 'Send anyway']) {
        const size = (await page.getByRole('button', { name }).boundingBox())!;
        expect(Math.min(size.width, size.height), name).toBeGreaterThanOrEqual(44);
      }
      await page.getByRole('button', { name: 'Take it out' }).tap();
      await expect(box).toBeFocused();
      await page.getByRole('button', { name: 'Send', exact: true }).tap();
      await expect(conversation(page).getByText('Published.', { exact: true })).toBeVisible();
      expect(JSON.stringify(model.served())).toContain('publish it with [GitLab token]');
      expect(JSON.stringify(model.served())).not.toContain(TOKEN);
    } finally {
      await restore();
    }
  });
});
