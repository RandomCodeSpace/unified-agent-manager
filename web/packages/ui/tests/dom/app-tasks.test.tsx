import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import * as data from '../../src/mock/data';
import { keysTaken } from '../../src/lib/overlays';
import {
  checked,
  closeConversation,
  fill,
  findNewThread,
  newThreadIn,
  projectRow,
  renderApp,
  rowActions,
  sidebar,
  suggestTitle,
  taskRow,
  wide,
} from './render';
import { onScreen } from './look';

const header = () => document.querySelector<HTMLElement>('main h1') ?? screen.getByRole('heading', { level: 1 });

describe('new task', () => {
  test('New task picks a project, and the first Send creates the task and opens it', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getAllByRole('button', { name: 'New thread' })[0]);
    await user.click(await projectRow(/notes-site/));
    await findNewThread('notes-site');
    expect(newThreadIn()).toBe('notes-site');
    const box = screen.getByRole('textbox', { name: 'Message' });
    await waitFor(() => expect(document.activeElement).toBe(box));
    await fill(user, box, 'Add a sitemap');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const log = within(await screen.findByRole('region', { name: 'Conversation' }));
    expect(await log.findByText('Add a sitemap')).toBeTruthy();
  });

  /** Holds the provider list until the returned function gives it, or fails it with `error`. */
  function holdProviders() {
    onTestFinished(() => vi.restoreAllMocks());
    const real = api.meta;
    let answer: (error?: Error) => void = () => {};
    const held = new Promise<void>((resolve, reject) => {
      answer = (error) => (error ? reject(error) : resolve());
    });
    vi.spyOn(api, 'meta').mockImplementation(() => held.then(real));
    return (error?: Error) => act(async () => answer(error));
  }
  async function pressEarly() {
    const { user } = renderApp('#task=t8');
    const side = await sidebar();
    await user.click(side.getAllByRole('button', { name: 'New thread' })[0]);
    expect(newThreadIn()).toBeNull();
    return { user };
  }

  test('a Project picked before the providers load opens its draft once they have', async () => {
    const answer = holdProviders();
    await pressEarly();
    await answer();
    await findNewThread('notes-site');
    expect(screen.queryByText(/^Could not start a thread/)).toBeNull();
  });

  test('a Project picked early gives way to a Thread opened meanwhile', async () => {
    const answer = holdProviders();
    const { user } = await pressEarly();
    await user.click((await sidebar()).getByRole('button', { name: /Fix re-attach redraw regression/ }));
    await answer();
    await waitFor(() => expect(header().textContent).toContain('Fix re-attach redraw regression'));
    expect(newThreadIn()).toBeNull();
  });

  test('a Project picked early says why when the providers do not load', async () => {
    const answer = holdProviders();
    await pressEarly();
    await answer(new Error('offline'));
    expect(await screen.findByText(/^Could not start a thread: The provider list has not loaded yet\./)).toBeTruthy();
  });

  test('while Copilot is slow to start a draft keeps its text and says so, then sends on the default model', async () => {
    onTestFinished(() => vi.restoreAllMocks());
    const real = api.meta;
    const reason = 'Copilot is slow to start. UAM tries again.';
    let slow = true;
    vi.spyOn(api, 'meta').mockImplementation(async () => {
      const meta = await real();
      if (!slow) return meta;
      const waits = { available: false, starting: true, signed_out: false, reason, models: [] };
      return { ...meta, providers: meta.providers.map((p) => ({ ...p, ...waits })) };
    });
    const create = vi.spyOn(api, 'createSession');
    const { user, mock } = renderApp();
    const side = await sidebar();
    expect(await screen.findByText(reason)).toBeTruthy();
    await user.click(side.getAllByRole('button', { name: 'New thread' })[0]);
    await user.click(await projectRow(/notes-site/));
    await findNewThread('notes-site');
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await fill(user, box, 'Add a sitemap');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect((await screen.findByRole('alert')).textContent).toContain(`${reason} Your message stays here.`);
    expect(box.value).toBe('Add a sitemap');
    expect(create).not.toHaveBeenCalled();

    slow = false;
    act(() => mock.broadcast('providers', {}));
    await waitFor(() => expect(screen.queryByText(reason)).toBeNull());
    const { providers } = await real();
    expect(box.value).toBe('Add a sitemap');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const model = create.mock.calls[0][0].model!;
    expect(model).not.toBe('');
    expect(providers.flatMap((p) => p.models).map((m) => m.id)).toContain(model);
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
  });

  test('a first message of only an attachment creates the task and sends it without text', async () => {
    const { user, mock } = renderApp();
    const side = await sidebar();
    await user.click(side.getAllByRole('button', { name: 'New thread' })[0]);
    await user.click(await projectRow(/notes-site/));
    await findNewThread('notes-site');
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBe('true');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const log = within(await screen.findByRole('region', { name: 'Conversation' }));
    expect((await log.findByRole('link', { name: /^build\.log/ })).getAttribute('href')).toBeTruthy();
    const sent = mock.received.filter((r) => r.route === 'prompt');
    expect(sent).toHaveLength(1);
    expect(sent[0].body.text).toBe('');
    expect(sent[0].body.attachments).toHaveLength(1);
  });

  test('a first Send whose upload fails keeps the stored files in the draft and names the lost one', async () => {
    const { user, mock } = renderApp();
    onTestFinished(() => vi.restoreAllMocks());
    const real = api.upload;
    vi.spyOn(api, 'upload').mockImplementation((id, file, progress, model) =>
      file.name === 'b.log'
        ? { done: Promise.reject(new ApiError(507, 'disk full')), abort: () => {} }
        : real(id, file, progress, model),
    );
    const side = await sidebar();
    await user.click(side.getAllByRole('button', { name: 'New thread' })[0]);
    await user.click(await projectRow(/notes-site/));
    await findNewThread('notes-site');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, [
      new File(['first\n'], 'a.log', { type: 'text/plain' }),
      new File(['second\n'], 'b.log', { type: 'text/plain' }),
      new File(['third\n'], 'c.log', { type: 'text/plain' }),
    ]);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    expect(await screen.findByText(/b\.log did not upload: .*attach b\.log again\./)).toBeTruthy();
    // The files that did upload, before and after the failed one, wait in the composer.
    expect(await screen.findByRole('button', { name: 'Remove a.log' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove c.log' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove b.log' })).toBeNull();
    expect(mock.received.filter((r) => r.route === 'prompt')).toHaveLength(0);
  });

  test('Alt+N opens the page in the project of the open thread, and Alt with a number takes another one', async () => {
    const { user } = renderApp('#task=t1');
    await sidebar();
    await screen.findByRole('textbox', { name: /^(Message|Guide)/ });
    await user.keyboard('{Alt>}n{/Alt}');
    await findNewThread('unified-agent-manager');
    const rows = within(screen.getByRole('list', { name: 'Projects' })).getAllByText(/^Alt\+\d$/);
    expect(rows.map((key) => key.textContent)).toEqual(['Alt+1', 'Alt+2', 'Alt+3']);
    await user.keyboard('{Alt>}[Digit1]{/Alt}');
    await findNewThread('dotfiles');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Message' })));
    expect((await projectRow(/dotfiles/)).getAttribute('aria-pressed')).toBe('true');
  });

  test('a project change keeps the field and its text when the new draft cannot be stored', async () => {
    const { user } = renderApp('#new=p3');
    await findNewThread('notes-site');
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await fill(user, box, 'Add a sitemap');
    await waitFor(() => expect(localStorage.getItem('uam.draft.new.p3')).toContain('Add a sitemap'));
    const write = localStorage.setItem.bind(localStorage);
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'uam.draft.new.p2') throw new DOMException('Storage full', 'QuotaExceededError');
      write(key, value);
    });
    onTestFinished(() => spy.mockRestore());
    await user.click(await projectRow(/dotfiles/));
    expect(spy).toHaveBeenCalledWith('uam.draft.new.p2', expect.stringContaining('Add a sitemap'));
    expect(newThreadIn()).toBe('notes-site');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('Add a sitemap');
    expect(localStorage.getItem('uam.draft.new.p3')).toContain('Add a sitemap');
    expect(screen.getByText(/Could not save the draft/)).toBeTruthy();
  });

  test('changing project with an empty field leaves the draft of another window in its project', async () => {
    const { user } = renderApp('#new=p3');
    await findNewThread('notes-site');
    const other = JSON.stringify({ text: 'Change the blog', files: [], attachments: [] });
    localStorage.setItem('uam.draft.new.p3', other);
    await user.click(await projectRow(/dotfiles/));
    await findNewThread('dotfiles');
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('');
    expect(localStorage.getItem('uam.draft.new.p3')).toBe(other);
  });

  test('another project takes the text and the files along, and a draft that is there already stays one of its own', async () => {
    const { user } = renderApp('#new=p3');
    const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    await screen.findByRole('textbox', { name: 'Message' });
    await fill(user, box(), 'Add a sitemap');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['a line'], 'notes.txt', { type: 'text/plain' }));
    expect(await screen.findByRole('button', { name: 'Remove notes.txt' })).toBeTruthy();
    await user.click(await projectRow(/dotfiles/));
    await findNewThread('dotfiles');
    expect(box().value).toBe('Add a sitemap');
    expect(screen.getByRole('button', { name: 'Remove notes.txt' })).toBeTruthy();
    const list = await sidebar();
    expect(list.queryByRole('button', { name: /^Add a sitemap / })).toBeNull();

    // A second text in the first project, which goes to the project that has one.
    act(() => void (window.location.hash = '#new=p3'));
    await findNewThread('notes-site');
    expect(box().value).toBe('');
    await fill(user, box(), 'Fix the feed');
    await user.click(await projectRow(/dotfiles/));
    await findNewThread('dotfiles');
    expect(box().value).toBe('Fix the feed');
    expect(window.location.hash).toBe('#new=p2/2');
    expect(list.queryByRole('button', { name: /^Fix the feed / })).toBeNull();
    await user.click(await list.findByRole('button', { name: /^Add a sitemap .*dotfiles/ }));
    await waitFor(() => expect(box().value).toBe('Add a sitemap'));
    expect(screen.getByRole('button', { name: 'Remove notes.txt' })).toBeTruthy();
    expect(list.getByRole('button', { name: /^Fix the feed / })).toBeTruthy();
  });

  test('with many projects the ones used last come first, a field finds the others, and one row shows all', async () => {
    const state = data.seed();
    const [first] = state.projects;
    for (let i = 1; i <= 12; i++)
      state.projects.push({
        ...first,
        id: `more${i}`,
        name: `More ${i}`,
        dir: `/srv/more-${i}`,
        created_at: '2020-01-01T00:00:00Z',
      });
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const { user } = renderApp('#new=p3');
    await findNewThread('notes-site');
    const list = within(screen.getByRole('list', { name: 'Projects' }));
    expect(list.getAllByRole('button')).toHaveLength(8 + 2);
    expect(list.getAllByRole('button')[0].textContent).not.toMatch(/^More/);
    expect(list.queryByRole('button', { name: /^More 12/ })).toBeNull();
    const find = screen.getByRole('searchbox', { name: 'Find a project' });
    await fill(user, find, 'more 12');
    expect(list.getByRole('button', { name: /^More 12/ })).toBeTruthy();
    await user.clear(find);
    await user.click(list.getByRole('button', { name: `${state.projects.length - 8} more` }));
    expect(list.getByRole('button', { name: /^More 12/ })).toBeTruthy();
  });

  test('Add a project is the last row of the projects', async () => {
    const { user } = renderApp('#new=p3');
    await user.click(await projectRow(/^Add a project/));
    expect(await screen.findByRole('region', { name: 'Add a project' })).toBeTruthy();
  });

  test('Alt+N in the terminal stays with the shell', async () => {
    renderApp();
    await sidebar();
    // A key the command line does not handle bubbles from its input, as with Option+N on macOS.
    const term = document.body.appendChild(document.createElement('div'));
    term.dataset.commandRunner = '';
    const input = term.appendChild(document.createElement('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Dead', code: 'KeyN', altKey: true, bubbles: true }));
    await new Promise((r) => setTimeout(r, 15));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    term.remove();
  });
});

