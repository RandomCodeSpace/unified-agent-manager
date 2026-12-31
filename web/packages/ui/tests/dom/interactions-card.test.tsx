import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { Interaction, Question, SessionDetail } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { ProjectFolders } from '../../src/components/project/ProjectFolders';
import { InteractionCard } from '../../src/components/Interactions';
import { ComposerQuestion } from '../../src/components/interactions/composerQuestion';
import { permissionButtons } from '../../src/components/interactions/permission';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { weightOf } from './look';
import { composer, off, openTask, said } from './render';

const session = {
  id: 't',
  capabilities: { permissions: true, directory_grants: true, questions: true },
} as unknown as SessionDetail;
const PATH = '/tmp/uam-fixture-probe.txt';
// The adapter's write detail: the path, a blank line, then the CLI's git patch as it sends it.
const PATCH = `diff --git a${PATH} b${PATH}\ncreate file mode 100644\nindex 0000000..0000000\n--- a/dev/null\n+++ b${PATH}\n@@ -1,0 +1,1 @@\n+hi\n`;
const options = [
  { id: 'approve_once', label: 'Allow once', allow_once: true },
  { id: 'reject', label: 'Deny', reject: true },
];
const write: Interaction = {
  id: 'w',
  kind: 'permission',
  title: 'Write file',
  detail: `${PATH}\n\n${PATCH}`,
  state: 'pending',
  time: '2026-11-04T00:00:00Z',
  options,
};

test('a write request shows its change as a diff: no git headers, and the path once', async () => {
  const { container } = render(<InteractionCard session={session} interaction={write} onUpdate={() => {}} />);
  const table = await screen.findByRole('group', { name: /^Changes of/ });
  expect(table.textContent).toContain('hi');
  // The parts of a path that is cut to its place are for the eye alone.
  for (const cut of container.querySelectorAll('[aria-hidden="true"]')) cut.remove();
  const text = container.textContent ?? '';
  for (const header of ['diff --git', 'index 0000000', '--- a/', '+++ b/', 'create file mode'])
    expect(text).not.toContain(header);
  expect(text.split(PATH).length - 1).toBe(1);
  expect(screen.getByRole('region', { name: 'Proposed change' })).toBeTruthy();
});

test('a write with no text hunk still names its path once, without headers', () => {
  const { container } = render(
    <InteractionCard
      session={session}
      interaction={{ ...write, detail: `${PATH}\n\ndiff --git a${PATH} b${PATH}\nnew file mode 100644\n` }}
      onUpdate={() => {}}
    />,
  );
  const text = container.textContent ?? '';
  expect(text).not.toContain('diff --git');
  expect(text.split(PATH).length - 1).toBe(1);
});

test('a shell request the provider lets you allow for the session offers it', () => {
  const shell: Interaction = {
    ...write,
    id: 's',
    title: 'Run shell command',
    detail: 'go test ./...',
    options: [options[0], { id: 'approve_session', label: 'Allow all go test commands in this session' }, options[1]],
  };
  render(<InteractionCard session={session} interaction={shell} onUpdate={() => {}} />);
  expect(screen.getByRole('button', { name: 'Allow all go test commands in this session' })).toBeTruthy();
  expect(document.querySelector('pre')!.textContent).toBe('go test ./...');
});

test('a permission card spans the column and wraps a command only at its spaces, so no line break splits a flag', () => {
  const command = 'chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*';
  render(
    <InteractionCard
      session={session}
      interaction={{ ...write, id: 's', title: 'Run shell command', detail: command }}
      onUpdate={() => {}}
    />,
  );
  const pre = document.querySelector('pre')!;
  expect(pre.textContent).toBe(command);
  // Each word is unbreakable, so the line can wrap only at its spaces.
  const words = [...pre.querySelectorAll('.nd-code-word')].map((s) => s.textContent);
  expect(words).toEqual(command.split(' ').filter((word) => /\W/.test(word)));
  const card = screen.getByRole('group', { name: 'Run shell command' });
  expect(card.className).toContain('w-full');
  expect(card.className).not.toContain('w-fit');
});

