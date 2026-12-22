// Spec Kit extension steps (owner pick C), with Settings → SDD's "Show extension hooks and commands": More steps on the
// step row and in the Feature panel, hook counts per step, and hook blocks moved from the reply into the turn's steps.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { newTaskKey } from '../../src/lib/drafts';
import * as data from '../../src/mock/data';
import { composer, log, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

/** Renders a Thread in `scenario` (`?mock&spec=`), with the extension steps setting `on`. */
async function open(scenario: string, on = true, hash = '#task=t3') {
  const state = data.seed();
  if (on) state.settings.sdd_extension_steps = true;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  history.replaceState(null, '', `/?spec=${scenario}${hash}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  if (hash.startsWith('#task')) await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

const steps = async () => within(await screen.findByRole('group', { name: 'Spec steps' }));
const prompts = (mock: ReturnType<typeof renderApp>['mock']) =>
  mock.received.filter((r) => r.route === 'prompt').map((r) => String(r.body.text));

describe('More steps', () => {
  test('off, the row is as before', async () => {
    await open('tasks', false);
    const row = await steps();
    await row.findByRole('button', { name: 'Run Tasks' });
    expect(row.queryByRole('button', { name: /^More steps/ })).toBeNull();
  });

  test('counts the hooks offered after the last step, lists them and the command sets, and runs one as a turn', async () => {
    const { user, mock } = await open('tasks');
    const row = await steps();
    const more = await row.findByRole('button', { name: 'More steps, 2 suggested' });
    await user.click(more);
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByText('Suggested after Plan')).toBeTruthy();
    expect(menu.getByText('Commit plan changes?')).toBeTruthy();
    for (const name of ['Bug triage', 'GitHub', 'Idea assessment']) expect(menu.getByText(name)).toBeTruthy();
    expect(menu.getByText('Intake, Research, Define, Shape, Decide')).toBeTruthy();
    const action = vi.spyOn(api, 'specAction');
    await user.click(menu.getByRole('menuitem', { name: /^Git commit/ }));
    await waitFor(() => expect(prompts(mock)).toEqual(['/speckit-git-commit']));
    // The service learns the step and the phase first: the hook's load counts for them.
    expect(action).toHaveBeenCalledWith('t3', {
      action: 'hook',
      step: 'plan',
      when: 'after',
      skill: 'speckit-git-commit',
    });
  });

  test('a command of the Thread runs here; a workflow of its own opens a new Thread with its command', async () => {
    const { user, mock } = await open('tasks');
    await user.click(await (await steps()).findByRole('button', { name: /^More steps/ }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /Tasks to issues/ }));
    await waitFor(() => expect(prompts(mock)).toEqual(['/speckit-github-taskstoissues']));
    await waitFor(() => expect(composer()?.disabled).toBe(false), { timeout: 8000 });
    // The turn runs: the menu's Thread commands wait for it.
    await user.click(await (await steps()).findByRole('button', { name: /^More steps/ }));
    // The new Thread's draft keeps its own text after the command; accepting the offer adds no first step before it.
    localStorage.setItem(newTaskKey('p1'), JSON.stringify({ text: 'Login fails', files: [], attachments: [] }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /^Assess/ }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#new=/));
    await waitFor(() => expect(composer()?.value).toBe('/speckit-bug-assess Login fails'));
    const offer = within(await screen.findByRole('group', { name: 'Spec tools' }));
    await user.click(offer.getByRole('button', { name: 'Use Spec Kit' }));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(prompts(mock).at(-1)).toBe('/speckit-bug-assess Login fails'));
  }, 20_000);

  test('the Feature panel counts each step’s hooks and has the same menu', async () => {
    const { user } = await open('tasks');
    await user.click(await (await steps()).findByRole('button', { name: 'Tasks, step 5 of 8. Show the steps' }));
    const panel = within(await screen.findByRole('region', { name: "The feature's steps" }));
    expect(panel.getByText('3 hooks, 1 ran')).toBeTruthy();
    expect(panel.getAllByText('2 hooks, 0 ran')).toHaveLength(1);
    // The panel's foot has the menu too.
    await user.click(screen.getAllByRole('button', { name: 'More steps, 2 suggested' }).at(-1)!);
    expect(within(await screen.findByRole('menu')).getByText('Suggested after Plan')).toBeTruthy();
  });
});

/** Waits for the running turn to end: the composer takes text during a turn, so only Stop turn going away tells. */
const turnEnded = () =>
  waitFor(() => expect(screen.queryByRole('button', { name: 'Stop turn' })).toBeNull(), { timeout: 10_000 });

describe('hook blocks in a turn', () => {
  test('leave the reply and stand in the turn’s steps, an automatic one with its calls', async () => {
    const { user } = await open('implement');
    await user.click(await (await steps()).findByRole('button', { name: 'Run Implement' }));
    const reply = await log().findByText(/Implement is done\. All 14 tasks/, undefined, { timeout: 10_000 });
    await turnEnded();
    expect(log().queryByText(/Extension Hooks/)).toBeNull();
    expect(reply.textContent).not.toMatch(/To execute/);
    // This turn's line opens its details, which count both hooks: the Thread's earlier turn has a line of its own.
    const head = log()
      .getAllByRole('button', { name: /Show this turn's details$/ })
      .at(-1)!;
    await user.click(head);
    await waitFor(() => expect(head.getAttribute('aria-expanded')).toBe('true'));
    const counts = head.closest('[data-reply]')!.querySelector('[data-turn-details] p')!.textContent!.split('·');
    expect(counts).toContain('2 hooks');
    const before = await log().findByRole('button', { name: /Git commit · before Implement/ });
    expect(before.textContent).toMatch(/ran/);
    await user.click(before);
    expect(await log().findByText('Automatic pre-hook')).toBeTruthy();
    expect(log().getByText(/Loaded skill speckit-git-commit/)).toBeTruthy();
    expect(log().getByText(/git commit -am/)).toBeTruthy();
    expect(log().queryAllByRole('button', { name: 'Run it from More steps' })).toHaveLength(0);
    const after = log().getByRole('button', { name: /Git commit · after Implement/ });
    expect(after.textContent).toMatch(/offered/);
    await user.click(after);
    expect(await log().findByText('Commit implementation changes?')).toBeTruthy();
    expect(log().getByText('Optional hook')).toBeTruthy();
    // The mock offers the commit after Analyze, the same skill: the offered hook links to the row's menu.
    await user.click(log().getByRole('button', { name: 'Run it from More steps' }));
    expect(within(await screen.findByRole('menu')).getByText('Suggested after Analyze')).toBeTruthy();
  }, 30_000);

  test('off, the reply keeps them', async () => {
    const { user } = await open('implement');
    // The mock writes the scripted turn only with the setting on: write it, then turn the setting off.
    await user.click(await (await steps()).findByRole('button', { name: 'Run Implement' }));
    await log().findByText(/Implement is done/, undefined, { timeout: 10_000 });
    await turnEnded();
    // With the spec tools switch off, the turns leave the replies whole too.
    await api.updateWebSettings({ spec_tools: false });
    await waitFor(() => expect(log().getAllByText(/Extension Hooks/).length).toBeGreaterThan(0));
    await api.updateWebSettings({ spec_tools: true });
    await waitFor(() => expect(log().queryAllByText(/Extension Hooks/)).toHaveLength(0));
    await api.updateWebSettings({ sdd_extension_steps: false });
    await waitFor(() => expect(log().getAllByText(/Extension Hooks/).length).toBeGreaterThan(0));
  }, 30_000);
});

describe('the Settings switch', () => {
  test('is off by default and saves on', async () => {
    const { user } = await open('setup-org', false, '#settings');
    await user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
    const toggle = await screen.findByRole('switch', { name: 'Show extension hooks and commands' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    const fetch = vi.spyOn(window, 'fetch');
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"sdd_extension_steps":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
  });
});
