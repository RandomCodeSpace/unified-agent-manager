import { fireEvent, render, within } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Item } from '../../src/api';
import { ToolRow, Transcript } from '../../src/components/Transcript';
import { stepName } from './details';

const at = (s: number) => `2026-10-08T10:00:${String(s).padStart(2, '0')}Z`;
const running: Item = {
  id: 'c1',
  kind: 'tool',
  time: at(1),
  tool: {
    name: 'bash',
    status: 'running',
    input: JSON.stringify({ command: 'make' }),
    output: 'out-1\nerr-1\n',
    tail: [{ text: 'out-1' }, { text: 'err-1', err: true }],
  },
};
const outputs = (view: ReturnType<typeof render>) => view.queryAllByRole('figure', { name: 'Live output, last lines' });

test('a running call is the live line alone, with no row and no output; the line opens the steps so far, its running step with its tail', () => {
  const items: Item[] = [{ id: 'u1', kind: 'user', time: at(0), text: 'Build it' }, running];
  const view = render(
    <Transcript
      sessionId="s"
      items={items}
      turnTimings={[{ id: 't1', user_item_id: 'u1', started_at: at(0), state: 'working' }]}
      interactions={[]}
      subagents={[]}
      live
      working
      provider="copilot"
      workdir="/w"
      liveCard
    />,
  );
  expect(view.queryByRole('button', { name: stepName(/^Running make/) })).toBeNull();
  expect(view.container.textContent).not.toContain('out-1');
  const line = view.getByRole('button', { name: /the steps so far$/ });
  expect(line.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(line);
  expect(line.getAttribute('aria-expanded')).toBe('true');
  // The call is a step of the timeline, the open one: its newest lines show there, once, as the timeline's own row shows them.
  expect(view.getByRole('button', { name: stepName(/^Running make/) })).toBeTruthy();
  expect(outputs(view)).toHaveLength(1);
});

test('an expanded running tool row in the timeline shows the tail until the call ends, stderr marked in words, not as a live region', () => {
  const view = render(<ToolRow item={running} live />);
  // The newest line stands under the step, open or closed; opened, the step also has all of its output.
  expect(outputs(view)).toHaveLength(1);
  fireEvent.click(view.getByRole('button', { name: stepName(/^Running make/) }));
  expect(outputs(view)).toHaveLength(1);
  expect(view.container.querySelector('.nd-work-detail')!.textContent).toContain('out-1\nerr-1');
  const [tail] = outputs(view);
  expect(tail.querySelector('pre')).toBeTruthy();
  expect(tail.getAttribute('translate')).toBe('no');
  expect(tail.closest('[aria-live], [role="log"], [role="status"]')).toBeNull();
  expect(within(tail).queryByRole('button')).toBeNull();
  const [err, ...more] = [...tail.querySelector('code')!.children] as HTMLElement[];
  expect(more).toEqual([]);
  // The word says which stream it is, and the tone says it again.
  expect(err.textContent).toBe('stderr err-1');
  expect(within(err).getByText('err-1', { exact: false }).dataset.tone).toBe('danger');
  view.rerender(
    <ToolRow
      item={{ ...running, tool: { ...running.tool!, status: 'completed', output: 'out-1\nerr-1\n', tail: undefined } }}
      live
    />,
  );
  expect(outputs(view)).toHaveLength(0);
});
