import { cleanup, render } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Interaction, Item } from '../../src/api';
import { ToolText } from '../../src/components/ui/uam';
import { actionNames, openDetails, stepsIn, titleOf } from './details';
import { OneTurn } from './talk';

const call = (id: string, name: string, input: string): Item => ({
  id,
  kind: 'tool',
  time: '2026-12-13T10:00:00Z',
  tool: { name, status: 'completed', input },
});

/** The step of a call in the open steps of its turn, and its icon. */
function stepOfCall(item: Item) {
  render(<OneTurn items={[item]} />);
  openDetails();
  const [step] = stepsIn();
  return { step, icon: step.querySelector('svg')! };
}

test("a UAM tool's step has the mark of UAM and its action, and its actions still copy the call", async () => {
  const { step, icon } = stepOfCall(call('c1', 'uam_publish', '{"path":"report.html"}'));
  expect(icon.querySelector('path[data-arrow]')).toBeTruthy();
  expect(titleOf(step)).toBe('Publish report.html');
  expect(step.textContent).not.toContain('uam_publish');
  expect(await actionNames(step)).toContain('Copy input');
});

test('a load of the uam skill reads UAM guide without repeating its argument; another skill and tool keep their names', () => {
  expect(titleOf(stepOfCall(call('c2', 'skill', '{"skill":"uam"}')).step)).toBe('UAM guide');
  for (const [name, input, text] of [
    ['bash', '{"command":"ls"}', 'Ran ls'],
    ['skill', '{"skill":"docs"}', 'Loaded skill docs'],
  ]) {
    cleanup();
    const { step, icon } = stepOfCall(call(name, name, input));
    expect(icon.querySelector('path[data-arrow]')).toBeNull();
    expect(titleOf(step)).toBe(text);
  }
});

test('a caption naming a UAM tool draws it with the mark; any other caption stays text', () => {
  const view = render(
    <p>
      <ToolText text="Needs permission: uam_send" />
    </p>,
  );
  expect(view.container.textContent).toBe('Needs permission: UAM Message thread');
  expect(view.container.querySelector('[data-uam-tool]')?.getAttribute('title')).toBe('uam_send');
  view.rerender(
    <p>
      <ToolText text="Running: bash uam_send" />
    </p>,
  );
  expect(view.container.textContent).toBe('Running: bash uam_send');
  expect(view.container.querySelector('[data-uam-tool]')).toBeNull();
});

test('a title without a matching tool identity never claims a UAM call', () => {
  const item = call('shell', '', '{}');
  item.tool!.title = 'uam_publish report.html';
  expect(stepOfCall(item).icon.querySelector('path[data-arrow]')).toBeNull();
});

test('the running UAM calls of the thread are only in its steps, and those of a subagent stay in its own view', () => {
  const running = (agent_id?: string): Item => {
    const item = call('repo', 'uam_repo', '{}');
    return { ...item, agent_id, tool: { ...item.tool!, status: 'running' } };
  };
  const view = render(<OneTurn items={[running()]} live />);
  expect(stepsIn()).toHaveLength(0);
  openDetails();
  expect(stepsIn()).toHaveLength(1);
  view.unmount();
  render(<OneTurn agentId="agent" items={[running('agent')]} live />);
  expect(stepsIn().map(titleOf)).toEqual([expect.stringMatching(/^Repo check/)]);
});

test('parallel UAM calls of a subagent leave its conversation one by one, with a pending approval shown only on its card', () => {
  const mine = (item: Item): Item => ({ ...item, agent_id: 'agent' });
  const project = mine(call('project', 'uam_add_project', '{"path":"/work"}'));
  const repo = mine(call('repo', 'uam_repo', '{"op":"status"}'));
  const running = (item: Item): Item => ({ ...item, tool: { ...item.tool!, status: 'running' } });
  const show = (items: Item[], live: boolean, interactions: Interaction[] = []) => (
    <OneTurn agentId="agent" items={items} interactions={interactions} live={live} />
  );
  const view = render(show([running(project), running(repo)], true));
  /** The calls in the conversation, and those in the open steps. */
  const steps = (place: string) =>
    stepsIn(view.container.querySelector(place)!).map((step) => step.dataset.id!.replace('step:', ''));
  const shown = () => steps('section');
  expect(shown()).toEqual(['project', 'repo']);
  expect(stepsIn().map((step) => step.dataset.state)).toEqual(['running', 'running']);

  view.rerender(
    show([running(project), running(repo)], true, [
      {
        id: 'approval',
        agent_id: 'agent',
        tool_call_id: 'project',
        state: 'pending',
        title: 'Run tool uam_add_project',
        kind: 'permission',
        time: project.time,
      },
    ]),
  );
  expect(shown()).toEqual(['repo']);
  view.rerender(show([project, running(repo)], true));
  expect(shown()).toEqual(['repo']);
  // The steps of the running turn have the finished call too.
  openDetails();
  expect(steps('[data-live-sheet]')).toContain('project');
  view.rerender(show([project, repo], false));
  expect(shown()).toEqual([]);
  openDetails();
  expect(shown()).toEqual(['project', 'repo']);
  expect(stepsIn().every((step) => !step.dataset.state)).toBe(true);
});
