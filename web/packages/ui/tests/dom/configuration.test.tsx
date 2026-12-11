import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { api, ApiError, type ConfigurationKind } from '../../src/api';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { ConfigurationSettings } from '../../src/components/ConfigurationSettings';
import { SettingsView } from '../../src/components/Settings';
import { FieldHelpProvider, SectionActionSlot } from '../../src/components/TaskDefaults';
import { TaskList } from '../../src/components/taskActions';
import { seed } from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { fill, openTask, sidebar, type User } from './render';

/** The Settings page alone over the mock service, without the rest of the app; a saved setting (Terminal) flows back in. */
function Settings() {
  const [fixture] = useState(seed);
  const [settings, setSettings] = useState(fixture.settings);
  const context: AppContextValue = {
    meta: fixture.meta,
    metaError: null,
    loaded: true,
    settings,
    dispatch: (a) => {
      if (a.type === 'settings') setSettings(a.settings);
    },
    narrow: false,
    usage: null,
    refreshMeta: () => {},
  };
  return (
    <AppContext.Provider value={context}>
      <TaskList.Provider value={{ sessions: [], projects: fixture.projects, openTask: () => {} }}>
        <SettingsView onClose={() => {}} />
      </TaskList.Provider>
    </AppContext.Provider>
  );
}

/** One kind's card as Settings shows it (a section named by its heading, with the slot its Add button goes in), alone. */
function Card({ title }: Readonly<{ title: string }>) {
  const [fixture] = useState(seed);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [scope, setScope] = useState('');
  const context: AppContextValue = {
    meta: fixture.meta,
    metaError: null,
    loaded: true,
    settings: fixture.settings,
    dispatch: () => {},
    narrow: false,
    usage: null,
    refreshMeta: () => {},
  };
  return (
    <AppContext.Provider value={context}>
      <FieldHelpProvider>
        <section aria-labelledby="card-title">
          <h2 id="card-title">{title}</h2>
          <div ref={setSlot} />
          <SectionActionSlot value={slot}>
            <ConfigurationSettings
              kind={title.toLowerCase() as ConfigurationKind}
              projects={fixture.projects}
              terminal={!!fixture.settings.terminal}
              scope={scope}
              onScope={setScope}
              onHold={() => {}}
            />
          </SectionActionSlot>
        </section>
      </FieldHelpProvider>
    </AppContext.Provider>
  );
}

function renderSettings() {
  install();
  return { user: userEvent.setup(), ...render(<Settings />) };
}

/** Opens one kind's card on its own; `inSettings` opens it on the whole Settings page instead, for moving between its pages. */
async function open(kind: string, inSettings = false) {
  install();
  const user = userEvent.setup();
  const view = render(inSettings ? <Settings /> : <Card title={kind} />);
  if (inSettings) await user.click(await screen.findByRole('button', { name: kind, exact: true }));
  const card = within(await screen.findByRole('region', { name: kind, exact: true }));
  await card.findByRole('group', { name: /in this scope/ });
  return { user, ...view, card };
}

type Within = ReturnType<typeof within>;

/** Opens an item card's reader by the card's name ("View agent reviewer") and returns the reader. */
async function openCard(user: User, card: Within, name: string) {
  await user.click(card.getByRole('button', { name }));
  return within(await screen.findByRole('dialog', { name: name.replace(/^View /, '') }));
}

/** Presses an action in a card's reader that closes it (Edit, Add): the form opens once the reader has gone. */
async function editCard(user: User, card: Within, name: string, action = 'Edit') {
  const reader = await openCard(user, card, name);
  await user.click(reader.getByRole('button', { name: action, exact: true }));
  await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
}

/** Waits until no reader or confirmation is open. */
const settled = () => waitFor(() => expect(document.querySelector('[role="dialog"], [role="alertdialog"]')).toBeNull());

