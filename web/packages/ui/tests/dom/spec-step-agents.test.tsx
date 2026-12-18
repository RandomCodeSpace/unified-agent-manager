// Send steps to agents (rsa D): Settings → SDD's switch and step agents table, a Project's own rows, the agent lines
// a step's Run sends and the step row's sub-line, driven through the mock (src/mock/spec.ts, install.ts).
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { StepAgentsTable } from '../../src/components/spec/StepAgents';
import { composer, log, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

function at(path: string) {
  history.replaceState(null, '', path);
  onTestFinished(() => history.replaceState(null, '', '/'));
}

async function openSdd(scenario = 'agents-analyze') {
  at(`/?spec=${scenario}#settings`);
  const rendered = renderApp();
  await screen.findByRole('heading', { level: 1, name: 'Settings' }, { timeout: 15_000 });
  await rendered.user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
  await screen.findByRole('heading', { name: 'SDD' });
  return rendered;
}

const stepRow = (key: string) => document.querySelector<HTMLElement>(`[data-step-agent="${key}"]`)!;

describe('Settings → SDD step agents', () => {
  test('the table maps a step, shows a missing agent and goes away with the switch off', async () => {
    const save = vi.spyOn(api, 'updateWebSettings');
    const { user } = await openSdd();
    const table = within(await screen.findByRole('table', { name: 'Step agents' }));
    expect(table.getByRole('rowheader', { name: 'OpenSpec' })).toBeTruthy();
    await waitFor(() =>
      expect(stepRow('speckit.analyze').textContent).toContain('spec-criticmissing, Copilot decides'),
    );
    expect(stepRow('speckit.clarify').textContent).toContain('researcherPlugin');
    expect(stepRow('speckit.plan').textContent).toContain('Copilot decides');

    await user.click(within(stepRow('speckit.plan')).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: /implementer/ }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({
        sdd_step_agent_map: expect.objectContaining({
          'speckit.plan': 'implementer',
          'speckit.clarify': 'research-kit:researcher',
        }),
      }),
    );
    // Copilot decides drops the row from the mapping.
    await user.click(within(stepRow('speckit.clarify')).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Copilot decides' }));
    await waitFor(() => expect(save.mock.lastCall?.[0].sdd_step_agent_map).not.toHaveProperty('speckit.clarify'));

    await user.click(screen.getByRole('switch', { name: 'Send steps to agents' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ sdd_step_agents: false }));
    await waitFor(() => expect(screen.queryByRole('table', { name: 'Step agents' })).toBeNull());
  }, 30_000);
});

describe('Project settings step agents', () => {
  test('rows follow Settings in grey until changed; the same agent as Settings follows again', async () => {
    at('/?spec=agents-analyze#task=t3');
    const { user } = renderApp();
    await waitFor(() => expect(composer()?.disabled).toBe(false));
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Project settings…' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Edit project/ }));
    const section = within(await dialog.findByRole('region', { name: /Step agents/ }));
    expect(section.getByText('2 differ from Settings')).toBeTruthy();
    await waitFor(() => expect(stepRow('speckit.analyze').textContent).toContain('reviewerProject'));
    expect(stepRow('speckit.analyze').textContent).toContain('differs from Settings');
    expect(stepRow('speckit.implement').textContent).toContain('Settings ·implementerUser');
    // Spec Kit is the only tool set up in the Project.
    expect(section.queryByRole('rowheader', { name: 'OpenSpec' })).toBeNull();

    // Picking the Settings agent for Parallel [P] tasks makes the row follow Settings again.
    await user.click(within(stepRow('speckit.implement.parallel')).getByRole('combobox'));
    await user.click(await screen.findByRole('option', { name: 'Copilot decides' }));
    await waitFor(() => expect(section.getByText('1 differs from Settings')).toBeTruthy());
    expect(stepRow('speckit.implement.parallel').textContent).toContain('Settings ·Copilot decides');

    const update = vi.spyOn(api, 'updateProject');
    await user.click(section.getByRole('button', { name: 'Use Settings for all' }));
    expect(section.queryByText(/from Settings$/)).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('p1', expect.objectContaining({ step_agents: {} })));
  }, 30_000);
});

