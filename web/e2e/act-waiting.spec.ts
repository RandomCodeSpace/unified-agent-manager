// A request that waits on the owner: it stays in sight in every view, and a key already on its way cannot answer it.
import fs from 'node:fs';
import path from 'node:path';
import { askArgs, conversation, expect, rowName, send, startThread, test, threadState, toolResult } from './harness';
import { agentRow, delegate, script, subagentAsked } from './activity-helpers';
import { lines } from './transcript-helpers';

test("a request out of view stays in the waiting line: scrolled away, in a subagent's view and on a phone; Show brings it back", async ({
  page,
  project,
  model,
  workdir,
}) => {
  model.reply('fill the conversation', lines(60));
  delegate(
    model,
    { userMessage: 'delegate the write' },
    [
      [
        {
          id: 'call_task',
          name: 'task',
          arguments: {
            name: 'writer',
            description: 'Run writer',
            prompt: 'Write the sub file',
            agent_type: 'general-purpose',
          },
        },
      ],
      'Writer is at work.',
    ],
    'writer',
    'Subagent wrote it.',
  );
  script(
    model,
    subagentAsked('Write the sub file'),
    [
      [{ id: 'call_sub_write', name: 'bash', arguments: { command: 'printf sub > sub.txt', description: 'Write it' } }],
      'Sub file written.',
    ],
    {},
    'subagent',
  );
  await startThread(page, project, 'fill the conversation');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'delegate the write');
  const card = conv.getByRole('group', { name: 'Run shell command' });
  await expect(card).toBeVisible();
  const line = page.getByRole('region', { name: 'Waiting on you' });
  // The card is in view at the conversation's foot: it is the one place that says so.
  await expect(card).toBeInViewport();
  await expect(line).toHaveCount(0);
  // The sidebar row says it too, whatever the open view shows.
  await expect(
    page
      .getByRole('list', { name: 'Unsettled threads' })
      .getByRole('button', { name: rowName({ project: project.name, state: 'Needs permission' }) }),
  ).toBeVisible();

  // Scrolled away from the foot, the card is out of view: the line names the request, and Show brings it back.
  await conv.evaluate((el) => el.scrollTo({ top: 0 }));
  await expect(card).not.toBeInViewport();
  await expect(line).toContainText('1 request');
  await expect(line).toContainText('Permission');
  await expect(line).toContainText('printf sub > sub.txt');
  await line.getByRole('button', { name: 'Show' }).click();
  await expect(card).toBeInViewport();
  await expect(line).toHaveCount(0);

  // A subagent filling the pane covers the Thread's cards: the line stays above the composer and says who asked.
  const writer = agentRow(page, 'Run writer', 'running');
  await expect(writer).toHaveAccessibleName(/ Needs permission/);
  await writer.click();
  await expect(page.getByRole('navigation', { name: 'Trail' })).toBeVisible();
  await expect(line).toContainText('1 request');
  await expect(line).toContainText('subagent Run writer');
  // On a phone as well, with the request's words kept to one line.
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(line).toBeInViewport();
  await expect(line.getByRole('button', { name: 'Show' })).toBeInViewport();
  await expect(line).toContainText('printf sub > sub.txt');
  await line.getByRole('button', { name: 'Show' }).click();
  await expect(page.getByRole('navigation', { name: 'Trail' })).toHaveCount(0);
  await expect(card).toBeInViewport();
  await expect(line).toHaveCount(0);

  expect(fs.existsSync(path.join(workdir, 'sub.txt'))).toBe(false);
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(conv.getByText('Subagent wrote it.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await expect(line).toHaveCount(0);
});

for (const [over, draft] of [
  ['a draft', 'my own message'],
  ['an empty message box', ''],
])
  test(`an Enter on its way does not answer the question that arrives over ${over}`, async ({
    page,
    project,
    model,
  }) => {
    // The question takes 3 s to arrive: time to type a draft into the message box.
    model.toolRound(
      'ask after a while',
      [
        {
          id: 'call_late',
          name: 'ask_user',
          arguments: askArgs('Two services can use these ports. Which port?', ['8080 (Recommended)', '9090']),
        },
      ],
      'Port noted.',
      { latency: 3000, chunkSize: 100_000 },
    );
    await startThread(page, project, 'ask after a while');
    await expect(threadState(page, 'Working')).toBeVisible();
    await page.getByRole('textbox', { name: 'Message' }).fill(draft);
    // The owner's Enter lands the moment the question takes the composer: pressed in the page itself, as soon as the box is the answer's.
    await page.evaluate(() => {
      const box = document.getElementById('composer-text')!;
      const seen = new MutationObserver(() => {
        if (box.getAttribute('aria-label') !== 'Your answer') return;
        seen.disconnect();
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        document.body.dataset.strayEnter = 'pressed';
      });
      seen.observe(box, { attributes: true, attributeFilter: ['aria-label'] });
    });
    // A message being written keeps the field, and the question waits beside it until the owner goes to it.
    if (draft) {
      const go = page.getByRole('button', { name: 'Answer it' });
      await expect(go).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(draft);
      await go.click();
    }
    const question = page.getByRole('radiogroup', { name: 'Which port?' });
    await expect(question.getByRole('radio', { name: '8080 Recommended' })).toBeChecked();
    await expect(page.locator('body')).toHaveAttribute('data-stray-enter', 'pressed');

    // The stray Enter sent nothing: the question still waits, and the owner's own choice is the answer.
    await question.getByRole('radio', { name: '9090' }).click();
    await page.getByRole('button', { name: 'Answer', exact: true }).click();
    await expect(conversation(page).getByText('Port noted.')).toBeVisible();
    expect(toolResult(model, 'call_late')).toContain('9090');
    expect(toolResult(model, 'call_late')).not.toContain('8080');
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue(draft);
  });
