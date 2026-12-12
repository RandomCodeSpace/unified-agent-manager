import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { openMenu, openTask, renderApp } from './render';

describe('MCP servers', () => {
  test.each(['Sign in', 'Sign in again'])('a public callback finishes in its own tab for %s', async (action) => {
    const { user } = renderApp('#task=t1');
    const Source = window.EventSource;
    let stream: EventSource | undefined;
    window.EventSource = class extends Source {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        if (String(url).startsWith('/api/events?session=t1'))
          this.addEventListener('snapshot', (e) => {
            stream = e.target as EventSource;
          });
      }
    };
    await screen.findByRole('region', { name: 'Conversation' });
    await waitFor(() => expect(stream).toBeDefined());
    const original = window.fetch;
    const fetch = vi.spyOn(window, 'fetch');
    fetch.mockImplementation((input, init) =>
      String(input).endsWith('/sign-in')
        ? Promise.resolve(new Response(JSON.stringify({ url: 'https://authorize.example/login', callback: true })))
        : original(input, init),
    );
    try {
      const menu = await openMenu(user, 'Thread actions');
      await user.click(menu.getByRole('menuitem', { name: 'MCP servers…' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'MCP servers' }));
      await dialog.findByRole('list', { name: "This thread's MCP servers" });
      await user.click(dialog.getByRole('button', { name: action, exact: true }));
      const name = action === 'Sign in' ? 'tracker' : 'docs-search';
      const form = within(await dialog.findByRole('form', { name: `Sign in to ${name}` }));
      expect(form.getByText(/Finish in that tab, then return to this thread/)).toBeTruthy();
      expect(form.queryByRole('textbox', { name: 'Address the browser ended on' })).toBeNull();
      expect(form.queryByText(/server machine instead/)).toBeNull();
      const send = (seq: number, status: string) =>
        act(() =>
          stream!.dispatchEvent(
            new MessageEvent('mcp_status', {
              data: JSON.stringify({
                seq,
                session_id: 't1',
                mcp_status: { supported: true, ready: true, servers: [{ name, status, remote: true, sign_in: true }] },
              }),
            }),
          ),
        );
      send(1_000_001, 'pending');
      expect(dialog.getByRole('form', { name: `Sign in to ${name}` })).toBeTruthy();
      send(1_000_002, 'connected');
      await waitFor(() => expect(dialog.queryByRole('form', { name: `Sign in to ${name}` })).toBeNull());
      expect(dialog.getByRole('button', { name: 'Apply current settings' })).toHaveProperty('disabled', false);
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/sign-in/finish'))).toHaveLength(0);
    } finally {
      fetch.mockRestore();
    }
  });

  test('an older service still reads one expanded server through its existing rich endpoint', async () => {
    const { user } = await openTask('t1');
    const original = window.fetch;
    const fetch = vi.spyOn(window, 'fetch');
    fetch.mockImplementation((input, init) =>
      String(input).endsWith('/tools')
        ? Promise.resolve(new Response('{"error":"not found"}', { status: 404 }))
        : original(input, init),
    );
    try {
      const menu = await openMenu(user, 'Thread actions');
      await user.click(menu.getByRole('menuitem', { name: 'MCP servers…' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'MCP servers' }));
      await dialog.findByRole('list', { name: "This thread's MCP servers" });
      fetch.mockClear();
      await user.click(dialog.getByRole('button', { name: 'Show tools', exact: true }));
      const tools = within(await dialog.findByRole('list', { name: 'docs-search tools' }));
      expect(tools.getByText('Search the documentation.')).toBeTruthy();
      const reads = fetch.mock.calls.filter(([url]) => String(url).includes('/mcp'));
      expect(reads).toHaveLength(1);
      expect(String(reads[0][0])).toBe('/api/sessions/t1/mcp');
      expect(dialog.queryByRole('list', { name: 'tracker tools' })).toBeNull();
    } finally {
      fetch.mockRestore();
    }
  });

  test('completed sign-in is permanently released when native status connects', async () => {
    const { user } = renderApp('#task=t1');
    const Source = window.EventSource;
    let stream: EventSource | undefined;
    window.EventSource = class extends Source {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        if (String(url).startsWith('/api/events?session=t1'))
          this.addEventListener('snapshot', (e) => {
            stream = e.target as EventSource;
          });
      }
    };
    await screen.findByRole('region', { name: 'Conversation' });
    await waitFor(() => expect(stream).toBeDefined());
    const menu = await openMenu(user, 'Thread actions');
    await user.click(menu.getByRole('menuitem', { name: 'MCP servers…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'MCP servers' }));
    await dialog.findByRole('list', { name: "This thread's MCP servers" });
    await user.click(dialog.getByRole('button', { name: 'Sign in', exact: true }));
    await dialog.findByRole('form', { name: 'Sign in to tracker' });
    const send = (seq: number, status: string) =>
      act(() =>
        stream!.dispatchEvent(
          new MessageEvent('mcp_status', {
            data: JSON.stringify({
              seq,
              session_id: 't1',
              mcp_status: { supported: true, ready: true, servers: [{ name: 'tracker', status, remote: true }] },
            }),
          }),
        ),
      );
    send(1_000_001, 'connected');
    await waitFor(() => expect(dialog.queryByRole('form', { name: 'Sign in to tracker' })).toBeNull());
    send(1_000_002, 'pending');
    await dialog.findByText('Starting…');
    expect(dialog.queryByRole('form', { name: 'Sign in to tracker' })).toBeNull();
    expect(dialog.queryByRole('link', { name: /Open the sign-in page/ })).toBeNull();
    expect(dialog.getByRole('button', { name: 'Apply current settings' })).toHaveProperty('disabled', false);
  });

  test('"Sign in again" is offered only for a server that uses a sign-in, not for every connected remote one', async () => {
    const { user } = renderApp('#task=t1');
    const Source = window.EventSource;
    let stream: EventSource | undefined;
    window.EventSource = class extends Source {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        if (String(url).startsWith('/api/events?session=t1'))
          this.addEventListener('snapshot', (e) => {
            stream = e.target as EventSource;
          });
      }
    };
    await screen.findByRole('region', { name: 'Conversation' });
    await waitFor(() => expect(stream).toBeDefined());
    const menu = await openMenu(user, 'Thread actions');
    await user.click(menu.getByRole('menuitem', { name: 'MCP servers…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'MCP servers' }));
    await dialog.findByRole('list', { name: "This thread's MCP servers" });
    act(() =>
      stream!.dispatchEvent(
        new MessageEvent('mcp_status', {
          data: JSON.stringify({
            seq: 1_000_001,
            session_id: 't1',
            mcp_status: {
              supported: true,
              ready: true,
              servers: [
                { name: 'plain-remote', status: 'connected', remote: true },
                { name: 'oauth-remote', status: 'connected', remote: true, sign_in: true },
              ],
            },
          }),
        }),
      ),
    );
    await dialog.findByText('plain-remote');
    expect(dialog.getAllByRole('button', { name: 'Sign in again' })).toHaveLength(1);
    expect(
      within(dialog.getByText('oauth-remote').closest('li')!).getByRole('button', { name: 'Sign in again' }),
    ).toBeTruthy();
  });

  test('native task status updates without polling, and tools load only for the expanded server', async () => {
    // Leave mock network/animation timeouts real, while making interval polling observable.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { user } = renderApp('#task=t1');
    const Source = window.EventSource;
    let stream: EventSource | undefined;
    window.EventSource = class extends Source {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        if (String(url).startsWith('/api/events?session=t1'))
          this.addEventListener('snapshot', (e) => {
            stream = e.target as EventSource;
          });
      }
    };
    await screen.findByRole('region', { name: 'Conversation' });
    await waitFor(() => expect(stream).toBeDefined());
    const fetch = vi.spyOn(window, 'fetch');
    try {
      const menu = await openMenu(user, 'Thread actions');
      await user.click(menu.getByRole('menuitem', { name: 'MCP servers…' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'MCP servers' }));
      await dialog.findByRole('list', { name: "This thread's MCP servers" });
      const calls = () =>
        fetch.mock.calls.filter(
          ([url, init]) =>
            new URL(String(url), window.location.origin).pathname === '/api/sessions/t1/mcp' &&
            (!init?.method || init.method === 'GET'),
        );
      const initialReads = calls().length;
      expect(initialReads).toBeGreaterThan(0);
      const send = (seq: number, status: string) =>
        act(() =>
          stream!.dispatchEvent(
            new MessageEvent('mcp_status', {
              data: JSON.stringify({
                seq,
                session_id: 't1',
                mcp_status: { supported: true, ready: true, servers: [{ name: 'docs-search', status, remote: true }] },
              }),
            }),
          ),
        );
      send(1_000_001, 'pending');
      expect(await dialog.findByText('Starting…')).toBeTruthy();
      send(1_000_002, 'connected');
      expect(await dialog.findByText('Connected')).toBeTruthy();
      expect(dialog.getByRole('button', { name: 'Show tools', exact: true })).toBeTruthy();
      expect(fetch.mock.calls.filter(([url]) => String(url).includes('/tools'))).toHaveLength(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(calls()).toHaveLength(initialReads);
      await user.click(dialog.getByRole('button', { name: 'Show tools', exact: true }));
      const tools = within(await dialog.findByRole('list', { name: 'docs-search tools' }));
      expect(tools.getByText('Search the documentation.')).toBeTruthy();
      expect(dialog.getByRole('button', { name: '2 tools' })).toBeTruthy();
      const toolReads = fetch.mock.calls.filter(
        ([url]) => String(url).includes('/mcp/servers/') && String(url).endsWith('/tools'),
      );
      expect(toolReads).toHaveLength(1);
      expect(String(toolReads[0][0])).toBe('/api/sessions/t1/mcp/servers/docs-search/tools');
      expect(calls()).toHaveLength(initialReads);
      // Switched off for this thread, the tools fold away and are forgotten: connected again, Show tools reads them afresh.
      send(1_000_003, 'disabled');
      expect(await dialog.findByText('Off for this thread')).toBeTruthy();
      await waitFor(() => expect(dialog.queryByRole('list', { name: 'docs-search tools', hidden: true })).toBeNull());
      expect(dialog.queryByRole('button', { name: '2 tools' })).toBeNull();
      send(1_000_004, 'connected');
      expect(await dialog.findByRole('button', { name: 'Show tools', exact: true })).toBeTruthy();
      expect(dialog.queryByRole('list', { name: 'docs-search tools', hidden: true })).toBeNull();
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/tools'))).toHaveLength(1);
      await user.click(dialog.getByRole('button', { name: 'Refresh', exact: true }));
      await waitFor(() => expect(calls()).toHaveLength(initialReads + 1));
    } finally {
      fetch.mockRestore();
      vi.useRealTimers();
    }
  });

  test('Settings lists servers with their secrets as names only, and a command server needs Terminal', async () => {
    const { user } = renderApp('#settings');
    await user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
    const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
    const list = within(await section.findByRole('group', { name: 'MCP servers' }));
    // Cards grouped by source with their counts: the servers configured here, then the built-in one.
    expect(list.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Global · 3',
      'Built in · 1',
    ]);
    expect(list.getByText('/opt/mcp/echo-server --stdio')).toBeTruthy();
    await user.click(list.getByRole('button', { name: 'View MCP server echo' }));
    const reader = within(await screen.findByRole('dialog', { name: 'MCP server echo' }));
    expect(reader.getByText('Command · Global')).toBeTruthy();
    expect(reader.getByText('ECHO_TOKEN=')).toBeTruthy();
    expect(reader.getByRole('button', { name: 'Edit', exact: true })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Settings'));
    expect(document.activeElement).toBe(list.getByRole('button', { name: 'View MCP server echo' }));
    // Terminal on: the form offers a command server.
    await user.click(section.getByRole('button', { name: 'Add server' }));
    expect(section.getByRole('radio', { name: 'Command' })).toBeTruthy();
    await user.click(section.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'UAM and access', exact: true }));
    await user.click(screen.getByRole('switch', { name: 'Terminal' }));
    await waitFor(() =>
      expect((screen.getByRole('switch', { name: 'Terminal' }) as HTMLElement).getAttribute('aria-checked')).toBe(
        'false',
      ),
    );
    await user.click(screen.getByRole('button', { name: 'MCP servers', exact: true }));
    await user.click(section.getByRole('button', { name: 'Add server' }));
    expect(section.queryByRole('radio', { name: 'Command' })).toBeNull();
    expect(section.getByText(/needs Settings → UAM and access → Terminal on/)).toBeTruthy();
    await user.type(section.getByRole('textbox', { name: 'Name' }), 'notes');
    await user.type(section.getByRole('textbox', { name: 'Address' }), 'https://notes.example.com/mcp');
    await user.click(section.getByRole('button', { name: 'Add server' }));
    expect(await list.findByText('https://notes.example.com/mcp')).toBeTruthy();
  });

  test("the built-in GitHub server is off by default, and its switch is UAM's own setting for every task, though discovery leaves it out", async () => {
    const { user } = renderApp('#settings');
    await user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
    const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
    const list = within(await section.findByRole('group', { name: 'MCP servers' }));
    const github = list.getByRole('switch', { name: 'Use github-mcp-server in threads' });
    const row = within(github.closest('li')!);
    expect(github.getAttribute('aria-checked')).toBe('false');
    // The switch says it is off; no chip repeats it.
    expect(row.queryByText('Off')).toBeNull();
    expect(document.getElementById(github.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /not shared with the copilot command\. Off by default/,
    );
    // Only the built-in GitHub server gets the setting's switch; other built-in servers stay read-only.
    expect(list.queryAllByRole('switch', { name: /in threads$/ })).toHaveLength(1);
    await user.click(github);
    await waitFor(() => expect(github.getAttribute('aria-checked')).toBe('true'));
    expect(row.queryByText('Off')).toBeNull();
    // A read-only built-in server's reader has no Edit or Remove.
    await user.click(row.getByRole('button', { name: 'View MCP server github-mcp-server' }));
    const reader = within(await screen.findByRole('dialog', { name: 'MCP server github-mcp-server' }));
    expect(reader.queryByRole('button', { name: /^(Edit|Remove)/ })).toBeNull();
  });

  test('Load tools and skills on demand is on by default, saves off, and shows a stored off', async () => {
    const opened = async () => {
      const view = renderApp('#settings');
      await view.user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
      const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
      return { ...view, toggle: section.getByRole('switch', { name: 'Load tools and skills on demand' }) };
    };
    const { user, toggle, unmount } = await opened();
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /stay out of every request until the agent searches for one/,
    );
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"tools_on_demand":false}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    fetch.mockRestore();
    unmount();

    // A service that stored the setting off shows it off from the start.
    const state = data.seed();
    state.settings.tools_on_demand = false;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    expect((await opened()).toggle.getAttribute('aria-checked')).toBe('false');
  });

  test('Let agents run tool programs is off by default, saves on, and shows a stored on', async () => {
    const opened = async () => {
      const view = renderApp('#settings');
      await view.user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
      const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
      return { ...view, toggle: section.getByRole('switch', { name: 'Let agents run tool programs' }) };
    };
    const { user, toggle, unmount } = await opened();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /Every call in a program still asks for its own permission/,
    );
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"tool_programs":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fetch.mockRestore();
    unmount();

    // A service that stored the setting on shows it on from the start.
    const state = data.seed();
    state.settings.tool_programs = true;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    expect((await opened()).toggle.getAttribute('aria-checked')).toBe('true');
  });

  test('Give agents the repository tool is off by default, saves on, and shows a stored on', async () => {
    const opened = async () => {
      const view = renderApp('#settings');
      await view.user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
      const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
      return { ...view, toggle: section.getByRole('switch', { name: 'Give agents the repository tool' }) };
    };
    const { user, toggle, unmount } = await opened();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /runs git and go list without asking/,
    );
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) => url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"repo_tool":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fetch.mockRestore();
    unmount();

    // A service that stored the setting on shows it on from the start.
    const state = data.seed();
    state.settings.repo_tool = true;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    expect((await opened()).toggle.getAttribute('aria-checked')).toBe('true');
  });

  test('Summarise large check output is off by default, saves on, and shows a stored on', async () => {
    const opened = async () => {
      const view = renderApp('#settings');
      await view.user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
      const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
      return { ...view, toggle: section.getByRole('switch', { name: 'Summarise large check output' }) };
    };
    const { user, toggle, unmount } = await opened();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /the first failing lines/,
    );
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) => url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"check_digest":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fetch.mockRestore();
    unmount();

    // A service that stored the setting on shows it on from the start.
    const state = data.seed();
    state.settings.check_digest = true;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    expect((await opened()).toggle.getAttribute('aria-checked')).toBe('true');
  });

  test('Load rarely used UAM tools on demand is off by default, saves on, and shows a stored on', async () => {
    const opened = async () => {
      const view = renderApp('#settings');
      await view.user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
      const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
      return { ...view, toggle: section.getByRole('switch', { name: 'Load rarely used UAM tools on demand' }) };
    };
    const { user, toggle, unmount } = await opened();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /Saves about 2,400 tokens on each request/,
    );
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    await user.click(toggle);
    await waitFor(() =>
      expect(
        fetch.mock.calls.some(
          ([url, init]) =>
            url === '/api/settings' && init?.method === 'PATCH' && init.body === '{"uam_tools_on_demand":true}',
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fetch.mockRestore();
    unmount();

    // A service that stored the setting on shows it on from the start.
    const state = data.seed();
    state.settings.uam_tools_on_demand = true;
    const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    expect((await opened()).toggle.getAttribute('aria-checked')).toBe('true');
  });

  test('a Task leaves the built-in GitHub server off until Settings turns it on, and can still turn it on for itself', async () => {
    const { user } = await openTask('t1');
    const menu = await openMenu(user, 'Thread actions');
    await user.click(menu.getByRole('menuitem', { name: 'MCP servers…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'MCP servers' }));
    const servers = within(await dialog.findByRole('list', { name: "This thread's MCP servers" }));
    const github = servers.getByRole('switch', { name: 'Use github-mcp-server in this thread' });
    expect(github.getAttribute('aria-checked')).toBe('false');
    await user.click(github);
    await waitFor(() => expect(github.getAttribute('aria-checked')).toBe('true'));
  });

  test('a stored header value stays write-only when the server is edited', async () => {
    const { user } = renderApp('#settings');
    await user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
    const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
    await user.click(await section.findByRole('button', { name: 'View MCP server docs-search' }));
    const reader = within(await screen.findByRole('dialog', { name: 'MCP server docs-search' }));
    await user.click(reader.getByRole('button', { name: 'Edit', exact: true }));
    const form = within(await section.findByRole('form', { name: 'Edit MCP server docs-search' }));
    expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Settings');
    const value = form.getByLabelText('Headers 1 value') as HTMLInputElement;
    expect(value.value).toBe('');
    expect(value.placeholder).toBe('•••• set');
    expect(form.getByText(/Stored values are never shown/)).toBeTruthy();
    // Edit from the reader saves; the card shows the new address.
    const address = form.getByRole('textbox', { name: 'Address' });
    await user.clear(address);
    await user.type(address, 'https://mcp.example.com/docs/v2');
    await user.click(form.getByRole('button', { name: 'Save server' }));
    await waitFor(() => expect(section.queryByRole('form')).toBeNull());
    expect(await section.findByText('https://mcp.example.com/docs/v2')).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(section.getByRole('button', { name: 'View MCP server docs-search' })),
    );
  });

  test('Tool loading is saved with the server and shown again on edit', async () => {
    const { user } = renderApp('#settings');
    await user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
    const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
    const edit = async () => {
      await user.click(await section.findByRole('button', { name: 'View MCP server docs-search' }));
      await user.click(
        within(await screen.findByRole('dialog', { name: 'MCP server docs-search' })).getByRole('button', {
          name: 'Edit',
          exact: true,
        }),
      );
      return within(await section.findByRole('form', { name: 'Edit MCP server docs-search' }));
    };
    let form = await edit();
    const loading = () => within(form.getByRole('radiogroup', { name: 'Tool loading' }));
    expect(loading().getByRole('radio', { name: 'Default' }).getAttribute('aria-checked')).toBe('true');
    await user.click(loading().getByRole('radio', { name: 'On demand' }));
    await user.click(form.getByRole('button', { name: 'Save server' }));
    await waitFor(() => expect(section.queryByRole('form')).toBeNull());
    form = await edit();
    expect(loading().getByRole('radio', { name: 'On demand' }).getAttribute('aria-checked')).toBe('true');
  });

  test("Remove in a server card's reader asks first, then removes the server", async () => {
    const { user } = renderApp('#settings');
    await user.click(await screen.findByRole('button', { name: 'MCP servers', exact: true }));
    const section = within(await screen.findByRole('region', { name: 'MCP servers' }));
    await user.click(await section.findByRole('button', { name: 'View MCP server tracker' }));
    const reader = within(await screen.findByRole('dialog', { name: 'MCP server tracker' }));
    await user.click(reader.getByRole('button', { name: 'Remove tracker' }));
    let confirm = within(await screen.findByRole('alertdialog', { name: 'Remove MCP server tracker?' }));
    await user.click(confirm.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    // Cancel keeps the reader and the server.
    await user.click(
      await within(await screen.findByRole('dialog', { name: 'MCP server tracker' })).findByRole('button', {
        name: 'Remove tracker',
      }),
    );
    confirm = within(await screen.findByRole('alertdialog', { name: 'Remove MCP server tracker?' }));
    await user.click(confirm.getByRole('button', { name: 'Remove server' }));
    await waitFor(() => expect(section.queryByRole('button', { name: 'View MCP server tracker' })).toBeNull());
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByRole('dialog').getAttribute('aria-label')).toBe('Settings');
    });
    expect(section.getByRole('heading', { name: 'Global · 2' })).toBeTruthy();
  });

  test('a Task shows each server state and signs in by pasting the address the browser ended on', async () => {
    const { user } = await openTask('t1');
    const menu = await openMenu(user, 'Thread actions');
    await user.click(menu.getByRole('menuitem', { name: 'MCP servers…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'MCP servers' }));
    const servers = within(await dialog.findByRole('list', { name: "This thread's MCP servers" }));
    expect(servers.getByText(/failed to spawn MCP server process/)).toBeTruthy();
    expect(servers.getByText('Needs sign-in')).toBeTruthy();
    await user.click(servers.getByRole('button', { name: 'Restart' }));
    expect(await dialog.findByText(/restart the MCP server/)).toBeTruthy();
    await user.click(servers.getByRole('button', { name: 'Sign in' }));
    const form = within(await dialog.findByRole('form', { name: 'Sign in to tracker' }));
    expect(form.getByRole('link', { name: /Open the sign-in page/ }).getAttribute('href')).toContain(
      'tracker.example.com/authorize',
    );
    const address = form.getByRole('textbox', { name: 'Address the browser ended on' });
    await user.type(address, 'http://127.0.0.1:41234/?code=c&state=other');
    await user.click(form.getByRole('button', { name: 'Finish sign-in' }));
    expect(await form.findByText(/belongs to another sign-in/)).toBeTruthy();
    await user.clear(address);
    await user.type(address, 'http://127.0.0.1:41234/?code=c&state=mock-state');
    await user.click(form.getByRole('button', { name: 'Finish sign-in' }));
    await waitFor(() => expect(dialog.queryByRole('form', { name: 'Sign in to tracker' })).toBeNull());
    expect(servers.queryByText('Needs sign-in')).toBeNull();
    // Off for this task only (the built-in GitHub server is already off: Settings leaves it off).
    const docs = servers.getByRole('switch', { name: 'Use docs-search in this thread' });
    await user.click(docs);
    expect(await within(docs.closest('li')!).findByText('Off for this thread')).toBeTruthy();
  });
});
