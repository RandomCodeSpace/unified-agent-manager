import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import {
  checked,
  composer,
  modelButton,
  openStartAgent,
  openSetup,
  openUsage,
  projectRow,
  renderApp,
  sidebar,
} from './render';

describe('custom agent', () => {
  test('a new task runs as the chosen agent, which changes only between turns and back to the default', async () => {
    const create = vi.spyOn(api, 'createSession');
    const settings = vi.spyOn(api, 'settings');
    const { user } = renderApp();
    await sidebar();
    const main = within(screen.getByRole('main'));
    await waitFor(() =>
      expect(main.getAllByRole('button', { name: 'New thread' }).at(-1)!.hasAttribute('disabled')).toBe(false),
    );
    await user.click(main.getAllByRole('button', { name: 'New thread' }).at(-1)!);
    await user.click(await projectRow(/notes-site/));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();

    // The default agent unless picked; the menu lists the Project's agents with their descriptions.
    const start = await openStartAgent(user);
    expect(await start.findByRole('radio', { name: /Reviewer.*Reviews a change before it is committed/ })).toBeTruthy();
    expect(checked(start.getByRole('radio', { name: /Default/ }))).toBe('true');
    await user.click(start.getByRole('radio', { name: /Reviewer/ }));
    await waitFor(() => expect(checked(start.getByRole('radio', { name: /Reviewer/ }))).toBe('true'));
    await user.keyboard('{Escape}');
    // The control says the choice.
    expect(await screen.findByRole('button', { name: 'Agent: Reviewer' })).toBeTruthy();
    await user.type(composer(), 'Review the parser change');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0][0].agent).toBe('reviewer');

    // While the created Task's turn runs, the agent cannot change; between turns it can, back to the default.
    await screen.findByRole('button', { name: 'Stop turn' });
    const panel = await openSetup(user);
    expect(panel.getByText('The agent changes between turns.')).toBeTruthy();
    await waitFor(() => expect(panel.queryByText('The agent changes between turns.')).toBeNull(), { timeout: 10000 });
    expect(checked(await panel.findByRole('radio', { name: /Reviewer/ }))).toBe('true');
    await user.click(panel.getByRole('radio', { name: /Default/ }));
    await waitFor(() => expect(settings).toHaveBeenCalledWith(expect.any(String), { agent: '' }));
    await waitFor(() => expect(checked(panel.getByRole('radio', { name: /Default/ }))).toBe('true'));
  });

  test('a thread whose provider cannot select agents has none on its page, and one with nothing to set has no button', async () => {
    const state = data.seed();
    for (const t of state.tasks)
      if (['t4', 't7'].includes(t.id))
        Object.assign(t, { open: false, capabilities: { ...t.capabilities, mcp: false } });
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const { user } = renderApp('#task=t4');
    await screen.findByRole('region', { name: 'Conversation' });
    // t4 has nothing for a page: no context report, native usage, custom agents, MCP servers or open conversation.
    await modelButton();
    expect(document.getElementById('composer-context')).toBeNull();
    expect(document.getElementById('composer-setup')).toBeNull();
    history.pushState(null, '', '/#task=t7');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    // t7 reports its context but cannot select agents. Its turn runs: its composer is the one that guides it.
    await waitFor(() => expect(composer().placeholder).toBe('Guide this turn…'));
    expect(document.getElementById('composer-setup')).toBeNull();
    const page = await openUsage(user);
    expect(page.getAllByRole('region')).toEqual([
      page.getByRole('region', { name: 'Context' }),
      page.getByRole('region', { name: 'Budget' }),
    ]);
  });
});
