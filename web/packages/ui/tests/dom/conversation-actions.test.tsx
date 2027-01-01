// The same menu and subject actions must work in the conversation and over the message field.
import { createTexts } from '@nodaic/ui';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import type { Item, SessionDetail, Subagent } from '../../src/api';
import { TextRules } from '../../src/components/common';
import { SubagentScope } from '../../src/components/Subagents';
import { GrowingTexts } from '../../src/lib/growing';
import { actionNames, actionsOf, openDetails } from './details';
import { OneTurn } from './talk';

const time = '2026-10-08T09:59:02Z';

test('Copy message reads all words of the live reply, including words that did not draw the whole page', async () => {
  const user = userEvent.setup();
  const texts = createTexts();
  const item: Item = { id: 'partial', kind: 'assistant', time, text: 'Running reply', partial: true };
  texts.set(item.id, item.text!);
  render(
    <GrowingTexts value={texts}>
      <OneTurn live items={[item]} />
    </GrowingTexts>,
  );
  expect(screen.getByText('Running reply')).toBeTruthy();
  act(() => texts.append(item.id, ' grows.'));
  await user.hover(await screen.findByText('Running reply grows.'));
  await user.click(screen.getByText('Running reply grows.').closest('[data-talk-answer]')!.querySelector('button')!);
  await user.click(await screen.findByRole('menuitem', { name: 'Copy message' }));
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe('Running reply grows.'));
});

test.each([
  ['steer', 'Keep going.'],
  [undefined, '[uam_surface action] {"action":{"label":"Run"}}'],
  [undefined, 'Re-run the interrupted command: `pwd`'],
] as const)('Edit stays off a non-turn message (%s, %s)', async (delivery, text) => {
  const item: Item = { id: 'm', time, kind: 'user', text, delivery };
  const { container } = render(<OneTurn items={[item]} onEdit={vi.fn()} />);
  const line = container.querySelector('[data-id="m"]')!;
  const names = await actionNames(line);
  expect(names).toContain('Copy message');
  expect(names).not.toContain('Edit message');
});

test.each([
  ['read_agent', false],
  ['write_agent', true],
] as const)('%s opens its subagent from the step', (name, live) => {
  const show = vi.fn();
  const agent = { id: 'ag1', name: 'Read reviews', status: 'completed' } as Subagent;
  const item: Item = {
    id: 'tool',
    kind: 'tool',
    time,
    tool: { name, input: '{"agent_id":"ag1"}', status: 'completed' },
  };
  const subagents = [agent];
  const session = { id: 's', subagents, items: [item], interactions: [] } as unknown as SessionDetail;
  const { container } = render(
    <SubagentScope
      session={session}
      agents={{}}
      agentSteps={{}}
      snapshotSeq={0}
      onShow={show}
      onLocate={vi.fn()}
      onJumpToReply={vi.fn()}
    >
      <OneTurn live={live} items={[item]} subagents={subagents} />
    </SubagentScope>,
  );
  openDetails(container);
  const subject = container.querySelector('[data-do="subject"]')!;
  expect(subject.textContent).toContain(agent.name);
  fireEvent.click(subject);
  expect(show).toHaveBeenCalledWith(agent.id);
});

test('a message keeps its math fence as code', () => {
  const { container } = render(
    <TextRules>
      <OneTurn items={[{ id: 'math', kind: 'user', time, text: '```math\nx^2 + y^2\n```' }]} />
    </TextRules>,
  );
  const message = container.querySelector('[data-id="math"]')!;
  expect(message.querySelector('code')?.textContent).toContain('x^2 + y^2');
  expect(message.querySelector('math,.katex')).toBeNull();
});

test('an answer is literal text, including when it is copied', async () => {
  const user = userEvent.setup();
  const answer = '*bar* [x](https://example.test)';
  const { container } = render(
    <OneTurn
      items={[]}
      interactions={[
        {
          id: 'q',
          kind: 'question',
          time,
          title: 'Which?',
          questions: [{ text: 'Which?' }],
          state: 'answered',
          resolution: 'Answered: ' + answer,
        },
      ]}
    />,
  );
  const line = container.querySelector<HTMLElement>('[data-id="asked:q"]')!;
  expect(line.textContent).toContain(answer);
  expect(line.querySelector('em')).toBeNull();
  expect(line.querySelector('a')?.textContent).not.toBe('x');
  const menu = await actionsOf(line);
  await user.click(menu.getByRole('menuitem', { name: 'Copy text' }));
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe('Which?\n' + answer));
});
