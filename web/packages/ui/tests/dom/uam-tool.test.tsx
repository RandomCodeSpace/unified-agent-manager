import { fireEvent, render } from '@testing-library/react';
import { expect, test } from 'vitest';
import type { Interaction, Item } from '../../src/api';
import { ToolRow, Transcript } from '../../src/components/Transcript';
import { ToolText } from '../../src/components/ui/uam';
import { openDetails } from './details';

const call = (id: string, name: string, input: string): Item => ({
  id,
  kind: 'tool',
  time: '2026-12-13T10:00:00Z',
  tool: { name, status: 'completed', input },
});

test("a UAM tool's row shows the Direction mark and its action, with its own name as the tooltip", () => {
  const view = render(<ToolRow item={call('c1', 'uam_publish', '{"path":"report.html"}')} live={false} />);
  const label = view.container.querySelector('[data-uam-tool]')!;
  expect(label.getAttribute('data-uam-tool')).toBe('uam_publish');
  expect(label.getAttribute('title')).toBe('uam_publish');
  expect(label.classList.contains('text-accent')).toBe(true);
  expect(label.querySelector('svg path.fill-direction')).toBeTruthy();
  expect(label.querySelector('.animate-breathe')).toBeNull();
  expect(label.textContent).toBe('UAM Publish');
  const row = view.container.querySelector('button')!;
  expect(row.textContent).toContain('report.html');
  expect(row.textContent).not.toContain('uam_publish');
  // Its actions still name the tool as it is called.
  expect(view.getByRole('button', { name: 'Actions for uam_publish report.html' })).toBeTruthy();
});

test('a load of the uam skill reads UAM guide without repeating its argument; another skill and tool keep their names', () => {
  const guide = render(<ToolRow item={call('c2', 'skill', '{"skill":"uam"}')} live={false} />);
  const label = guide.container.querySelector('[data-uam-tool]')!;
  expect(label.getAttribute('title')).toBe('skill');
  expect(label.querySelector('.fill-direction')).toBeNull();
  expect(label.textContent).toBe('UAM guide');
  expect(guide.container.querySelector('button')!.textContent).not.toMatch(/guide.*uam/);
  guide.unmount();
  for (const [name, input, text] of [
    ['bash', '{"command":"ls"}', 'bashls'],
    ['skill', '{"skill":"docs"}', 'skilldocs'],
  ]) {
    const view = render(<ToolRow item={call(name, name, input)} live={false} />);
    expect(view.container.querySelector('[data-uam-tool]')).toBeNull();
    expect(view.container.querySelector('.text-accent')).toBeNull();
    expect(view.container.querySelector('button')!.textContent).toContain(text);
    view.unmount();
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
  const view = render(<ToolRow item={item} live={false} />);
  expect(view.container.querySelector('[data-uam-tool]')).toBeNull();
});

test('the running UAM calls of the thread are only in its steps, and those of a subagent stay in its own view', () => {
  const running = (id: string, name: string, agent_id?: string): Item => {
    const item = call(id, name, '{}');
    return { ...item, agent_id, tool: { ...item.tool!, status: 'running' } };
  };
  const show = (agentId?: string) => (
    <Transcript
      sessionId="s"
      agentId={agentId}
      items={[
        { id: 'u', kind: 'user', text: 'Check the project', time: '2026-12-13T09:59:59Z', agent_id: agentId },
        running('repo', 'uam_repo', agentId),
      ]}
      interactions={[]}
      subagents={[]}
      live
      working
      provider="copilot"
      workdir="/work"
    />
  );
  const view = render(show());
  const tools = () => view.container.querySelectorAll('[data-uam-tool]').length;
  expect(tools()).toBe(0);
  openDetails();
  expect(tools()).toBe(1);
  view.unmount();
  const { container } = render(show('agent'));
  expect(container.querySelectorAll('[data-uam-tool]')).toHaveLength(1);
});

test('parallel UAM calls of a subagent move independently into Activity, with a pending approval shown only on its card', () => {
  const mine = (item: Item): Item => ({ ...item, agent_id: 'agent' });
  const prompt = mine({ id: 'u', kind: 'user', text: 'Check the project', time: '2026-12-13T09:59:59Z' });
  const project = mine(call('project', 'uam_add_project', '{"path":"/work"}'));
  const repo = mine(call('repo', 'uam_repo', '{"op":"status"}'));
  const running = (item: Item): Item => ({ ...item, tool: { ...item.tool!, status: 'running' } });
  const show = (items: Item[], live: boolean, interactions: Interaction[] = []) => (
    <Transcript
      sessionId="s"
      agentId="agent"
      items={[prompt, ...items]}
      interactions={interactions}
      subagents={[]}
      live={live}
      working={live}
      provider="copilot"
      workdir="/work"
    />
  );
  const view = render(show([running(project), running(repo)], true));
  const tools = () =>
    Array.from(view.container.querySelectorAll('[data-uam-tool]'), (node) => node.getAttribute('data-uam-tool'));
  expect(tools()).toEqual(['uam_add_project', 'uam_repo']);
  expect(view.container.querySelectorAll('[data-uam-tool] .animate-breathe')).toHaveLength(2);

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
  expect(tools()).toEqual(['uam_repo']);
  view.rerender(show([project, running(repo)], true));
  expect(tools()).toEqual(['uam_repo']);
  // The running turn's live line opens its steps; their counts carry the UAM mark for the finished UAM call.
  const activity = view.getByRole('button', { name: /Show the steps so far$/ });
  fireEvent.click(activity);
  expect(view.container.querySelector('[data-turn-details] svg[fill="currentColor"]')).toBeTruthy();
  // An open timeline should not draw the still-running call a second time.
  expect(tools().sort()).toEqual(['uam_add_project', 'uam_repo']);
  view.rerender(show([project, repo], false));
  expect(tools()).toEqual(['uam_add_project', 'uam_repo']);
  expect(view.container.querySelector('[data-uam-tool] .animate-breathe')).toBeNull();
});
