// The check gate (check_gate.go): after a turn that edited files, UAM runs the Project's check command; a failure goes
// back to the agent as a UAM prompt, and the fixed turn's check passes.
import path from 'node:path';
import {
  conversation,
  expect,
  test,
  threadState,
  toggleDetails,
  turnDetails,
  stepsIn,
  openStep,
  countsOf,
} from './harness';
import { keepSettings } from './settings-helpers';
import { startYoloThread } from './workspace-helpers';

test('a failing check is sent back to the agent once, and its fix passes', async ({
  page,
  uam,
  project,
  model,
  workdir,
}) => {
  const restore = await keepSettings(uam, ['check_gate']);
  try {
    await uam.api('PATCH', '/api/settings', { check_gate: true });
    await uam.api('PATCH', `/api/projects/${project.id}`, {
      check_command: "test -f fixed.txt || { echo '--- FAIL: TestDrainRetry (0.01s)'; echo 'FAIL'; exit 1; }",
    });
    model.toolRound(
      'add the retry',
      [
        {
          id: 'call_retry',
          name: 'create',
          arguments: { path: path.join(workdir, 'retry.txt'), file_text: 'retry\n' },
        },
      ],
      'Added the retry.',
    );
    model.toolRound(
      'check gate:',
      [{ id: 'call_fix', name: 'create', arguments: { path: path.join(workdir, 'fixed.txt'), file_text: 'fixed\n' } }],
      'Fixed the off-by-one.',
    );
    await startYoloThread(page, project, 'add the retry');
    const chat = conversation(page);
    await expect(chat.getByText('Fixed the off-by-one.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    // The checks are in the details of the one line under both answers.
    const failed = stepsIn(page).filter({ hasText: 'sent the failures back (1 of 2)' });
    await expect(failed).toHaveCount(0);
    await expect(chat.locator('.nd-talk-turn')).toHaveCount(1);
    await toggleDetails(turnDetails(page));
    await expect(countsOf(page)).toContainText('1 failed');
    // The prompt UAM sent has no bubble; the agent got the failing lines.
    await expect(chat.getByRole('article', { name: 'Your message' })).toHaveText(['add the retry']);
    await expect(chat.getByText(/\[uam\] check gate/)).toHaveCount(0);
    // Each of the two turns is a step with its own steps, and what began the second one is its head.
    for (const part of (await stepsIn(page).all()).reverse()) await openStep(part);
    await expect(failed).toBeVisible();
    await expect(chat.getByText('passed', { exact: true })).toBeVisible();
    const sent = model.served().find((s) => s.fixture === 'tools for check gate:')!.request;
    expect(JSON.stringify(sent.messages)).toContain('--- FAIL: TestDrainRetry');
    // The failure's output is one click away.
    await openStep(failed);
    const column = chat.getByRole('figure', { name: /^output\b/ }).filter({ hasText: '--- FAIL: TestDrainRetry' });
    const output = column.locator('pre');
    await expect(output).toBeVisible();
    const title = column.locator('figcaption');
    const pane = (await chat.boundingBox())!;
    const code = (await output.boundingBox())!;
    const text = (await title.boundingBox())!;
    expect(code.x).toBeGreaterThanOrEqual(pane.x);
    expect(code.x + code.width).toBeLessThanOrEqual(pane.x + pane.width);
    expect(code.x).toBe(text.x);
    expect(code.x + code.width).toBe(text.x + text.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()!.width,
    );
  } finally {
    await restore();
  }
});
