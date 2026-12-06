// The in-browser fake's Terminal (docs/guide/approvals-and-safety.md, "Terminal"): POST …/terminal/run
// streams a command's events from a pretend shell that knows cd, pwd, echo (with `>&2`), sleep, true,
// false and exit, joined by `;` and `&&`; POST …/terminal/cancel ends a running one. There are no
// folders to look at: every cd works unless its target has "missing" in it.

type Json = Record<string, unknown>;

function json(status: number, body?: unknown): Response {
  if (body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fail = (status: number, error: string) => json(status, { error });

const encoder = new TextEncoder();

/** `to` as cd reads it from `cwd`. */
function resolve(cwd: string, to: string): string {
  const parts: string[] = [];
  for (const part of (to.startsWith('/') ? to : `${cwd}/${to}`).split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/** `enabled` is Settings → Terminal; `folder` is where a Project's commands start (a worktree Thread's folder when one is named), undefined for no such Project. */
export function terminalMock(
  enabled: () => boolean,
  folder: (projectId: string, taskId: string) => string | undefined,
) {
  /** What ends each running command, by run ID. */
  const running = new Map<string, () => void>();
  let runs = 0;

  function run(projectId: string, body: Json, signal?: AbortSignal | null): Response {
    const command = String(body.command ?? '');
    const base = folder(projectId, String(body.task_id ?? ''));
    const id = String(body.run_id || `mock-run-${++runs}`);
    if (!enabled()) return fail(404, 'the terminal is turned off in Settings');
    if (base === undefined) return fail(404, 'project not found');
    if (!command.trim()) return fail(400, 'command is required');
    if (running.has(id)) return fail(409, 'a command with this run_id is already running');
    let cwd = typeof body.cwd === 'string' && body.cwd ? body.cwd : base;
    if (cwd.includes('missing')) return fail(409, `the directory ${cwd} no longer exists`);
    const started = Date.now();
    let canceled = false;
    let wake = () => {};
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const end = () => {
          canceled = true;
          wake();
        };
        running.set(id, end);
        signal?.addEventListener('abort', end);
        const send = (event: string, data: Json) => {
          if (!signal?.aborted)
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        };
        const print = (stream: 'stdout' | 'stderr', data: string) => send('output', { stream, data });
        /** One command's exit status; `exit` also ends the whole line. */
        let exited = false;
        const step = async (text: string): Promise<number> => {
          const [name, ...args] = text.trim().split(/\s+/);
          switch (name) {
            case '':
            case 'true':
              return 0;
            case 'false':
              return 1;
            case 'pwd':
              print('stdout', `${cwd}\n`);
              return 0;
            case 'cd': {
              const to = resolve(cwd, args[0] ?? base);
              if (to.includes('missing')) {
                print('stderr', `cd: no such file or directory: ${args[0]}\n`);
                return 1;
              }
              cwd = to;
              return 0;
            }
            case 'echo': {
              const toStderr = args.at(-1) === '>&2';
              print(
                toStderr ? 'stderr' : 'stdout',
                `${(toStderr ? args.slice(0, -1) : args).join(' ').replace(/^(['"])(.*)\1$/, '$2')}\n`,
              );
              return 0;
            }
            case 'sleep':
              // Real seconds, under tests too: a sleeping command is what Stop is tried on.
              await new Promise<void>((resolveSleep) => {
                wake = resolveSleep;
                setTimeout(resolveSleep, (Number(args[0]) || 0) * 1000);
              });
              return 0;
            case 'exit':
              exited = true;
              return Number(args[0]) || 0;
            default:
              print('stderr', `mock: command not found: ${name}\n`);
              return 127;
          }
        };
        send('start', { run_id: id, cwd });
        let code = 0;
        lines: for (const list of command.split(';')) {
          for (const text of list.split('&&')) {
            code = await step(text);
            if (canceled || exited) break lines;
            if (code !== 0) break;
          }
        }
        running.delete(id);
        send('done', {
          run_id: id,
          exit_code: canceled ? 143 : code,
          duration_ms: Date.now() - started,
          cwd,
          canceled,
          error: '',
        });
        // A dropped connection fails the read, as fetch's does.
        if (signal?.aborted) controller.error(new DOMException('The operation was aborted.', 'AbortError'));
        else controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }

  function cancel(body: Json): Response {
    const end = running.get(String(body.run_id ?? ''));
    if (!end) return fail(404, 'command not found');
    end();
    return json(204);
  }

  return {
    /** The answer to a Terminal request, or undefined when `path` is not one. */
    route(method: string, path: string, body: Json, signal?: AbortSignal | null): Response | undefined {
      const m = /^\/api\/projects\/([^/]+)\/terminal\/(run|cancel)$/.exec(path);
      if (!m || method !== 'POST') return undefined;
      return m[2] === 'run' ? run(decodeURIComponent(m[1]), body, signal) : cancel(body);
    },
  };
}
