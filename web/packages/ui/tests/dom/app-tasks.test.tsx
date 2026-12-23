import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, ApiError, readOnly } from '../../src/api';
import * as data from '../../src/mock/data';
import { fill, renderApp, sidebar } from './render';

const header = () => document.querySelector<HTMLElement>('main h1') ?? screen.getByRole('heading', { level: 1 });

describe('new task', () => {
  test('New task picks a project, and the first Send creates the task and opens it', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'New thread' }));
    const palette = await screen.findByRole('dialog');
    await user.click(within(palette).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(header().textContent).toBe('New thread in notes-site'));
    expect(screen.getByText('New thread in notes-site')).toBeTruthy();
    const box = screen.getByRole('textbox', { name: 'Message' });
    await waitFor(() => expect(document.activeElement).toBe(box));
    await fill(user, box, 'Add a sitemap');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const log = within(await screen.findByRole('log'));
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
  async function pickEarly() {
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: 'New thread' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(screen.queryByText('New thread in notes-site')).toBeNull();
    return { user, side };
  }

  test('a Project picked before the providers load opens its draft once they have', async () => {
    const answer = holdProviders();
    await pickEarly();
    await answer();
    expect(await screen.findByText('New thread in notes-site')).toBeTruthy();
    expect(screen.queryByText(/^Could not start a thread/)).toBeNull();
  });

  test('a Project picked early gives way to a Thread opened meanwhile', async () => {
    const answer = holdProviders();
    const { user, side } = await pickEarly();
    await user.click(side.getByRole('button', { name: /Fix re-attach redraw regression/ }));
    await answer();
    await waitFor(() => expect(header().textContent).toContain('Fix re-attach redraw regression'));
    expect(screen.queryByText('New thread in notes-site')).toBeNull();
  });

  test('a Project picked early says why when the providers do not load', async () => {
    const answer = holdProviders();
    await pickEarly();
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
    await user.click(side.getByRole('button', { name: 'New thread' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
    await screen.findByText('New thread in notes-site');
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
    await user.click(side.getByRole('button', { name: 'New thread' }));
    const palette = await screen.findByRole('dialog');
    await user.click(within(palette).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(header().textContent).toBe('New thread in notes-site'));
    expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBe('true');
    const input = document.querySelector<HTMLInputElement>('form input[type="file"]')!;
    await user.upload(input, new File(['hello from a log\n'], 'build.log', { type: 'text/plain' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-disabled')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
    const log = within(await screen.findByRole('log'));
    expect(await log.findByTitle('Open build.log')).toBeTruthy();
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
    await user.click(side.getByRole('button', { name: 'New thread' }));
    const palette = await screen.findByRole('dialog');
    await user.click(within(palette).getByRole('option', { name: /notes-site/ }));
    await waitFor(() => expect(header().textContent).toBe('New thread in notes-site'));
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

  test('Alt+N opens the palette; Escape closes it', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.keyboard('{Alt>}n{/Alt}');
    const palette = await screen.findByRole('dialog');
    expect(within(palette).getAllByRole('option').length).toBeGreaterThanOrEqual(3);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });

  test("the palette opens on a highlighted Project; arrows move it and Enter opens that Project's draft", async () => {
    const { user } = renderApp();
    await sidebar();
    await user.keyboard('{Alt>}n{/Alt}');
    const palette = within(await screen.findByRole('dialog'));
    const search = palette.getByRole('combobox', { name: 'Search projects' });
    await waitFor(() => expect(document.activeElement).toBe(search));
    const options = palette.getAllByRole('option');
    const at = () => options.findIndex((o) => o.id === search.getAttribute('aria-activedescendant'));
    await waitFor(() => expect(at()).toBeGreaterThanOrEqual(0));
    const next = Math.min(at() + 1, options.length - 1);
    await user.keyboard('{ArrowDown}');
    expect(at()).toBe(next);
    const name = options[next].querySelector('[title]')!.previousElementSibling!.textContent!;
    await user.keyboard('{Enter}');
    await waitFor(() => expect(header().textContent).toBe('New thread in notes-site'));
    expect(screen.getByText(`New thread in ${name}`)).toBeTruthy();
  });

  test('palette numbers stay with their project while searching, and no match offers Add project', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.keyboard('{Alt>}n{/Alt}');
    const palette = within(await screen.findByRole('dialog'));
    const last = palette.getAllByRole('option').at(-1)!;
    const name = last.querySelector('[title]')!.previousElementSibling!.textContent!;
    const key = within(last).getByText(/^Alt\+\d$/).textContent;
    const search = palette.getByRole('combobox', { name: 'Search projects' });
    await fill(user, search, name);
    expect(palette.getAllByRole('option')).toHaveLength(1);
    expect(within(palette.getByRole('option')).getByText(/^Alt\+\d$/).textContent).toBe(key);
    await fill(user, search, 'zzzz');
    await user.click(palette.getByRole('button', { name: 'Add project' }));
    expect(await screen.findByRole('dialog', { name: 'Choose a project folder' })).toBeTruthy();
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
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Settle' }));
    await user.click(
      within(await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' })).getByRole('button', {
        name: 'Settle anyway',
      }),
    );
    expect(await screen.findByRole('button', { name: 'Reopen' })).toBeTruthy();
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Reopen' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull());
  });

  test('the thread menu opens its Project settings, and turns the settle suggestion off and on again', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Project settings…' }));
    const dialog = within(await screen.findByRole('dialog', { name: /Edit project/ }));
    expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'unified-agent-manager');
    await user.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Edit project/ })).toBeNull());
    // Off, the settle check skips the thread, so the menu offers no check either.
    let menu = within(await openMenu(user));
    expect(menu.getByRole('menuitem', { name: /^Check if it can settle/ })).toBeTruthy();
    await user.click(menu.getByRole('menuitem', { name: /^Never suggest settling/ }));
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    menu = within(await openMenu(user));
    await waitFor(() => expect(menu.getByRole('menuitem', { name: /^Suggest settling/ })).toBeTruthy());
    expect(menu.queryByRole('menuitem', { name: /^Check if it can settle/ })).toBeNull();
    await user.click(menu.getByRole('menuitem', { name: /^Suggest settling/ }));
    await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    menu = within(await openMenu(user));
    await waitFor(() => expect(menu.getByRole('menuitem', { name: /^Check if it can settle/ })).toBeTruthy());
    expect(menu.getByRole('menuitem', { name: /^Never suggest settling/ })).toBeTruthy();
  });

  test('archive asks first, then the task is read-only; delete removes it and its draft', async () => {
    localStorage.setItem('uam.draft.t10', JSON.stringify({ text: 'unsent words', files: [], attachments: [] }));
    const { user } = renderApp('#task=t10');
    await waitFor(() => expect(header().textContent).toBe('Bump dependencies'));
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Archive' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Archive this thread?' });
    await user.click(within(confirm).getByRole('button', { name: 'Archive thread' }));
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Delete' }));
    const del = await screen.findByRole('alertdialog', { name: /Delete “Bump dependencies”\?/ });
    await user.click(within(del).getByRole('button', { name: 'Delete thread' }));
    expect(await screen.findByRole('heading', { level: 1, name: /^Needs you/ })).toBeTruthy();
    expect(window.location.hash).toBe('');
    expect(screen.queryByRole('button', { name: /Bump dependencies/ })).toBeNull();
    // The open composer's last write on the way out does not bring the deleted Thread's draft back.
    expect(localStorage.getItem('uam.draft.t10')).toBeNull();
  });

  test('close conversation confirms first', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Close conversation' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Close this conversation?' });
    await user.click(within(confirm).getByRole('button', { name: 'Close conversation' }));
    await waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    const menu = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[role="menu"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(within(menu).queryByRole('menuitem', { name: 'Close conversation' })).toBeNull();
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
        expect(document.querySelector('[data-task-row="t3"]')?.textContent).toContain('Name changed elsewhere'),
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

  test('Regenerate title replaces the name with the new title, is disabled while it is made, and a refusal is the notice line', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const item = async () => within(await openMenu(user)).getByRole('menuitem', { name: 'Regenerate title' });
    await user.click(await item());
    // While the title is made the item waits: a second request would be refused.
    await waitFor(async () => expect((await item()).getAttribute('aria-disabled')).toBe('true'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(header().textContent).toBe('Regenerated title'), { timeout: 3000 });
    vi.spyOn(api, 'regenerateTitle').mockRejectedValueOnce(new ApiError(422, 'no model can title this thread'));
    await user.click(await item());
    expect(await screen.findByText(/Could not regenerate the title: no model can title this thread/)).toBeTruthy();
  });

  test('Regenerate title says when it is done whether a new title was made or the old one was kept', async () => {
    const { user } = renderApp('#task=t3');
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const regenerate = async () =>
      user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Regenerate title' }));
    const region = () => document.querySelector('[data-title-toast]')!;
    const toast = () => region().textContent;
    // One live region stays mounted and its text changes in place.
    expect(region().getAttribute('role')).toBe('status');
    expect(region().getAttribute('aria-live')).toBe('polite');
    expect(region().getAttribute('aria-atomic')).toBe('true');
    const mounted = region();
    await regenerate();
    // Nothing is said while the title is made.
    expect(toast()).toBe('');
    await waitFor(() => expect(toast()).toBe('Title updated: Regenerated title'), { timeout: 3000 });
    expect(region()).toBe(mounted);
    expect(header().textContent).toBe('Regenerated title');
    // The toast hides after 5 seconds.
    await waitFor(() => expect(toast()).toBe(''), { timeout: 7000 });
    // The mock's model gives no title the second time, so the one the Thread has stays.
    await regenerate();
    await waitFor(() => expect(toast()).toBe('Title kept: Regenerated title'), { timeout: 3000 });
    expect(header().textContent).toBe('Regenerated title');
  });

  test('Regenerate title says nothing about a Thread deleted while its title was made', async () => {
    const { user } = renderApp('#task=t3');
    onTestFinished(() => vi.restoreAllMocks());
    await waitFor(() => expect(header().textContent).toBe('Doctor: add terminal line'));
    const asked = vi.spyOn(api, 'regenerateTitle');
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Regenerate title' }));
    await act(async () => {
      // Accepted, then deleted at once: the mock makes the title a second later.
      expect((await asked.mock.results[0].value).title_pending).toBe(true);
      await api.stage('t3', 'archive', { force: true });
      await api.deleteSession('t3');
    });
    await waitFor(() => expect(document.querySelector('[data-task-row="t3"]')).toBeNull());
    // Longer than the mock takes to make the title.
    await act(() => new Promise((done) => setTimeout(done, 1600)));
    expect(document.querySelector('[data-title-toast]')?.textContent).toBe('');
  });

  test('Regenerate title leaves title_pending to the stream: a reply that lands after the job ended does not undo it', async () => {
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
    await user.click(within(await openMenu(user)).getByRole('menuitem', { name: 'Regenerate title' }));
    await waitFor(
      () => expect(document.querySelector('[data-title-toast]')?.textContent).toBe('Title updated: Regenerated title'),
      { timeout: 4000 },
    );
    await waitFor(async () =>
      expect(
        within(await openMenu(user))
          .getByRole('menuitem', { name: 'Regenerate title' })
          .getAttribute('aria-disabled'),
      ).toBeNull(),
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
    expect(document.querySelector('[data-task-row="t1"] [data-settle]')).toBeNull();
    // Settle and Archive are disabled for the same reason: it shows once and describes both.
    const reason = within(menu).getByText(/^To settle or archive this thread, stop the turn or let it end/);
    expect(reason.id).toBeTruthy();
    for (const name of [/^Settle/, /^Archive$/])
      expect(within(menu).getByRole('menuitem', { name }).getAttribute('aria-describedby')).toBe(reason.id);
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
    for (const name of [/^Settle/, /^Archive$/])
      expect(within(menu).getByRole('menuitem', { name }).getAttribute('aria-disabled')).toBe('true');
    expect(within(menu).getByText('To settle or archive this thread, wait until the compaction ends.')).toBeTruthy();
    expect(document.querySelector('[data-task-row="t3"] [data-settle]')).toBeNull();
  });
});

