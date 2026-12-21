// Spec Kit and OpenSpec in a Thread: the composer's row in each state, the Feature panel, the setup dialog, the step
// badge in the transcript and the Settings switch, driven through the mock's spec routes (src/mock/spec.ts).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, DEFAULT_SDD_FIRST, type Item, type SpecOrgKind, type SpecState } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import * as mockData from '../../src/mock/data';
import { withUam, composer, fill, log, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

/** Renders the app with every Thread and Project in `scenario` (`?mock&spec=`), on `hash`; `query` adds to the address. */
async function openSpec(hash: string, scenario: string, ready = true, query = '') {
  history.replaceState(null, '', `/?spec=${scenario}${query}${hash}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  if (ready) await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

const row = async (name: 'Spec tools' | 'Spec steps') => within(await screen.findByRole('group', { name }));
const prompts = (mock: ReturnType<typeof renderApp>['mock']) =>
  mock.received.filter((r) => r.route === 'prompt').map((r) => String(r.body.text));

/** The mock reads a live Thread's step as running; this reads it as waiting, as when the turn ran no step. */
function stepNotRunning() {
  const read = api.spec.bind(api);
  vi.spyOn(api, 'spec').mockImplementation(async (id, signal) => {
    const s = await read(id, signal);
    return s.feature ? { ...s, feature: { ...s.feature, running: false } } : s;
  });
}

/** A promise and the functions that settle it, for a read the test answers later. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
    expect(offer.getByText(withUam(/UAM takes it through Propose, Apply and Archive/))).toBeTruthy();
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

  test('a version UAM does not read warns with no step row and no Run; the Feature panel still lists the files', async () => {
    const { user } = await openSpec('#task=t3', 'unsupported_version');
    const warning = await row('Spec tools');
    expect(document.querySelector('[data-spec-row]')!.getAttribute('data-spec-row')).toBe('warning');
    expect(
      warning.getByText(withUam("This Project uses Spec Kit 2.0.0, which this UAM doesn't support yet.")),
    ).toBeTruthy();
    expect(
      warning.getByText(withUam("UAM guides Spec Kit 1.x. You can still open this feature's files.")),
    ).toBeTruthy();
    const words = document.querySelector('[data-spec-row]')!.textContent!;
    expect(words).not.toMatch(/npm |pnpm |brew |pip |uv tool|install|upgrade/i);
    expect(screen.queryByRole('group', { name: 'Spec steps' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Run / })).toBeNull();
    const files = warning.getByRole('button', { name: 'Show files' });
    expect(files.getAttribute('aria-pressed')).toBe('false');
    await user.click(files);
    const panel = within(await screen.findByRole('region', { name: "The feature's steps" }));
    expect(files.getAttribute('aria-pressed')).toBe('true');
    expect(panel.getAllByRole('button', { name: /spec\.md/ }).length).toBeGreaterThan(0);
    const foot = screen.getByText('step 3 of 8').parentElement!;
    expect(within(foot).queryAllByRole('button')).toEqual([]);
    // The header's button opens the same panel.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: "The feature's steps" })).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Spec Kit: Clarify · 3/8' }));
    await screen.findByRole('region', { name: "The feature's steps" });
  });

  test('an unknown unsupported version names the setup; a draft has no files to show', async () => {
    await openSpec('#new=p1', 'unsupported_version-unknown');
    const warning = await row('Spec tools');
    expect(warning.getByText(withUam("This Project uses a Spec Kit setup this UAM doesn't support yet."))).toBeTruthy();
    expect(warning.getByText(withUam('UAM guides Spec Kit 1.x.'))).toBeTruthy();
    expect(warning.queryByRole('button', { name: 'Show files' })).toBeNull();
    expect(warning.queryByRole('button', { name: /^Use / })).toBeNull();
  });

  test('a check that could not reload the skills says so under the row and blocks nothing', async () => {
    const { user } = await openSpec('#task=t3', 'reload_error');
    const warning = await row('Spec tools');
    const check = warning.getByRole('button', { name: 'Check again' }) as HTMLButtonElement;
    await user.click(check);
    expect(await warning.findByText('Skills and agents were not reloaded: the Thread is busy')).toBeTruthy();
    expect(warning.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(check.disabled).toBe(false));
  });

  test('a CLI outside UAM’s PATH offers Restart UAM, which restarts at once with no Thread busy', async () => {
    const restart = vi.spyOn(api, 'restartService');
    const { user } = await openSpec('#task=t3', 'cli_outside_path');
    const warning = await row('Spec tools');
    expect(warning.getByText('~/.local/share/pnpm/openspec')).toBeTruthy();
    await user.click(warning.getByRole('button', { name: 'Restart UAM' }));
    await waitFor(() => expect(restart).toHaveBeenCalledWith({ now: false }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('Restart UAM with busy Threads asks first, as the logo menu does', async () => {
    const restart = vi.spyOn(api, 'restartService');
    const { user } = await openSpec('#task=t3', 'cli_outside_path', true, '&uam=busy');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Restart UAM' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(withUam('Restart UAM? 2 threads are busy'))).toBeTruthy();
    expect(dialog.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Restart now (stops 2 threads)',
      'Restart when idle',
      'Cancel',
    ]);
    expect(restart).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(restart).not.toHaveBeenCalled();
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Restart UAM' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Restart when idle' }));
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

  test('on an open Thread, Set up and start checks again (reloading its skills) before the first step', async () => {
    const check = vi.spyOn(api, 'specCheck');
    const accept = vi.spyOn(api, 'specAction');
    const { user, mock } = await openSpec('#task=t3', 'setup');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Set up Spec Kit…' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(prompts(mock)).toEqual(['/speckit-constitution']));
    expect(check).toHaveBeenCalledWith('t3');
    expect(accept).toHaveBeenCalledWith('t3', { action: 'accept' });
    expect(check.mock.invocationCallOrder[0]).toBeLessThan(accept.mock.invocationCallOrder[0]);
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

  test('a setup the service refuses (409) shows its reason as the row’s error text', async () => {
    const { user } = await openSpec('#new=p1', 'setup-conflict');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Set up Spec Kit…' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Set up and start' }));
    const warning = await row('Spec tools');
    expect(await warning.findByText('Could not set up Spec Kit in unified-agent-manager.')).toBeTruthy();
    expect(warning.getByText('Spec Kit is already set up in this Project')).toBeTruthy();
  });

  test('with both installed, OpenSpec comes first in existing code; Not in this Project stops the offer', async () => {
    const dismiss = vi.spyOn(api, 'dismissSpecSetup');
    const { user } = await openSpec('#new=p1', 'setup-both');
    const offer = await row('Spec tools');
    expect(offer.getByText('Spec Kit and OpenSpec are installed.')).toBeTruthy();
    const buttons = offer.getAllByRole('button').map((b) => b.textContent);
    expect(buttons).toEqual(['Not now', 'Not in this Project', 'Set up Spec Kit…', 'Set up OpenSpec…']);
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

/** Opens the Spec Kit setup dialog of a new Thread's draft in `scenario`: the dialog, and its org file rows by label. */
async function openOrgSetup(scenario: string) {
  const rendered = await openSpec('#new=p1', scenario);
  await rendered.user.click((await row('Spec tools')).getByRole('button', { name: 'Set up Spec Kit…' }));
  const dialog = within(await screen.findByRole('dialog'));
  const file = (label: string) => within(dialog.getByRole('listitem', { name: label }));
  return { ...rendered, dialog, file };
}

const URL_C = 'https://git.corp.example/eng/standards/raw/constitution.md';

describe('org files at setup', () => {
  test('the dialog lists the Settings defaults; Change and Skip are for this Project and only they are sent', async () => {
    const setup = vi.spyOn(api, 'setupSpec');
    const { user, dialog, file } = await openOrgSetup('setup-org');
    expect(dialog.getByText('Existing code')).toBeTruthy();
    expect(dialog.getByText('· defaults from Settings')).toBeTruthy();
    expect(file('Constitution').getByText(URL_C)).toBeTruthy();
    expect(file('Constitution').getByText('Downloads')).toBeTruthy();
    expect(file('Extension catalogs').getByText('~/org/extension-catalogs.yml')).toBeTruthy();
    expect(file('Extension catalogs').getByText('Local file')).toBeTruthy();
    expect(dialog.getByText('Review the new files in Changes')).toBeTruthy();

    // Change opens the field with the default; Cancel leaves it, Done keeps another source for this Project.
    await user.click(file('Extension catalogs').getByRole('button', { name: 'Change Extension catalogs' }));
    const field = file('Extension catalogs').getByRole('textbox', { name: 'Extension catalogs for this Project' });
    expect((field as HTMLInputElement).value).toBe('~/org/extension-catalogs.yml');
    await user.click(file('Extension catalogs').getByRole('button', { name: 'Cancel' }));
    expect(file('Extension catalogs').queryByRole('textbox')).toBeNull();
    await user.click(file('Extension catalogs').getByRole('button', { name: 'Change Extension catalogs' }));
    const again = file('Extension catalogs').getByRole('textbox', { name: 'Extension catalogs for this Project' });
    await user.clear(again);
    await user.type(again, 'catalogs.yml');
    // Neither a path nor an address yet: Done waits.
    expect((file('Extension catalogs').getByRole('button', { name: 'Done' }) as HTMLButtonElement).disabled).toBe(true);
    await user.clear(again);
    await user.type(again, '/srv/team-b/extension-catalogs.yml{Enter}');
    expect(file('Extension catalogs').getByText('/srv/team-b/extension-catalogs.yml')).toBeTruthy();
    expect(file('Extension catalogs').getByText('Changed for this Project')).toBeTruthy();
    // Reset goes back to the default; Change again.
    await user.click(file('Extension catalogs').getByRole('button', { name: 'Reset Extension catalogs' }));
    expect(file('Extension catalogs').getByText('Local file')).toBeTruthy();
    await user.click(file('Extension catalogs').getByRole('button', { name: 'Change Extension catalogs' }));
    const third = file('Extension catalogs').getByRole('textbox', { name: 'Extension catalogs for this Project' });
    await user.clear(third);
    await user.type(third, '/srv/team-b/extension-catalogs.yml');
    await user.click(file('Extension catalogs').getByRole('button', { name: 'Done' }));

    // Skip dims the row; Undo brings the default back; Skip again.
    await user.click(file('Constitution').getByRole('button', { name: 'Skip Constitution' }));
    expect(file('Constitution').getByText('Skipped for this Project')).toBeTruthy();
    await user.click(file('Constitution').getByRole('button', { name: 'Undo skipping Constitution' }));
    expect(file('Constitution').getByText(URL_C)).toBeTruthy();
    await user.click(file('Constitution').getByRole('button', { name: 'Skip Constitution' }));

    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    expect(setup).toHaveBeenCalledWith('p1', 'speckit', 'init', {
      constitution: { skip: true },
      extension_catalogs: { source: '/srv/team-b/extension-catalogs.yml' },
    });
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
  });

  test('a file the Project already has is kept, with no choice; the defaults go unchanged', async () => {
    const setup = vi.spyOn(api, 'setupSpec');
    const { user, dialog, file } = await openOrgSetup('setup-org-kept');
    const kept = file('Constitution');
    expect(kept.getByText('Kept')).toBeTruthy();
    expect(kept.getByText('.specify/memory/constitution.md')).toBeTruthy();
    expect(kept.getByText(/This Project already has/)).toBeTruthy();
    expect(kept.queryAllByRole('button')).toHaveLength(0);
    expect(
      file('Extension catalogs')
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Change', 'Skip']);
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    expect(setup).toHaveBeenCalledWith('p1', 'speckit', 'init');
  });

  test('a file that cannot be downloaded brings the dialog back with its reason; Try again sets up', async () => {
    const setup = vi.spyOn(api, 'setupSpec');
    const { user, dialog, mock } = await openOrgSetup('setup-org-error');
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    const back = within(await screen.findByRole('dialog'));
    const failed = within(await back.findByRole('listitem', { name: 'Constitution' }));
    expect(await failed.findByText('Not reachable')).toBeTruthy();
    expect(failed.getByRole('alert').textContent).toBe(
      "Couldn't download the constitution: connection refused (git.corp.example:443). Nothing was written.",
    );
    expect(back.getByText('Org files')).toBeTruthy();
    expect(back.queryByText('· defaults from Settings')).toBeNull();
    expect(back.getByText('Nothing is written until every file is ready')).toBeTruthy();
    // The other file and the row above the composer are as they were: nothing ran.
    expect(within(back.getByRole('listitem', { name: 'Extension catalogs' })).getByText('Local file')).toBeTruthy();
    expect(screen.getByText('Spec Kit is installed on this machine.', { ignore: '[role="dialog"] *' })).toBeTruthy();
    expect(prompts(mock)).toEqual([]);
    // Skipping the file clears its reason, and Undo does not bring it back: the next try is a new one.
    await user.click(failed.getByRole('button', { name: 'Skip Constitution' }));
    expect(failed.queryByRole('alert')).toBeNull();
    expect(back.getByRole('button', { name: 'Set up and start' })).toBeTruthy();
    await user.click(failed.getByRole('button', { name: 'Undo skipping Constitution' }));
    expect(failed.queryByText('Not reachable')).toBeNull();
    expect(failed.getByText('Downloads')).toBeTruthy();

    await user.click(back.getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(setup).toHaveBeenCalledTimes(2);
    expect(prompts(mock)).toEqual([`/speckit-constitution ${DEFAULT_SDD_FIRST.speckit_existing}`]);
  });

  test('a file that fails its check or its write reads Not valid; a reason for a file not listed shows on its own', async () => {
    const read = api.setupSpec.bind(api);
    const setup = vi.spyOn(api, 'setupSpec');
    const refuse = (kind: SpecOrgKind, stage: 'check' | 'write', message: string) =>
      setup.mockImplementationOnce(async (...args) => ({
        ...(await read(...args)),
        ok: false,
        org_error: { kind, stage, message },
      }));
    refuse('extension_catalogs', 'check', 'catalogs: entry 2 url must use https');
    const { user, dialog } = await openOrgSetup('setup-org');
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    const back = within(await screen.findByRole('dialog'));
    const failed = within(await back.findByRole('listitem', { name: 'Extension catalogs' }));
    expect(failed.getByText('Not valid')).toBeTruthy();
    expect(failed.getByRole('alert').textContent).toBe(
      "The extension catalogs isn't valid: catalogs: entry 2 url must use https. Nothing was written.",
    );
    refuse('constitution', 'write', 'permission denied');
    await user.click(back.getByRole('button', { name: 'Try again' }));
    const again = within(await screen.findByRole('dialog'));
    const unwritten = within(await again.findByRole('listitem', { name: 'Constitution' }));
    expect(await unwritten.findByText('Not valid')).toBeTruthy();
    expect(unwritten.getByRole('alert').textContent).toBe(
      "Couldn't write the constitution: permission denied. Nothing was written.",
    );
    refuse('openspec_config', 'check', 'not a Spec Kit file');
    await user.click(again.getByRole('button', { name: 'Try again' }));
    const third = within(await screen.findByRole('dialog'));
    expect((await third.findByRole('alert')).textContent).toBe('not a Spec Kit file');
  });

  test('a failed override shows its reason in its own words, offers Change, Skip and Reset; Reset clears it', async () => {
    const read = api.setupSpec.bind(api);
    vi.spyOn(api, 'setupSpec').mockImplementationOnce(async (...args) => ({
      ...(await read(...args)),
      ok: false,
      org_error: { kind: 'extension_catalogs', stage: 'fetch', message: 'HTTP 404' },
    }));
    const { user, dialog, file } = await openOrgSetup('setup-org');
    const other = 'https://git.corp.example/team-b/extension-catalogs.yml';
    await user.click(file('Extension catalogs').getByRole('button', { name: 'Change Extension catalogs' }));
    const field = file('Extension catalogs').getByRole('textbox', { name: 'Extension catalogs for this Project' });
    await user.clear(field);
    await user.type(field, `${other}{Enter}`);
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    const back = within(await screen.findByRole('dialog'));
    const failed = within(await back.findByRole('listitem', { name: 'Extension catalogs' }));
    expect(await failed.findByText('Not reachable')).toBeTruthy();
    // The override is an address, unlike the default's local file.
    expect(failed.getByRole('alert').textContent).toBe(
      "Couldn't download the extension catalogs: HTTP 404. Nothing was written.",
    );
    expect(back.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(failed.getAllByRole('button').map((b) => b.textContent)).toEqual(['Change', 'Skip', 'Reset']);
    await user.click(failed.getByRole('button', { name: 'Change Extension catalogs' }));
    expect(
      (failed.getByRole('textbox', { name: 'Extension catalogs for this Project' }) as HTMLInputElement).value,
    ).toBe(other);
    await user.click(failed.getByRole('button', { name: 'Cancel' }));
    await user.click(failed.getByRole('button', { name: 'Reset Extension catalogs' }));
    expect(failed.queryByRole('alert')).toBeNull();
    expect(failed.queryByText('Not reachable')).toBeNull();
    expect(failed.getByText('Local file')).toBeTruthy();
    expect(back.getByRole('button', { name: 'Set up and start' })).toBeTruthy();
  });

  test('Done with the default unchanged keeps the default', async () => {
    const setup = vi.spyOn(api, 'setupSpec');
    const { user, dialog, file } = await openOrgSetup('setup-org');
    await user.click(file('Constitution').getByRole('button', { name: 'Change Constitution' }));
    await user.click(file('Constitution').getByRole('button', { name: 'Done' }));
    expect(file('Constitution').queryByText('Changed for this Project')).toBeNull();
    expect(file('Constitution').getByText('Downloads')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    expect(setup).toHaveBeenCalledWith('p1', 'speckit', 'init');
  });

  test('an open Change waits for Done or Cancel before setup, and is gone when the dialog opens again', async () => {
    const { user, dialog, file } = await openOrgSetup('setup-org');
    const start = () => dialog.getByRole('button', { name: 'Set up and start' }) as HTMLButtonElement;
    await user.click(file('Constitution').getByRole('button', { name: 'Change Constitution' }));
    expect(start().disabled).toBe(true);
    await user.click(file('Constitution').getByRole('button', { name: 'Cancel' }));
    expect(start().disabled).toBe(false);
    await user.click(file('Constitution').getByRole('button', { name: 'Change Constitution' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Set up Spec Kit…' }));
    const reopened = within(await screen.findByRole('dialog'));
    expect(reopened.queryByRole('textbox', { name: 'Constitution for this Project' })).toBeNull();
    expect((reopened.getByRole('button', { name: 'Set up and start' }) as HTMLButtonElement).disabled).toBe(false);
  });

  test('a default changed in Settings shows in the next setup dialog', async () => {
    const { user, file } = await openOrgSetup('setup-org');
    expect(file('Constitution').getByText(URL_C)).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(() => api.updateWebSettings({ sdd_speckit_constitution: '/srv/org/constitution.md' }));
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Set up Spec Kit…' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(
      await within(dialog.getByRole('listitem', { name: 'Constitution' })).findByText('/srv/org/constitution.md'),
    ).toBeTruthy();
  });

  test('an open Thread lists the org files too, from its own spec state', async () => {
    const { user } = await openSpec('#task=t3', 'setup-org');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Set up Spec Kit…' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(within(dialog.getByRole('listitem', { name: 'Constitution' })).getByText(URL_C)).toBeTruthy();
  });
});

describe('Settings → SDD', () => {
  const openSdd = async () => {
    history.replaceState(null, '', '/?spec=setup-org#settings');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const rendered = renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await rendered.user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
    await screen.findByRole('heading', { name: 'SDD' });
    return rendered;
  };

  test('shows the CLIs found and each org file with where it comes from; a refused value shows why', async () => {
    const { user } = await openSdd();
    expect(
      screen.getByText('Spec-driven development with the Spec Kit and OpenSpec CLIs installed on this machine.'),
    ).toBeTruthy();
    expect(screen.getByText('Found on this machine')).toBeTruthy();
    expect(screen.getByText('Spec Kit · OpenSpec')).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'Spec Kit setup defaults Used when UAM sets up Spec Kit in a Project' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'OpenSpec setup defaults Used when UAM sets up OpenSpec in a Project' }),
    ).toBeTruthy();
    const constitution = screen.getByRole('textbox', { name: 'Constitution' }) as HTMLInputElement;
    expect(constitution.value).toBe(URL_C);
    const form = within(constitution.closest('form')!);
    expect(form.getByText('Downloads at setup')).toBeTruthy();
    expect(form.getByText('.specify/memory/constitution.md')).toBeTruthy();
    const catalogs = within(screen.getByRole('textbox', { name: 'Extension catalogs' }).closest('form')!);
    expect(catalogs.getByText('Local file')).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'Project config' }) as HTMLInputElement).value).toBe(
      'https://git.corp.example/eng/standards/raw/openspec-config.yaml',
    );

    const save = vi.spyOn(api, 'updateWebSettings');
    await user.clear(constitution);
    await user.type(constitution, 'http://git.corp.example/c.md');
    expect(form.queryByText('Downloads at setup')).toBeNull();
    await user.click(form.getByRole('button', { name: 'Save Constitution' }));
    const refusal = await form.findByRole('alert');
    expect(refusal.textContent).toMatch(/sdd_speckit_constitution must be/);
    expect(constitution.getAttribute('aria-invalid')).toBe('true');
    await user.clear(constitution);
    expect(constitution.getAttribute('aria-invalid')).toBeNull();
    await user.type(constitution, '~/org/constitution.md');
    expect(form.getByText('Local file')).toBeTruthy();
    await user.click(form.getByRole('button', { name: 'Save Constitution' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ sdd_speckit_constitution: '~/org/constitution.md' }));
    await waitFor(() =>
      expect((form.getByRole('button', { name: 'Save Constitution' }) as HTMLButtonElement).disabled).toBe(true),
    );
    expect(constitution.value).toBe('~/org/constitution.md');
    // An empty value clears the default.
    await user.clear(constitution);
    await user.click(form.getByRole('button', { name: 'Save Constitution' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ sdd_speckit_constitution: '' }));

    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    await user.type(rail.getByRole('searchbox', { name: 'Find a setting' }), 'extension catalogs');
    expect(await screen.findByRole('option', { name: /Extension catalogs/ })).toBeTruthy();
  });

  test('a tool whose CLI is not found has no block; with neither there is no SDD page', async () => {
    const { mock } = await openSdd();
    const current = await api.webSettings();
    act(() => mock.broadcast('settings', { settings: { ...current, sdd_found: { speckit: false, openspec: true } } }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Constitution' })).toBeNull());
    expect(screen.getByText('OpenSpec', { selector: 'p' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Project config' })).toBeTruthy();
    act(() => mock.broadcast('settings', { settings: { ...current, sdd_found: { speckit: false, openspec: false } } }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'SDD', exact: true })).toBeNull());
    // The open page went away: Settings shows Features, not an empty pane.
    expect(await screen.findByRole('heading', { name: 'Features' })).toBeTruthy();
  });

  test('a service that finds neither CLI has no SDD page', async () => {
    renderApp('#settings');
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await screen.findByRole('button', { name: 'Projects & worktrees', exact: true });
    expect(screen.queryByRole('button', { name: 'SDD', exact: true })).toBeNull();
  });
});

describe('a draft’s answer', () => {
  test('Not now on a draft goes with its first message', async () => {
    const action = vi.spyOn(api, 'specAction');
    const { user } = await openSpec('#new=p1', 'offer');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
    await fill(user, composer(), 'Just a question');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(action).toHaveBeenCalledWith(window.location.hash.slice('#task='.length), { action: 'decline' });
  });

  test('a typed step command on an accepted draft goes as typed, not behind the first step', async () => {
    const { user, mock } = await openSpec('#new=p1', 'offer');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Use Spec Kit' }));
    await row('Spec steps');
    await fill(user, composer(), '/speckit-specify Add CSV export');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(prompts(mock)).toEqual(['/speckit-specify Add CSV export']);
  });

  test('/plan on an accepted draft runs the plan command with the task, not behind the first step', async () => {
    const { user, mock } = await openSpec('#new=p1', 'offer');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Use Spec Kit' }));
    await row('Spec steps');
    const fetch = vi.spyOn(window, 'fetch');
    await fill(user, composer(), '/plan Add CSV export');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const bodies = fetch.mock.calls.map(([, init]) => String(init?.body ?? ''));
    expect(bodies.some((b) => b.includes('/speckit-specify'))).toBe(false);
    expect(prompts(mock).some((t) => t.includes('/speckit-specify'))).toBe(false);
  });
});

/** Opens the composer's Tools on its Agent tab; null when the Agent tab is not there. */
async function agentTab(user: ReturnType<typeof renderApp>['user']) {
  await user.click(document.getElementById('composer-tools')!);
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  const tab = panel.queryByRole('tab', { name: 'Agent' });
  if (!tab) return null;
  await user.click(tab);
  return panel;
}

const offers = (panel: ReturnType<typeof within>) => panel.queryByRole('region', { name: 'Spec Kit and OpenSpec' });

describe('Not now on the setup offer', () => {
  test('a draft keeps it and sends it with the first message; the new Thread stays without the offer', async () => {
    const action = vi.spyOn(api, 'specAction');
    const dismiss = vi.spyOn(api, 'dismissSpecSetup');
    const { user } = await openSpec('#new=p1', 'setup');
    const offer = await row('Spec tools');
    expect(offer.getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Not now',
      'Not in this Project',
      'Set up Spec Kit…',
    ]);
    await user.click(offer.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
    expect(action).not.toHaveBeenCalled();
    await fill(user, composer(), 'Just a question');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const id = window.location.hash.slice('#task='.length);
    expect(action).toHaveBeenCalledWith(id, { action: 'decline' });
    expect(dismiss).not.toHaveBeenCalled();
    expect((await api.spec(id)).thread?.mode).toBe('declined');
    expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull();
  });

  test('an open Thread saves it for this Thread only', async () => {
    const action = vi.spyOn(api, 'specAction');
    const dismiss = vi.spyOn(api, 'dismissSpecSetup');
    const { user } = await openSpec('#task=t3', 'setup');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Not now' }));
    expect(action).toHaveBeenCalledWith('t3', { action: 'decline' });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
    expect(dismiss).not.toHaveBeenCalled();
    expect((await api.projectSpec('p1')).setup_dismissed).toBe(false);
  });
});

describe('offering again from Tools', () => {
  test('the Agent tab has no Spec Kit and OpenSpec section while nothing is turned off', async () => {
    const { user } = await openSpec('#task=t3', 'setup');
    await row('Spec tools');
    const panel = await agentTab(user);
    // The Thread's custom agents give it the Agent tab; the tab ends without the section.
    expect(panel?.getByRole('tab', { name: 'Agent' }).getAttribute('aria-selected')).toBe('true');
    expect(offers(panel!)).toBeNull();
  });

  test('a Thread’s Not now: Offer again brings the notice back in this Thread', async () => {
    const action = vi.spyOn(api, 'specAction');
    const { user } = await openSpec('#task=t3', 'offer');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
    const section = within(offers((await agentTab(user))!)!);
    expect(section.getByText('Spec Kit in this Thread')).toBeTruthy();
    expect(section.getByText('Declined: you chose Not now')).toBeTruthy();
    expect(section.queryByText(/^Setup offer/)).toBeNull();
    await user.click(section.getByRole('button', { name: 'Offer Spec Kit in this Thread again' }));
    expect(action).toHaveBeenLastCalledWith('t3', { action: 'reoffer' });
    expect(await screen.findByText('This Project uses Spec Kit.')).toBeTruthy();
    await waitFor(() => expect(offers(within(screen.getByRole('dialog', { name: 'Tools' })))).toBeNull());
  });

  test('a draft’s Not now on the setup offer: Offer again brings it back, with nothing sent', async () => {
    const action = vi.spyOn(api, 'specAction');
    const { user } = await openSpec('#new=p1', 'setup');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
    const section = within(offers((await agentTab(user))!)!);
    expect(section.getByText('Spec Kit in this Thread')).toBeTruthy();
    await user.click(section.getByRole('button', { name: 'Offer Spec Kit in this Thread again' }));
    expect(await screen.findByText('Spec Kit is installed on this machine.')).toBeTruthy();
    expect(action).not.toHaveBeenCalled();
  });

  test('a Project’s Not in this Project: Offer again brings the setup offer back for its Threads', async () => {
    const offer = vi.spyOn(api, 'offerSpecSetup');
    const { user } = await openSpec('#task=t3', 'setup');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Not in this Project' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
    const section = within(offers((await agentTab(user))!)!);
    expect(section.getByText('Setup offer · unified-agent-manager')).toBeTruthy();
    expect(section.getByText('Hidden: you chose Not in this Project')).toBeTruthy();
    expect(section.queryByText(/in this Thread$/)).toBeNull();
    await user.click(section.getByRole('button', { name: 'Offer Setup offer · unified-agent-manager again' }));
    expect(offer).toHaveBeenCalledWith('p1');
    expect(await screen.findByText('Spec Kit is installed on this machine.')).toBeTruthy();
    expect((await api.projectSpec('p1')).setup_dismissed).toBe(false);
  });
});

describe('offering again: focus, both rows and read-only Threads', () => {
  test('without custom agents the Agent tab goes with its last offer, and focus moves to the shown tab', async () => {
    vi.spyOn(api, 'taskAgents').mockResolvedValue({ agents: [] } as unknown as Awaited<
      ReturnType<typeof api.taskAgents>
    >);
    const { user } = await openSpec('#task=t3', 'offer');
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
    const panel = (await agentTab(user))!;
    await user.click(panel.getByRole('button', { name: 'Offer Spec Kit in this Thread again' }));
    expect(await screen.findByText('This Project uses Spec Kit.')).toBeTruthy();
    await waitFor(() => expect(panel.queryByRole('tab', { name: 'Agent' })).toBeNull());
    await waitFor(() => {
      const focused = document.activeElement as HTMLElement;
      expect(focused.getAttribute('role')).toBe('tab');
      expect(focused.getAttribute('aria-selected')).toBe('true');
    });
  });

  test('both rows: each Offer again leaves focus on what remains', async () => {
    const { user } = await openSpec('#task=t3', 'setup');
    await api.specAction('t3', { action: 'decline' });
    await user.click((await row('Spec tools')).getByRole('button', { name: 'Not in this Project' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec tools' })).toBeNull());
    const section = within(offers((await agentTab(user))!)!);
    const project = 'Offer Setup offer · unified-agent-manager again';
    await user.click(section.getByRole('button', { name: 'Offer Spec Kit in this Thread again' }));
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe(project));
    await user.click(section.getByRole('button', { name: project }));
    expect(await screen.findByText('Spec Kit is installed on this machine.')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-selected')).toBe('true'));
    expect(document.activeElement?.textContent).toBe('Agent');
  });

  test('a settled Thread shows no Offer again', async () => {
    const { user } = await openSpec('#task=t11', 'setup', false);
    await waitFor(() => expect(document.getElementById('composer-tools')).toBeTruthy());
    await api.specAction('t11', { action: 'decline' });
    await api.dismissSpecSetup('p1');
    // Away and back, so the Thread reads its state again.
    const read = vi.spyOn(api, 'spec');
    window.location.hash = '#task=t3';
    await waitFor(() => expect(read).toHaveBeenCalledWith('t3', expect.anything()));
    window.location.hash = '#task=t11';
    await waitFor(() => expect(read).toHaveBeenCalledWith('t11', expect.anything()));
    expect((await api.spec('t11')).thread?.mode).toBe('declined');
    await new Promise((r) => setTimeout(r, 50));
    const panel = await agentTab(user);
    if (panel) expect(offers(panel)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Offer .* again$/ })).toBeNull();
  });
});

describe('reading the state', () => {
  test('a read that started before an action never replaces the action’s answer', async () => {
    const { user, mock } = await openSpec('#task=t3', 'clarify');
    await row('Spec steps');
    const stale = await api.spec('t3');
    const slow = deferred<SpecState>();
    const read = vi.spyOn(api, 'spec').mockReturnValue(slow.promise);
    // The Thread's workdir moves: the state is read again, and that read is slow.
    const t3 = mockData.seed().tasks.find((t) => t.id === 't3')!;
    mock.broadcast('session', { session: { ...t3, workdir: '/elsewhere' } });
    await waitFor(() => expect(read).toHaveBeenCalled());
    await user.click((await row('Spec steps')).getByRole('button', { name: 'Skip to Plan' }));
    const plan = 'Plan, step 4 of 8. Show the steps';
    expect(await screen.findByRole('button', { name: plan })).toBeTruthy();
    slow.resolve(stale);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('button', { name: plan })).toBeTruthy();
  });

  test('a moved workdir reads the state again', async () => {
    const { mock } = await openSpec('#task=t3', 'clarify');
    await row('Spec steps');
    const read = vi.spyOn(api, 'spec');
    const t3 = mockData.seed().tasks.find((t) => t.id === 't3')!;
    mock.broadcast('session', { session: { ...t3, workdir: '/elsewhere' } });
    await waitFor(() => expect(read).toHaveBeenCalledWith('t3', expect.anything()));
  });

  test('a subagent or background task that ends after the turn reads the state again', async () => {
    const { mock } = await openSpec('#task=t3', 'implement');
    await row('Spec steps');
    const t3 = { ...mockData.seed().tasks.find((t) => t.id === 't3')!, state: 'completed' as const };
    for (const extra of [{ subagents_running: 1 }, { background_tasks_running: 1 }]) {
      act(() => mock.broadcast('session', { session: { ...t3, ...extra } }));
      await new Promise((r) => setTimeout(r, 50));
      const read = vi.spyOn(api, 'spec');
      act(() => mock.broadcast('session', { session: t3 }));
      await waitFor(() => expect(read).toHaveBeenCalledWith('t3', expect.anything()));
      read.mockRestore();
    }
  });

  test('with the switch off, nothing is read', async () => {
    const seeded = mockData.seed();
    seeded.settings = { ...seeded.settings, spec_tools: false };
    vi.spyOn(mockData, 'seed').mockReturnValue(seeded);
    const read = vi.spyOn(api, 'spec');
    await openSpec('#task=t3', 'clarify');
    await new Promise((r) => setTimeout(r, 100));
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: /^Spec / })).toBeNull();
  });

  test('a service without the routes is asked once per Thread, not on every refresh', async () => {
    const read = vi.spyOn(api, 'spec');
    const { user } = await openSpec('#task=t3', 'none');
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await fill(user, composer(), 'hello');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('button', { name: /^Stop/ }, { timeout: 4000 });
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Stop/ })).toBeNull(), { timeout: 8000 });
    expect(read).toHaveBeenCalledTimes(1);
  }, 15_000);

  test('Check again on a draft says it is checking, and says why it failed', async () => {
    const { user } = await openSpec('#new=p1', 'cli_missing');
    const warning = await row('Spec tools');
    const slow = deferred<SpecState>();
    vi.spyOn(api, 'projectSpec').mockReturnValue(slow.promise);
    const check = warning.getByRole('button', { name: 'Check again' }) as HTMLButtonElement;
    await user.click(check);
    await waitFor(() => expect(check.disabled).toBe(true));
    slow.reject(new ApiError(500, 'the folder cannot be read'));
    expect(await warning.findByRole('alert')).toBeTruthy();
    expect(warning.getByRole('alert').textContent).toMatch(/the folder cannot be read/);
  });
});

describe('the steps', () => {
  test('Skip to Plan skips Clarify, and the row moves on to Plan', async () => {
    const skip = vi.spyOn(api, 'specAction');
    const { user } = await openSpec('#task=t3', 'clarify');
    await user.click((await row('Spec steps')).getByRole('button', { name: 'Skip to Plan' }));
    expect(skip).toHaveBeenCalledWith('t3', { action: 'skip', step: 'clarify' });
    const steps = await row('Spec steps');
    expect(await steps.findByRole('button', { name: 'Run Plan' })).toBeTruthy();
    expect(steps.queryByRole('button', { name: /^Skip to/ })).toBeNull();
  });

  test('the step row and the Feature panel: blocker, Skip to, open questions, files and Run', async () => {
    const { user, mock } = await openSpec('#task=t3', 'clarify');
    const steps = await row('Spec steps');
    expect(steps.getByText('2 clarifications open')).toBeTruthy();
    expect(document.querySelectorAll('[data-spec-dots] > span')).toHaveLength(8);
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
    expect(within(foot).getByRole('button', { name: 'Skip to Plan' })).toBeTruthy();
    await user.click(within(foot).getByRole('button', { name: 'Run Clarify' }));
    await waitFor(() => expect(prompts(mock)).toEqual(['/speckit-clarify']));
  });

  test('a feature with no next step offers no Run or Skip, in the row or the panel', async () => {
    const read = api.spec.bind(api);
    vi.spyOn(api, 'spec').mockImplementation(async (id, signal) => {
      const s = await read(id, signal);
      if (!s.feature) return s;
      const { next: _, ...feature } = s.feature;
      return { ...s, feature };
    });
    const { user } = await openSpec('#task=t3', 'clarify');
    const steps = await row('Spec steps');
    await waitFor(() => expect(steps.queryByRole('button', { name: /^(Run|Skip)/ })).toBeNull());
    await user.click(steps.getByRole('button', { name: 'Clarify, step 3 of 8. Show the steps' }));
    await screen.findByRole('region', { name: "The feature's steps" });
    expect(within(screen.getByText('step 3 of 8').parentElement!).queryAllByRole('button')).toEqual([]);
  });

  test('an OpenSpec step sends the command the service gave, with the change it names', async () => {
    stepNotRunning();
    const { user, mock } = await openSpec('#task=t3', 'openspec-apply');
    const steps = await row('Spec steps');
    expect(steps.queryByRole('button', { name: /^Skip/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'OpenSpec: Apply · 5/9' }));
    const foot = (await screen.findByText('step 5 of 6')).parentElement!;
    await fill(user, composer(), 'Start with the endpoint');
    await user.click(within(foot).getByRole('button', { name: 'Run Apply' }));
    await waitFor(() =>
      expect(prompts(mock)).toEqual(['/openspec-apply-change add-csv-export Start with the endpoint']),
    );
  });

  test('Run from the panel while a question waits sends nothing, and the panel’s Run and Skip wait', async () => {
    stepNotRunning();
    const { user, mock } = await openSpec('#task=t16', 'clarify', false);
    await row('Spec steps');
    await user.click(screen.getByRole('button', { name: 'Spec Kit: Clarify · 3/8' }));
    const foot = (await screen.findByText('step 3 of 8')).parentElement!;
    await fill(user, composer(), 'ISO dates');
    const run = within(foot).getByRole('button', { name: 'Run Clarify' }) as HTMLButtonElement;
    await user.click(run);
    await new Promise((r) => setTimeout(r, 100));
    expect(mock.received.filter((r) => r.route === 'answer' || r.route === 'prompt')).toEqual([]);
    expect(run.disabled).toBe(true);
    expect((within(foot).getByRole('button', { name: 'Skip to Plan' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('a second Run before the turn shows as working sends nothing more', async () => {
    const prompt = vi
      .spyOn(api, 'prompt')
      .mockResolvedValue({ request_id: 'r1', status: 'accepted', time: new Date().toISOString() });
    const { user } = await openSpec('#task=t3', 'clarify');
    const steps = await row('Spec steps');
    await user.click(steps.getByRole('button', { name: 'Run Clarify' }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await user.click(steps.getByRole('button', { name: 'Run Clarify' }));
    await new Promise((r) => setTimeout(r, 100));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect((steps.getByRole('button', { name: 'Run Clarify' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test('Run and Skip wait while the Thread works after its turn, with or without a step running', async () => {
    const { user, mock } = await openSpec('#task=t3', 'clarify');
    const steps = await row('Spec steps');
    await user.click(screen.getByRole('button', { name: 'Spec Kit: Clarify · 3/8' }));
    const foot = (await screen.findByText('step 3 of 8')).parentElement!;
    const buttons = () =>
      [
        // The panel is a modal sheet at this width, which hides the row from the accessibility tree.
        steps.getByRole('button', { name: 'Run Clarify', hidden: true }),
        steps.getByRole('button', { name: 'Skip to Plan', hidden: true }),
        within(foot).getByRole('button', { name: 'Run Clarify' }),
        within(foot).getByRole('button', { name: 'Skip to Plan' }),
      ] as HTMLButtonElement[];
    await waitFor(() => expect(buttons().map((b) => b.disabled)).toEqual([false, false, false, false]));
    const t3 = { ...mockData.seed().tasks.find((t) => t.id === 't3')!, state: 'completed' as const };
    const session = (extra: object) => () => mock.broadcast('session', { session: { ...t3, ...extra } });
    const queue =
      (queue: object[], paused = false) =>
      () =>
        mock.broadcast('queue', { session_id: 't3', queue, paused });
    const child = (extra: object) => () =>
      mock.broadcast('session', { session: { ...t3, id: 'c1', title: 'Child', spawned_by: 't3', ...extra } });
    const queued = { request_id: 'q1', text: 'next', queued_at: new Date().toISOString() };
    const objective = { id: 1, objective: 'Ship it', status: 'active' as const, turn_count: 1 };
    const autopilot = (known: boolean) => ({ execution: { known, mode: 'autopilot', objective } });
    const cases: [string, () => void, () => void][] = [
      ['a subagent', session({ subagents_running: 1 }), session({})],
      ['a background task', session({ background_tasks_running: 1 }), session({})],
      ['a compaction', session({ compacting: true }), session({})],
      ['a queued message', queue([queued]), queue([])],
      ['an objective', session({ open: true, ...autopilot(true) }), session({})],
      ['a working child', child({ state: 'working' }), child({ open: false, ...autopilot(false) })],
    ];
    const enabled = async (name: string) =>
      waitFor(() => expect([name, ...buttons().map((b) => b.disabled)]).toEqual([name, false, false, false, false]));
    for (const [name, start, end] of cases) {
      act(start);
      await waitFor(() => expect([name, ...buttons().map((b) => b.disabled)]).toEqual([name, true, true, true, true]));
      act(end);
      await enabled(name);
    }
    // Nothing works in these, so the steps stay enabled.
    const idle: [string, () => void][] = [
      ['a finished child in Autopilot', child({ open: false, ...autopilot(false) })],
      ['a closed Thread’s objective', session({ open: false, ...autopilot(false) })],
      ['a paused queue', queue([queued], true)],
    ];
    for (const [name, start] of idle) {
      act(start);
      await new Promise((r) => setTimeout(r, 50));
      await enabled(name);
    }
  });

  test('a file in the panel opens in the Files preview, which takes the panel’s place', async () => {
    const { user } = await openSpec('#task=t3', 'clarify');
    await user.click(await screen.findByRole('button', { name: 'Spec Kit: Clarify · 3/8' }));
    const panel = within(await screen.findByRole('region', { name: "The feature's steps" }));
    await user.click(panel.getAllByRole('button', { name: 'spec.md' })[0]);
    await waitFor(() => expect(screen.queryByRole('region', { name: "The feature's steps" })).toBeNull());
    expect(await screen.findByRole('dialog', { name: 'Preview spec.md' })).toBeTruthy();
    // Below 1280px the preview is a modal sheet, which hides the header from the accessibility tree once it opens.
    const header = screen.getByRole('button', { name: 'Spec Kit: Clarify · 3/8', hidden: true });
    expect(header.getAttribute('aria-pressed')).toBe('false');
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

  test('a made-up step keeps its text; a shortened message still shows the badge', async () => {
    const items: Item[] = [
      { id: 'u1', kind: 'user', time: '2026-12-17T00:00:00Z', text: '/speckit-foo bar' },
      {
        id: 'u2',
        kind: 'user',
        time: '2026-12-17T00:00:01Z',
        text: '/speckit-specify A long description\n[truncated by uam]',
        clipped: true,
      },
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
    expect(screen.queryByTitle('/speckit-foo')).toBeNull();
    expect(screen.getByText('/speckit-foo bar')).toBeTruthy();
    expect(screen.getByTitle('/speckit-specify').textContent).toBe('Spec Kit·, Specify');
    expect(screen.getByText(/A long description/)).toBeTruthy();
  });
});

describe('Settings', () => {
  const patched = (fetch: { mock: { calls: Parameters<typeof window.fetch>[] } }, body: string) =>
    fetch.mock.calls.some(([u, init]) => u === '/api/settings' && init?.method === 'PATCH' && init.body === body);

  test('Spec-driven development is on by default in Features, picks its workflows, and off hides SDD but stays found', async () => {
    history.replaceState(null, '', '/?spec=setup-org#settings');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user } = renderApp();
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
    expect(await screen.findByRole('textbox', { name: 'Constitution' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Project config' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Features', exact: true }));
    const features = within(await screen.findByRole('region', { name: 'Features' }));
    const toggle = features.getByRole('switch', { name: 'Spec-driven development' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    const workflows = within(features.getByRole('radiogroup', { name: 'SDD workflows' }));
    expect(workflows.getByRole('radio', { name: 'Both' }).getAttribute('aria-checked')).toBe('true');
    const fetch = vi.spyOn(window, 'fetch');
    await user.click(workflows.getByRole('radio', { name: 'OpenSpec' }));
    await waitFor(() => expect(patched(fetch, '{"speckit_enabled":false,"openspec_enabled":true}')).toBe(true));
    // Only the chosen workflow's settings show; the CLIs found stay listed.
    await user.click(features.getByRole('button', { name: 'SDD settings' }));
    expect(await screen.findByRole('textbox', { name: 'Project config' })).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Constitution' })).toBeNull();
    expect(screen.getByText('Spec Kit · OpenSpec')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Features', exact: true }));
    await user.click(toggle);
    await waitFor(() => expect(patched(fetch, '{"spec_tools":false}')).toBe(true));
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(features.queryByRole('radiogroup', { name: 'SDD workflows' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'SDD', exact: true })).toBeNull();
    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    await user.type(rail.getByRole('searchbox', { name: 'Find a setting' }), 'openspec');
    expect(await screen.findByRole('option', { name: /Features.*Spec-driven development/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /OpenSpec project config/ })).toBeNull();
    await user.clear(rail.getByRole('searchbox', { name: 'Find a setting' }));
    // Turned on again, the workflow chosen before is kept.
    await user.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(
      within(features.getByRole('radiogroup', { name: 'SDD workflows' }))
        .getByRole('radio', { name: 'OpenSpec' })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });
});
