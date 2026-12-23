// The text sent with a setup's first step (q1 A): its defaults in Settings → SDD, one per tool for existing code and
// for a new project, and the setup dialog's editable box, driven through the mock (src/mock/spec.ts, install.ts).
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, DEFAULT_SDD_FIRST, type Item } from '../../src/api';
import { Transcript } from '../../src/components/Transcript';
import { composer, log, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

const SK = DEFAULT_SDD_FIRST.speckit_existing;
const OS = DEFAULT_SDD_FIRST.openspec_existing;

async function openSdd(scenario = 'setup-org') {
  history.replaceState(null, '', `/?spec=${scenario}#settings`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  // The first test of a file loads the Settings view's code cold, which a loaded runner can take seconds over.
  await screen.findByRole('heading', { level: 1, name: 'Settings' }, { timeout: 15_000 });
  await rendered.user.click(await screen.findByRole('button', { name: 'SDD', exact: true }));
  await screen.findByRole('heading', { name: 'SDD' });
  return rendered;
}

/** A tool's setup defaults block in SDD. */
const block = (title: RegExp) => within(screen.getByRole('region', { name: title }));
const field = (b: ReturnType<typeof block>, label: string) =>
  b.getByRole('textbox', { name: label }) as HTMLTextAreaElement;
const form = (el: HTMLElement) => within(el.closest('form')!);

/** The setup dialog of a new Thread's draft in p1, under `scenario`. */
async function openSetup(scenario = 'setup-org', choose = 'Set up Spec Kit…', before?: () => Promise<unknown>) {
  history.replaceState(null, '', `/?spec=${scenario}#new=p1`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  await before?.();
  await rendered.user.click(await screen.findByRole('button', { name: choose }));
  const dialog = within(await screen.findByRole('dialog'));
  return { ...rendered, dialog };
}

const prompts = (mock: ReturnType<typeof renderApp>['mock']) =>
  mock.received.filter((r) => r.route === 'prompt').map((r) => String(r.body.text));

describe('Settings → SDD first-step texts', () => {
  test('each tool has its two texts with the defaults; Save, Reset to default and an empty text', async () => {
    const save = vi.spyOn(api, 'updateWebSettings');
    const { user } = await openSdd();
    const sk = block(/^Spec Kit setup defaults/);
    const existing = field(sk, 'First step for existing code');
    expect(existing.value).toBe(SK);
    expect(form(existing).getByText(/Sent with Spec Kit's Constitution step/)).toBeTruthy();
    expect(
      form(existing).queryByRole('button', { name: 'Reset Spec Kit first step for existing code to default' }),
    ).toBeNull();
    const fresh = field(sk, 'First step for a new project');
    expect(fresh.value).toBe('');
    expect(fresh.placeholder).toBe("Empty: Copilot asks for the project's principles");
    const os = block(/^OpenSpec setup defaults/);
    expect(field(os, 'First step for existing code').value).toBe(OS);
    expect(field(os, 'First step for a new project').value).toBe('');

    // An edit saves with Save; the saved text is not the default, so Reset to default shows.
    await user.clear(existing);
    await user.type(existing, 'Keep the public API.{Enter}Run make test.');
    await user.click(form(existing).getByRole('button', { name: 'Save Spec Kit first step for existing code' }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({ sdd_speckit_first_existing: 'Keep the public API.\nRun make test.' }),
    );
    const reset = await form(existing).findByRole('button', {
      name: 'Reset Spec Kit first step for existing code to default',
    });
    await user.click(reset);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ sdd_first_reset: ['speckit_existing'] }));
    await waitFor(() => expect(existing.value).toBe(SK));
    expect(
      form(existing).queryByRole('button', { name: 'Reset Spec Kit first step for existing code to default' }),
    ).toBeNull();

    // An empty text is kept as none: the step goes alone, and the default does not come back.
    await user.clear(existing);
    await user.click(form(existing).getByRole('button', { name: 'Save Spec Kit first step for existing code' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ sdd_speckit_first_existing: '' }));
    expect((await api.webSettings()).sdd_speckit_first_existing).toBe('');
    expect(
      await form(existing).findByRole('button', { name: 'Reset Spec Kit first step for existing code to default' }),
    ).toBeTruthy();
    expect(existing.value).toBe('');

    // A text the service refuses shows its reason under the field.
    await user.type(fresh, 'Bell\u0007');
    await user.click(form(fresh).getByRole('button', { name: 'Save Spec Kit first step for a new project' }));
    const refused = await form(fresh).findByRole('alert');
    expect(refused.textContent).toMatch(/sdd_speckit_first_new must be text/);
    expect(fresh.getAttribute('aria-invalid')).toBe('true');

    const rail = within(screen.getByRole('navigation', { name: 'Settings sections' }));
    await user.type(rail.getByRole('searchbox', { name: 'Find a setting' }), 'first step');
    expect(await screen.findByRole('option', { name: /Spec Kit first step for existing code/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /OpenSpec first step for a new project/ })).toBeTruthy();
  });

  test('a reset the service refuses says why and keeps the text; a second press sends once', async () => {
    const { user } = await openSdd();
    const existing = field(block(/^Spec Kit setup defaults/), 'First step for existing code');
    await user.clear(existing);
    await user.type(existing, 'Keep the public API.');
    const save = vi.spyOn(api, 'updateWebSettings');
    const saveButton = form(existing).getByRole('button', { name: 'Save Spec Kit first step for existing code' });
    fireEvent.click(saveButton);
    fireEvent.click(saveButton);
    const reset = await form(existing).findByRole('button', {
      name: 'Reset Spec Kit first step for existing code to default',
    });
    expect(save).toHaveBeenCalledTimes(1);
    save.mockRejectedValueOnce(new ApiError(500, 'settings file is read-only'));
    fireEvent.click(reset);
    fireEvent.click(reset);
    expect((await form(existing).findByRole('alert')).textContent).toMatch(/settings file is read-only/);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ sdd_first_reset: ['speckit_existing'] });
    expect(existing.value).toBe('Keep the public API.');
    expect((await api.webSettings()).sdd_speckit_first_existing).toBe('Keep the public API.');
  });

  test('a service without the texts shows no fields', async () => {
    const { mock } = await openSdd();
    await screen.findAllByRole('textbox', { name: 'First step for existing code' });
    const {
      sdd_speckit_first_existing: _a,
      sdd_speckit_first_new: _b,
      sdd_openspec_first_existing: _c,
      sdd_openspec_first_new: _d,
      ...older
    } = await api.webSettings();
    act(() => mock.broadcast('settings', { settings: older }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: /^First step/ })).toBeNull());
    expect(screen.getByRole('textbox', { name: 'Constitution' })).toBeTruthy();
  });
});

