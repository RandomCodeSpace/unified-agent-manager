// A question that no longer waits is one quiet line: the question in muted text and what it got in ink,
// that opens onto the full question, every choice and the whole answer.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test } from 'vitest';
import type { Interaction, ToolCall } from '../../src/api';
import { QuestionBlock } from '../../src/components/Transcript';
import { questionOf } from '../../src/lib/transcript';

const ask = (question: string, choices: string[], extra: Partial<ToolCall> = {}): ToolCall => ({
  name: 'ask_user',
  title: 'Ask user',
  status: 'completed',
  input: JSON.stringify({ question, choices }),
  ...extra,
});
const draw = (tool: ToolCall | undefined, interaction?: Interaction, live = false) =>
  render(<QuestionBlock id="q" asked={questionOf(tool, interaction, live)!} />);
const card = () => within(screen.getByRole('region', { name: 'Question' }));
/** The button's name: the question, the word for what it got (only a screen reader gets it) and the answer. */
const nameOf = (el: HTMLElement) =>
  [...el.querySelectorAll('.nd-work-title, .nd-hidden, .nd-work-result')]
    .map((part) => part.textContent)
    .join(' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
/** What an open step shows below its line. */
const opened = () => {
  const step = card().getByRole('button', { expanded: true }).closest<HTMLElement>('.nd-work')!;
  return within(step.querySelector<HTMLElement>('.nd-work-detail')!);
};
const toggle = () => card().getByRole('button', { expanded: false });

describe('a settled question', () => {
  test('of a subagent, it names who asked, each word apart', () => {
    const settled = ask('Which port?', ['8000', '8080'], { output: 'User selected: 8000' });
    render(<QuestionBlock id="q" agentId="sa" asked={questionOf(settled, undefined, false)!} />);
    expect(nameOf(toggle())).toBe('A subagent asked Which port? You chose 8000');
  });

  test('waiting, it shows the question and every choice in full, with nothing to open', () => {
    draw(ask('Which port?', ['8000', '8080'], { status: 'running' }), undefined, true);
    expect(card().getByText('Waiting for your answer')).toBeTruthy();
    expect(card().getByText('8000')).toBeTruthy();
    expect(card().getByText('8080')).toBeTruthy();
    expect(card().queryByRole('button')).toBeNull();
  });

  test('a chosen option reads as its label after the question; the button names the whole question and answer', () => {
    draw(ask('Which port should the local server use?', ['8000', '8080'], { output: 'User selected: 8000' }));
    expect(nameOf(toggle())).toBe('Which port should the local server use? You chose 8000');
    // The line shows the question and the answer alone: "You chose" is in its name and in the full question it opens.
    expect(card().getByText('You chose').classList.contains('nd-hidden')).toBe(true);
    expect(card().getByTitle('Which port should the local server use?')).toBeTruthy();
    // No box: a quiet line, without the card's tint or ring.
    expect(screen.getByRole('region', { name: 'Question' }).className).not.toMatch(/bg-|shadow-/);
    // The other choice waits behind the toggle.
    expect(card().queryByText('8080')).toBeNull();
  });

  test("a long question and answer are the button's name as the line has them; the whole text stays in the tooltips", () => {
    const question = 'Capture the whole page with every section expanded, or only the viewport the game renders into?';
    const long = 'Only the viewport, at 1280 by 800, so the game fills the frame and nothing else shows';
    draw(ask(question, ['Whole page', 'Viewport only'], { output: `User responded: ${long}` }));
    expect(nameOf(toggle())).toBe(`${question} You wrote ${long}`);
    expect(card().getByTitle(question)).toBeTruthy();
    expect(card().getByTitle(long)).toBeTruthy();
  });

  test('inline code in the question and its choices shows as code, as the waiting question shows it', async () => {
    draw(
      ask('Should I delete `reports/low_stock.txt`?', ['Delete only `w1-probe.txt` (Recommended)', 'Keep both'], {
        output: 'User selected: Delete only `w1-probe.txt` (Recommended)',
      }),
    );
    const codes = () =>
      [...screen.getByRole('region', { name: 'Question' }).querySelectorAll('code')].map((c) => c.textContent);
    expect(codes()).toEqual(['reports/low_stock.txt', 'w1-probe.txt']);
    expect(screen.getByRole('region', { name: 'Question' }).textContent).not.toContain('`');
    await userEvent.setup().click(toggle());
    expect(codes()).toContain('w1-probe.txt');
    expect(card().getByText('Keep both')).toBeTruthy();
  });

  test('typed text reads as the text, whole in its tooltip; its name says "You wrote"', () => {
    const long = 'Only the viewport, at 1280 by 800, so the game fills the frame';
    draw(ask('Whole page or viewport?', ['Whole page', 'Viewport only'], { output: `User responded: ${long}` }));
    expect(nameOf(toggle())).toContain('You wrote ');
    expect(card().getByTitle(long).textContent).toBe(long);
    expect(nameOf(toggle())).not.toContain('You chose');
  });

  test('several chosen options read as their labels joined', () => {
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
    expect(nameOf(toggle())).toContain('You chose Linux, macOS');
    expect(card().getByText('Linux, macOS')).toBeTruthy();
  });

  test('declined reads "Declined"', () => {
    draw(ask('Which port?', ['8000'], { status: 'failed', output: 'the user declined to answer' }));
    expect(nameOf(toggle())).toBe('Which port? Result Declined');
    expect(card().getByText('Declined')).toBeTruthy();
  });

  test('a cancelled elicitation reads "Cancelled", a declined one "Declined", and a confirmed link "Done"', () => {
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
    expect(card().getByText('Cancelled')).toBeTruthy();
    view.unmount();
    const declined = draw(undefined, { ...form, resolution: 'declined' });
    expect(card().getByText('Declined')).toBeTruthy();
    declined.unmount();
    draw(undefined, {
      ...form,
      state: 'answered',
      resolution: 'accepted',
      elicitation: { mode: 'url', source: 'release-mcp', url: 'https://example.invalid/approve' },
      questions: [{ text: 'Approve the release', custom: false }],
    });
    expect(card().getByText('Done')).toBeTruthy();
    expect(card().queryByText('You wrote')).toBeNull();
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
    expect(nameOf(toggle())).toBe('Link from r2tools Result Done');
    done.unmount();
    const reason = 'only an https link without credentials can be shown';
    const refused = draw(undefined, { ...link, state: 'rejected', resolution: `declined: ${reason}` });
    // The button's name is cut short; the line beside it holds the whole reason.
    expect(nameOf(toggle())).toMatch(/^Link from r2tools Result Declined: only an https link/);
    expect(card().getByText(`Declined: ${reason}`)).toBeTruthy();
    refused.unmount();
    // Declined by the owner: no reason to give.
    draw(undefined, { ...link, state: 'rejected', resolution: 'declined' });
    expect(card().getByText('Declined')).toBeTruthy();
  });

  test("a subagent's form, read without its call, reads as the form it was: its title and what the owner chose", () => {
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
    expect(nameOf(toggle())).toBe('Choose a colour You answered Submit · Colour: Blue');
    expect(card().queryByText('You wrote')).toBeNull();
  });

  test('a call left open by a stopped turn reads "Not answered"', () => {
    draw(ask('Which port?', ['8000'], { status: 'running' }), undefined, false);
    expect(card().getByText('Not answered')).toBeTruthy();
  });

  test('the service\'s bare "answered" is not shown as the answer', () => {
    draw(undefined, {
      id: 'i',
      kind: 'question',
      title: 'Question',
      state: 'answered',
      resolution: 'answered',
      time: '',
      questions: [{ text: 'Which port?', choices: ['8000'], custom: true }],
    });
    expect(card().getByText('Answered')).toBeTruthy();
    expect(card().queryByText('You wrote')).toBeNull();
  });

  test('opening it shows the full question, every choice with the chosen one marked, and the whole answer', async () => {
    const user = userEvent.setup();
    draw(ask('Which port should the **local** server use?', ['8000', '8080'], { output: 'User selected: 8000' }));
    await user.click(toggle());
    const body = opened();
    expect(body.getByText('local').tagName).toBe('STRONG');
    expect(body.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['8000 (chosen)', '8080']);
    expect(body.getByText('You chose')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(card().getByRole('button', { expanded: false })).toBeTruthy();
  });

  test('several questions are one summary that opens onto each question', async () => {
    const user = userEvent.setup();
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
    expect(nameOf(toggle())).toBe('3 questions · Pick one · Pick many · Anything else? You answered A; X, Y');
    await user.click(toggle());
    const body = opened();
    expect(body.getByText('Pick one')).toBeTruthy();
    expect(body.getByText('Pick many')).toBeTruthy();
    expect(body.getByText('Z')).toBeTruthy();
    expect(body.getByText('A; X, Y')).toBeTruthy();
  });
});