test('paths in the Thread folder read relative to it on read and write cards', async () => {
  const inFolder = { ...session, workdir: '/tmp' } as SessionDetail;
  const { container, unmount } = render(<InteractionCard session={inFolder} interaction={write} onUpdate={() => {}} />);
  await screen.findByRole('group', { name: /^Changes of/ });
  expect(container.textContent).toContain('uam-fixture-probe.txt');
  expect(container.textContent).not.toContain(PATH);
  unmount();
  render(
    <InteractionCard
      session={inFolder}
      interaction={{ ...write, id: 'r', title: 'Read file', detail: '/tmp/notes/a.txt' }}
      onUpdate={() => {}}
    />,
  );
  expect(screen.getByText('notes/a.txt')).toBeTruthy();
  // A path outside the folder stays whole.
  render(
    <InteractionCard
      session={inFolder}
      interaction={{ ...write, id: 'o', title: 'Read file', detail: '/etc/hosts' }}
      onUpdate={() => {}}
    />,
  );
  expect(screen.getByText('/etc/hosts')).toBeTruthy();
});

/** One question on the composer, as the composer renders a request of one question. */
function OneQuestion({
  interaction,
  question,
  chosen,
  disabled,
}: Readonly<{ interaction: Interaction; question: Question; chosen: string[]; disabled: boolean }>) {
  return (
    <ComposerQuestion
      interaction={interaction}
      questions={[question]}
      tab={0}
      picks={[{ choices: chosen, typed: '' }]}
      seen={[true]}
      chosen={chosen}
      disabled={disabled}
      onChoose={() => {}}
      onTab={() => {}}
      onPicked={() => {}}
      onConfirm={() => {}}
    />
  );
}

test('owner approvals show literal consequences with collapsed Git details and no default grant', () => {
  const question = {
    text: 'Delete [branch](https://example.test)?',
    choices: ['Allow once'],
    custom: false,
  };
  const asked: Interaction = {
    id: 'uam-approval-1',
    kind: 'question',
    title: 'Owner approval',
    state: 'pending',
    time: '2026-11-04T00:00:00Z',
    detail: 'git branch -D -- topic\n[commit](https://example.test)',
    questions: [question],
  };
  const { container, unmount } = render(
    <OneQuestion interaction={asked} question={question} chosen={[]} disabled={false} />,
  );
  expect(screen.getByText(question.text)).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.getByRole('radio', { name: 'Allow once', checked: false })).toBeTruthy();
  const summary = screen.getByText('View command and affected work');
  expect(summary.closest('details')!.open).toBe(false);
  fireEvent.click(summary);
  expect(summary.closest('details')!.open).toBe(true);
  expect(container.querySelector('pre')!.textContent).toBe(asked.detail);
  unmount();
  render(<InteractionCard session={session} interaction={asked} onUpdate={() => {}} />);
  expect(screen.getByRole('heading', { name: 'Owner approval' })).toBeTruthy();
  expect(screen.getByRole('group', { name: 'Owner approval' }).querySelector('[data-arrow]')).toBeTruthy();
  expect(screen.getByText('View command and affected work').closest('details')!.open).toBe(false);
  expect(screen.getByRole('button', { name: 'Answer' }).hasAttribute('disabled')).toBe(true);
  expect(screen.getAllByText('Decline')).toHaveLength(1);
});

test('the question has the weight of a title, and what it explains reads as text', () => {
  const ask = (text: string) => {
    const question = { text, choices: ['Yes', 'No'], custom: false };
    const asked: Interaction = { id: 'q', kind: 'question', title: 'Question', state: 'pending', time: write.time };
    const { container, unmount } = render(
      <OneQuestion interaction={asked} question={question} chosen={[]} disabled={false} />,
    );
    const titles = [...container.querySelectorAll('[data-strong]')].map((el) => el.textContent);
    // All of it names the choices.
    expect(screen.getByRole('radiogroup').getAttribute('aria-labelledby')).toBe(
      screen.getByText(/arm64/).closest('[id]')!.id,
    );
    unmount();
    return titles;
  };
  expect(ask('Ship arm64 too?')).toEqual(['Ship arm64 too?']);
  expect(ask('Which platforms?\n\nNotes:\n\n- arm64 has no tester')).toEqual(['Which platforms?']);
  // Many lines in one paragraph would be a wall of heavy text.
  expect(ask(`${'Each platform is a job of four minutes. '.repeat(8)}Ship arm64 too?`)).toEqual([]);
});

test('a choice row is named by its choice alone and never offers a second click to answer', () => {
  const question = { text: 'Which one?', choices: ['Red', 'Blue'], custom: false };
  const asked: Interaction = {
    id: 'q',
    kind: 'question',
    title: 'Question',
    state: 'pending',
    time: '2026-11-04T00:00:00Z',
    questions: [question],
  };
  render(<OneQuestion interaction={asked} question={question} chosen={['Red']} disabled={false} />);
  const red = screen.getByRole('radio', { name: 'Red' });
  expect(red.hasAttribute('aria-describedby')).toBe(false);
  expect(screen.queryByText(/again to answer/)).toBeNull();
});