describe('native configuration', () => {
  test('native configuration guidance opens beside its reference link', async () => {
    const { user, card } = await open('Skills');
    expect(card.getByRole('link', { name: 'Native skills reference' }).getAttribute('href')).toContain(
      'skill-frontmatter-fields',
    );
    expect(document.querySelector('[data-popup="tooltip"]')).toBeNull();
    await user.click(card.getByRole('button', { name: 'About skill configuration' }));
    await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')).not.toBeNull());
    const tip = document.querySelector<HTMLElement>('[data-popup="tooltip"]')!;
    expect(tip.textContent).toContain('Advanced documents support the full native format');
    expect(tip.textContent).toContain('A running thread keeps its current configuration.');
    expect(within(tip).queryByRole('link')).toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[data-popup="tooltip"]')).toBeNull());
  });

  test.each([
    { kind: 'agents', tab: 'Agents', action: 'View agent reviewer' },
    { kind: 'skills', tab: 'Skills', action: 'View skill release-check' },
    { kind: 'hooks', tab: 'Hooks', action: 'View hook file audit' },
    { kind: 'instructions', tab: 'Instructions', action: 'View copilot-instructions.md' },
  ] as const)(
    'reads imported $kind with Terminal off and keeps the exact source without mutations',
    async ({ kind, tab, action }) => {
      const original = api.configuration;
      let expected = '';
      let name = '';
      let path = '';
      const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
        const result = await original(projectId);
        const file = kind === 'instructions' ? result.instruction_files![0] : result[kind][0];
        file.editable = false;
        file.read_only_reason = 'Bundled configuration is read only.';
        if (kind !== 'hooks') file.content += '\n## Review checklist\n\n- Check the requested change.\n';
        expected = file.content;
        name = file.name;
        path = file.path;
        return result;
      });
      const save = vi.spyOn(api, 'saveConfiguration');
      const remove = vi.spyOn(api, 'deleteConfiguration');
      try {
        const { user, card } = await open(tab, true);
        expect(within(card.getByRole('button', { name: action }).closest('li')!).getByText('Read only')).toBeTruthy();
        const first = await openCard(user, card, action);
        expect(first.getByText('Bundled configuration is read only.')).toBeTruthy();
        expect(first.queryByRole('button', { name: /^(Edit|Add|Disable|Remove)/ })).toBeNull();
        await user.keyboard('{Escape}');
        await settled();
        await user.click(screen.getByRole('button', { name: 'UAM and access', exact: true }));
        await user.click(screen.getByRole('switch', { name: 'Terminal' }));
        await waitFor(() =>
          expect(screen.getByRole('switch', { name: 'Terminal' }).getAttribute('aria-checked')).toBe('false'),
        );
        await user.click(screen.getByRole('button', { name: tab, exact: true }));
        const trigger = card.getByRole('button', { name: action });
        await user.click(trigger);
        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText(path)).toBeTruthy();
        expect(dialog.getByText('Bundled configuration is read only.')).toBeTruthy();
        expect(dialog.queryByRole('textbox')).toBeNull();
        if (kind !== 'hooks') {
          expect(dialog.getByRole('heading', { name: 'Review checklist' })).toBeTruthy();
          if (kind === 'agents')
            expect(dialog.getByRole('region', { name: `${name} configuration` }).textContent).toContain(
              'custom-field: keep-this',
            );
          await user.click(dialog.getByRole('radio', { name: 'Source', exact: true }));
        }
        expect(dialog.getByRole('region', { name: `${name} source` }).textContent).toBe(expected);
        expect(save).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        await user.keyboard('{Escape}');
        await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
        expect(document.activeElement).toBe(trigger);
      } finally {
        read.mockRestore();
        save.mockRestore();
        remove.mockRestore();
      }
    },
  );

  test('viewing a saved agent leaves an unfinished edit intact', async () => {
    const { user, card } = await open('Agents');
    await editCard(user, card, 'View agent reviewer');
    const editor = (await card.findByLabelText('Full native document')) as HTMLTextAreaElement;
    await user.type(editor, '\nMy unsaved rule.');
    const before = editor.value;
    const dialog = await openCard(user, card, 'View agent reviewer');
    expect(dialog.getByText(/unsaved editor changes stay in the editor/)).toBeTruthy();
    expect((dialog.getByRole('button', { name: 'Edit', exact: true }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(dialog.getByRole('radio', { name: 'Source', exact: true }));
    expect(dialog.getByRole('region', { name: 'reviewer source' }).textContent).not.toContain('My unsaved rule.');
    await user.click(dialog.getByRole('button', { name: 'Close', exact: true }));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(editor.value).toBe(before);
    expect((await api.configuration()).agents[0].content).not.toContain('My unsaved rule.');
  });

  test.each([false, true])(
    'an empty document viewer reports whether the file could be read (error: %s)',
    async (failed) => {
      const original = api.configuration;
      const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
        const result = await original(projectId);
        result.agents[0].content = '';
        if (failed) result.agents[0].error = 'Could not read this file.';
        return result;
      });
      try {
        const { user, card } = await open('Agents');
        if (failed)
          expect(
            within(card.getByRole('button', { name: 'View agent reviewer' }).closest('li')!).getByText('Error'),
          ).toBeTruthy();
        const dialog = await openCard(user, card, 'View agent reviewer');
        expect(dialog.getByText(failed ? 'No document content is available.' : 'This file is empty.')).toBeTruthy();
        if (failed) expect(dialog.getByText('Could not read this file.')).toBeTruthy();
        await user.click(dialog.getByRole('radio', { name: 'Source', exact: true }));
        expect(dialog.getByRole('region', { name: 'reviewer source' }).textContent).toBe('');
      } finally {
        read.mockRestore();
      }
    },
  );

  test('existing project and task deletion stay bodyless', async () => {
    const fetchBefore = globalThis.fetch;
    const requests: RequestInit[] = [];
    globalThis.fetch = vi.fn(async (_input, init) => {
      requests.push(init!);
      return new Response(null, { status: 204 });
    });
    try {
      await api.deleteProject('example');
      await api.deleteSession('example');
      expect(requests).toHaveLength(2);
      for (const request of requests) {
        expect(request.body).toBeUndefined();
        expect(request.headers).toBeUndefined();
      }
    } finally {
      globalThis.fetch = fetchBefore;
    }
  });

  test('Terminal off disables skill creation while instructions remain editable', async () => {
    const { user } = renderSettings();
    await user.click(await screen.findByRole('button', { name: 'UAM and access', exact: true }));
    await user.click(await screen.findByRole('switch', { name: 'Terminal' }));
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Terminal' }).getAttribute('aria-checked')).toBe('false'),
    );
    await user.click(screen.getByRole('button', { name: 'Skills', exact: true }));
    expect(
      ((await screen.findByRole('button', { name: 'Add skill', exact: true })) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Instructions', exact: true }));
    const instructions = within(await screen.findByRole('region', { name: 'Instructions', exact: true }));
    await instructions.findByRole('button', { name: 'View copilot-instructions.md' });
    const reader = await openCard(user, instructions, 'View copilot-instructions.md');
    expect(
      (reader.getByRole('button', { name: 'Add copilot-instructions.md', exact: true }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  test('creates a guided agent and retains advanced fields when editing its native document', async () => {
    const { user, card } = await open('Agents');
    await user.click(card.getByRole('button', { name: 'Add agent' }));
    const form = within(card.getByRole('form', { name: 'Add agent' }));
    await fill(user, form.getByLabelText('Name'), 'scout');
    await fill(user, form.getByLabelText('Description'), 'Plan focused changes');
    await user.click(form.getByRole('combobox', { name: 'Model (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'GPT-5 mini', exact: true }));
    expect(form.getByLabelText('Tools (optional, one per line)').closest('details')?.open).toBe(false);
    await user.click(form.getByText('Advanced settings'));
    await fill(user, form.getByLabelText('Tools (optional, one per line)'), 'read\nsearch');
    await fill(user, form.getByLabelText('Agent instructions'), 'Read the issue first.');
    await user.click(form.getByRole('button', { name: 'Add agent' }));
    await card.findByText('scout saved. New and reopened threads use the updated file.');
    const created = (await api.configuration()).agents.find((entry) => entry.name === 'scout');
    expect(created?.content).toContain('tools: ["read","search"]');
    expect(created?.content).toContain('model: "gpt-5-mini"');
    await editCard(user, card, 'View agent reviewer');
    const editor = (await card.findByLabelText('Full native document')) as HTMLTextAreaElement;
    expect(editor.value).toContain('custom-field: keep-this');
    await user.type(editor, '\nCheck race conditions.');
    await user.click(card.getByRole('button', { name: 'Save agent' }));
    await card.findByText('reviewer saved. New and reopened threads use the updated file.');
    expect((await api.configuration()).agents.find((entry) => entry.name === 'reviewer')?.content).toContain(
      'custom-field: keep-this',
    );
  });

  test.each([
    ['Agents', 'Add agent'],
    ['Skills', 'Add skill'],
    ['Hooks', 'Add hook file'],
  ])('the %s Name pattern is valid where browsers check it with the v flag', async (kind, add) => {
    const { user, card } = await open(kind);
    await user.click(card.getByRole('button', { name: add }));
    const pattern = (card.getByLabelText('Name') as HTMLInputElement).pattern;
    const valid = new RegExp(`^(?:${pattern})$`, 'v');
    expect(valid.test('bad name!')).toBe(false);
    expect(valid.test('good-name-2')).toBe(true);
  });

  test.each([
    ['Agents', 'Add agent'],
    ['Hooks', 'Add hook file'],
  ])('the %s Name field allows what the service allows, and says so', async (kind, add) => {
    const { user, card } = await open(kind);
    await user.click(card.getByRole('button', { name: add }));
    const input = card.getByLabelText('Name') as HTMLInputElement;
    const valid = new RegExp(`^(?:${input.pattern})$`, 'v');
    // The service's rule: a letter or digit, then letters, digits, dots, underscores or hyphens, 128 at most, no "..".
    for (const name of ['Review_Bot.v2', 'a', 'x-1.2_3']) expect(valid.test(name)).toBe(true);
    for (const name of ['.hidden', '_x', '-x', 'a..b', 'bad name!', 'a/b']) expect(valid.test(name)).toBe(false);
    expect(input.maxLength).toBe(128);
    expect(card.getByText(/^Letters, digits, dots, underscores and hyphens/)).toBeTruthy();
  });

  test('a new agent whose name is taken says so without offering to reload a saved version', async () => {
    const { user, card } = await open('Agents');
    const save = vi
      .spyOn(api, 'saveConfiguration')
      .mockRejectedValueOnce(new ApiError(409, 'another agent is already named "reviewer"; choose another name'));
    try {
      await user.click(card.getByRole('button', { name: 'Add agent' }));
      const form = within(card.getByRole('form', { name: 'Add agent' }));
      await fill(user, form.getByLabelText('Name'), 'reviewer');
      await fill(user, form.getByLabelText('Description'), 'Review changes');
      await fill(user, form.getByLabelText('Agent instructions'), 'Review the diff.');
      await user.click(form.getByRole('button', { name: 'Add agent' }));
      expect(await card.findByText(/another agent is already named "reviewer"/)).toBeTruthy();
      expect(card.queryByRole('button', { name: 'Reload saved version' })).toBeNull();
      expect((form.getByLabelText('Name') as HTMLInputElement).value).toBe('reviewer');
    } finally {
      save.mockRestore();
    }
  });

  test('guided skills serialize invocation, argument hint and preapproved tools from Advanced settings', async () => {
    const { user, card } = await open('Skills');
    await user.click(card.getByRole('button', { name: 'Add skill' }));
    const form = within(card.getByRole('form', { name: 'Add skill' }));
    await fill(user, form.getByLabelText('Name'), 'manual-check');
    await fill(user, form.getByLabelText('Description'), 'A controlled review checklist.');
    await fill(user, form.getByLabelText('Skill instructions'), 'Review the diff.');
    expect(form.getByRole('checkbox', { name: 'Allow automatic skill invocation' }).closest('details')?.open).toBe(
      false,
    );
    await user.click(form.getByText('Advanced settings'));
    await fill(user, form.getByLabelText('Argument hint (optional)'), '[target]');
    await fill(user, form.getByLabelText('Allowed tools (optional, one per line)'), 'read\nsearch');
    const automatic = form.getByRole('checkbox', { name: 'Allow automatic skill invocation' });
    const manual = form.getByRole('checkbox', { name: 'Allow manual skill invocation' });
    expect(automatic.getAttribute('aria-checked')).toBe('true');
    expect(manual.getAttribute('aria-checked')).toBe('true');
    await user.click(automatic);
    await user.click(manual);
    expect(form.getByText(/Both automatic and manual invocation are disabled/)).toBeTruthy();
    await user.click(form.getByRole('button', { name: 'Add skill' }));
    await card.findByText('manual-check saved. New and reopened threads use the updated file.');
    const skill = (await api.configuration()).skills.find((file) => file.name === 'manual-check');
    expect(skill?.content).toContain('disable-model-invocation: true');
    expect(skill?.content).toContain('user-invocable: false');
    expect(skill?.content).toContain('argument-hint: "[target]"');
    expect(skill?.content).toContain('allowed-tools: ["read","search"]');
  });

  test('agent priority models replace the single choice and use only shared reasoning efforts', async () => {
    const { user, card } = await open('Agents');
    await user.click(card.getByRole('button', { name: 'Add agent' }));
    const form = within(card.getByRole('form', { name: 'Add agent' }));
    await fill(user, form.getByLabelText('Name'), 'fallback-reviewer');
    await fill(user, form.getByLabelText('Description'), 'Review with a fallback model.');
    await fill(user, form.getByLabelText('Agent instructions'), 'Read the diff.');
    await user.click(form.getByRole('combobox', { name: 'Model (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'GPT-5 mini', exact: true }));
    await user.click(form.getByText('Advanced settings'));
    await user.click(form.getByRole('combobox', { name: 'Model priority list (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'GPT-5.6 Luna', exact: true }));
    expect((form.getByRole('combobox', { name: 'Model (optional)' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(form.getByRole('combobox', { name: 'Reasoning effort' }));
    await user.click(await screen.findByRole('option', { name: 'xhigh', exact: true }));
    await user.click(form.getByRole('combobox', { name: 'Model priority list (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'Claude Haiku 4.5', exact: true }));
    expect(form.getByRole('alert').textContent).toContain('not supported by every selected model');
    expect((form.getByRole('button', { name: 'Add agent' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(form.getByRole('combobox', { name: 'Reasoning effort' }));
    expect(screen.queryByRole('option', { name: 'xhigh', exact: true })).toBeNull();
    await user.click(await screen.findByRole('option', { name: 'low', exact: true }));
    expect(form.getByRole('combobox', { name: 'Reasoning effort' }).textContent).toBe('low');
    await user.click(form.getByRole('combobox', { name: 'Model policy' }));
    await user.click(await screen.findByRole('option', { name: 'Required', exact: true }));
    await user.click(form.getByRole('button', { name: 'Move model 2 earlier' }));
    expect(form.getByRole('combobox', { name: 'Reasoning effort' }).textContent).toBe('low');
    await user.click(form.getByRole('checkbox', { name: 'Include repository instructions when used as a subagent' }));
    await fill(user, form.getByLabelText('Tools (optional, one per line)'), 'read');
    await user.click(form.getByRole('checkbox', { name: 'Disable all tools' }));
    expect((form.getByLabelText('Tools (optional, one per line)') as HTMLTextAreaElement).disabled).toBe(true);
    await user.click(form.getByRole('button', { name: 'Add agent' }));
    await card.findByText('fallback-reviewer saved. New and reopened threads use the updated file.');
    const content = (await api.configuration()).agents.find((entry) => entry.name === 'fallback-reviewer')!.content;
    expect(content).toContain('model: ["claude-haiku-4.5","gpt-5.6-luna"]');
    expect(content).not.toContain('gpt-5-mini');
    expect(content).toContain('model-policy: "required"');
    expect(content).toContain('reasoning-effort: "low"');
    expect(content).toContain('include-custom-instructions: true');
    expect(content).toContain('tools: []');
  });

  test('inheriting the task model omits inactive agent model policy and effort', async () => {
    const { user, card } = await open('Agents');
    await user.click(card.getByRole('button', { name: 'Add agent' }));
    const form = within(card.getByRole('form', { name: 'Add agent' }));
    await fill(user, form.getByLabelText('Name'), 'inherited-reviewer');
    await fill(user, form.getByLabelText('Description'), 'Use thread preferences.');
    await fill(user, form.getByLabelText('Agent instructions'), 'Read the diff.');
    await user.click(form.getByText('Advanced settings'));
    expect((form.getByRole('combobox', { name: 'Model policy' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(form.getByRole('combobox', { name: 'Model (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'GPT-5 mini', exact: true }));
    await user.click(form.getByRole('combobox', { name: 'Model policy' }));
    await user.click(await screen.findByRole('option', { name: 'Required', exact: true }));
    await user.click(form.getByRole('combobox', { name: 'Reasoning effort' }));
    await user.click(await screen.findByRole('option', { name: 'low', exact: true }));
    await user.click(form.getByRole('combobox', { name: 'Model (optional)' }));
    await user.click(await screen.findByRole('option', { name: 'Inherit thread model', exact: true }));
    await user.click(form.getByRole('button', { name: 'Add agent' }));
    await card.findByText('inherited-reviewer saved. New and reopened threads use the updated file.');
    const content = (await api.configuration()).agents.find((entry) => entry.name === 'inherited-reviewer')!.content;
    expect(content).not.toMatch(/model:|model-policy:|reasoning-effort:/);
  });

  test("opened from a Thread, the scope starts at the Thread's project", async () => {
    const { user } = await openTask('t1');
    await user.click((await sidebar()).getByRole('button', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: 'Skills', exact: true }));
    const card = within(await screen.findByRole('region', { name: 'Skills', exact: true }));
    expect((await card.findByRole('combobox', { name: 'Scope' })).textContent).toContain('unified-agent-manager');
  });

  test('saves root AGENTS.md separately from project Copilot and global instructions', async () => {
    const { user, card } = await open('Instructions');
    expect(card.queryByRole('button', { name: 'View AGENTS.md' })).toBeNull();
    await user.click(card.getByRole('combobox', { name: 'Scope' }));
    await user.click(await screen.findByRole('option', { name: 'unified-agent-manager', exact: true }));
    await card.findByRole('button', { name: 'View AGENTS.md' });
    expect(card.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Project · 2']);
    await editCard(user, card, 'View copilot-instructions.md', 'Add copilot-instructions.md');
    await fill(user, await card.findByLabelText('copilot-instructions.md (Markdown)'), 'Keep changes focused.');
    expect((card.getByRole('combobox', { name: 'Scope' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(card.getByRole('button', { name: 'Save copilot-instructions.md' }));
    await card.findByText('copilot-instructions.md saved. New and reopened threads use the updated file.');
    await editCard(user, card, 'View AGENTS.md', 'Add AGENTS.md');
    const form = within(await card.findByRole('form', { name: 'Add AGENTS.md' }));
    expect(form.getByText('/projects/p1/AGENTS.md')).toBeTruthy();
    await fill(user, form.getByLabelText('AGENTS.md (Markdown)'), 'Run the nearest focused tests.');
    await user.click(form.getByRole('button', { name: 'Save AGENTS.md' }));
    await card.findByText('AGENTS.md saved. New and reopened threads use the updated file.');
    expect((await api.configuration()).instructions.content).toBe('');
    const project = await api.configuration('p1');
    expect(project.instructions.content).toBe('Keep changes focused.');
    expect(project.instruction_files?.find((file) => file.name === 'agents')?.content).toBe(
      'Run the nearest focused tests.',
    );
    await waitFor(() =>
      expect(
        within(card.getByRole('button', { name: 'View AGENTS.md' }).closest('li')!).queryByText(
          'No saved file at this path.',
        ),
      ).toBeNull(),
    );
    expect((await openCard(user, card, 'View AGENTS.md')).getByRole('button', { name: 'Edit AGENTS.md' })).toBeTruthy();
  });

  test('a conflicting AGENTS.md reload keeps the selected file', async () => {
    const { user, card } = await open('Instructions');
    await user.click(card.getByRole('combobox', { name: 'Scope' }));
    await user.click(await screen.findByRole('option', { name: 'unified-agent-manager', exact: true }));
    await card.findByRole('button', { name: 'View AGENTS.md' });
    await editCard(user, card, 'View AGENTS.md', 'Add AGENTS.md');
    const editor = (await card.findByLabelText('AGENTS.md (Markdown)')) as HTMLTextAreaElement;
    await fill(user, editor, 'My AGENTS draft.');
    await api.saveConfiguration('instructions', 'agents', { content: 'External AGENTS change.', revision: '' }, 'p1');
    await user.click(card.getByRole('button', { name: 'Save AGENTS.md' }));
    expect((await card.findByRole('alert')).textContent).toContain('changed since it was loaded');
    expect(editor.value).toBe('My AGENTS draft.');
    await user.click(card.getByRole('button', { name: 'Reload saved version' }));
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Reload saved version?' }));
    await user.click(dialog.getByRole('button', { name: 'Discard draft and reload' }));
    await waitFor(() => expect(editor.value).toBe('External AGENTS change.'));
    expect(card.getByRole('form', { name: 'Edit AGENTS.md' })).toBeTruthy();
    expect((await api.configuration('p1')).instructions.content).toBe('');
  });

  test('an older service still shows and saves its single instruction file', async () => {
    const original = api.configuration;
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      delete result.instruction_files;
      return result;
    });
    try {
      const { user, card } = await open('Instructions');
      await editCard(user, card, 'View copilot-instructions.md', 'Add copilot-instructions.md');
      await fill(user, await card.findByLabelText('copilot-instructions.md (Markdown)'), 'Global rules.');
      await user.click(card.getByRole('button', { name: 'Save copilot-instructions.md' }));
      await card.findByText('copilot-instructions.md saved. New and reopened threads use the updated file.');
      expect((await original()).instructions.content).toBe('Global rules.');
    } finally {
      read.mockRestore();
    }
  });

  test('creates command hooks and enforces the Terminal gate', async () => {
    const { user, card } = await open('Hooks', true);
    await user.click(card.getByRole('button', { name: 'Add hook file' }));
    const form = within(card.getByRole('form', { name: 'Add hook file' }));
    expect(form.getByLabelText('PowerShell command').closest('details')?.open).toBe(false);
    expect(form.getByLabelText('Timeout (seconds)').closest('details')?.open).toBe(false);
    await fill(user, form.getByLabelText('Name'), 'check');
    await user.click(form.getByRole('combobox', { name: 'Event' }));
    await user.click(await screen.findByRole('option', { name: 'preToolUse', exact: true }));
    await fill(user, form.getByLabelText('Bash command'), 'echo ready');
    await user.click(form.getByRole('button', { name: 'Add hook file' }));
    await card.findByText('check saved. New and reopened threads use the updated file.');
    const hook = (await api.configuration()).hooks.find((entry) => entry.name === 'check');
    expect(JSON.parse(hook!.content).hooks.preToolUse).toEqual([{ type: 'command', bash: 'echo ready' }]);
    await user.click(screen.getByRole('button', { name: 'UAM and access', exact: true }));
    await user.click(screen.getByRole('switch', { name: 'Terminal' }));
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Terminal' }).getAttribute('aria-checked')).toBe('false'),
    );
    await user.click(screen.getByRole('button', { name: 'Hooks', exact: true }));
    expect((card.getByRole('button', { name: 'Add hook file' }) as HTMLButtonElement).disabled).toBe(true);
  });

  test.each(['exec', 'http'] as const)(
    'switching a hook to %s saves only that mode and keeps the other draft inputs',
    async (mode) => {
      const { user, card } = await open('Hooks');
      await user.click(card.getByRole('button', { name: 'Add hook file' }));
      const form = within(card.getByRole('form', { name: 'Add hook file' }));
      await fill(user, form.getByLabelText('Name'), `notify-${mode}`);
      await user.click(form.getByRole('combobox', { name: 'Event' }));
      await user.click(await screen.findByRole('option', { name: 'notification', exact: true }));
      await fill(user, form.getByLabelText('Bash command'), 'echo shell');
      await user.click(form.getByText('Advanced settings'));
      await fill(user, form.getByLabelText('Fallback command'), 'echo fallback');
      await fill(user, form.getByLabelText('Working folder (optional)'), '/repo');
      await fill(user, form.getByLabelText('Environment variables (optional JSON)'), '{"MODE":"check"}');
      await user.click(form.getByRole('combobox', { name: 'Command mode' }));
      await user.click(await screen.findByRole('option', { name: 'Direct executable', exact: true }));
      await fill(user, form.getByLabelText('Executable'), 'node');
      await fill(user, form.getByLabelText('Executable arguments (optional JSON)'), '["--check", "file name"]');
      await user.click(form.getByRole('combobox', { name: 'Hook type' }));
      await user.click(await screen.findByRole('option', { name: 'HTTP request', exact: true }));
      await fill(user, form.getByLabelText('Webhook URL'), 'https://example.com/hook');
      await fill(user, form.getByLabelText('HTTP headers (optional JSON)'), '{"X-Mode":"check"}');
      await fill(user, form.getByLabelText('Header environment variables (one per line)'), 'HOOK_TOKEN');
      await fill(user, form.getByLabelText('Event matcher (optional regex)'), '^permission');
      await fill(user, form.getByLabelText('Timeout (seconds)'), '45');
      await user.click(form.getByRole('checkbox', { name: 'Disable hooks in this file' }));
      if (mode === 'exec') {
        await user.click(form.getByRole('combobox', { name: 'Hook type' }));
        await user.click(await screen.findByRole('option', { name: 'Command', exact: true }));
        expect((form.getByLabelText('Executable') as HTMLInputElement).value).toBe('node');
      }
      await user.click(form.getByRole('button', { name: 'Add hook file' }));
      await card.findByText(`notify-${mode} saved. New and reopened threads use the updated file.`);
      const content = JSON.parse(
        (await api.configuration()).hooks.find((entry) => entry.name === `notify-${mode}`)!.content,
      );
      expect(content.disableAllHooks).toBe(true);
      expect(content.hooks.notification).toEqual([
        mode === 'exec'
          ? {
              type: 'command',
              exec: 'node',
              args: ['--check', 'file name'],
              cwd: '/repo',
              env: { MODE: 'check' },
              matcher: '^permission',
              timeoutSec: 45,
            }
          : {
              type: 'http',
              url: 'https://example.com/hook',
              headers: { 'X-Mode': 'check' },
              allowedEnvVars: ['HOOK_TOKEN'],
              matcher: '^permission',
              timeoutSec: 45,
            },
      ]);
    },
  );

  test('a malformed hook matcher keeps the draft and prevents saving', async () => {
    const save = vi.spyOn(api, 'saveConfiguration');
    try {
      const { user, card } = await open('Hooks');
      await user.click(card.getByRole('button', { name: 'Add hook file' }));
      const form = within(card.getByRole('form', { name: 'Add hook file' }));
      await fill(user, form.getByLabelText('Name'), 'invalid-matcher');
      await fill(user, form.getByLabelText('Bash command'), 'echo ready');
      await user.click(form.getByRole('combobox', { name: 'Event' }));
      await user.click(await screen.findByRole('option', { name: 'notification', exact: true }));
      await user.click(form.getByText('Advanced settings'));
      await fill(user, form.getByLabelText('Event matcher (optional regex)'), '[');
      await user.click(form.getByRole('button', { name: 'Add hook file' }));
      expect((await form.findByRole('alert')).textContent).toBe('Matcher must be a valid regular expression.');
      expect((form.getByLabelText('Bash command') as HTMLTextAreaElement).value).toBe('echo ready');
      expect(save).not.toHaveBeenCalled();
    } finally {
      save.mockRestore();
    }
  });

  test.each([false, true])(
    'unreadable skills appear only as Skills notices with structured details: %s',
    async (structured) => {
      const original = api.configuration;
      const path = '/home/demo/.claude/skills/missing/SKILL.md';
      const message = 'The skill link target does not exist.';
      const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
        const result = await original(projectId);
        result.skills.push({ name: 'missing', path, content: '', revision: '', editable: false, error: message });
        result.conflict_warnings = ['Some skills files could not be checked for duplicate definitions.'];
        if (structured) result.conflict_details = [{ kind: 'skills', path, message }];
        return result;
      });
      try {
        const { user, card } = await open('Skills', true);
        expect(within(card.getByRole('group', { name: 'skills in this scope' })).getAllByRole('listitem')).toHaveLength(
          1,
        );
        expect(card.queryByRole('button', { name: 'View skill missing' })).toBeNull();
        const notice = card.getAllByRole('status').find((entry) => entry.textContent?.includes(message))!;
        expect(within(notice).getByText(path)).toBeTruthy();
        await user.click(screen.getByRole('button', { name: 'Agents', exact: true }));
        const agents = within(await screen.findByRole('region', { name: 'Agents', exact: true }));
        await agents.findByRole('group', { name: 'agents in this scope' });
        expect(agents.queryByText(path)).toBeNull();
        expect(
          agents.queryByText(/skill link target|Some skills files|Duplicate definition check is incomplete/),
        ).toBeNull();
      } finally {
        read.mockRestore();
      }
    },
  );
});

describe('native discovery metadata', () => {
  test('native partial failure and unsupported discovery retain managed file editing', async () => {
    const original = api.configuration;
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      result.discovery = {
        skills: { supported: true, ready: false, warnings: ['Malformed native skill definition'] },
        agents: { supported: false, ready: false },
      };
      return result;
    });
    try {
      const { user, card } = await open('Skills', true);
      expect(card.getByText('Native skills discovery is incomplete. Managed files remain available.')).toBeTruthy();
      expect(card.getByText('Malformed native skill definition')).toBeTruthy();
      expect(
        (await openCard(user, card, 'View skill release-check')).getByRole('button', { name: 'Edit', exact: true }),
      ).toBeTruthy();
      await user.keyboard('{Escape}');
      await settled();
      await user.click(screen.getByRole('button', { name: 'Agents', exact: true }));
      const agents = within(await screen.findByRole('region', { name: 'Agents', exact: true }));
      expect(
        await agents.findByText(
          'Native agents discovery is unavailable in this Copilot version. Showing managed files.',
        ),
      ).toBeTruthy();
      expect(
        (await openCard(user, agents, 'View agent reviewer')).getByRole('button', { name: 'Edit', exact: true }),
      ).toBeTruthy();
    } finally {
      read.mockRestore();
    }
  });

  test('hook actions and instruction sources stay metadata beside managed files', async () => {
    const original = api.configuration;
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      result.discovery = {
        hooks: { supported: true, ready: false, warnings: ['Hook file could not be parsed'] },
        instructions: { supported: true, ready: true },
      };
      result.hooks[0].native = { id: 'pre', name: 'preToolUse', source: 'repository', enabled: false };
      result.hooks.push({
        name: 'sessionStart',
        path: '',
        content: '',
        revision: '',
        editable: false,
        metadata_only: true,
        native: {
          id: 'plugin-hook',
          name: 'sessionStart',
          source: 'plugin',
          description: 'audit-plugin',
          enabled: true,
        },
      });
      result.instruction_files = [
        ...(result.instruction_files ?? [result.instructions]),
        {
          name: 'Plugin rules',
          path: '',
          content: '',
          revision: '',
          editable: false,
          metadata_only: true,
          native: { id: 'rules', name: 'Plugin rules', source: 'plugin' },
        },
      ];
      return result;
    });
    try {
      const { user, card } = await open('Hooks', true);
      expect(card.getByText('Native hooks discovery is incomplete. Managed files remain available.')).toBeTruthy();
      expect(card.getByText('Hook file could not be parsed')).toBeTruthy();
      expect(within(card.getByText('audit-plugin').closest('li')!).getAllByRole('button')).toHaveLength(1);
      expect(
        within(card.getByRole('button', { name: 'View hook file audit' }).closest('li')!).getByText('postToolUse'),
      ).toBeTruthy();
      const audit = await openCard(user, card, 'View hook file audit');
      expect(audit.getByText('Copilot: preToolUse · Repository')).toBeTruthy();
      expect(audit.getByText('Disabled globally in Copilot. This is separate from the file toggle.')).toBeTruthy();
      await user.keyboard('{Escape}');
      await settled();
      const plugin = await openCard(user, card, 'View hook file sessionStart');
      expect(plugin.queryByRole('button', { name: /^(Edit|Disable|Enable|Remove)$/ })).toBeNull();
      await user.keyboard('{Escape}');
      await settled();
      await user.click(screen.getByRole('button', { name: 'Instructions', exact: true }));
      const instructions = within(await screen.findByRole('region', { name: 'Instructions', exact: true }));
      const row = (await instructions.findByRole('button', { name: 'View Plugin rules' })).closest('li')!;
      expect(within(row).getAllByRole('button')).toHaveLength(1);
      expect(within(row).queryByText('No saved file at this path.')).toBeNull();
      const rules = await openCard(user, instructions, 'View Plugin rules');
      expect(rules.queryByText(/^Copilot: /)).toBeNull();
      expect(rules.queryByText('No saved file at this path.')).toBeNull();
      expect(rules.queryByRole('button', { name: /^(Edit|Add)/ })).toBeNull();
      await user.keyboard('{Escape}');
      await settled();
      expect(instructions.getByRole('button', { name: 'View copilot-instructions.md' })).toBeTruthy();
    } finally {
      read.mockRestore();
    }
  });

  test('editing a file whose body loads asynchronously holds the scope and discards stale results on scope change', async () => {
    install();
    const fixture = seed();
    const originalConfig = api.configuration;
    const readConfig = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await originalConfig(projectId);
      return {
        ...result,
        agents: result.agents.map((agent) => ({ ...agent, content: undefined })),
      };
    });
    let resolveEditBody!: (value: { name: string; path: string; content: string; revision: string }) => void;
    const readFile = vi
      .spyOn(api, 'configurationFile')
      // First call comes from opening the card reader; fail it so Edit must fetch the body asynchronously.
      .mockRejectedValueOnce(new Error('transient read error'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveEditBody = resolve;
          }),
      );
    const onHold = vi.fn();
    let setExternalScope!: (next: string) => void;
    function Harness() {
      const [slot, setSlot] = useState<HTMLDivElement | null>(null);
      const [scope, setScope] = useState('');
      setExternalScope = setScope;
      const context: AppContextValue = {
        meta: fixture.meta,
        metaError: null,
        loaded: true,
        settings: fixture.settings,
        dispatch: () => {},
        narrow: false,
        usage: null,
        refreshMeta: () => {},
      };
      return (
        <AppContext.Provider value={context}>
          <FieldHelpProvider>
            <section aria-labelledby="agents-card-title">
              <h2 id="agents-card-title">Agents</h2>
              <div ref={setSlot} />
              <SectionActionSlot value={slot}>
                <ConfigurationSettings
                  kind="agents"
                  projects={fixture.projects}
                  terminal={!!fixture.settings.terminal}
                  scope={scope}
                  onScope={setScope}
                  onHold={onHold}
                />
              </SectionActionSlot>
            </section>
          </FieldHelpProvider>
        </AppContext.Provider>
      );
    }
    const user = userEvent.setup();
    try {
      render(<Harness />);
      const card = within(await screen.findByRole('region', { name: 'Agents', exact: true }));
      await card.findByRole('group', { name: /in this scope/ });
      const scopeControl = card.getByRole('combobox', { name: 'Scope' });
      expect(scopeControl.hasAttribute('disabled') || scopeControl.getAttribute('aria-disabled') === 'true').toBe(
        false,
      );

      await editCard(user, card, 'View agent reviewer');
      // While edit's async body load is in flight, the scope is held and its selector is disabled.
      await waitFor(() => expect(onHold).toHaveBeenLastCalledWith('agents', true));
      expect(scopeControl.hasAttribute('disabled') || scopeControl.getAttribute('aria-disabled') === 'true').toBe(true);

      // Even if scope changes externally before the old body resolves, the stale response must not open a draft in the new scope.
      act(() => setExternalScope(fixture.projects[0].id));
      await waitFor(() => expect(onHold).toHaveBeenLastCalledWith('agents', false));
      await act(async () => {
        resolveEditBody({
          name: 'reviewer',
          path: '/home/demo/.copilot/agents/reviewer.agent.md',
          content: '---\nname: reviewer\n---\nStale global body',
          revision: 'rev-1',
        });
        await Promise.resolve();
      });
      await card.findByRole('group', { name: /in this scope/ });
      expect(card.queryByLabelText('Full native document')).toBeNull();
      expect(scopeControl.hasAttribute('disabled') || scopeControl.getAttribute('aria-disabled') === 'true').toBe(
        false,
      );
    } finally {
      readConfig.mockRestore();
      readFile.mockRestore();
    }
  });
});
