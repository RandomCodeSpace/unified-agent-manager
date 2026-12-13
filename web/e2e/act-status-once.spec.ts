// A waiting Thread keeps its state in the header while the request waits, and the live line says which request it is.
import type { Page } from '@playwright/test';
import { conversation, expect, startThread, test, threadState, type Project } from './harness';

const row = (page: Page, project: Project, title: string) =>
  page
    .getByRole('list', { name: 'Unsettled threads' })
    .getByRole('button', { name: new RegExp(`^${project.name} `) })
    .filter({ hasText: title });
/** The live line's words over the composer, as drawn. */
const liveLine = (page: Page) => page.getByRole('main').getByText('Waiting on you', { exact: true });

test('a permission card: the header keeps its Needs permission pill, the live line says which, and Finished returns once answered', async ({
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
  // The header keeps its pill and the live line says which request waits; the card carries no chip of its own.
  await expect(threadState(page, 'Needs permission').getByText('Needs permission')).toHaveCount(1);
  await expect(card.getByText('Needs permission')).toHaveCount(0);
  await expect(liveLine(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Waiting on you, Needs permission,/ })).toBeVisible();
  await expect(page.getByRole('main').getByText('approve bash')).toHaveCount(0);

  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(conversation(page).getByText('Said hi.')).toBeVisible();
  await expect(threadState(page, 'Finished').getByText('Finished', { exact: true })).toBeVisible();
});

test('a question in the composer: the header keeps its Needs answer pill beside the composer chip, and Finished returns once answered', async ({
  page,
  project,
  model,
}) => {
  model
    .toolRound(
      'ask the colour',
      [{ id: 'call_colour', name: 'ask_user', arguments: { question: 'Which colour?', choices: ['Blue', 'Red'] } }],
      'Colour noted.',
    )
    .title('ask the colour', 'Asking thread');
  await startThread(page, project, 'ask the colour');
  await expect(threadState(page, 'Needs answer')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Which colour?' })).toBeVisible();
  await expect(row(page, project, 'Asking thread').getByText('Needs answer')).toBeVisible();
  // The header keeps its pill beside the composer's chip: the question can scroll out of view with the conversation.
  await expect(threadState(page, 'Needs answer').getByText('Needs answer')).toHaveCount(1);
  await expect(liveLine(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Waiting on you, Needs answer,/ })).toBeVisible();

  await page.getByRole('radio', { name: 'Blue' }).click();
  await page.getByRole('textbox', { name: 'Your answer' }).press('Enter');
  await expect(conversation(page).getByText('Colour noted.')).toBeVisible();
  await expect(threadState(page, 'Finished').getByText('Finished', { exact: true })).toBeVisible();
});