test("a composer question's choices show inline code as code, and a short viewport gives the chip's room to the options", () => {
  const question = { text: 'Delete `a.txt`?', choices: ['Delete only `w1-probe.txt`', 'Keep it'], custom: false };
  const asked: Interaction = {
    id: 'q',
    kind: 'question',
    title: 'Question',
    state: 'pending',
    time: '2026-11-04T00:00:00Z',
    questions: [question],
  };
  const { container } = render(<OneQuestion interaction={asked} question={question} chosen={[]} disabled={false} />);
  // The radio keeps the choice's words as its name.
  const row = screen.getByRole('radio', { name: said('Delete only `w1-probe.txt`') }).closest('label')!;
  expect(row.querySelector('code')?.textContent).toBe('w1-probe.txt');
  expect(row.textContent).not.toContain('`');
  // Nodaic's Composer caps the block to a part of the window. The options scroll inside it: the question's box
  // gives up height (min-h-0 all the way up) and takes the keyboard's focus to scroll.
  expect(container.firstElementChild!.className).toContain('min-h-0');
  const scroller = screen.getByRole('region', { name: 'Question' });
  expect(scroller.contains(row)).toBe(true);
  expect(scroller.tabIndex).toBe(0);
  expect(scroller.className).toContain('min-h-0');
  // The header and the Thread row say Needs answer; the card does not repeat it.
  expect(screen.queryByText('Needs answer')).toBeNull();
});

const once = { id: 'approve_once', label: 'Allow once', allow_once: true };
const sessionWide = {
  id: 'approve_session',
  label: 'Allow all reading of files in this session',
  hint: 'Allows every file read without asking until this Copilot session ends.',
};
const deny = { id: 'reject', label: 'Deny', reject: true };
const read: Interaction = { ...write, id: 'r', title: 'Read file', detail: 'reports/queue-tests.txt' };
/** The card's footer buttons by name, left to right. */
const footer = () => screen.getAllByRole('button').map((b) => ({ name: b.textContent, variant: weightOf(b) }));

test('Allow once stays the primary, last, even when the provider lists the session grant first', () => {
  // Older requests may still list the session grant first.
  for (const order of [
    [once, sessionWide, deny],
    [sessionWide, once, deny],
  ]) {
    const { unmount } = render(
      <InteractionCard session={session} interaction={{ ...read, options: order }} onUpdate={() => {}} />,
    );
    expect(footer()).toEqual([
      { name: 'Deny', variant: 'neutral' },
      { name: 'Allow all reading of files in this session', variant: 'warning' },
      { name: 'Allow once', variant: 'primary' },
    ]);
    unmount();
  }
});

test('a wider grant says what it reaches in words, beside the one-time scope', () => {
  render(
    <InteractionCard
      session={session}
      interaction={{ ...read, options: [once, sessionWide, deny] }}
      onUpdate={() => {}}
    />,
  );
  expect(screen.getByText('Allow once applies to this request only.')).toBeTruthy();
  // The line says which button it is of, so two wider grants stay apart.
  expect(
    screen.getByText(`${sessionWide.label} ${sessionWide.hint[0].toLowerCase()}${sessionWide.hint.slice(1)}`),
  ).toBeTruthy();
});

test('without a wider grant there is no scope note; Deny is neutral, not red', () => {
  const { container } = render(
    <InteractionCard session={session} interaction={{ ...read, options: [once, deny] }} onUpdate={() => {}} />,
  );
  expect(screen.queryByText(/applies to this request only/)).toBeNull();
  expect(footer()).toEqual([
    { name: 'Deny', variant: 'neutral' },
    { name: 'Allow once', variant: 'primary' },
  ]);
  expect(container.querySelector('.bg-error-tint')).toBeNull();
});

test('a risky request keeps all actions neutral and explains the wider grant', () => {
  const risky: Interaction = {
    ...read,
    title: 'Run shell command',
    detail: 'rm -rf /',
    options: [once, sessionWide, deny],
  };
  render(<InteractionCard session={session} interaction={risky} onUpdate={() => {}} />);
  expect(footer()).toEqual([
    { name: 'Deny', variant: 'neutral' },
    { name: 'Allow all reading of files in this session', variant: 'neutral' },
    { name: 'Allow once', variant: 'neutral' },
  ]);
  expect(screen.getByText(/allows every file read without asking/)).toBeTruthy();
});

