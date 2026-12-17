// Spec Kit and OpenSpec in a Thread: the composer's row in each state, the Feature panel, the setup dialog, the step
// badge in the transcript and the Settings switch, driven through the mock's spec routes (src/mock/spec.ts).
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Item } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import { composer, fill, log, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

/** Renders the app with every Thread and Project in `scenario` (`?mock&spec=`), on `hash`. */
async function openSpec(hash: string, scenario: string, ready = true) {
  history.replaceState(null, '', `/?spec=${scenario}${hash}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  if (ready) await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

const row = async (name: 'Spec tools' | 'Spec steps') => within(await screen.findByRole('group', { name }));
const prompts = (mock: ReturnType<typeof renderApp>['mock']) =>
  mock.received.filter((r) => r.route === 'prompt').map((r) => String(r.body.text));

describe('the offer on a Thread', () => {
  test('Use takes the Thread through Specify: Run sends the command and the words, shown as a badge', async () => {
    const accept = vi.spyOn(api, 'specAction');
    const { user, mock } = await openSpec('#task=t3', 'offer');
    const offer = await row('Spec tools');
    expect(offer.getByText('This Project uses Spec Kit.')).toBeTruthy();
    await user.click(offer.getByRole('button', { name: 'Use Spec Kit' }));
    expect(accept).toHaveBeenCalledWith('t3', { action: 'accept' });
    const steps = await row('Spec steps');
    await fill(user, composer(), 'Add CSV export to the monthly report');
    await user.click(steps.getByRole('button', { name: 'Run Specify' }));
    await waitFor(() => expect(prompts(mock)).toEqual(['/speckit-specify Add CSV export to the monthly report']));
    // The bubble shows the step's badge and the owner's words; the command stays in its hover.
    const badge = await log().findByTitle('/speckit-specify');
    expect(badge.textContent).toBe('Spec Kit·, Specify');
    expect(log().getByText('Add CSV export to the monthly report')).toBeTruthy();
    // The turn's end reads the feature again: Specify wrote spec.md, so Clarify is next, with its open points.
    expect(await screen.findByText('2 clarifications open', undefined, { timeout: 8000 })).toBeTruthy();
  }, 20_000);

  test('Not now hides the row for this Thread', async () => {
    const decline = vi.spyOn(api, 'specAction');
    const { user } = await openSpec('#task=t3', 'offer-openspec');
    const offer = await row('Spec tools');
    expect(offer.getByText(/UAM takes it through Propose, Apply and Archive/)).toBeTruthy();
    await user.click(offer.getByRole('button', { name: 'Not now' }));
    expect(decline).toHaveBeenCalledWith('t3', { action: 'decline' });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
  });

  test('the switch off, or a service without the routes, shows nothing', async () => {
    await openSpec('#task=t3', 'disabled');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy());
    expect(screen.queryByRole('group', { name: /^Spec / })).toBeNull();
    expect(document.getElementById('spec-link')).toBeNull();
  });
});

describe('warnings', () => {
  test.each([
    ['cli_missing', 'This Project uses OpenSpec, but the OpenSpec CLI is not installed.', 'Check again'],
    ['skills_hidden', "This Project's skill list leaves out Spec Kit.", 'Check again'],
    ['store_elsewhere', 'This Project keeps its OpenSpec specs outside the repository.', 'Check again'],
  ])(
    '%s says what is missing, with no install command, and Check again finds the tools again',
    async (scenario, title, action) => {
      const check = vi.spyOn(api, 'specCheck');
      const { user } = await openSpec('#task=t3', scenario);
      const warning = await row('Spec tools');
      expect(warning.getByText(title)).toBeTruthy();
      const words = document.querySelector('[data-spec-row]')!.textContent!;
      expect(words).not.toMatch(/npm |pnpm |brew |pip |uv tool|install it/i);
      await user.click(warning.getByRole('button', { name: action }));
      expect(check).toHaveBeenCalledWith('t3');
    },
  );

  test('a CLI outside UAM’s PATH offers Restart UAM, which waits for idle Threads', async () => {
    const restart = vi.spyOn(api, 'restartService');
    const { user } = await openSpec('#task=t3', 'cli_outside_path');
    const warning = await row('Spec tools');
    expect(warning.getByText('~/.local/share/pnpm/openspec')).toBeTruthy();
    await user.click(warning.getByRole('button', { name: 'Restart UAM' }));
    await waitFor(() => expect(restart).toHaveBeenCalledWith({ now: false }));
  });

  test('Spec Kit set up for another agent offers Set up for Copilot, confirmed in a dialog', async () => {
    const setup = vi.spyOn(api, 'setupSpec');
    const check = vi.spyOn(api, 'specCheck');
    const { user } = await openSpec('#task=t3', 'not_for_copilot');
    const warning = await row('Spec tools');
    expect(warning.getByText('This Project uses Spec Kit, but not for Copilot.')).toBeTruthy();
    await user.click(warning.getByRole('button', { name: 'Set up for Copilot' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('specify integration install copilot --force')).toBeTruthy();
    expect(dialog.queryByText('First step after setup')).toBeNull();
    await user.click(dialog.getByRole('button', { name: 'Set up' }));
    await waitFor(() => expect(setup).toHaveBeenCalledWith('p1', 'speckit', 'add_copilot'));
    await waitFor(() => expect(check).toHaveBeenCalledWith('t3'));
  });
});

describe('setup on a new Thread', () => {
  test('Set up and start runs the init, then the first step creates the Thread with the tool taken', async () => {
    const setup = vi.spyOn(api, 'setupSpec');
    const accept = vi.spyOn(api, 'specAction');
    const { user, mock } = await openSpec('#new=p1', 'setup');
    const offer = await row('Spec tools');
    expect(offer.getByText('Spec Kit is installed on this machine.')).toBeTruthy();
    await user.click(offer.getByRole('button', { name: 'Set up Spec Kit…' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Set up Spec Kit in unified-agent-manager')).toBeTruthy();
    expect(dialog.getByText('New project')).toBeTruthy();
    expect(
      dialog.getByText('specify init --here --force --non-interactive --integration copilot --script sh'),
    ).toBeTruthy();
    expect(dialog.getByText('Spec Kit · Constitution')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    expect(setup).toHaveBeenCalledWith('p1', 'speckit', 'init');
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const id = window.location.hash.slice('#task='.length);
    expect(prompts(mock)).toEqual(['/speckit-constitution']);
    expect(accept).toHaveBeenCalledWith(id, { action: 'accept' });
    expect(await log().findByTitle('/speckit-constitution')).toBeTruthy();
  });

  test('a failed setup turns the row into a warning with the reason; Check again offers it again', async () => {
    const { user } = await openSpec('#new=p1', 'setup-fail');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Set up Spec Kit…' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Set up and start' }));
    const warning = await row('Spec tools');
    expect(await warning.findByText('Could not set up Spec Kit in unified-agent-manager.')).toBeTruthy();
    expect(warning.getByText('Error: the folder is not writable')).toBeTruthy();
    await user.click(warning.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText('Spec Kit is installed on this machine.')).toBeTruthy();
  });

  test('with both installed, OpenSpec comes first in existing code; Not in this Project stops the offer', async () => {
    const dismiss = vi.spyOn(api, 'dismissSpecSetup');
    const { user } = await openSpec('#new=p1', 'setup-both');
    const offer = await row('Spec tools');
    expect(offer.getByText('Spec Kit and OpenSpec are installed.')).toBeTruthy();
    const buttons = offer.getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Not in this Project', 'Set up Spec Kit…', 'Set up OpenSpec…']);
    await user.click(offer.getByRole('button', { name: 'Not in this Project' }));
    expect(dismiss).toHaveBeenCalledWith('p1');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
  });

  test('a draft that takes the offer sends its first message as Specify', async () => {
    const accept = vi.spyOn(api, 'specAction');
    const { user, mock } = await openSpec('#new=p1', 'offer');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Use Spec Kit' }));
    await row('Spec steps');
    expect(composer().placeholder).toBe('Describe the feature…');
    await fill(user, composer(), 'Add CSV export');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(prompts(mock)).toEqual(['/speckit-specify Add CSV export']);
    expect(accept).toHaveBeenCalledWith(window.location.hash.slice('#task='.length), { action: 'accept' });
  });
});

describe('the steps', () => {
  test('the step row and the Feature panel: blocker, Skip to, open questions, files and Run', async () => {
    const skip = vi.spyOn(api, 'specAction');
    const { user, mock } = await openSpec('#task=t3', 'clarify');
    const steps = await row('Spec steps');
    expect(steps.getByText('2 clarifications open')).toBeTruthy();
    expect(document.querySelectorAll('[data-spec-dots] > span')).toHaveLength(8);
    await user.click(steps.getByRole('button', { name: 'Skip to Plan' }));
    expect(skip).toHaveBeenCalledWith('t3', { action: 'skip', step: 'clarify' });
    // The row and the header's button both open the panel (a sheet at this width, over the rest).
    const opener = steps.getByRole('button', { name: 'Clarify, step 3 of 8. Show the steps' });
    expect(opener.getAttribute('aria-pressed')).toBe('false');
    await user.click(opener);
    await screen.findByRole('region', { name: "The feature's steps" });
    expect(opener.getAttribute('aria-pressed')).toBe('true');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: "The feature's steps" })).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Spec Kit: Clarify · 3/8' }));
    const panel = within(await screen.findByRole('region', { name: "The feature's steps" }));
    expect(panel.getByText('Which date format does the file use?')).toBeTruthy();
    expect(panel.getByText('Are archived reports included?')).toBeTruthy();
    const list = within(panel.getByRole('list', { name: 'Steps' }));
    expect(list.getAllByRole('listitem').map((li) => li.firstChild && li.textContent?.split(/[, ·]/)[0])).toEqual([
      'Constitution',
      'Specify',
      'Clarify',
      'Plan',
      'Tasks',
      'Analyze',
      'Implement',
      'Converge',
    ]);
    const foot = screen.getByText('step 3 of 8').parentElement!;
    await user.click(within(foot).getByRole('button', { name: 'Run Clarify' }));
    await waitFor(() => expect(prompts(mock)).toEqual(['/speckit-clarify']));
  });

  test('a file in the panel opens in the Files preview, which takes the panel’s place', async () => {
    const { user } = await openSpec('#task=t3', 'clarify');
    await user.click(await screen.findByRole('button', { name: 'Spec Kit: Clarify · 3/8' }));
    const panel = within(await screen.findByRole('region', { name: "The feature's steps" }));
    await user.click(panel.getAllByRole('button', { name: 'spec.md' })[0]);
    await waitFor(() => expect(screen.queryByRole('region', { name: "The feature's steps" })).toBeNull());
    expect(screen.getByRole('button', { name: 'Spec Kit: Clarify · 3/8' }).getAttribute('aria-pressed')).toBe('false');
  });

  test('a running step says so and holds its next step until the turn ends', async () => {
    await openSpec('#task=t3', 'specify-running');
    const steps = await row('Spec steps');
    expect(steps.getByText('Running')).toBeTruthy();
    const next = steps.getByRole('button', { name: 'Next' });
    expect((next as HTMLButtonElement).disabled).toBe(true);
    expect(steps.queryByRole('button', { name: /^Run / })).toBeNull();
  });

  test('Implement shows its tasks, and the panel its task groups', async () => {
    const { user } = await openSpec('#task=t3', 'implement');
    const steps = await row('Spec steps');
    expect(steps.getByText(/14 of 32 tasks/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Spec Kit: Implement · 14/32' }));
    const groups = within(await screen.findByRole('list', { name: 'Implement task groups' }));
    expect(groups.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Setup3 / 3',
      'Foundational4 / 4',
      'US1 Export a month7 / 11',
      'US2 Date range0 / 8',
      'US3 Column picker0 / 6',
    ]);
  });

  test('an OpenSpec change lists its deltas and its running Apply', async () => {
    const { user } = await openSpec('#task=t3', 'openspec-apply');
    await user.click(await screen.findByRole('button', { name: 'OpenSpec: Apply · 5/9' }));
    const panel = within(await screen.findByRole('region', { name: "The change's steps" }));
    expect(panel.getByText('+1 ADDED')).toBeTruthy();
    expect(panel.getByText('~1 MODIFIED')).toBeTruthy();
    expect(screen.getByText('Apply running')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Close change' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: "The change's steps" })).toBeNull());
  });

  test('a waiting question puts the step on hold', async () => {
    await openSpec('#task=t16', 'clarify', false);
    const steps = await row('Spec steps');
    expect(steps.getByText('Waiting for you')).toBeTruthy();
    expect(steps.queryByRole('button', { name: 'Run Clarify' })).toBeNull();
  });

  test('a done feature offers Review changes and the next feature, already taken', async () => {
    const { user } = await openSpec('#task=t3', 'done');
    const done = await row('Spec steps');
    expect(done.getByText('Feature done')).toBeTruthy();
    expect(document.querySelector('[data-spec-row]')!.textContent).toMatch(/32 of 32 tasks · 8 of 8 steps/);
    await user.click(done.getByRole('button', { name: 'Review changes' }));
    await waitFor(() => expect(document.querySelector('[data-changes-sheet], [aria-label="Changes"]')).not.toBeNull());
    await user.keyboard('{Escape}');
    await user.click(await done.findByRole('button', { name: 'Start next feature' }));
    await waitFor(() => expect(window.location.hash).toBe('#new=p1'));
    expect((await row('Spec steps')).getByRole('button', { name: 'Run Specify' })).toBeTruthy();
  });
});

describe('the transcript', () => {
  test('a step command shows as its badge; a step with no words is the badge alone; Copy keeps the command', async () => {
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: '2026-12-17T00:00:00Z', text: '/speckit-clarify' },
      { id: 'u2', kind: 'user', time: '2026-12-17T00:00:01Z', text: '/openspec-apply-change add-csv-export' },
      { id: 'u3', kind: 'user', time: '2026-12-17T00:00:02Z', text: 'Use /speckit-clarify later' },
    ];
    render(
      <Transcript
        sessionId="s"
        items={items}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
      />,
    );
    expect(screen.getByTitle('/speckit-clarify').textContent).toBe('Spec Kit·, Clarify');
    expect(screen.getByTitle('/openspec-apply-change').textContent).toBe('OpenSpec·, Apply');
    expect(screen.getByText('add-csv-export')).toBeTruthy();
    expect(screen.queryByTitle('/speckit-clarify later')).toBeNull();
    expect(screen.getByText(/Use \/speckit-clarify later/)).toBeTruthy();
  });
});

describe('Settings', () => {
  test('Spec Kit and OpenSpec is on by default in Projects & worktrees, found by search, and saves off', async () => {
    const { user } = renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(screen.getByRole('button', { name: 'Projects & worktrees', exact: true }));
    const card = within(await screen.findByRole('region', { name: 'Spec Kit and OpenSpec' }));
    const toggle = card.getByRole('switch', { name: 'Spec Kit and OpenSpec' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    const fetch = vi.spyOn(window, 'fetch');
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([u, init]) => u === '/api/settings' && init?.method === 'PATCH' && init.body === '{"spec_tools":false}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    await user.type(rail.getByRole('searchbox', { name: 'Find a setting' }), 'openspec');
    expect(await screen.findByRole('option', { name: /Spec Kit and OpenSpec/ })).toBeTruthy();
  });
});
