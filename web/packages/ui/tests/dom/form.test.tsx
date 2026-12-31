// A form with its own buttons (`uam_form` of older Threads, and a server's): every field at once on the message field; plain
// text only; a required field left empty says so in place; the chosen action and every value go in one answer; the settled
// call reads the same from its tool input and result after a restart.
import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Interaction, ToolCall } from '../../src/api';
import { questionOf } from '../../src/lib/transcript';
import { answers, ask, askForm, openAsk } from './ask';
import { checked, composer, readIt } from './render';

afterEach(() => vi.restoreAllMocks());

const time = new Date().toISOString();
const source = { mode: 'form' as const, source: 'uam_form' };

const release: Interaction = {
  id: 'uam-form-1',
  kind: 'question',
  title: 'Release settings',
  detail: 'Pick the **target**. See [docs](https://example.com)',
  state: 'pending',
  time,
  elicitation: source,
  options: [
    { id: 'deploy', label: 'Deploy' },
    { id: 'later', label: 'Later' },
  ],
  questions: [
    {
      text: 'Version',
      custom: true,
      field: { name: 'version', type: 'string', required: true, help: 'Like 1.2.3', max_length: 500 },
    },
    { text: 'Notes', custom: true, field: { name: 'notes', type: 'string', multiline: true, max_length: 4000 } },
    {
      text: 'Environment',
      custom: false,
      choices: ['staging', 'prod'],
      field: { name: 'env', type: 'string', required: true, default: ['staging'] },
    },
    {
      text: 'Checks',
      custom: false,
      multiple: true,
      choices: ['lint', 'test'],
      field: { name: 'checks', type: 'array' },
    },
    {
      text: 'Tag the release',
      custom: false,
      choices: ['Yes', 'No'],
      field: { name: 'tag', type: 'boolean', default: ['No'] },
    },
  ],
};

const buttons: Interaction = {
  id: 'uam-form-2',
  kind: 'question',
  title: 'Next step?',
  state: 'pending',
  time,
  elicitation: source,
  options: [
    { id: 'merge', label: 'Merge' },
    { id: 'wait', label: 'Wait' },
  ],
  questions: [],
};

const version = () => ask().getByRole('textbox', { name: /^Version/ });
const press = (name: string) => ask().getByRole('button', { name });

