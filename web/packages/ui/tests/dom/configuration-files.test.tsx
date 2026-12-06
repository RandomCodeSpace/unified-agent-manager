import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { api, ApiError, type ConfigurationFile, type ConfigurationKind } from '../../src/api';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { ConfigurationSettings } from '../../src/components/ConfigurationSettings';
import { FieldHelpProvider, SectionActionSlot } from '../../src/components/TaskDefaults';
import { seed } from '../../src/mock/data';
import { install } from '../../src/mock/install';
import { type User } from './render';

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

/** Opens one kind's card on its own. */
async function open(kind: string) {
  install();
  const user = userEvent.setup();
  const view = render(<Card title={kind} />);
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
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

/** Opens a card's reader and asks for one of its confirmed actions (Disable, Enable, Remove); returns the confirmation. */
async function confirmCard(user: User, card: Within, name: string, action: string, title?: string) {
  const reader = await openCard(user, card, name);
  await user.click(reader.getByRole('button', { name: action, exact: true }));
  return within(await screen.findByRole('alertdialog', title ? { name: title } : undefined));
}

/** Waits until no reader or confirmation is open. */
const settled = () =>
  waitFor(() => expect(screen.queryByRole('dialog') ?? screen.queryByRole('alertdialog')).toBeNull());

describe('native configuration', () => {
  test('duplicate definitions report their exact source paths without changing either file', async () => {
    const original = api.configuration;
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      const existing = result.skills[0];
      result.skills.push({
        ...existing,
        path: '/shared/skills/release-check/SKILL.md',
        content: '# Different checklist',
        editable: false,
      });
      result.conflicts = [{ kind: 'skills', name: existing.name, paths: result.skills.map((file) => file.path) }];
      result.conflict_details = [
        { kind: 'skills', path: '/global/skills', message: 'Could not read the global skill catalog.' },
      ];
      result.conflict_warnings = ['Legacy untyped warning.'];
      return result;
    });
    const save = vi.spyOn(api, 'saveConfiguration');
    const remove = vi.spyOn(api, 'deleteConfiguration');
    try {
      const { user, card } = await open('Skills');
      const notice = card
        .getAllByRole('status')
        .find((entry) => entry.textContent?.includes('Multiple skill folders'))!;
      expect(card.getByText(/Could not read the global skill catalog/).textContent).toContain('/global/skills');
      expect(card.queryByText(/Legacy untyped warning/)).toBeNull();
      expect(notice.textContent).toContain('Multiple skill folders share the directory name release-check');
      expect(within(notice).getByText('/home/demo/.copilot/skills/release-check/SKILL.md')).toBeTruthy();
      expect(within(notice).getByText('/shared/skills/release-check/SKILL.md')).toBeTruthy();
      const duplicateRows = within(notice).getAllByRole('listitem');
      expect(
        (within(duplicateRows[0]).getByRole('button', { name: 'Disable', exact: true }) as HTMLButtonElement).disabled,
      ).toBe(false);
      expect(
        (within(duplicateRows[0]).getByRole('button', { name: 'Remove', exact: true }) as HTMLButtonElement).disabled,
      ).toBe(false);
      expect(
        (within(duplicateRows[1]).getByRole('button', { name: 'Disable', exact: true }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(
        (within(duplicateRows[1]).getByRole('button', { name: 'Remove', exact: true }) as HTMLButtonElement).disabled,
      ).toBe(true);
      const files = within(card.getByRole('group', { name: 'skills in this scope' })).getAllByRole('listitem');
      expect(files).toHaveLength(2);
      await user.click(within(duplicateRows[1]).getByRole('button', { name: 'View', exact: true }));
      expect(
        within(await screen.findByRole('dialog')).getByRole('heading', { name: 'Different checklist' }),
      ).toBeTruthy();
      expect(save).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      save.mockRestore();
      remove.mockRestore();
    }
  });

  test.each([
    { kind: 'agents', tab: 'Agents' },
    { kind: 'skills', tab: 'Skills' },
    { kind: 'hooks', tab: 'Hooks' },
  ] as const)('$kind can be disabled, enabled and removed without changing saved content', async ({ kind, tab }) => {
    const toggle = vi.spyOn(api, 'setConfigurationDisabled');
    const remove = vi.spyOn(api, 'deleteConfiguration');
    try {
      const { user, card } = await open(tab);
      const original = (await api.configuration())[kind][0];
      const view = `View ${kind === 'hooks' ? 'hook file' : kind.slice(0, -1)} ${original.name}`;
      let dialog = await confirmCard(user, card, view, 'Disable', `Disable ${original.name}?`);
      expect(dialog.getByText(original.path)).toBeTruthy();
      expect(dialog.getByText(/Scope: Global/)).toBeTruthy();
      expect(toggle).not.toHaveBeenCalled();
      await user.click(dialog.getByRole('button', { name: 'Cancel', exact: true }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      // Cancel leaves the reader open over its card.
      const reader = within(await screen.findByRole('dialog', { name: view.replace(/^View /, '') }));
      expect((await api.configuration())[kind][0]).toEqual(original);
      await user.click(reader.getByRole('button', { name: 'Disable', exact: true }));
      dialog = within(await screen.findByRole('alertdialog', { name: `Disable ${original.name}?` }));
      await user.click(dialog.getByRole('button', { name: 'Disable', exact: true }));
      await settled();
      await waitFor(() =>
        expect(within(card.getByRole('button', { name: view }).closest('li')!).getByText('Disabled')).toBeTruthy(),
      );
      const disabled = (await api.configuration())[kind][0];
      expect(disabled).toEqual({ ...original, disabled: true, path: original.path + '.uam-disabled' });
      expect(toggle).toHaveBeenLastCalledWith(
        kind,
        original.name,
        { disabled: true, path: original.path, revision: original.revision },
        '',
      );
      const disabledReader = await openCard(user, card, view);
      expect(disabledReader.getByText(/^Disabled — enable/)).toBeTruthy();
      expect(disabledReader.queryByRole('button', { name: 'Edit', exact: true })).toBeNull();
      await user.click(disabledReader.getByRole('button', { name: 'Enable', exact: true }));
      dialog = within(await screen.findByRole('alertdialog', { name: `Enable ${original.name}?` }));
      expect(dialog.getByText(disabled.path)).toBeTruthy();
      expect(toggle).toHaveBeenCalledTimes(1);
      await user.click(dialog.getByRole('button', { name: 'Cancel', exact: true }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(toggle).toHaveBeenCalledTimes(1);
      expect((await api.configuration())[kind][0]).toEqual(disabled);
      await user.keyboard('{Escape}');
      await settled();
      dialog = await confirmCard(user, card, view, 'Enable', `Enable ${original.name}?`);
      await user.click(dialog.getByRole('button', { name: 'Enable', exact: true }));
      await settled();
      await waitFor(() =>
        expect(within(card.getByRole('button', { name: view }).closest('li')!).queryByText('Disabled')).toBeNull(),
      );
      expect((await openCard(user, card, view)).getByRole('button', { name: 'Edit', exact: true })).toBeTruthy();
      await user.keyboard('{Escape}');
      await settled();
      expect((await api.configuration())[kind][0]).toEqual({ ...original, disabled: false });
      expect(toggle).toHaveBeenLastCalledWith(
        kind,
        original.name,
        { disabled: false, path: disabled.path, revision: disabled.revision },
        '',
      );
      dialog = await confirmCard(user, card, view, 'Disable', `Disable ${original.name}?`);
      await user.click(dialog.getByRole('button', { name: 'Disable', exact: true }));
      await settled();
      await waitFor(() =>
        expect(within(card.getByRole('button', { name: view }).closest('li')!).getByText('Disabled')).toBeTruthy(),
      );
      dialog = await confirmCard(user, card, view, 'Remove', `Remove ${original.name}?`);
      expect(dialog.getByText(disabled.path)).toBeTruthy();
      expect(remove).not.toHaveBeenCalled();
      await user.click(dialog.getByRole('button', { name: 'Cancel', exact: true }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(remove).not.toHaveBeenCalled();
      expect((await api.configuration())[kind][0]).toEqual(disabled);
      await user.keyboard('{Escape}');
      await settled();
      dialog = await confirmCard(user, card, view, 'Remove', `Remove ${original.name}?`);
      await user.click(dialog.getByRole('button', { name: 'Remove', exact: true }));
      await card.findByText(`No ${kind} in this scope.`);
      await settled();
      expect(remove).toHaveBeenLastCalledWith(kind, original.name, original.revision, '', disabled.path);
      expect((await api.configuration())[kind]).toHaveLength(0);
    } finally {
      toggle.mockRestore();
      remove.mockRestore();
    }
  });

  test.each([
    { kind: 'agents', tab: 'Agents', action: 'Disable' },
    { kind: 'agents', tab: 'Agents', action: 'Remove' },
    { kind: 'skills', tab: 'Skills', action: 'Disable' },
    { kind: 'skills', tab: 'Skills', action: 'Remove' },
  ] as const)(
    '$action a Global $kind duplicate from a project leaves the project file intact',
    async ({ kind, tab, action }) => {
      const { user, card } = await open(tab);
      const original = (await api.configuration())[kind][0];
      const project = await api.saveConfiguration(
        kind,
        original.name,
        { content: original.content + '\nProject-specific content.', revision: '' },
        'p1',
      );
      const toggle = vi.spyOn(api, 'setConfigurationDisabled');
      const remove = vi.spyOn(api, 'deleteConfiguration');
      try {
        await user.click(card.getByRole('combobox', { name: 'Scope' }));
        await user.click(await screen.findByRole('option', { name: 'unified-agent-manager', exact: true }));
        const globalRow = await waitFor(() => {
          const row = card.getByText(original.path).closest('li')!;
          expect((within(row).getByRole('button', { name: action, exact: true }) as HTMLButtonElement).disabled).toBe(
            false,
          );
          return within(row);
        });
        await user.click(globalRow.getByRole('button', { name: 'View', exact: true }));
        let dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText(original.path)).toBeTruthy();
        await user.click(dialog.getByRole('button', { name: 'Close', exact: true }));
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        await user.click(globalRow.getByRole('button', { name: action, exact: true }));
        dialog = within(await screen.findByRole('alertdialog', { name: `${action} ${original.name}?` }));
        expect(dialog.getByText(original.path)).toBeTruthy();
        expect(dialog.getByText(/Scope: Global/)).toBeTruthy();
        expect(remove).not.toHaveBeenCalled();
        expect(toggle).not.toHaveBeenCalled();
        await user.click(dialog.getByRole('button', { name: action, exact: true }));
        await waitFor(() => expect(card.queryByText(/Multiple (agent files|skill folders)/)).toBeNull());
        expect((await api.configuration('p1'))[kind]).toEqual([project]);
        if (action === 'Remove') {
          expect(remove).toHaveBeenCalledWith(kind, original.name, original.revision, '', original.path);
          expect((await api.configuration())[kind]).toHaveLength(0);
        } else {
          expect(toggle).toHaveBeenCalledWith(
            kind,
            original.name,
            { disabled: true, path: original.path, revision: original.revision },
            '',
          );
          expect((await api.configuration())[kind][0]).toEqual({
            ...original,
            disabled: true,
            path: original.path + '.uam-disabled',
          });
        }
      } finally {
        toggle.mockRestore();
        remove.mockRestore();
      }
    },
  );

  test('Global duplicate actions stay unavailable after a failed lookup and recover on retry', async () => {
    const { user, card } = await open('Skills');
    const original = (await api.configuration()).skills[0];
    await api.saveConfiguration(
      'skills',
      original.name,
      { content: original.content + '\nProject copy.', revision: '' },
      'p1',
    );
    const configuration = api.configuration;
    let fail = true;
    const read = vi
      .spyOn(api, 'configuration')
      .mockImplementation((projectId) =>
        !projectId && fail ? Promise.reject(new Error('Global catalog offline')) : configuration(projectId),
      );
    const remove = vi.spyOn(api, 'deleteConfiguration');
    const toggle = vi.spyOn(api, 'setConfigurationDisabled');
    try {
      await user.click(card.getByRole('combobox', { name: 'Scope' }));
      await user.click(await screen.findByRole('option', { name: 'unified-agent-manager', exact: true }));
      await card.findByText(/Could not load Global definitions: Global catalog offline/);
      const row = () => within(card.getByText(original.path).closest('li')!);
      for (const name of ['View', 'Disable', 'Remove'])
        expect((row().getByRole('button', { name, exact: true }) as HTMLButtonElement).disabled).toBe(true);
      fail = false;
      await user.click(card.getByRole('button', { name: 'Retry Global definitions' }));
      await waitFor(() =>
        expect((row().getByRole('button', { name: 'Remove', exact: true }) as HTMLButtonElement).disabled).toBe(false),
      );
      expect(card.queryByText(/Could not load Global definitions/)).toBeNull();
      expect(remove).not.toHaveBeenCalled();
      expect(toggle).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      remove.mockRestore();
      toggle.mockRestore();
    }
  });

  test('enabling a disabled skill reports a destination collision without replacing either definition', async () => {
    const { user, card } = await open('Skills');
    const original = (await api.configuration()).skills[0];
    let dialog = await confirmCard(user, card, 'View skill release-check', 'Disable', `Disable ${original.name}?`);
    await user.click(dialog.getByRole('button', { name: 'Disable', exact: true }));
    await settled();
    await waitFor(() =>
      expect(
        within(card.getByRole('button', { name: 'View skill release-check' }).closest('li')!).getByText('Disabled'),
      ).toBeTruthy(),
    );
    const replacement = await api.saveConfiguration('skills', original.name, {
      content: original.content + '\nReplacement content.',
      revision: '',
    });
    dialog = await confirmCard(user, card, 'View skill release-check', 'Enable', `Enable ${original.name}?`);
    await user.click(dialog.getByRole('button', { name: 'Enable', exact: true }));
    // The refusal shows in the reader, which stays open over the card.
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    const reader = within(await screen.findByRole('dialog', { name: 'skill release-check' }));
    expect((await reader.findByRole('alert')).textContent).toContain('The destination already exists');
    const files = (await api.configuration()).skills;
    expect(files).toEqual([{ ...original, disabled: true, path: original.path + '.uam-disabled' }, replacement]);
    expect(reader.getByRole('button', { name: 'Enable', exact: true })).toBeTruthy();
  });

  test('skills filter with a count, group by source, name the source of a duplicate and word system errors', async () => {
    const original = api.configuration;
    const raw = 'Skill cannot be read: lstat /home/demo/.agents/skills/gone: no such file or directory';
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      const skill = (name: string, root: string): ConfigurationFile => ({
        name,
        path: `/home/demo/${root}/skills/${name}/SKILL.md`,
        content: `---\nname: ${name}\n---\n`,
        revision: '7',
        editable: false,
        read_only_reason: 'Shared skill.',
      });
      result.skills.push(skill('web-design', '.agents'), skill('adhd', '.claude'), skill('web-design', '.claude'));
      result.conflict_details = [{ kind: 'skills', path: '/home/demo/.claude/skills/gone/SKILL.md', message: raw }];
      return result;
    });
    try {
      const { user, card } = await open('Skills');
      const list = within(card.getByRole('group', { name: 'skills in this scope' }));
      expect(list.getAllByRole('heading').map((h) => h.textContent)).toEqual([
        '.copilot · 1',
        '.agents · 1',
        '.claude · 2',
      ]);
      expect(list.getAllByText(/^in \.(agents|claude)$/).map((s) => s.textContent)).toEqual([
        'in .agents',
        'in .claude',
      ]);
      expect(card.getByText('4 skills')).toBeTruthy();
      await user.type(card.getByRole('searchbox', { name: 'Filter skills' }), 'web');
      expect(list.getAllByRole('listitem')).toHaveLength(2);
      expect(card.getByText('2 of 4 skills')).toBeTruthy();
      await user.type(card.getByRole('searchbox', { name: 'Filter skills' }), '-nothing');
      expect(card.getByText('No skills match “web-nothing”.')).toBeTruthy();
      const notice = card
        .getAllByRole('status')
        .find((entry) => entry.textContent?.startsWith('Skill cannot be read: a file or link target is missing.'))!;
      expect(within(notice).getByText('/home/demo/.claude/skills/gone/SKILL.md')).toBeTruthy();
      expect(within(notice).getByText(raw)).toBeTruthy();
    } finally {
      read.mockRestore();
    }
  });

  test('a missing instructions file reads as missing in its viewer, titled once', async () => {
    const { user, card } = await open('Instructions');
    expect(card.getByText('No saved file at this path.')).toBeTruthy();
    await user.click(card.getByRole('button', { name: 'View copilot-instructions.md' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { level: 2 }).textContent).toBe('copilot-instructions.md');
    expect(within(dialog).getByText('No saved file at this path.')).toBeTruthy();
    expect(within(dialog).queryByText(/This file is empty|unsaved editor changes/)).toBeNull();
  });

  test('the inline Add form takes focus and Escape returns focus to the card Add button', async () => {
    const { user, card } = await open('Agents');
    await user.click(card.getByRole('button', { name: 'Add agent' }));
    const form = within(card.getByRole('form', { name: 'Add agent' }));
    await waitFor(() => expect(document.activeElement).toBe(form.getByRole('textbox', { name: 'Name' })));
    await user.keyboard('{Escape}');
    expect(card.queryByRole('form', { name: 'Add agent' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(card.getByRole('button', { name: 'Add agent' })));
  });

  test('a card opens its reader from the keyboard, Escape returns to the card, and Edit hands focus to the form and back', async () => {
    const { user, card } = await open('Agents');
    expect(card.getByRole('heading', { name: 'Global · 1' })).toBeTruthy();
    const trigger = card.getByRole('button', { name: 'View agent reviewer' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(within(trigger.closest('li')!).getByText('Review changes')).toBeTruthy();
    trigger.focus();
    await user.keyboard('{Enter}');
    let reader = within(await screen.findByRole('dialog', { name: 'agent reviewer' }));
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(reader.getByRole('heading', { level: 2 }).textContent).toBe('reviewer');
    expect(reader.getByText('Esc')).toBeTruthy();
    await user.keyboard('{Escape}');
    await settled();
    expect(document.activeElement).toBe(trigger);
    await user.keyboard(' ');
    reader = within(await screen.findByRole('dialog', { name: 'agent reviewer' }));
    await user.click(reader.getByRole('button', { name: 'Edit', exact: true }));
    const form = await card.findByRole('form', { name: 'Edit agent' });
    await waitFor(() => expect(document.activeElement).toBe(within(form).getByLabelText('Full native document')));
    await user.keyboard('{Escape}');
    expect(card.queryByRole('form', { name: 'Edit agent' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(card.getByRole('button', { name: 'View agent reviewer' })));
  });

  test('same-name skills retain exact file identity when reloading, saving and removing', async () => {
    const original = api.configuration;
    let shared: ConfigurationFile | undefined;
    let removed = false;
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      shared ??= {
        ...result.skills[0],
        path: '/home/demo/.agents/skills/release-check/SKILL.md',
        content: 'Shared checklist.',
        revision: 'shared-1',
      };
      if (!removed) result.skills.push({ ...shared });
      return result;
    });
    const save = vi
      .spyOn(api, 'saveConfiguration')
      .mockRejectedValueOnce(new ApiError(409, 'The file changed since it was loaded.'))
      .mockImplementation(async (_kind, _name, body) => {
        shared = { ...shared!, content: body.content, revision: 'shared-3' };
        return { ...shared };
      });
    const remove = vi.spyOn(api, 'deleteConfiguration').mockImplementation(async () => {
      removed = true;
    });
    try {
      const { user, card } = await open('Skills');
      const sharedCard = () => within(card.getByRole('group', { name: '.agents · 1' }));
      await editCard(user, sharedCard(), 'View skill release-check');
      const editor = (await card.findByLabelText('Full native document')) as HTMLTextAreaElement;
      expect(editor.value).toBe('Shared checklist.');
      await user.type(editor, '\nDraft change.');
      await user.click(card.getByRole('button', { name: 'Save skill' }));
      await card.findByRole('alert');
      shared = { ...shared!, content: 'External shared change.', revision: 'shared-2' };
      await user.click(card.getByRole('button', { name: 'Reload saved version' }));
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard draft and reload' }),
      );
      await waitFor(() => expect(editor.value).toBe('External shared change.'));
      await user.type(editor, '\nReviewed.');
      await user.click(card.getByRole('button', { name: 'Save skill' }));
      await card.findByText('release-check saved. New and reopened threads use the updated file.');
      expect(save).toHaveBeenLastCalledWith(
        'skills',
        'release-check',
        { content: 'External shared change.\nReviewed.', revision: 'shared-2', path: shared!.path },
        '',
      );
      const dialog = await confirmCard(user, sharedCard(), 'View skill release-check', 'Remove');
      expect(dialog.getByText(shared!.path)).toBeTruthy();
      expect(dialog.getByText(/removing it affects those aliases/)).toBeTruthy();
      await user.click(dialog.getByRole('button', { name: 'Remove', exact: true }));
      await card.findByText('release-check removed.');
      expect(remove).toHaveBeenCalledWith('skills', 'release-check', 'shared-3', '', shared!.path);
      expect((await original()).skills[0].content).toContain('Inspect the release checklist.');
    } finally {
      read.mockRestore();
      save.mockRestore();
      remove.mockRestore();
    }
  });

  test('a removed definition cannot reload a different file with the same name', async () => {
    const original = api.configuration;
    let missing = false;
    const path = '/home/demo/.agents/skills/release-check/SKILL.md';
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      if (!missing)
        result.skills.push({ ...result.skills[0], path, content: 'Selected shared checklist.', revision: 'shared-1' });
      return result;
    });
    const save = vi
      .spyOn(api, 'saveConfiguration')
      .mockRejectedValue(new ApiError(409, 'The file changed since it was loaded.'));
    try {
      const { user, card } = await open('Skills');
      await editCard(user, within(card.getByRole('group', { name: '.agents · 1' })), 'View skill release-check');
      const editor = (await card.findByLabelText('Full native document')) as HTMLTextAreaElement;
      await user.type(editor, '\nKeep my draft.');
      const draft = editor.value;
      await user.click(card.getByRole('button', { name: 'Save skill' }));
      await card.findByRole('alert');
      missing = true;
      await user.click(card.getByRole('button', { name: 'Reload saved version' }));
      await user.click(
        within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Discard draft and reload' }),
      );
      await waitFor(() =>
        expect(card.getByRole('alert').textContent).toContain(
          `The file at ${path} is no longer available for editing.`,
        ),
      );
      expect(editor.value).toBe(draft);
    } finally {
      read.mockRestore();
      save.mockRestore();
    }
  });

  test('a stale save preserves the draft and reload requires explicit discard confirmation', async () => {
    const { user, card } = await open('Agents');
    await editCard(user, card, 'View agent reviewer');
    const editor = (await card.findByLabelText('Full native document')) as HTMLTextAreaElement;
    await user.type(editor, '\nMy draft.');
    const saved = (await api.configuration()).agents[0];
    await api.saveConfiguration('agents', saved.name, {
      content: saved.content + '\nExternal edit.',
      revision: saved.revision,
    });
    await user.click(card.getByRole('button', { name: 'Save agent' }));
    expect((await card.findByRole('alert')).textContent).toContain('changed since it was loaded');
    expect(editor.value).toContain('My draft.');
    await user.click(card.getByRole('button', { name: 'Reload saved version' }));
    let dialog = within(await screen.findByRole('alertdialog', { name: 'Reload saved version?' }));
    expect(editor.value).toContain('My draft.');
    const draft = editor.value;
    await user.click(dialog.getByRole('button', { name: 'Cancel', exact: true }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(editor.value).toBe(draft);
    await user.click(card.getByRole('button', { name: 'Reload saved version' }));
    dialog = within(await screen.findByRole('alertdialog', { name: 'Reload saved version?' }));
    await user.click(dialog.getByRole('button', { name: 'Discard draft and reload' }));
    await waitFor(() => expect(editor.value).toContain('External edit.'));
    expect(editor.value).not.toContain('My draft.');
  });

  test('deletion confirms the target and sends its path and revision', async () => {
    const { user, card } = await open('Skills');
    const existing = (await api.configuration()).skills[0];
    const dialog = await confirmCard(user, card, 'View skill release-check', 'Remove', 'Remove release-check?');
    expect(dialog.getByText(/keeping supporting files/)).toBeTruthy();
    expect(dialog.getByText(existing.path)).toBeTruthy();
    expect((await api.configuration()).skills).toHaveLength(1);
    const fetchBefore = window.fetch;
    const bodies: unknown[] = [];
    window.fetch = (input, init) => {
      if (init?.method === 'DELETE') bodies.push(JSON.parse(String(init.body)));
      return fetchBefore(input, init);
    };
    await user.click(dialog.getByRole('button', { name: 'Remove', exact: true }));
    await card.findByText('No skills in this scope.');
    expect(bodies).toEqual([{ revision: existing.revision, path: existing.path }]);
  });

  test('npx skill listing and installation report failures without clearing input', async () => {
    const { user, card } = await open('Skills');
    await user.click(card.getByText('Install with npx skills'));
    const source = card.getByLabelText('Repository') as HTMLInputElement;
    await user.type(source, 'unavailable/repo');
    await user.click(card.getByRole('button', { name: 'List skills' }));
    expect((await card.findByRole('alert')).textContent).toContain('Could not read the repository');
    expect(source.value).toBe('unavailable/repo');
    await user.clear(source);
    await user.type(source, 'vercel-labs/agent-skills');
    await user.click(card.getByRole('button', { name: 'List skills' }));
    await card.findByText(/Available skills:/);
    await user.type(card.getByLabelText('Skill names to install, one per line'), 'web-design-guidelines');
    await user.click(card.getByRole('button', { name: 'Install skills', exact: true }));
    // The installed skill's card, not the names field that still holds the typed name.
    await card.findByRole('button', { name: 'View skill web-design-guidelines' });
    expect((await api.configuration()).skills.map((entry) => entry.name)).toContain('web-design-guidelines');
  });
});

describe('native discovery metadata', () => {
  test('native runtime names and global disabled state preserve the exact file toggle', async () => {
    const original = api.configuration;
    let identity: ConfigurationFile | undefined;
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      identity = result.skills[0];
      result.skills[0].native = {
        id: 'authored-runtime-name',
        name: 'authored-runtime-name',
        description: 'A native skill description',
        source: 'personal-copilot',
        enabled: false,
      };
      result.discovery = { skills: { supported: true, ready: true } };
      return result;
    });
    const toggle = vi.spyOn(api, 'setConfigurationDisabled');
    try {
      const { user, card } = await open('Skills');
      await user.type(card.getByRole('searchbox', { name: 'Filter skills' }), 'authored-runtime-name');
      const row = within(within(card.getByRole('group', { name: 'skills in this scope' })).getByRole('listitem'));
      expect(row.getByText('A native skill description')).toBeTruthy();
      expect(row.getByText('Off in Copilot')).toBeTruthy();
      expect(card.getByRole('heading', { name: 'Global · Copilot · 1' })).toBeTruthy();
      const reader = await openCard(user, card, 'View skill release-check');
      expect(reader.getByText('Copilot: authored-runtime-name · Global · Copilot')).toBeTruthy();
      expect(reader.getByText('Disabled globally in Copilot. This is separate from the file toggle.')).toBeTruthy();
      expect(reader.queryByText(/^Disabled — enable/)).toBeNull();
      await user.click(reader.getByRole('button', { name: 'Disable', exact: true }));
      const dialog = within(await screen.findByRole('alertdialog'));
      expect(dialog.getByText(identity!.path)).toBeTruthy();
      const { name, path, revision } = identity!;
      await user.click(dialog.getByRole('button', { name: 'Disable', exact: true }));
      await waitFor(() => expect(identity?.disabled).toBe(true));
      expect(toggle).toHaveBeenCalledWith('skills', name, { path, revision, disabled: true }, '');
    } finally {
      read.mockRestore();
      toggle.mockRestore();
    }
  });

  test('pathless remote and plugin definitions show metadata without file actions', async () => {
    const original = api.configuration;
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      result.discovery = { agents: { supported: true, ready: true } };
      result.agents.push(
        {
          name: 'remote',
          path: '',
          content: '',
          revision: '',
          editable: false,
          metadata_only: true,
          native: { id: 'remote-one', name: 'remote', source: 'remote', description: 'First remote definition' },
        },
        {
          name: 'remote',
          path: '',
          content: '',
          revision: '',
          editable: false,
          metadata_only: true,
          native: { id: 'remote-two', name: 'remote', source: 'remote', description: 'Second remote definition' },
        },
        {
          name: 'plugin-agent',
          path: '/managed/plugin/agent.md',
          content: '',
          revision: '',
          editable: false,
          metadata_only: true,
          native: { id: 'plugin:agent', name: 'plugin-agent', source: 'plugin', description: 'Plugin definition' },
        },
      );
      return result;
    });
    try {
      const { user, card } = await open('Agents');
      // Each is one card (its only control opens the reader), grouped by source.
      for (const description of ['First remote definition', 'Second remote definition', 'Plugin definition']) {
        const row = card.getByText(description).closest('li')!;
        expect(within(row).getAllByRole('button')).toHaveLength(1);
      }
      expect(card.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
        'Global · 1',
        'Remote · 2',
        'Plugin · 1',
      ]);
      expect(card.getAllByRole('button', { name: 'View agent remote' })).toHaveLength(2);
      const plugin = await openCard(user, card, 'View agent plugin-agent');
      expect(plugin.getByText('/managed/plugin/agent.md')).toBeTruthy();
      // Copilot's name for it is the reader's title: not said again.
      expect(plugin.queryByText(/^Copilot: /)).toBeNull();
      expect(plugin.queryByRole('button', { name: /^(Edit|Disable|Enable|Remove)$/ })).toBeNull();
      expect(plugin.queryByRole('radio', { name: 'Source' })).toBeNull();
      await user.keyboard('{Escape}');
      await settled();
      expect(
        (await openCard(user, card, 'View agent reviewer')).getByRole('button', { name: 'Edit', exact: true }),
      ).toBeTruthy();
    } finally {
      read.mockRestore();
    }
  });

  test('Copilot global skill setting is a separate explicit control that leaves the file toggle alone', async () => {
    const original = api.configuration;
    let enabled = true;
    const read = vi.spyOn(api, 'configuration').mockImplementation(async (projectId) => {
      const result = await original(projectId);
      result.discovery = { skills: { supported: true, ready: true } };
      result.skills[0].native = { id: 'shared-name', name: 'shared-name', source: 'personal-copilot', enabled };
      result.skills.push({
        name: 'shared-name',
        path: '',
        content: '',
        revision: '',
        editable: false,
        metadata_only: true,
        native: { id: 'shared-name', name: 'shared-name', source: 'plugin', description: 'Plugin copy', enabled },
      });
      return result;
    });
    const global = vi.spyOn(api, 'setSkillGloballyDisabled').mockImplementation(async (_name, disabled) => {
      enabled = !disabled;
    });
    const toggle = vi.spyOn(api, 'setConfigurationDisabled');
    try {
      const { user, card } = await open('Skills');
      expect(
        (await openCard(user, card, 'View skill release-check')).getByText('Copilot global setting: On'),
      ).toBeTruthy();
      await user.keyboard('{Escape}');
      await settled();
      const reader = await openCard(user, card, 'View skill shared-name');
      expect(reader.getByText('Plugin copy')).toBeTruthy();
      expect(reader.getByText('Copilot global setting: On')).toBeTruthy();
      expect(reader.queryByRole('button', { name: /^(Edit|Disable|Enable|Remove)$/ })).toBeNull();
      await user.click(reader.getByRole('button', { name: 'Turn off shared-name globally in Copilot' }));
      const dialog = within(await screen.findByRole('alertdialog'));
      expect(dialog.getByText(/Copilot global setting\./)).toBeTruthy();
      expect(dialog.getByText(/every skill named shared-name/)).toBeTruthy();
      expect(dialog.getAllByRole('listitem')).toHaveLength(2);
      expect(global).not.toHaveBeenCalled();
      await user.click(dialog.getByRole('button', { name: 'Turn off globally', exact: true }));
      await waitFor(() => expect(global).toHaveBeenCalledWith('shared-name', true, ''));
      expect(global).toHaveBeenCalledTimes(1);
      expect(toggle).not.toHaveBeenCalled();
      await settled();
      expect(await card.findAllByText('Off in Copilot')).toHaveLength(2);
      const after = await openCard(user, card, 'View skill release-check');
      expect(after.getByText('Copilot global setting: Off')).toBeTruthy();
      expect(after.getByRole('button', { name: 'Disable', exact: true })).toBeTruthy();
    } finally {
      read.mockRestore();
      global.mockRestore();
      toggle.mockRestore();
    }
  });
});

describe('listing without bodies', () => {
  test('skills are listed without their bodies; a card reader loads one and Edit opens on the loaded document', async () => {
    const read = vi.spyOn(api, 'configuration');
    let original: typeof window.fetch | undefined;
    try {
      const { user, card } = await open('Skills');
      // Every listing is read without bodies.
      expect(read).toHaveBeenCalledWith('', false);
      expect(read.mock.calls.every(([, bodies]) => bodies === false)).toBe(true);
      // The card's detail comes from the listed description.
      expect(card.getByText('Check a release')).toBeTruthy();
      original = window.fetch;
      const reads: string[] = [];
      window.fetch = (input, init) => {
        if (String(input).startsWith('/api/configuration') && (init?.method ?? 'GET') === 'GET')
          reads.push(String(input));
        return original!(input, init);
      };
      const reader = await openCard(user, card, 'View skill release-check');
      expect(await reader.findByText('Inspect the release checklist.')).toBeTruthy();
      expect(reads).toContain(
        '/api/configuration/skills/release-check?path=%2Fhome%2Fdemo%2F.copilot%2Fskills%2Frelease-check%2FSKILL.md',
      );
      await user.click(reader.getByRole('button', { name: 'Edit', exact: true }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const document = (await screen.findByLabelText('Full native document')) as HTMLTextAreaElement;
      expect(document.value).toContain('Inspect the release checklist.');
      // The body was read once; editing did not read it again.
      expect(reads.filter((url) => url.startsWith('/api/configuration/skills/release-check'))).toHaveLength(1);
    } finally {
      if (original) window.fetch = original;
      read.mockRestore();
    }
  });
});