describe('the setup dialog’s first step', () => {
  test('existing code starts from Settings; an edit is for this setup only and goes with the step', async () => {
    const { user, dialog, mock } = await openSetup();
    expect(dialog.getByText('Existing code')).toBeTruthy();
    const box = dialog.getByRole('textbox', { name: 'First step after setup' }) as HTMLTextAreaElement;
    expect(box.value).toBe(SK);
    expect(dialog.getByText('From Settings')).toBeTruthy();
    expect(dialog.getByText('Sends /speckit-constitution with this text')).toBeTruthy();
    await user.clear(box);
    expect(dialog.queryByText('From Settings')).toBeNull();
    expect(dialog.getByText('Sends /speckit-constitution alone')).toBeTruthy();
    await user.type(box, '  Keep the public API.{Enter}Run make test.  ');
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(prompts(mock)).toEqual(['/speckit-constitution Keep the public API.\nRun make test.']);
    // Settings keeps its text.
    expect((await api.webSettings()).sdd_speckit_first_existing).toBe(SK);
  });

  test('an edit is gone when the dialog opens again, and kept when an org file stops the setup', async () => {
    const { user, dialog } = await openSetup('setup-org-error');
    const box = () => screen.getByRole('textbox', { name: 'First step after setup' }) as HTMLTextAreaElement;
    await user.clear(box());
    await user.type(box(), 'Only this time');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Set up Spec Kit…' }));
    await screen.findByRole('dialog');
    expect(box().value).toBe(SK);
    await user.clear(box());
    await user.type(box(), 'Only this time');
    await user.click(screen.getByRole('button', { name: 'Set up and start' }));
    // The org file stops it; the dialog comes back with the edit.
    expect(await screen.findByText('Not reachable')).toBeTruthy();
    expect(box().value).toBe('Only this time');
  });

  test.each([
    ['a leading slash', '/speckit-plan Skip ahead'],
    ['a newline and a slash', 'Keep the public API.\n/speckit-implement'],
  ])('a text with %s stays the step’s words, never a second command', async (_, text) => {
    const { user, dialog, mock } = await openSetup();
    const box = dialog.getByRole('textbox', { name: 'First step after setup' });
    await user.clear(box);
    // Typed as one value: a typed slash at the start would open the composer's picker in a real box, not this one.
    fireEvent.change(box, { target: { value: text } });
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(prompts(mock)).toEqual([`/speckit-constitution ${text}`]);
    await screen.findByRole('log');
    const badges = await log().findAllByTitle(/^\/speckit-/);
    expect(badges.map((b) => b.getAttribute('title'))).toEqual(['/speckit-constitution']);
    expect(log().getByText(text.split('\n').at(-1)!, { exact: false })).toBeTruthy();
  });

  test('an explicit empty text sends the step alone', async () => {
    const { user, dialog, mock } = await openSetup('setup-org', 'Set up Spec Kit…', () =>
      api.updateWebSettings({ sdd_speckit_first_existing: '' }),
    );
    const box = dialog.getByRole('textbox', { name: 'First step after setup' }) as HTMLTextAreaElement;
    expect(box.value).toBe('');
    expect(dialog.getByText('From Settings')).toBeTruthy();
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(prompts(mock)).toEqual(['/speckit-constitution']);
  });

  test('a new project uses the new-project text', async () => {
    history.replaceState(null, '', '/?spec=setup#new=p1');
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { user, mock } = renderApp();
    await waitFor(() => expect(composer()?.disabled).toBe(false));
    const current = await api.webSettings();
    act(() =>
      mock.broadcast('settings', {
        settings: { ...current, sdd_speckit_first_existing: SK, sdd_speckit_first_new: 'Start from our template.' },
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Set up Spec Kit…' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('New project')).toBeTruthy();
    expect((dialog.getByRole('textbox', { name: 'First step after setup' }) as HTMLTextAreaElement).value).toBe(
      'Start from our template.',
    );
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(prompts(mock)).toEqual(['/speckit-constitution Start from our template.']));
  });

  test('OpenSpec with no Settings text sends Explore alone until text is typed', async () => {
    const { user, mock } = await openSetup('setup-both', 'Set up OpenSpec…');
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Sends /openspec-explore alone')).toBeTruthy();
    const box = dialog.getByRole('textbox', { name: 'First step after setup' });
    await user.type(box, OS);
    await user.click(dialog.getByRole('button', { name: 'Set up and start' }));
    await waitFor(() => expect(prompts(mock)).toEqual([`/openspec-explore ${OS}`]));
  });
});

describe('the transcript', () => {
  test('a first step with several lines shows them after its badge', () => {
    const items: Item[] = [
      {
        id: 'u1',
        kind: 'user',
        time: '2026-12-18T00:00:00Z',
        text: '/speckit-constitution Keep the public API.\nRun make test.\n\nReuse current dependencies.',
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
    const badge = screen.getByTitle('/speckit-constitution');
    expect(badge.textContent).toBe('Spec Kit·, Constitution');
    const message = badge.parentElement!;
    expect(message.textContent).not.toMatch(/\/speckit-constitution/);
    expect(message.querySelector('br')).not.toBeNull();
    expect(within(message).getByText(/Keep the public API\./)).toBeTruthy();
    expect(within(message).getByText('Reuse current dependencies.')).toBeTruthy();
  });
});