test('a path request raised by a risky shell command warns as a shell request does; its paths alone do not', () => {
  const paths: Interaction = {
    ...read,
    title: 'Access paths outside the workspace',
    detail: '/home/dev/x\n/home/dev/y',
    options: [once, deny],
  };
  const plain = render(<InteractionCard session={session} interaction={paths} onUpdate={() => {}} />);
  expect(screen.queryByText(/Outside the project/)).toBeNull();
  expect(footer().at(-1)).toEqual({ name: 'Allow once', variant: 'primary' });
  plain.unmount();
  // Only the command is checked: a safe command keeps the outside paths above it from counting.
  const safe = render(
    <InteractionCard
      session={session}
      interaction={{ ...paths, detail: '/home/dev/x\n\ntouch notes.txt' }}
      onUpdate={() => {}}
    />,
  );
  expect(screen.queryByText(/Outside the project/)).toBeNull();
  expect(footer().at(-1)).toEqual({ name: 'Allow once', variant: 'primary' });
  safe.unmount();
  render(
    <InteractionCard
      session={session}
      interaction={{ ...paths, detail: `${paths.detail}\n\nchmod 0644 ~/x && rm -f ~/y` }}
      onUpdate={() => {}}
    />,
  );
  expect(screen.getByText('Outside the project · Deletes files · Changes file permissions')).toBeTruthy();
  expect(footer().at(-1)).toEqual({ name: 'Allow once', variant: 'neutral' });
});

test('permissionButtons keeps every option and changes no decision id', () => {
  const other = { id: 'approve_location', label: 'Allow here' };
  const out = permissionButtons([sessionWide, deny, other, once], false);
  expect(out.map((b) => b.option.id)).toEqual(['reject', 'approve_session', 'approve_location', 'approve_once']);
  expect(out.map((b) => b.variant)).toEqual(['secondary', 'warning', 'secondary', 'primary']);
  // A request policy says a person must decide carries no `allow_once` mark: the allow with no wider scope is the one.
  expect(permissionButtons([other, deny], false).every((b) => b.variant === 'secondary')).toBe(true);
  const managed = permissionButtons([sessionWide, { id: 'approve_once', label: 'Allow once' }, deny], false);
  expect(managed.map((b) => [b.option.id, b.variant])).toEqual([
    ['reject', 'secondary'],
    ['approve_session', 'warning'],
    ['approve_once', 'primary'],
  ]);
});

test('a new permission request blocks stray Enter and Space even when it replaces an older request', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  onTestFinished(() => clock.mockRestore());
  const card = (id: string) => (
    <InteractionCard session={session} interaction={{ ...read, id, options: [once, deny] }} onUpdate={() => {}} />
  );
  const { rerender } = render(card('first'));
  const allow = () => screen.getByRole('button', { name: 'Allow once' });
  clock.mockReturnValue(ARRIVAL_GUARD_MS + 1);
  expect(fireEvent.keyDown(allow(), { key: 'Enter' })).toBe(true);

  rerender(card('second'));
  for (const key of ['Enter', ' ']) {
    expect(fireEvent.keyDown(allow(), { key })).toBe(false);
    expect(fireEvent.keyUp(allow(), { key })).toBe(false);
  }
  expect(fireEvent.keyDown(allow(), { key: 'Tab' })).toBe(true);
  clock.mockReturnValue(2 * ARRIVAL_GUARD_MS + 2);
  expect(fireEvent.keyDown(allow(), { key: 'Enter' })).toBe(true);
  expect(fireEvent.keyUp(allow(), { key: ' ' })).toBe(true);
});

test('a double click on Allow once sends one decision', async () => {
  let calls = 0;
  const api = {
    respond: () => {
      calls++;
      return new Promise<Interaction>(() => {});
    },
  };
  render(
    <ApiContext value={api as never}>
      <InteractionCard session={session} interaction={{ ...read, options: [once, deny] }} onUpdate={() => {}} />
    </ApiContext>,
  );
  const allow = screen.getByRole('button', { name: 'Allow once' });
  fireEvent.click(allow);
  fireEvent.click(allow);
  expect(calls).toBe(1);
});

