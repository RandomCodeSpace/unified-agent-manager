import { act, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';
import { checked, openDetails, openTask, renderApp } from './render';

describe('MCP servers', () => {
  test.each(['Sign in', 'sign in again'])('a public callback finishes in its own tab for %s', async (action) => {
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
      const page = await openDetails(user, 'MCP servers');
      await page.findByRole('list', { name: "This thread's MCP servers" });
      await user.click(page.getByRole('button', { name: action, exact: true }));
      const name = action === 'Sign in' ? 'tracker' : 'docs-search';
      const form = within(await page.findByRole('form', { name: `Sign in to ${name}` }));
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
      expect(page.getByRole('form', { name: `Sign in to ${name}` })).toBeTruthy();
      send(1_000_002, 'connected');
      await waitFor(() => expect(page.queryByRole('form', { name: `Sign in to ${name}` })).toBeNull());
      expect(page.getByRole('button', { name: 'Apply current settings' })).toHaveProperty('disabled', false);
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/sign-in/finish'))).toHaveLength(0);
    } finally {
      fetch.mockRestore();
    }
  });

  test('"Sign in again" that the browser finishes by itself closes once the server reconnects', async () => {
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
        ? Promise.resolve(new Response(JSON.stringify({ url: 'http://localhost:1/authorize', relay: true })))
        : original(input, init),
    );
    try {
      const page = await openDetails(user, 'MCP servers');
      await page.findByRole('list', { name: "This thread's MCP servers" });
      await user.click(page.getByRole('button', { name: 'sign in again', exact: true }));
      const form = within(await page.findByRole('form', { name: 'Sign in to docs-search' }));
      expect(form.getByRole('textbox', { name: 'Address the browser ended on' })).toBeTruthy();
      const send = (seq: number, servers: unknown[]) =>
        act(() =>
          stream!.dispatchEvent(
            new MessageEvent('mcp_status', {
              data: JSON.stringify({ seq, session_id: 't1', mcp_status: { supported: true, ready: true, servers } }),
            }),
          ),
        );
      const row = (status: string) => ({ name: 'docs-search', status, remote: true, sign_in: true });
      // The CLI drops the server, then reports it again while it reconnects.
      send(1_000_001, []);
      send(1_000_002, [row('not_configured')]);
      send(1_000_003, [row('pending')]);
      expect(page.getByRole('form', { name: 'Sign in to docs-search' })).toBeTruthy();
      send(1_000_004, [row('connected')]);
      await waitFor(() => expect(page.queryByRole('form', { name: 'Sign in to docs-search' })).toBeNull());
      expect(page.getByRole('button', { name: 'sign in again' })).toHaveProperty('disabled', false);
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
      const page = await openDetails(user, 'MCP servers');
      await page.findByRole('list', { name: "This thread's MCP servers" });
      fetch.mockClear();
      const showTools = page.getByRole('button', { name: 'show tools', exact: true });
      expect(showTools.getAttribute('data-variant')).toBe('link');
      expect(showTools.getAttribute('data-tone')).toBe('neutral');
      await user.click(showTools);
      const tools = within(await page.findByRole('list', { name: 'docs-search tools' }));
      expect(tools.getByText('Search the documentation.')).toBeTruthy();
      const reads = fetch.mock.calls.filter(([url]) => String(url).includes('/mcp'));
      expect(reads).toHaveLength(1);
      expect(String(reads[0][0])).toBe('/api/sessions/t1/mcp');
      expect(page.queryByRole('list', { name: 'tracker tools' })).toBeNull();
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
    const page = await openDetails(user, 'MCP servers');
    await page.findByRole('list', { name: "This thread's MCP servers" });
    await user.click(page.getByRole('button', { name: 'Sign in', exact: true }));
    await page.findByRole('form', { name: 'Sign in to tracker' });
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
    await waitFor(() => expect(page.queryByRole('form', { name: 'Sign in to tracker' })).toBeNull());
    send(1_000_002, 'pending');
    await page.findByText('Starting…');
    expect(page.queryByRole('form', { name: 'Sign in to tracker' })).toBeNull();
    expect(page.queryByRole('link', { name: /Open the sign-in page/ })).toBeNull();
    expect(page.getByRole('button', { name: 'Apply current settings' })).toHaveProperty('disabled', false);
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
    const page = await openDetails(user, 'MCP servers');
    await page.findByRole('list', { name: "This thread's MCP servers" });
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
    await page.findByText('plain-remote');
    expect(page.getAllByRole('button', { name: 'sign in again' })).toHaveLength(1);
    expect(
      within(page.getByText('oauth-remote').closest('li')!).getByRole('button', { name: 'sign in again' }),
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
      const page = await openDetails(user, 'MCP servers');
      await page.findByRole('list', { name: "This thread's MCP servers" });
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
      expect(await page.findByText('Starting…')).toBeTruthy();
      send(1_000_002, 'connected');
      expect(await page.findByText(/^Connected/)).toBeTruthy();
      expect(page.getByRole('button', { name: 'show tools', exact: true })).toBeTruthy();
      expect(fetch.mock.calls.filter(([url]) => String(url).includes('/tools'))).toHaveLength(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(calls()).toHaveLength(initialReads);
      const showTools = page.getByRole('button', { name: 'show tools', exact: true });
      expect(showTools.getAttribute('data-variant')).toBe('link');
      expect(showTools.getAttribute('data-tone')).toBe('neutral');
      await user.click(showTools);
      const tools = within(await page.findByRole('list', { name: 'docs-search tools' }));
      expect(tools.getByText('Search the documentation.')).toBeTruthy();
      expect(page.getByRole('button', { name: '2 tools' })).toBeTruthy();
      const toolReads = fetch.mock.calls.filter(
        ([url]) => String(url).includes('/mcp/servers/') && String(url).endsWith('/tools'),
      );
      expect(toolReads).toHaveLength(1);
      expect(String(toolReads[0][0])).toBe('/api/sessions/t1/mcp/servers/docs-search/tools');
      expect(calls()).toHaveLength(initialReads);
      // Switched off for this thread, the tools fold away and are forgotten: connected again, a press reads them afresh.
      send(1_000_003, 'disabled');
      expect(await page.findByText(/off for this thread$/i)).toBeTruthy();
      await waitFor(() => expect(page.queryByRole('list', { name: 'docs-search tools', hidden: true })).toBeNull());
      expect(page.queryByRole('button', { name: '2 tools' })).toBeNull();
      send(1_000_004, 'connected');
      expect(await page.findByRole('button', { name: 'show tools', exact: true })).toBeTruthy();
      expect(page.queryByRole('list', { name: 'docs-search tools', hidden: true })).toBeNull();
      expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/tools'))).toHaveLength(1);
      await user.click(page.getByRole('button', { name: 'Refresh', exact: true }));
      await waitFor(() => expect(calls()).toHaveLength(initialReads + 1));
    } finally {
      fetch.mockRestore();
      vi.useRealTimers();
    }
  });

  test('a Task leaves the built-in GitHub server off by default, and can still turn it on for itself', async () => {
    const { user } = await openTask('t1');
    const page = await openDetails(user, 'MCP servers');
    const servers = within(await page.findByRole('list', { name: "This thread's MCP servers" }));
    const github = servers.getByRole('switch', { name: 'Use github-mcp-server in this thread' });
    expect(checked(github)).toBe('false');
    await user.click(github);
    await waitFor(() => expect(checked(github)).toBe('true'));
  });

  test('a Task shows each server state and signs in by pasting the address the browser ended on', async () => {
    const { user } = await openTask('t1');
    const page = await openDetails(user, 'MCP servers');
    const servers = within(await page.findByRole('list', { name: "This thread's MCP servers" }));
    expect(servers.getByText(/failed to spawn MCP server process/)).toBeTruthy();
    expect(servers.getByText('Needs sign-in')).toBeTruthy();
    await user.click(servers.getByRole('button', { name: 'Restart' }));
    expect(await page.findByText(/restart the MCP server/)).toBeTruthy();
    await user.click(servers.getByRole('button', { name: 'Sign in' }));
    const form = within(await page.findByRole('form', { name: 'Sign in to tracker' }));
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
    await waitFor(() => expect(page.queryByRole('form', { name: 'Sign in to tracker' })).toBeNull());
    expect(servers.queryByText('Needs sign-in')).toBeNull();
    // Off for this task only (the built-in GitHub server is already off: Settings leaves it off).
    const docs = servers.getByRole('switch', { name: 'Use docs-search in this thread' });
    await user.click(docs);
    expect(await within(docs.closest('li')!).findByText(/off for this thread$/i)).toBeTruthy();
  });
});