describe('phone drawer', () => {
  test('mounts its first rows while closed once the page is idle, the rest once open, then keeps the list while closed: skipped, out of reach and unread', async () => {
    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
    window.innerWidth = 390;
    const state = data.seed();
    const base = state.tasks.find((t) => t.id === 't3')!;
    for (let i = 0; i < 60; i++) state.tasks.push({ ...structuredClone(base), id: `more-${i}`, name: `More ${i}` });
    vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { user } = renderApp();
    await screen.findByRole('heading', { level: 1, name: /^Needs you/ });
    const toggle = screen.getByRole('button', { name: /^Show sidebar/ });
    // Once the page is idle the closed drawer mounts the rows that fill it, so the first opening only slides it in;
    // the rest wait for it to open, or the opening would style and lay them all out at once.
    const listed = () => document.querySelectorAll('ul[aria-label="Unsettled threads"] [data-task-row]').length;
    await waitFor(() => expect(listed()).toBeGreaterThan(0), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listed()).toBeLessThan(60);
    await user.click(toggle);
    const drawer = await screen.findByRole('dialog', { name: 'Threads' });
    const rows = () => drawer.querySelectorAll('ul[aria-label="Unsettled threads"] [data-task-row]').length;
    await waitFor(() => expect(drawer.querySelectorAll('[data-task-row^="more-"]')).toHaveLength(60));
    // Rows mount in batches of 16, so the clones can all be in before the last batch of the rest.
    await waitFor(() => expect(rows()).toBe(state.tasks.filter((t) => !readOnly(t)).length));
    const all = rows();
    expect(all).toBeGreaterThan(60);
    await user.click(within(drawer).getByRole('button', { name: /^Hide sidebar/ }));
    await waitFor(() =>
      expect(document.querySelector('[role="dialog"][aria-label="Threads"]:not([aria-hidden="true"])')).toBeNull(),
    );
    expect(drawer.isConnected).toBe(true);
    expect(drawer.getAttribute('aria-hidden')).toBe('true');
    // Closed, it is no open popup: the page's shortcuts work again.
    expect(drawer.hasAttribute('data-popup')).toBe(false);
    expect(rows()).toBe(all);
    await user.click(toggle);
    expect(await screen.findByRole('dialog', { name: 'Threads' })).toBe(drawer);
    expect(drawer.hasAttribute('aria-hidden')).toBe(false);
  });

  test('Esc closes it every time and focus goes back to its toggle', async () => {
    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
    window.innerWidth = 390;
    const { user } = renderApp();
    await screen.findByRole('heading', { level: 1, name: /^Needs you/ });
    const toggle = screen.getByRole('button', { name: /^Show sidebar/ });
    for (let i = 0; i < 3; i++) {
      await user.click(toggle);
      const drawer = await screen.findByRole('dialog', { name: 'Threads' });
      // The drawer holds focus, not its Hide button: a tip shown there would take the first Esc.
      await waitFor(() => expect(document.activeElement).toBe(drawer));
      await user.keyboard('{Escape}');
      await waitFor(() =>
        expect(document.querySelector('[role="dialog"][aria-label="Threads"]:not([aria-hidden="true"])')).toBeNull(),
      );
      await waitFor(() => expect(document.activeElement).toBe(toggle));
    }
  });
});
