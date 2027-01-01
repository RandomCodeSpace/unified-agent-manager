import { fireEvent, render } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Item } from '../../src/api';
import { contentOf, openDetails, openerOf, stepCalled } from './details';
import { OneTurn } from './talk';

const running: Item = {
  id: 'c1',
  kind: 'tool',
  time: '2026-10-08T10:00:01Z',
  tool: {
    name: 'bash',
    status: 'running',
    input: JSON.stringify({ command: 'make' }),
    output: 'out-1\nerr-1\n',
    tail: [{ text: 'out-1' }, { text: 'err-1', err: true }],
  },
};
const LAST = 'stderr err-1';

test('a running call has no row and no output in the conversation; its step over the message field has its newest line', () => {
  const view = render(<OneTurn items={[running]} live />);
  expect(stepCalled('Running make')).toBeNull();
  expect(view.container.textContent).not.toContain('err-1');
  openDetails();
  expect(stepCalled('Running make')!.nextElementSibling?.textContent).toBe(LAST);
  expect(view.container.querySelector('section')!.textContent).not.toContain('err-1');
});

test('the newest line of a running call says which stream it is until the call ends, and is no live region', () => {
  const view = render(<OneTurn items={[running]} live />);
  openDetails();
  const line = view.getByText(LAST);
  expect(line.closest('[aria-live], [role="log"], [role="status"]')).toBeNull();
  // Opened, the step has all of the output in place of that line.
  const step = stepCalled('Running make')!;
  fireEvent.click(openerOf(step));
  expect(contentOf(step)!.textContent).toContain('out-1\nerr-1');
  expect(view.queryByText(LAST)).toBeNull();
  fireEvent.click(openerOf(step));
  const ended: Item = { ...running, tool: { ...running.tool!, status: 'completed', tail: undefined } };
  view.rerender(<OneTurn items={[ended]} live />);
  expect(stepCalled('Ran make')).toBeTruthy();
  expect(view.queryByText(LAST)).toBeNull();
});
