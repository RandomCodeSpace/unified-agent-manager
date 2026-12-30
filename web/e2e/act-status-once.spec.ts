// A waiting Thread says its state once in the header and once on its row; the card says what is asked, and no live
// line or "Waiting on you" repeats the state (V2-07).
import type { Page } from '@playwright/test';
import {
  askArgs,
  conversation,
  enterOnRequest,
  expect,
  startThread,
  test,
  threadState,
  type Project,
  rowName,
} from './harness';

const row = (page: Page, project: Project, title: string) =>
  page
    .getByRole('list', { name: 'Unsettled threads' })
    .getByRole('button', { name: rowName({ project: project.name }) })
    .filter({ hasText: title });
/** The running turn's live line: a turn that waits on the owner has none. */
const liveLine = (page: Page) => page.getByRole('main').locator('[data-live-line]');

test('a permission card: the header keeps its Needs permission pill, no live line repeats the wait, and Finished returns once answered', async ({
  page,
  project,
  model,
}) => {
  model
    .toolRound(
      'needs a permission',
      [{ id: 'call_perm', name: 'bash', arguments: { command: 'printf hi > hi.txt', description: 'Say hi' } }],
      'Said hi.',
    )
    .title('needs a permission', 'Waiting thread');
  await startThread(page, project, 'needs a permission');
  // The header is still named for the state; the card's title says what is asked.
  await expect(threadState(page, 'Needs permission')).toBeVisible();
  const card = conversation(page).getByRole('group', { name: 'Run shell command' });
  await expect(card.getByRole('heading', { name: 'Run shell command' })).toBeVisible();
  await expect(row(page, project, 'Waiting thread').getByText('Needs permission')).toBeVisible();
  // The header keeps its pill; the card does not repeat it, and the turn has no live line while it waits.
  await expect(threadState(page, 'Needs permission').getByText('Needs permission')).toHaveCount(1);
  await expect(card.getByText('Needs permission')).toHaveCount(0);
  await expect(liveLine(page)).toHaveCount(0);
  await expect(page.getByRole('main').getByText('Waiting on you')).toHaveCount(0);
  await expect(page.getByRole('main').getByText('Needs permission', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('main').getByText('approve bash')).toHaveCount(0);

  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Said hi.')).toBeVisible();
  await expect(threadState(page, 'Finished').getByText('Finished', { exact: true })).toBeVisible();
});

test('a question in the composer: the header keeps its Needs answer pill, the composer and the live line do not repeat it, and Finished returns once answered', async ({
  page,
  project,
  model,
}) => {
  model
    .toolRound(
      'ask the colour',
      [
        {
          id: 'call_colour',
          name: 'ask_user',
          arguments: askArgs('The theme needs a colour. Which colour?', ['Blue', 'Red']),
        },
      ],
      'Colour noted.',
    )
    .title('ask the colour', 'Asking thread');
  await startThread(page, project, 'ask the colour');
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Which colour?' })).toBeVisible();
  await expect(row(page, project, 'Asking thread').getByText('Needs answer')).toBeVisible();
  // The header keeps its pill: the question can scroll out of view with the conversation. The composer's card has no chip.
  await expect(threadState(page, 'Needs answer').getByText('Needs answer')).toHaveCount(1);
  await expect(page.getByRole('main').getByText('Needs answer', { exact: true })).toHaveCount(1);
  await expect(liveLine(page)).toHaveCount(0);
  await expect(page.getByRole('main').getByText('Waiting on you')).toHaveCount(0);

  await page.getByRole('radio', { name: 'Blue' }).click();
  await page.getByRole('textbox', { name: 'Your answer' }).focus();
  await enterOnRequest(page, (timeout) =>
    expect(page.getByRole('radio', { name: 'Blue' })).toHaveCount(0, { timeout }),
  );
  await expect(conversation(page).getByText('Colour noted.')).toBeVisible();
  await expect(threadState(page, 'Finished').getByText('Finished', { exact: true })).toBeVisible();
});
