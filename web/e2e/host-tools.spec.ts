// uam's own tool the agent calls: uam_surface (internal/web/surface.go).
import { conversation, expect, lastUserText, send, startThread, test, threadState } from './harness';
import passed from '../packages/ui/tests/dom/fixtures/connected/pipeline-passed.json' with { type: 'json' };
import failed from '../packages/ui/tests/dom/fixtures/connected/pipeline-failed.json' with { type: 'json' };
import reordered from '../packages/ui/tests/dom/fixtures/connected/pipeline-reordered.json' with { type: 'json' };

test('one saved surface connects a timeline, a flow and the updated rows without another model request', async ({
  page,
  project,
  model,
}) => {
  const prompt = 'Show this run as a timeline';
  model.toolRound(prompt, [{ id: 'create_run', name: 'uam_surface', arguments: passed }], 'The build passed.');
  model.toolRound('Apply the failure', [{ id: 'fail_run', name: 'uam_surface', arguments: failed }], 'Test failed.');
  model.toolRound(
    'Rename the stage',
    [{ id: 'rename_run', name: 'uam_surface', arguments: reordered }],
    'Build is now Compile.',
  );
  await startThread(page, project, prompt);
  const log = conversation(page);
  const result = log.locator('[data-connected-view]');
  await expect(result).toHaveAttribute('data-connected-view', 'timeline');
  await expect(result.getByText('Total 113 s')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const before = model.served().length;
  await result.getByRole('button', { name: /^Build,/ }).click();
  await result.getByRole('radio', { name: 'Flow' }).click();
  await expect(result.locator('.react-flow__node[data-id="build"] .is-selected')).toBeVisible();
  await result.locator('.react-flow__node[data-id="test"]').click();
  await expect(result.getByRole('button', { name: /^Test, Passed,/, pressed: true })).toBeVisible();
  await expect(result.getByRole('radio')).toHaveText(['Timeline', 'Flow']);
  await result.getByRole('radio', { name: 'Timeline' }).click();
  await expect(result.getByRole('button', { name: /^Test, Passed,/, pressed: true })).toBeVisible();
  await result.getByRole('button', { name: /^Build,/ }).click();
  expect(model.served()).toHaveLength(before);

  await send(page, 'Apply the failure');
  await expect(result.getByText('Total 101 s')).toBeVisible();
  await expect(result.getByRole('button', { name: 'Publish, Skipped' })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await send(page, 'Rename the stage');
  await expect(result.getByRole('button', { name: /^Compile,/, pressed: true })).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await page.reload();
  await expect(result).toHaveCount(1);
  await expect(result.getByText('Total 101 s')).toBeVisible();
  await expect(result.getByRole('button', { name: /^Compile,/ })).toBeVisible();
  await expect(result.getByRole('button', { name: 'Publish, Skipped' })).toBeVisible();
  expect(model.served().map(({ fixture }) => fixture)).toEqual([
    `tools for ${prompt}`,
    'result of create_run',
    'tools for Apply the failure',
    'result of fail_run',
    'tools for Rename the stage',
    'result of rename_run',
  ]);
});

test('uam_surface draws a card; pressing its button reaches the model, which updates the card', async ({
  page,
  project,
  model,
}) => {
  const surface = (...messages: object[]) => ({ messages: messages.map((m) => ({ version: '1.0', ...m })) });
  model.toolRound(
    'draw the card',
    [
      {
        id: 'call_draw',
        name: 'uam_surface',
        arguments: surface(
          { createSurface: { surfaceId: 'demo', catalogId: 'urn:uam:catalog:v1' } },
          {
            updateComponents: {
              surfaceId: 'demo',
              components: [
                { id: 'root', component: 'Column', children: ['title', 'press'] },
                { id: 'title', component: 'Text', text: 'Press the button below', variant: 'title' },
                {
                  id: 'press',
                  component: 'Button',
                  child: 'press_label',
                  variant: 'primary',
                  action: { event: { name: 'button_clicked', context: {} } },
                },
                { id: 'press_label', component: 'Text', text: 'Press me' },
              ],
            },
          },
        ),
      },
    ],
    'Card drawn.',
  );
  // A press comes back as a queued prompt starting "[uam_surface action] ".
  model.toolRound(
    '[uam_surface action]',
    [
      {
        id: 'call_update',
        name: 'uam_surface',
        arguments: surface({
          updateComponents: {
            surfaceId: 'demo',
            components: [{ id: 'title', component: 'Text', text: 'Button pressed', variant: 'title' }],
          },
        }),
      },
    ],
    'Card updated.',
  );

  await startThread(page, project, 'draw the card');
  const card = conversation(page).getByRole('region', { name: 'Press the button below' });
  await expect(conversation(page).getByText('Card drawn.')).toBeVisible();
  await expect(card).toBeVisible();
  const paneWidth = await conversation(page).evaluate((pane) => pane.clientWidth);
  expect(await card.evaluate((el) => el.clientWidth)).toBeLessThan(paneWidth / 2);
  await card.getByRole('button', { name: 'Press me' }).click();

  await expect(conversation(page).getByText('Card updated.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const updated = conversation(page).getByRole('region', { name: 'Button pressed' });
  await expect(updated.getByRole('button', { name: 'Press me' })).toBeVisible();
  await expect(card).toHaveCount(0);
  const press = model
    .served()
    .map((s) => lastUserText(s.request))
    .find((t) => t.includes('[uam_surface action] '));
  expect(press).toContain('"name":"button_clicked"');
  expect(press).toContain('"label":"Press me"');
});

test('a uam_surface press keeps what was asked and answered in view after the agent removes the card', async ({
  page,
  project,
  model,
}) => {
  const surface = (...messages: object[]) => ({ messages: messages.map((m) => ({ version: '1.0', ...m })) });
  model.toolRound(
    'draw the form card',
    [
      {
        id: 'call_form_card',
        name: 'uam_surface',
        arguments: surface(
          { createSurface: { surfaceId: 'load', catalogId: 'urn:uam:catalog:v1' } },
          {
            updateComponents: {
              surfaceId: 'load',
              components: [
                { id: 'root', component: 'Column', children: ['title', 'users', 'run'] },
                { id: 'title', component: 'Text', text: 'Load test configuration', variant: 'title' },
                { id: 'users', component: 'TextField', label: 'Concurrent users', value: { '@path': '/users' } },
                {
                  id: 'run',
                  component: 'Button',
                  child: 'run_label',
                  variant: 'primary',
                  action: { event: { name: 'run', context: { users: { '@path': '/users' } } } },
                },
                { id: 'run_label', component: 'Text', text: 'Run' },
              ],
            },
          },
        ),
      },
    ],
    'Card drawn.',
  );
  model.toolRound(
    '[uam_surface action]',
    [{ id: 'call_form_gone', name: 'uam_surface', arguments: surface({ deleteSurface: { surfaceId: 'load' } }) }],
    'Running it.',
  );

  await startThread(page, project, 'draw the form card');
  const card = conversation(page).getByRole('region', { name: 'Load test configuration' });
  await card.getByRole('textbox', { name: /^Concurrent users/ }).fill('250');
  await card.getByRole('button', { name: 'Run' }).click();
  await expect(conversation(page).getByText('Running it.')).toBeVisible();
  await expect(conversation(page).getByText('Removed by the agent')).toBeVisible();

  // The card is gone; the press still says what was asked and what was sent, without opening anything.
  const press = conversation(page).getByRole('group', { name: 'You: Pressed Run · Load test configuration' });
  await expect(press.getByText('Concurrent users')).toBeVisible();
  await expect(press.getByText('250', { exact: true })).toBeVisible();
  const sent = model
    .served()
    .map((s) => lastUserText(s.request))
    .find((t) => t.includes('[uam_surface action] '));
  expect(sent).toContain('"fields":{"users":"Concurrent users"}');
});

test('a card press keeps the values it sent on the card after a reload', async ({ page, project, model }) => {
  const surface = (...messages: object[]) => ({ messages: messages.map((m) => ({ version: '1.0', ...m })) });
  model.toolRound(
    'draw the settings card',
    [
      {
        id: 'call_settings',
        name: 'uam_surface',
        arguments: surface(
          { createSurface: { surfaceId: 'settings', catalogId: 'urn:uam:catalog:v1', dataModel: { traces: false } } },
          {
            updateComponents: {
              surfaceId: 'settings',
              components: [
                { id: 'root', component: 'Column', children: ['title', 'users', 'traces', 'run'] },
                { id: 'title', component: 'Text', text: 'Load test settings', variant: 'title' },
                { id: 'users', component: 'TextField', label: 'Concurrent users', value: { '@path': '/users' } },
                { id: 'traces', component: 'CheckBox', label: 'Record traces', value: { '@path': '/traces' } },
                {
                  id: 'run',
                  component: 'Button',
                  child: 'run_label',
                  variant: 'primary',
                  action: {
                    event: { name: 'run', context: { users: { '@path': '/users' }, traces: { '@path': '/traces' } } },
                  },
                },
                { id: 'run_label', component: 'Text', text: 'Run' },
              ],
            },
          },
        ),
      },
    ],
    'Card drawn.',
  );
  model.reply('[uam_surface action]', 'Running it.');

  await startThread(page, project, 'draw the settings card');
  const conv = conversation(page);
  const card = conv.getByRole('region', { name: 'Load test settings' });
  await card.getByRole('textbox', { name: /^Concurrent users/ }).fill('250');
  await card.getByRole('checkbox', { name: 'Record traces' }).check();
  await card.getByRole('button', { name: 'Run' }).click();
  await expect(conv.getByText('Running it.')).toBeVisible();
  await page.reload();
  await expect(card.getByRole('textbox', { name: /^Concurrent users/ })).toHaveValue('250');
  await expect(card.getByRole('checkbox', { name: 'Record traces' })).toBeChecked();
});

test('after a card press, a new unsent value in a sent field survives the agent changing another field', async ({
  page,
  project,
  model,
}) => {
  const surface = (...messages: object[]) => ({ messages: messages.map((m) => ({ version: '1.0', ...m })) });
  model.toolRound(
    'draw the review card',
    [
      {
        id: 'call_review',
        name: 'uam_surface',
        arguments: surface(
          {
            createSurface: {
              surfaceId: 'review',
              catalogId: 'urn:uam:catalog:v1',
              dataModel: { reason: '', note: 'first note' },
            },
          },
          {
            updateComponents: {
              surfaceId: 'review',
              components: [
                { id: 'root', component: 'Column', children: ['title', 'reason', 'note', 'approve'] },
                { id: 'title', component: 'Text', text: 'Next step', variant: 'title' },
                { id: 'reason', component: 'TextField', label: 'Reason', value: { '@path': '/reason' } },
                { id: 'note', component: 'TextField', label: 'Note', value: { '@path': '/note' } },
                {
                  id: 'approve',
                  component: 'Button',
                  child: 'approve_label',
                  variant: 'primary',
                  action: { event: { name: 'approve', context: { reason: { '@path': '/reason' } } } },
                },
                { id: 'approve_label', component: 'Text', text: 'Approve' },
              ],
            },
          },
        ),
      },
    ],
    'Card drawn.',
  );
  model.reply('[uam_surface action]', 'Approval received.');
  model.toolRound(
    'change only the note',
    [
      {
        id: 'call_note',
        name: 'uam_surface',
        arguments: surface({ updateDataModel: { surfaceId: 'review', path: '/note', value: 'agent note' } }),
      },
    ],
    'Note changed.',
  );

  await startThread(page, project, 'draw the review card');
  const conv = conversation(page);
  const card = conv.getByRole('region', { name: 'Next step' });
  const reason = card.getByRole('textbox', { name: /^Reason/ });
  await reason.fill('accepted');
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(conv.getByText('Approval received.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await reason.fill('accepted, with a change not sent yet');
  await send(page, 'change only the note');
  await expect(conv.getByText('Note changed.')).toBeVisible();
  await expect(card.getByRole('textbox', { name: /^Note/ })).toHaveValue('agent note');
  await expect(reason).toHaveValue('accepted, with a change not sent yet');
  await expect(card.getByText('Updated by the agent')).toHaveCount(0);
});

test('a card the agent deletes leaves a removed line, and cards survive a reload', async ({ page, project, model }) => {
  const surface = (...messages: object[]) => ({ messages: messages.map((m) => ({ version: '1.0', ...m })) });
  const card = (surfaceId: string, text: string) => [
    { createSurface: { surfaceId, catalogId: 'urn:uam:catalog:v1' } },
    {
      updateComponents: {
        surfaceId,
        components: [
          { id: 'root', component: 'Column', children: ['title'] },
          { id: 'title', component: 'Text', text, variant: 'title' },
        ],
      },
    },
  ];
  model.toolRound(
    'draw two cards',
    [
      { id: 'call_keep', name: 'uam_surface', arguments: surface(...card('keep', 'Card that stays')) },
      { id: 'call_gone', name: 'uam_surface', arguments: surface(...card('gone', 'Card that goes')) },
    ],
    'Two cards drawn.',
  );
  model.toolRound(
    'delete one card',
    [{ id: 'call_delete', name: 'uam_surface', arguments: surface({ deleteSurface: { surfaceId: 'gone' } }) }],
    'One card deleted.',
  );
  await startThread(page, project, 'draw two cards');
  const conv = conversation(page);
  await expect(conv.getByText('Two cards drawn.')).toBeVisible();
  await expect(conv.getByRole('region', { name: 'Card that stays' })).toBeVisible();
  await expect(conv.getByRole('region', { name: 'Card that goes' })).toBeVisible();
  await page.reload();
  await expect(conv.getByRole('region', { name: 'Card that stays' })).toBeVisible();
  await expect(conv.getByRole('region', { name: 'Card that goes' })).toBeVisible();

  await send(page, 'delete one card');
  await expect(conv.getByText('One card deleted.')).toBeVisible();
  await expect(conv.getByText('Removed by the agent')).toBeVisible();
  await expect(conv.getByRole('region', { name: 'Card that goes' })).toHaveCount(0);
  await expect(conv.getByRole('region', { name: 'Card that stays' })).toBeVisible();
  await page.reload();
  await expect(conv.getByText('Removed by the agent')).toBeVisible();
  await expect(conv.getByRole('region', { name: 'Card that goes' })).toHaveCount(0);
  await expect(conv.getByRole('region', { name: 'Card that stays' })).toBeVisible();
});
