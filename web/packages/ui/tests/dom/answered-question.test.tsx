// A question that no longer waits is one quiet line: the question and what it got, that opens onto the full question,
// every choice and the whole answer.
import { render, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test } from 'vitest';
import type { Interaction, Item, ToolCall } from '../../src/api';
import { contentOf, openerOf } from './details';
import { Talk } from './talk';

const ask = (question: string, choices: string[], extra: Partial<ToolCall> = {}): ToolCall => ({
  name: 'ask_user',
  title: 'Ask user',
  status: 'completed',
  input: JSON.stringify({ question, choices }),
  ...extra,
});
const at = (s: number) => new Date(Date.UTC(2026, 10, 10, 9, 0, s)).toISOString();
/** A turn in which the agent asked with a call, or whose request is all that is known of the question. */
const draw = (tool: ToolCall | undefined, interaction?: Interaction, live = false) => {
  const items: Item[] = [
    { id: 'u', kind: 'user', time: at(0), text: 'Start the server' },
    ...(tool ? [{ id: 'q', kind: 'tool', time: at(1), tool } as Item] : []),
    ...(live ? [] : [{ id: 'a', kind: 'assistant', time: at(3), text: 'It runs.' } as Item]),
  ];
  return render(
    <Talk
      sessionId="s"
      workdir="/w"
      items={items}
      interactions={interaction ? [{ ...interaction, time: at(1) }] : []}
      subagents={[]}
      live={live}
      working={live}
    />,
  );
};
const line = () => document.querySelector<HTMLElement>('[data-id^="asked:"]')!;
/** What the line says: the question and the answer. */
const said = () => {
  const result = line().querySelector('.nd-talk-result')!.textContent;
  expect(result).toMatch(/^Answer: /);
  return [openerOf(line()).textContent, result.slice('Answer: '.length)];
};
/** What the open line shows below it. */
const open = async () => {
  await userEvent.click(openerOf(line()));
  return within(contentOf(line())!);
};

