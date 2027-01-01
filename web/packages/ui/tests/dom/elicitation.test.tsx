// An MCP elicitation on the message field: its fields all at once, or its link. Each may be declined or cancelled; a link is
// only shown, never opened by UAM.
import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Interaction } from '../../src/api';
import { answers, ask, askForm, openAsk } from './ask';
import { contentOf, openerOf } from './details';
import { composer, openMenu } from './render';

afterEach(() => vi.restoreAllMocks());

const time = new Date().toISOString();
/** The line of the question that has its answer. */
const settled = () => document.querySelector<HTMLElement>('[data-id^="asked:"]')!;

const oneField: Interaction = {
  id: 'f18',
  kind: 'question',
  title: 'Form from release-mcp',
  detail: 'How many release candidates should be cut?',
  state: 'pending',
  time,
  elicitation: { mode: 'form', source: 'release-mcp' },
  questions: [{ text: 'Candidates', custom: true, field: { name: 'count', type: 'integer', minimum: 1, maximum: 5 } }],
};

const form: Interaction = {
  id: 'f1',
  kind: 'question',
  title: 'Form from release-mcp',
  detail: 'Name the release',
  state: 'pending',
  time,
  elicitation: { mode: 'form', source: 'release-mcp' },
  questions: [
    { text: 'Name', custom: true, field: { name: 'name', type: 'string', required: true } },
    { text: 'Notes', custom: true, field: { name: 'notes', type: 'string' } },
  ],
};

const link = (url: string): Interaction => ({
  id: 'l1',
  kind: 'question',
  title: 'Link from release-mcp',
  detail: 'Sign in to the release service',
  state: 'pending',
  time,
  elicitation: { mode: 'url', source: 'release-mcp', url },
});