describe('task lifecycle', () => {
  async function openMenu(user: ReturnType<typeof renderApp>['user']) {
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    return waitFor(() => {
      const el = document.querySelector<HTMLElement>('[role="menu"]');
      expect(el).not.toBeNull();
      return el!;
    });
  }

  test('settle then reopen from the header menu', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    // Its folder's counts do not decide: Settle asks the service, whose refusal asks first.
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: /^Settle\b/ }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' })).getByRole('button', {
        name: 'Settle anyway',
      }),
    );
    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeTruthy();
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Reopen' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull());
  });

  test('the finished state in the header opens the settle check: its last result, Check now, and whether UAM suggests settling', async () => {
    const state = data.seed();
    const at = new Date(Date.now() - 2 * 3_600_000).toISOString();
    state.tasks.find((t) => t.id === 't3')!.settle_check = { choice: 'asks', at };
    vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const check = vi.spyOn(api, 'checkSettle');
    await user.click(within(document.querySelector('main')!).getByRole('button', { name: 'Finished' }));
    const settle = within(await screen.findByRole('dialog', { name: 'Settle suggestion' }));
    expect(settle.getByText('Last check: asks you something · 2h ago')).toBeTruthy();
    const now = settle.getByRole('button', { name: 'Check now' }) as HTMLButtonElement;
    const suggest = settle.getByRole('switch', { name: 'Suggest settling' });
    // Off, the settle check skips the thread, so there is no check to start either.
    await user.click(suggest);
    await waitFor(() => expect(checked(suggest)).toBe('false'));
    expect(now.disabled).toBe(true);
    await user.click(suggest);
    await waitFor(() => expect(now.disabled).toBe(false));
    expect(checked(suggest)).toBe('true');
    await user.click(now);
    await waitFor(() => expect(check).toHaveBeenCalledWith('t3'));
  });

  test('archive makes the task read-only; delete removes it and its draft', async () => {
    localStorage.setItem('uam.draft.t10', JSON.stringify({ text: 'unsent words', files: [], attachments: [] }));
    const { user } = renderApp('#task=t10');
    await waitFor(() => expect(header().textContent).toBe('Bump dependencies'));
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Archive' }));
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Delete' }));
    const del = await screen.findByRole('alertdialog', { name: /Delete “Bump dependencies”\?/ });
    await user.click(within(del).getByRole('button', { name: 'Delete thread' }));
    expect(await screen.findByRole('heading', { level: 1, name: /^All threads/ })).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(screen.queryByRole('button', { name: /Bump dependencies/ })).toBeNull();
    // The open composer's last write on the way out does not bring the deleted Thread's draft back.
    expect(localStorage.getItem('uam.draft.t10')).toBeNull();
  });

  test('close conversation confirms first', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await closeConversation(user);
    // The focus is back at what asked, and a closed conversation has nothing to close.
    const page = within(screen.getByRole('region', { name: 'Agent and MCP servers' }));
    await waitFor(() => expect(page.queryByRole('button', { name: 'Close conversation…' })).toBeNull());
    expect(page.getByRole('region', { name: 'MCP servers' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Conversation closed'));
  });

  test('rename in the header saves the new name', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await user.click(screen.getByRole('button', { name: 'Rename thread' }));
    const input = await screen.findByRole('textbox', { name: 'Thread name' });
    await user.clear(input);
    await fill(user, input, 'Doctor terminal row');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(header().textContent).toBe('Doctor terminal row'));
  });

  test('rename on a generated title opens with that title, and saving it unchanged sends nothing', async () => {
    const { user } = renderApp('#task=t2');
    await waitFor(() => expect(header().textContent).toBe('Explain how the CPR probe decides the glyph set'));
    await user.click(screen.getByRole('button', { name: 'Rename thread' }));
    const input = await screen.findByRole('textbox', { name: 'Thread name' });
    expect(input).toHaveProperty('value', 'Explain how the CPR probe decides the glyph set');
    const fetch = vi.spyOn(window, 'fetch');
    try {
      await user.keyboard('{Enter}');
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Thread name' })).toBeNull());
      const patches = fetch.mock.calls.filter(
        ([url, options]) => String(url).endsWith('/api/sessions/t2') && options?.method === 'PATCH',
      );
      expect(patches).toHaveLength(0);
    } finally {
      fetch.mockRestore();
    }
  });

  test.each([
    { saved: 'Name changed elsewhere', requests: 0, name: 'the latest name' },
    { saved: 'Doctor: add terminal line', requests: 1, name: 'the previous name' },
  ])('rename uses the latest session when the open editor saves $name', async ({ saved, requests }) => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await user.click(screen.getByRole('button', { name: 'Rename thread' }));
    const input = await screen.findByRole('textbox', { name: 'Thread name' });
    const fetch = vi.spyOn(window, 'fetch');
    try {
      // Another client updates the summary while this editor keeps its original text.
      await act(async () => {
        await api.rename('t3', 'Name changed elsewhere');
      });
      await waitFor(() =>
        expect(document.querySelector('[data-key="t3"]')?.textContent).toContain('Name changed elsewhere'),
      );
      expect(input).toHaveProperty('value', 'Doctor: add terminal line');
      fetch.mockClear();

      await user.clear(input);
      await fill(user, input, saved);
      await user.keyboard('{Enter}');
      await waitFor(() => expect(header().textContent).toBe(saved));
      const patches = fetch.mock.calls.filter(
        ([url, options]) => String(url).endsWith('/api/sessions/t3') && options?.method === 'PATCH',
      );
      expect(patches).toHaveLength(requests);
      if (requests) expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ name: saved });
    } finally {
      fetch.mockRestore();
    }
  });

  test('Suggest a title replaces the name with the new title, is disabled while it is made, and a refusal is the notice line', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const asked = vi.spyOn(api, 'regenerateTitle');
    onTestFinished(() => vi.restoreAllMocks());
    await suggestTitle(user);
    // While the title is made the button waits: a second request would be refused. The field keeps its focus and its words.
    await user.click(await screen.findByRole('button', { name: 'Rename thread' }));
    const wait = await screen.findByRole('button', { name: 'Suggest a title' });
    expect(wait.getAttribute('aria-disabled')).toBe('true');
    await user.click(wait);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Thread name' }));
    expect(asked).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(header().textContent).toBe('Regenerated title'), { timeout: 3000 });
    asked.mockRejectedValueOnce(new ApiError(422, 'no model can title this thread'));
    await suggestTitle(user);
    expect(await screen.findByText(/Could not regenerate the title: no model can title this thread/)).toBeTruthy();
  });

  test('Suggest a title says when it is done whether a new title was made or the old one was kept', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const regenerate = () => suggestTitle(user);
    await regenerate();
    // Nothing is said while the title is made.
    expect(screen.queryByText(/^Title updated/)).toBeNull();
    // The new title stands where the old one was: only a screen reader is told.
    const told = await screen.findByText('Title updated: Regenerated title', undefined, { timeout: 3000 });
    expect(told.closest('output, [role=status]')).toBeTruthy();
    expect(header().textContent).toBe('Regenerated title');
    // The mock's model gives no title the second time, so the one the Thread has stays.
    await regenerate();
    expect(await screen.findByText('Title kept: Regenerated title', undefined, { timeout: 3000 })).toBeTruthy();
    expect(header().textContent).toBe('Regenerated title');
  });

  test('Suggest a title says nothing about a Thread deleted while its title was made', async () => {
    const { user } = renderApp('#task=t3');
    onTestFinished(() => vi.restoreAllMocks());
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const asked = vi.spyOn(api, 'regenerateTitle');
    await suggestTitle(user);
    await act(async () => {
      // Accepted, then deleted at once: the mock makes the title a second later.
      expect((await asked.mock.results[0].value).title_pending).toBe(true);
      await api.stage('t3', 'archive', { force: true });
      await api.deleteSession('t3');
    });
    await waitFor(() => expect(document.querySelector('[data-key="t3"]')).toBeNull());
    // Longer than the mock takes to make the title.
    await act(() => new Promise((done) => setTimeout(done, 1600)));
    expect(screen.queryByText(/^Title (updated|kept)/)).toBeNull();
  });

  test('Suggest a title leaves title_pending to the stream: a reply that lands after the job ended does not undo it', async () => {
    const { user } = renderApp('#task=t3');
    onTestFinished(() => vi.restoreAllMocks());
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const real = api.regenerateTitle;
    // The reply says pending, at a time no older than the frame that ended the job, and comes after it.
    vi.spyOn(api, 'regenerateTitle').mockImplementation(async (id) => {
      const s = await real(id);
      await new Promise((done) => setTimeout(done, 1600));
      return { ...s, title_pending: true, updated_at: '2999-01-01T00:00:00Z' };
    });
    await suggestTitle(user);
    await screen.findByText('Title updated: Regenerated title', undefined, { timeout: 4000 });
    await user.click(await screen.findByRole('button', { name: 'Rename thread' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Suggest a title' }).getAttribute('aria-disabled')).toBeNull(),
    );
    expect(screen.queryByText('Waiting for a title…')).toBeNull();
  });

  test('a busy task cannot be settled and says why', async () => {
    const { user } = renderApp('#task=t1');
    await waitFor(() => expect(header().textContent).toBe('Fix re-attach redraw regression'));
    const menu = await openMenu(user);
    expect(
      within(menu)
        .getByRole('menuitem', { name: /^Settle/ })
        .getAttribute('aria-disabled'),
    ).toBe('true');
    expect(await rowActions(user, 't1')).not.toContain('Settle');
    // Settle and Archive are disabled for the same reason: the menu says it in a few words, a resting pointer and a
    // screen reader get the sentence.
    for (const name of ['Settle when it is done', 'Archive']) {
      const item = within(menu).getByRole('menuitem', {
        name,
        description: /^To settle or archive this thread, stop the turn or let it end/,
      });
      expect(item.title).toMatch(/^To settle or archive this thread, stop the turn/);
      // The whole sentence is what a screen reader says after the name.
      expect(within(menu).getByRole('menuitem', { name, description: item.title })).toBe(item);
    }
  });

  test('a finished task that compacts between turns cannot be settled or archived and says why', async () => {
    const state = data.seed();
    state.tasks.find((t) => t.id === 't3')!.compacting = true;
    vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const menu = await openMenu(user);
    for (const name of ['Settle after compaction', 'Archive'])
      expect(
        within(menu)
          .getByRole('menuitem', {
            name,
            description: 'To settle or archive this thread, wait until the compaction ends.',
          })
          .getAttribute('aria-disabled'),
      ).toBe('true');
    expect(await rowActions(user, 't3')).not.toContain('Settle');
  });
});

test('on a phone the logo of a thread opens the list, which draws only the rows near its view and leaves the keys free', async () => {
  wide(390, 844);
  const state = data.seed();
  const base = state.tasks.find((t) => t.id === 't3')!;
  for (let i = 0; i < 60; i++)
    state.tasks.push({ ...structuredClone(base), thread_group: undefined, id: `more-${i}`, name: `More ${i}` });
  vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
  const { user } = renderApp('#task=t8');
  await screen.findByRole('region', { name: 'Conversation' });
  const listed = () => onScreen('ul[aria-label="Unsettled threads"] [data-key]').length;
  for (let i = 0; i < 2; i++) {
    expect(listed()).toBe(0);
    await user.click(await screen.findByRole('button', { name: /^Home, \d+ need you$/ }));
    await waitFor(() => expect(listed()).toBeGreaterThan(10));
    expect(listed()).toBeLessThan(80);
    // It is a page, no open popup: the shortcuts of the page work.
    expect(keysTaken()).toBe(false);
    await user.click(taskRow('t8')!);
    await screen.findByRole('region', { name: 'Conversation' });
  }
});