describe('a form with its own buttons', () => {
  test('shows every field in order as plain text, the first focused, with no Decline and no message field', async () => {
    await openAsk(release);
    expect(ask().getAllByText('Pick the **target**. See [docs](https://example.com)').length).toBeGreaterThan(0);
    expect(ask().queryByRole('link')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(version()));
    expect(version().getAttribute('aria-describedby')).toBeTruthy();
    expect(ask().getByText('Like 1.2.3')).toBeTruthy();
    expect(ask().getByRole('textbox', { name: /^Notes/ }).tagName).toBe('TEXTAREA');
    expect(checked(ask().getByRole('radio', { name: 'staging' }))).toBe('true');
    expect(checked(ask().getByRole('radio', { name: 'No' }))).toBe('true');
    expect(answers().map((b) => b.name)).toEqual(['Dismiss', 'Later', 'Deploy']);
    expect(ask().queryByRole('button', { name: 'Decline' })).toBeNull();
    expect(composer()).toBeNull();
    expect(ask().getByText('2 of 5 answered')).toBeTruthy();
  });

  test('it holds unsent work once an answer differs from what it came with', async () => {
    const { user } = await openAsk(release);
    const unsent = () => askForm().hasAttribute('data-draft');
    expect(unsent()).toBe(false);
    await user.click(ask().getByRole('radio', { name: 'prod' }));
    expect(unsent()).toBe(true);
    await user.click(ask().getByRole('radio', { name: 'staging' }));
    expect(unsent()).toBe(false);
    await user.type(ask().getByRole('textbox', { name: /^Notes/ }), 'After lunch');
    expect(unsent()).toBe(true);
  });

  test('a required field or choice is named with "required" as a word of its own', async () => {
    await openAsk(release);
    // A browser joins a label's inline parts as they are, so the space must be in the text ("Versionrequired" without it).
    const label = (field: Element) => document.querySelector(`label[for="${field.id}"]`)!.textContent;
    expect(label(version())).toBe('Version required, at most 500 characters');
    const environment = ask().getByRole('radiogroup', { name: /^Environment/ });
    expect(document.getElementById(environment.getAttribute('aria-labelledby')!)!.textContent).toBe(
      'Environment required',
    );
    expect(label(ask().getByRole('textbox', { name: /^Notes/ }))).toBe('Notes at most 4000 characters');
  });

  test('a required field left empty says so in place and takes focus; nothing is sent', async () => {
    const { sent, user } = await openAsk(release);
    ask()
      .getByRole('textbox', { name: /^Notes/ })
      .focus();
    const focused = vi.spyOn(HTMLElement.prototype, 'focus');
    await user.click(ask().getByRole('button', { name: /^Deploy/ }));
    expect(ask().getByText('Fill this in to continue.')).toBeTruthy();
    expect(version().getAttribute('aria-invalid')).toBe('true');
    expect(focused.mock.contexts).toContain(version());
    expect(sent()).toEqual([]);
  });

  test('the chosen action and every value go in one answer', async () => {
    const { sent, user } = await openAsk(release);
    await user.type(version(), ' 1.2.3 ');
    await user.click(ask().getByRole('radio', { name: 'prod' }));
    await user.click(ask().getByRole('checkbox', { name: 'test' }));
    await user.click(ask().getByRole('radio', { name: 'Yes' }));
    await user.click(press('Later'));
    await waitFor(() =>
      expect(sent()).toEqual([{ decision: 'later', answers: [['1.2.3'], [], ['prod'], ['test'], ['Yes']] }]),
    );
  });

  test('Enter in a line chooses the first action, once the form was there for a moment', async () => {
    const { sent, user } = await openAsk(release);
    await user.type(version(), '2.0{Enter}');
    expect(sent()).toEqual([]);
    await readIt();
    await user.type(version(), '{Enter}');
    await waitFor(() =>
      expect(sent()).toEqual([{ decision: 'deploy', answers: [['2.0'], [], ['staging'], [], ['No']] }]),
    );
  });

  test('Dismiss sends a cancel', async () => {
    const { sent, user } = await openAsk(release);
    await user.click(press('Dismiss'));
    await waitFor(() => expect(sent()).toEqual([{ cancel: true }]));
  });

  test("the agent's own Cancel goes without the required fields, and uam adds no Dismiss beside it", async () => {
    const { sent, user } = await openAsk({
      ...release,
      options: [
        { id: 'submit', label: 'Submit requirements' },
        { id: 'cancel', label: 'Cancel' },
      ],
    });
    expect(answers().map((b) => b.name)).toEqual(['Cancel', 'Submit requirements']);
    await user.click(press('Cancel'));
    expect(ask().queryByText('Fill this in to continue.')).toBeNull();
    await waitFor(() => expect(sent()).toEqual([{ decision: 'cancel', answers: [[], [], ['staging'], [], ['No']] }]));
  });

  test('a form of buttons alone sends the button it was given', async () => {
    const { sent, user } = await openAsk(buttons);
    expect(answers().map((b) => b.name)).toEqual(['Dismiss', 'Wait', 'Merge']);
    await user.click(press('Wait'));
    await waitFor(() => expect(sent()).toEqual([{ decision: 'wait', answers: [] }]));
  });

  test('a form of one field has its field in the form, not in the message field', async () => {
    await openAsk({ ...release, questions: release.questions!.slice(0, 1) });
    expect(version()).toBeTruthy();
    expect(composer()).toBeNull();
    expect(ask().queryByRole('button', { name: 'Decline' })).toBeNull();
  });

  test('a settled call reads from its input and result alone, as after a restart', () => {
    const input = {
      title: 'Release settings',
      fields: [
        { kind: 'TextField', name: 'version', label: 'Version' },
        { kind: 'CheckBox', name: 'tag', label: 'Tag' },
      ],
      actions: [{ name: 'deploy', label: 'Deploy' }],
    };
    const tool = (output: string, status: ToolCall['status'] = 'completed') =>
      ({ name: 'uam_form', status, input: JSON.stringify(input), output }) as ToolCall;
    expect(
      questionOf(
        tool('{"status":"submitted","action":"deploy","values":{"tag":true,"version":"1.2.3"}}'),
        undefined,
        false,
      ),
    ).toMatchObject({
      outcome: 'answered',
      form: true,
      answer: 'Deploy · Version: 1.2.3 · Tag: yes',
      questions: [{ text: 'Release settings' }],
    });
    expect(questionOf(tool('{"status":"dismissed"}'), undefined, false)?.outcome).toBe('cancelled');
    expect(questionOf(tool('kind "Image" is not one of …', 'failed'), undefined, false)).toBeNull();
  });
});