test('typing /btw shows the aside cue beside Send as the text changes', async () => {
  const { user } = await openTask('t3');
  await user.type(composer(), '/');
  await screen.findByRole('listbox', { name: 'Commands' });
  // Read as a whole: a narrow row shows "Aside" alone and keeps the rest for screen readers.
  const row = () => composer().closest('form')!.textContent;
  expect(row()).not.toContain('Aside · not sent to the agent');
  await user.type(composer(), 'btw');
  expect(row()).toContain('Aside · not sent to the agent');
  await user.clear(composer());
  expect(row()).not.toContain('Aside · not sent to the agent');
});

test('while an answer is on its way the choice rows say they are disabled, so they stop looking pressable', () => {
  const question = { text: 'Which one?', choices: ['Red', 'Blue'], custom: false };
  const asked: Interaction = {
    id: 'q2',
    kind: 'question',
    title: 'Question',
    state: 'pending',
    time: '2026-11-04T00:00:00Z',
    questions: [question],
  };
  const rows = () => ['Red', 'Blue'].map((name) => off(screen.getByRole('radio', { name })));
  const { rerender } = render(
    <OneQuestion interaction={asked} question={question} chosen={['Red']} disabled={false} />,
  );
  expect(rows()).toEqual([false, false]);
  rerender(<OneQuestion interaction={asked} question={question} chosen={['Red']} disabled />);
  expect(rows()).toEqual([true, true]);
});

test('folder grants have a distinct scope and leave a pending path request unanswered', async () => {
  const api = {
    directoryAccess: vi
      .fn()
      .mockResolvedValue({ directories: [], project_id: 'p', project_directories: ['/existing'] }),
    changeDirectory: vi
      .fn()
      .mockResolvedValueOnce({ directories: ['/shared'] })
      .mockResolvedValueOnce({ directories: [] }),
    respond: vi.fn(),
  };
  const card = (grantable: boolean) => (
    <ApiContext value={api as never}>
      <InteractionCard
        session={session}
        interaction={{ ...read, path_access: 'shell', options: [{ ...once, allow_once: grantable }, deny] }}
        onUpdate={vi.fn()}
      />
    </ApiContext>
  );
  const { rerender } = render(card(false));
  expect(screen.queryByText('Manage folder access')).toBeNull();
  rerender(card(true));
  fireEvent.click(screen.getByRole('button', { name: 'Manage folder access' }));
  const input = await screen.findByRole('textbox', { name: 'Additional folder' });
  expect(screen.getByText(/Answer the current request separately/)).toBeTruthy();
  fireEvent.change(input, { target: { value: '/shared' } });
  fireEvent.click(screen.getByText('Allow for this thread'));
  await screen.findByText('/shared');
  expect(api.changeDirectory).toHaveBeenCalledWith('sessions', 't', 'grant', '/shared');
  fireEvent.click(screen.getByRole('button', { name: 'Revoke project access to /existing' }));
  await screen.findByText(/Grant removed/);
  expect(api.changeDirectory).toHaveBeenCalledWith('projects', 'p', 'revoke', '/existing');
  expect(api.respond).not.toHaveBeenCalled();
  expect(screen.getByText('Allow once')).toBeTruthy();
});

test('a project folder selected by browsing survives a failed grant and reports deferred access on retry', async () => {
  const api = {
    directoryAccess: vi.fn().mockResolvedValue({ directories: [] }),
    listDirs: vi.fn().mockResolvedValue({ path: '/shared', parent: '/', entries: [] }),
    changeDirectory: vi
      .fn()
      .mockRejectedValueOnce(new Error('Thread busy'))
      .mockResolvedValueOnce({ directories: ['/shared'], deferred: 1 }),
  };
  render(
    <ApiContext value={api as never}>
      <ProjectFolders
        project={{ id: 'p', name: 'p', dir: '/p', created_at: '', badge: { text: 'P', color: 'blue' } }}
        onTyped={vi.fn()}
      />
    </ApiContext>,
  );
  const input = await screen.findByRole('textbox', { name: 'Path of one more folder' });
  await waitFor(() => expect(input).toHaveProperty('disabled', false));
  fireEvent.click(screen.getByText('Browse'));
  const use = await screen.findByRole('button', { name: 'Use this folder' });
  await waitFor(() => expect(use).toHaveProperty('disabled', false));
  fireEvent.click(use);
  expect((input as HTMLInputElement).value).toBe('/shared');
  fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Thread busy');
  expect((input as HTMLInputElement).value).toBe('/shared');
  fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
  await screen.findByText(/Reopen affected threads/);
  expect(api.changeDirectory).toHaveBeenCalledWith('projects', 'p', 'grant', '/shared');
  expect(screen.getByRole('button', { name: 'Revoke access to /shared' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
