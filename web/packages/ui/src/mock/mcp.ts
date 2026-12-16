import type { McpStatus } from '../api';

type Json = Record<string, unknown>;

function json(status: number, body?: unknown): Response {
  if (body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fail = (status: number, error: string) => json(status, { error });

// The remote servers that use a sign-in: tracker waits for one; docs-search is already signed in.
const SIGN_IN = new Set(['docs-search', 'tracker']);

const servers = [
  { name: 'docs-search', source: 'user' },
  { name: 'echo', source: 'user' },
  { name: 'tracker', source: 'user' },
  { name: 'github-mcp-server', source: 'builtin' },
];

export function mcpMock(githubMcp: () => boolean) {
  // Per Task: servers turned off or on in it, and whether tracker has signed in.
  const off = new Map<string, Set<string>>();
  const on = new Map<string, Set<string>>();
  let signedIn = false;
  let pending: { task: string; state: string } | null = null;

  function status(task: string): McpStatus[] {
    const disabled = off.get(task) ?? new Set();
    const enabled = on.get(task) ?? new Set();
    return servers.map((s): McpStatus => {
      if (disabled.has(s.name) || (s.name === 'github-mcp-server' && !githubMcp() && !enabled.has(s.name)))
        return { name: s.name, status: 'disabled', source: s.source };
      if (s.name === 'echo')
        return {
          name: s.name,
          status: 'failed',
          error: 'failed to spawn MCP server process: No such file or directory (os error 2)',
        };
      if (s.name === 'tracker' && !signedIn) return { name: s.name, status: 'needs-auth', remote: true, sign_in: true };
      const tools =
        s.name === 'github-mcp-server'
          ? [
              { name: 'search_code', description: 'Search code across repositories.' },
              { name: 'get_file_contents', description: 'Get the contents of a file or directory.' },
            ]
          : s.name === 'tracker'
            ? [{ name: 'list_issues', description: 'List open issues.' }]
            : [
                { name: 'search', description: 'Search the documentation.' },
                { name: 'fetch_page', description: 'Fetch one page as Markdown.' },
              ];
      return {
        name: s.name,
        status: 'connected',
        source: s.source === 'user' ? undefined : s.source,
        remote: s.source === 'user',
        sign_in: SIGN_IN.has(s.name),
        tools,
      };
    });
  }

  function route(method: string, path: string, body: Json): Response | null {
    let r: RegExpMatchArray | null;
    if (
      (r = path.match(
        /^\/api\/sessions\/([^/]+)\/mcp(?:\/(reconnect)|\/servers\/([^/]+)\/(tools|enable|disable|restart|sign-in|sign-in\/finish))?$/,
      ))
    ) {
      const task = decodeURIComponent(r[1]);
      const name = r[3] ? decodeURIComponent(r[3]) : '';
      const action = r[2] ?? r[4];
      if (method === 'GET' && !action) return json(200, { servers: status(task) });
      if (method === 'GET' && action === 'tools')
        return json(200, { tools: status(task).find((s) => s.name === name)?.tools ?? [] });
      if (method !== 'POST') return null;
      if (action === 'reconnect') {
        off.delete(task);
        on.delete(task);
        return json(200, { servers: status(task) });
      }
      if (action === 'enable' || action === 'disable') {
        const set = off.get(task) ?? new Set<string>();
        const turnedOn = on.get(task) ?? new Set<string>();
        if (action === 'disable') {
          set.add(name);
          turnedOn.delete(name);
        } else {
          set.delete(name);
          turnedOn.add(name);
        }
        off.set(task, set);
        on.set(task, turnedOn);
        return json(200, { servers: status(task) });
      }
      if (action === 'restart')
        return fail(
          502,
          'restart the MCP server: failed to spawn MCP server process: No such file or directory (os error 2)',
        );
      if (action === 'sign-in') {
        if (body.again === false && signedIn) return json(200, {});
        pending = { task, state: 'mock-state' };
        return json(200, {
          url: 'https://tracker.example.com/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A41234%2F&state=mock-state',
          relay: true,
        });
      }
      if (action === 'sign-in/finish') {
        const pasted = String(body.url ?? '');
        if (!pending || pending.task !== task)
          return fail(409, 'no sign-in is waiting for this server; start it again');
        if (!/^http:\/\/(127\.0\.0\.1|localhost):41234\/\?/.test(pasted.trim()))
          return fail(
            400,
            "that address is not this sign-in's; paste the address the browser ended on after this sign-in",
          );
        if (!pasted.includes('state=mock-state'))
          return fail(400, 'that address belongs to another sign-in; start the sign-in again');
        pending = null;
        signedIn = true;
        return json(204);
      }
    }
    return null;
  }
  return { route };
}