describe('a mapped step in a Thread', () => {
  test('Run sends the agent lines with the step, shown under its badge', async () => {
    at('/?spec=agents-ended#task=t3');
    const { user, mock } = renderApp();
    await waitFor(() => expect(composer()?.disabled).toBe(false));
    const steps = within(await screen.findByRole('group', { name: 'Spec steps' }));
    await user.click(steps.getByRole('button', { name: 'Run Implement' }));
    await waitFor(() => expect(mock.received.some((r) => r.route === 'prompt')).toBe(true));
    const sent = mock.received.filter((r) => r.route === 'prompt').at(-1)!.body;
    // The service adds the lines (SpecStepTurn); the mock does as it does.
    expect(sent.spec_step).toBe(true);
    expect(sent.text).toBe('/speckit-implement');
    const text = (t: string) => (_: string, el: Element | null) => el?.tagName === 'SPAN' && el.textContent === t;
    expect(await log().findAllByText(text('Give test tasks to the tester agent.'))).not.toHaveLength(0);
    const [line] = await log().findAllByText(text('Use the implementer agent for this step.'));
    expect(line.querySelector('code')?.textContent).toBe('implementer');
  }, 20_000);

  test('the step row names the agent and says when Copilot started it, or that it never did', async () => {
    at('/?spec=agents-analyze#task=t3');
    renderApp();
    const steps = within(await screen.findByRole('group', { name: 'Spec steps' }));
    await waitFor(() => expect(steps.getAllByText('reviewer', { selector: 'code' })).toHaveLength(2));
    const started = document.querySelector('[data-step-agents="started"]')!;
    expect(started.textContent).toMatch(/^Copilot started reviewer at 11:02:12/);
  });

  test('after the turn, a row whose agent never started says Copilot did the step itself', async () => {
    at('/?spec=agents-ended#task=t3');
    renderApp();
    const steps = within(await screen.findByRole('group', { name: 'Spec steps' }));
    await waitFor(() => expect(document.querySelector('[data-step-agents="skipped"]')).toBeTruthy());
    expect(document.querySelector('[data-step-agents="skipped"]')!.textContent).toBe(
      'Copilot did the step itself: the turn ended without starting reviewer.',
    );
    expect(steps.getByText('Analyze')).toBeTruthy();
    expect(steps.getByRole('button', { name: 'Run Implement' })).toBeTruthy();
  });

  test('Implement names each started agent and a task kind with no tasks', async () => {
    at('/?spec=agents-implement#task=t3');
    renderApp();
    await waitFor(() => expect(document.querySelector('[data-step-agents="started"]')).toBeTruthy());
    expect(document.querySelector('[data-step-agents="started"]')!.textContent).toBe(
      'Copilot started implementer and tester · parallel [P] tasks: none in this feature',
    );
  });
});

describe('the step agents table', () => {
  const agents = [
    { id: 'implementer', name: 'implementer', source: 'user' },
    { id: 'reviewer', name: 'reviewer', source: 'project' },
  ];

  test('a Project row equal to Settings follows Settings; a Settings value never names a Project agent', () => {
    render(
      <StepAgentsTable
        id="t"
        tools={['speckit']}
        agents={agents}
        value={{ 'speckit.plan': 'implementer', 'speckit.tasks': 'reviewer' }}
        base={{ 'speckit.plan': 'implementer', 'speckit.analyze': 'reviewer' }}
        onChange={() => {}}
      />,
    );
    // Same value as Settings: grey, no dot.
    expect(stepRow('speckit.plan').textContent).toContain('Settings ·implementerUser');
    expect(stepRow('speckit.plan').textContent).not.toContain('differs from Settings');
    // The Project's own row reaches its own agent.
    expect(stepRow('speckit.tasks').textContent).toContain('reviewerProject');
    expect(stepRow('speckit.tasks').textContent).toContain('differs from Settings');
    // Settings' reviewer is not the repository's reviewer.
    expect(stepRow('speckit.analyze').textContent).toContain('reviewermissing, Copilot decides');
    // The selects fill one column, scoped to this table.
    expect(screen.getByRole('table', { name: 'Step agents' }).className).toContain(
      '[&_[role=row]_button[role=combobox]]:w-full',
    );
  });
});