describe('a settled question', () => {
  test('of a subagent, it names who asked, each word apart', () => {
    draw(undefined, {
      id: 'i',
      kind: 'question',
      title: 'Question',
      state: 'answered',
      resolution: '8000',
      time: '',
      agent_id: 'sa',
      questions: [{ text: 'Which port?', choices: ['8000', '8080'], custom: false }],
    });
    expect(said()).toEqual(['A subagent asked Which port?', '8000']);
  });

  test('waiting, it has no line: the card over the message field asks it', () => {
    draw(ask('Which port?', ['8000', '8080'], { status: 'running' }), undefined, true);
    expect(line()).toBeNull();
  });

  test('a chosen option reads as its label after the question, and the other choice waits behind the line', () => {
    draw(ask('Which port should the local server use?', ['8000', '8080'], { output: 'User selected: 8000' }));
    expect(said()).toEqual(['Which port should the local server use?', '8000']);
    expect(document.body.textContent).not.toMatch(/8080|You chose/);
  });

  test('a long question and answer are whole in the line', () => {
    const question = 'Capture the whole page with every section expanded, or only the viewport the game renders into?';
    const long = 'Only the viewport, at 1280 by 800, so the game fills the frame and nothing else shows';
    draw(ask(question, ['Whole page', 'Viewport only'], { output: `User responded: ${long}` }));
    expect(said()).toEqual([question, long]);
  });

  test('the answer is plain text and the open question keeps the inline code of its choices', async () => {
    draw(
      ask('Should I delete `reports/low_stock.txt`?', ['Delete only `w1-probe.txt` (Recommended)', 'Keep both'], {
        output: 'User selected: Delete only `w1-probe.txt` (Recommended)',
      }),
    );
    const codes = (root: Element) => [...root.querySelectorAll('code')].map((c) => c.textContent);
    expect(said()).toEqual(['Should I delete reports/low_stock.txt?', 'Delete only `w1-probe.txt` (Recommended)']);
    expect(codes(line())).toEqual(['reports/low_stock.txt']);
    const body = await open();
    expect(codes(contentOf(line())!)).toEqual(expect.arrayContaining(['reports/low_stock.txt', 'w1-probe.txt']));
    expect(body.getByText('Keep both')).toBeTruthy();
  });

  test('typed text reads as the text, and the open line says "You wrote"', async () => {
    const long = 'Only the viewport, at 1280 by 800, so the game fills the frame';
    draw(ask('Whole page or viewport?', ['Whole page', 'Viewport only'], { output: `User responded: ${long}` }));
    expect(said()).toEqual(['Whole page or viewport?', long]);
    const body = await open();
    expect(body.getByText('You wrote')).toBeTruthy();
    expect(body.queryByText('You chose')).toBeNull();
  });

  test('several chosen options read as their labels joined', async () => {
    const ix: Interaction = {
      id: 'i',
      kind: 'question',
      title: 'Question',
      state: 'answered',
      resolution: 'Linux, macOS',
      time: '',
      questions: [{ text: 'Which platforms?', choices: ['Linux', 'macOS', 'Windows'], multiple: true, custom: true }],
    };
    draw(undefined, ix);
    expect(said()).toEqual(['Which platforms?', 'Linux, macOS']);
    expect((await open()).getByText('You chose')).toBeTruthy();
  });

  test('declined reads "Declined"', () => {
    draw(ask('Which port?', ['8000'], { status: 'failed', output: 'the user declined to answer' }));
    expect(said()).toEqual(['Which port?', 'Declined']);
  });

  test('a cancelled elicitation reads "Cancelled", a declined one "Declined", and a confirmed link "Done"', async () => {
    const form: Interaction = {
      id: 'e',
      kind: 'question',
      title: 'Form from release-mcp',
      state: 'rejected',
      resolution: 'cancelled',
      time: '',
      elicitation: { mode: 'form', source: 'release-mcp' },
      questions: [{ text: 'Channel', custom: true, field: { name: 'channel', type: 'string' } }],
    };
    const view = draw(undefined, form);
    expect(said()[1]).toBe('Cancelled');
    view.unmount();
    const declined = draw(undefined, { ...form, resolution: 'declined' });
    expect(said()[1]).toBe('Declined');
    declined.unmount();
    draw(undefined, {
      ...form,
      state: 'answered',
      resolution: 'accepted',
      elicitation: { mode: 'url', source: 'release-mcp', url: 'https://example.invalid/approve' },
      questions: [{ text: 'Approve the release', custom: false }],
    });
    expect(said()).toEqual(['Approve the release', 'Done']);
    expect((await open()).queryByText('You wrote')).toBeNull();
  });

  test('a settled link names where it came from, and a link uam declined says why', () => {
    const link: Interaction = {
      id: 'l',
      kind: 'question',
      title: 'Link from r2tools',
      state: 'answered',
      resolution: 'accepted',
      time: '',
      elicitation: { mode: 'url', source: 'r2tools', url: 'https://example.invalid/approve' },
    };
    const done = draw(undefined, link);
    expect(said()).toEqual(['Link from r2tools', 'Done']);
    done.unmount();
    const reason = 'only an https link without credentials can be shown';
    const refused = draw(undefined, { ...link, state: 'rejected', resolution: `declined: ${reason}` });
    expect(said()).toEqual(['Link from r2tools', `Declined: ${reason}`]);
    refused.unmount();
    // Declined by the owner: no reason to give.
    draw(undefined, { ...link, state: 'rejected', resolution: 'declined' });
    expect(said()[1]).toBe('Declined');
  });

  test("a subagent's form, read without its call, reads as the form it was: its title and what the owner chose", async () => {
    const form: Interaction = {
      id: 'f',
      kind: 'question',
      title: 'Choose a colour',
      state: 'answered',
      resolution: 'Submit · Colour: Blue',
      time: '',
      agent_id: 'sa',
      elicitation: { mode: 'form', source: 'uam_form' },
      options: [{ id: 'submit', label: 'Submit' }],
      questions: [{ text: 'Colour', choices: ['Red', 'Blue'], field: { name: 'colour', type: 'string' } }],
    };
    draw(undefined, form);
    expect(said()).toEqual(['A subagent asked Choose a colour', 'Submit · Colour: Blue']);
    const body = await open();
    expect(body.getByText('You answered')).toBeTruthy();
    expect(body.queryByText('You wrote')).toBeNull();
  });

  test('a call left open by a stopped turn reads "Not answered"', () => {
    draw(ask('Which port?', ['8000'], { status: 'running' }), undefined, false);
    expect(said()).toEqual(['Which port?', 'Not answered']);
  });

  test('the service\'s bare "answered" is not shown as the answer', async () => {
    draw(undefined, {
      id: 'i',
      kind: 'question',
      title: 'Question',
      state: 'answered',
      resolution: 'answered',
      time: '',
      questions: [{ text: 'Which port?', choices: ['8000'], custom: true }],
    });
    expect(said()).toEqual(['Which port?', 'Answered']);
    expect((await open()).queryByText('You wrote')).toBeNull();
  });

  test('opening it shows the full question, every choice with the chosen one marked, and the whole answer', async () => {
    draw(ask('Which port should the **local** server use?', ['8000', '8080'], { output: 'User selected: 8000' }));
    const body = await open();
    expect(body.getByText('local').tagName).toBe('STRONG');
    expect(body.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['8000 (chosen)', '8080']);
    expect(body.getByText('You chose')).toBeTruthy();
    await userEvent.keyboard('{Enter}');
    expect(openerOf(line()).getAttribute('aria-expanded')).toBe('false');
  });

  test('several questions are one summary that opens onto each question', async () => {
    const ix: Interaction = {
      id: 'i',
      kind: 'question',
      title: 'Question',
      state: 'answered',
      resolution: 'Answered: A; X, Y',
      time: '',
      questions: [
        { text: 'Pick one', choices: ['A', 'B'], custom: true },
        { text: 'Pick many', choices: ['X', 'Y', 'Z'], multiple: true, custom: false },
        { text: 'Anything else?', custom: true },
      ],
    };
    draw(undefined, ix);
    expect(said()).toEqual(['3 questions · Pick one · Pick many · Anything else?', 'A; X, Y']);
    const body = await open();
    expect(body.getByText('Pick one')).toBeTruthy();
    expect(body.getByText('Pick many')).toBeTruthy();
    expect(body.getByText('Z')).toBeTruthy();
    expect(body.getByText('A; X, Y')).toBeTruthy();
  });
});