const answer = () => ask().getByRole('button', { name: /^Answer/ });
/** The service records an accepted MCP form as "answered", without its values, and streams it before it replies. */
function likeTheService(asked: Interaction, broadcast: (event: string, body: unknown, session?: string) => void) {
  const done: Interaction = { ...asked, state: 'answered', resolution: 'answered' };
  const sent: unknown[] = [];
  const mocked = window.fetch;
  vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
    if (!String(input).endsWith(`/interactions/${asked.id}`) || init?.method !== 'POST') return mocked(input, init);
    sent.push(JSON.parse(String(init.body)));
    broadcast('interaction', { session_id: 't18', interaction: done }, 't18');
    return new Response(JSON.stringify(done), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  return sent;
}

describe('an elicitation form', () => {
  test('one field has the message and its limits, may be left empty, and the form may be cancelled', async () => {
    const { user, sent } = await openAsk(oneField);
    expect(askForm().getAttribute('aria-label')).toBe(
      'Form from release-mcp: How many release candidates should be cut?',
    );
    expect(ask().getByRole('spinbutton', { name: 'Candidates 1 to 5' })).toBeTruthy();
    // Optional: Answer is live with nothing typed.
    expect(answer().getAttribute('aria-disabled')).toBeNull();
    const menu = await openMenu(user, 'More actions');
    await user.click(menu.getByRole('menuitem', { name: /^Cancel/ }));
    await waitFor(() => expect(sent()).toEqual([{ cancel: true }]));
  });

  test('a batch waits for every required answer, including after a double click, Enter and a cleared edit', async () => {
    const { sent, user } = await openAsk({
      ...form,
      title: 'Question from Copilot',
      elicitation: { mode: 'form' },
      questions: [
        {
          text: 'Target',
          custom: true,
          choices: ['Test', 'Prod'],
          field: { name: 'a_target', type: 'string', required: true },
        },
        { text: 'Count', custom: true, field: { name: 'b_count', type: 'integer', required: true, minimum: 1 } },
        {
          text: 'Region',
          custom: true,
          field: { name: 'c_region', type: 'string', required: true, default: ['west'] },
        },
        { text: 'Notes', custom: true, field: { name: 'd_notes', type: 'string' } },
      ],
    });
    const count = ask().getByRole('textbox', { name: /^Count/ });
    expect(answer().getAttribute('aria-disabled')).toBe('true');
    expect(ask().getByText('1 of 4 answered')).toBeTruthy();
    await user.dblClick(ask().getByRole('radio', { name: 'Test' }));
    await user.type(count, '  {Enter}');
    expect(answer().getAttribute('aria-disabled')).toBe('true');
    await user.type(count, '0{Enter}');
    expect(ask().getByText('2 of 4 answered')).toBeTruthy();
    expect(count.getAttribute('aria-invalid')).toBe('true');
    expect(answer().getAttribute('aria-disabled')).toBe('true');
    await user.click(answer());
    expect(sent()).toEqual([]);
    await user.clear(count);
    await user.type(count, '2');
    expect(answer().getAttribute('aria-disabled')).toBeNull();
    await user.clear(count);
    expect(answer().getAttribute('aria-disabled')).toBe('true');
    await user.type(count, '3');
    await user.click(answer());
    await waitFor(() => expect(sent()).toEqual([{ answers: [['Test'], ['3'], ['west'], []] }]));
  });

  test('a required field gates Answer and is named by a press on it; an optional one goes empty', async () => {
    const { sent, user } = await openAsk(form);
    expect(ask().getAllByText('Name the release').length).toBeGreaterThan(0);
    expect(answers().map((b) => b.name.replace(/\..*/, ''))).toEqual(['Decline', 'Answer']);
    expect(answer().getAttribute('aria-disabled')).toBe('true');
    expect(ask().getByText('0 of 2 answered')).toBeTruthy();
    // An answer that is not sent is unsent work: an update does not load the page anew over it.
    expect(askForm().hasAttribute('data-draft')).toBe(false);
    const name = ask().getByRole('textbox', { name: 'Name required' });
    const focused = vi.spyOn(HTMLElement.prototype, 'focus');
    await user.click(answer());
    expect(ask().getByText('Fill this in to continue.')).toBeTruthy();
    expect(focused.mock.contexts).toContain(name);
    await user.type(name, 'v1');
    expect(ask().queryByText('Fill this in to continue.')).toBeNull();
    expect(askForm().hasAttribute('data-draft')).toBe(true);
    await user.click(answer());
    await waitFor(() => expect(sent()).toEqual([{ answers: [['v1'], []] }]));
  });

  test('each kind of field has its own control and the answer has its value', async () => {
    const { sent, user } = await openAsk({
      ...form,
      questions: [
        { text: 'Count', custom: true, field: { name: 'count', type: 'integer', minimum: 1, maximum: 5 } },
        { text: 'Mail', custom: true, field: { name: 'mail', type: 'string', format: 'email' } },
        { text: 'Day', custom: true, field: { name: 'day', type: 'string', format: 'date' } },
        { text: 'Draft', choices: ['Yes', 'No'], field: { name: 'draft', type: 'boolean' } },
        {
          text: 'Region',
          choices: ['Europe', 'North America', 'South America', 'Asia', 'Africa', 'Oceania', 'Antarctica'],
          field: { name: 'region', type: 'string' },
        },
        { text: 'Channels', multiple: true, choices: ['stable', 'beta'], field: { name: 'channels', type: 'array' } },
      ],
    } as Interaction);
    await user.type(ask().getByRole('spinbutton', { name: /^Count/ }), '3');
    await user.type(ask().getByRole('textbox', { name: /^Mail/ }), 'a@example.com');
    const day = ask().getByLabelText<HTMLInputElement>(/^Day/);
    expect(day.type).toBe('date');
    await user.type(day, '2027-01-02');
    await user.click(ask().getByRole('radio', { name: 'Yes' }));
    await user.selectOptions(ask().getByRole('combobox', { name: 'Region' }), 'Asia');
    await user.click(ask().getByRole('checkbox', { name: 'beta' }));
    expect(ask().getByText('6 of 6 answered')).toBeTruthy();
    await user.click(answer());
    await waitFor(() =>
      expect(sent()).toEqual([{ answers: [['3'], ['a@example.com'], ['2027-01-02'], ['Yes'], ['Asia'], ['beta']] }]),
    );
  });

  test('the settled form reads the values sent from this page, though the service keeps only "answered"', async () => {
    const asked = { ...form, id: 'f-sent' };
    const { user, mock } = await openAsk(asked);
    const sent = likeTheService(asked, mock.broadcast);
    await user.type(ask().getByRole('textbox', { name: /^Name/ }), 'v1');
    await user.click(answer());
    await waitFor(() => expect(sent).toEqual([{ answers: [['v1'], []] }]));
    await waitFor(() =>
      expect(settled()?.querySelector('.nd-talk-result')?.textContent).toBe('Answer: Name: v1 · Notes: —'),
    );
    expect(openerOf(settled()).textContent).toBe('2 questions · Name · Notes');
    await user.click(openerOf(settled()));
    expect(contentOf(settled())!.textContent).toContain('You answered');
  });

  test('the settled form of one field reads the value sent from this page', async () => {
    const asked = { ...oneField, id: 'f-one' };
    const { user, mock } = await openAsk(asked);
    const sent = likeTheService(asked, mock.broadcast);
    await user.type(ask().getByRole('spinbutton', { name: /^Candidates/ }), '3');
    await user.click(answer());
    await waitFor(() => expect(sent).toEqual([{ answers: [['3']] }]));
    await waitFor(() => expect(settled()?.querySelector('.nd-talk-result')?.textContent).toBe('Answer: 3'));
    await user.click(openerOf(settled()));
    expect(contentOf(settled())!.textContent).toContain('You wrote');
  });
});

describe('an elicitation link', () => {
  test('the link is shown for the user to open; UAM opens nothing, and Done accepts', async () => {
    const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
    const url = 'https://example.com/device?code=ABCD';
    const { sent, user } = await openAsk(link(url));
    const anchor = ask().getByRole('link', { name: (name) => name.startsWith(url) });
    expect(anchor.getAttribute('href')).toBe(url);
    expect(anchor.getAttribute('target')).toBe('_blank');
    expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
    expect(ask().getAllByText('Sign in to the release service').length).toBeGreaterThan(0);
    expect(composer()).toBeNull();
    await user.click(ask().getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(sent()).toEqual([{ answers: [] }]));
    expect(opened).not.toHaveBeenCalled();
  });

  test('anything but an https link is never a link', async () => {
    await openAsk(link('javascript:alert(1)'));
    expect(ask().queryByRole('link')).toBeNull();
    expect(ask().getByRole('button', { name: 'Decline' })).toBeTruthy();
  });

  test('the instruction names the submit button when the server gives its own label', async () => {
    await openAsk({
      ...link('https://example.com/sign-in'),
      options: [{ id: 'done', label: 'I signed in' }],
    });
    expect(ask().getByText('UAM does not open this link. Open it yourself, then choose I signed in.')).toBeTruthy();
    expect(ask().getByRole('button', { name: 'I signed in' })).toBeTruthy();
  });
});
