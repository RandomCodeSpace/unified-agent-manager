// The in-browser fake's Windows computer (Settings → Server → My computer): the script answers, with a saved key, a short
// list and some history. `?computer=closed` and the other states of ComputerStatus show what is missing.
import type { ComputerChange, ComputerCommand, ComputerRule, ComputerStatus, Settings } from '../api';

let rules: ComputerRule[] = [
  { text: 'Start-Process http://localhost:*' },
  { text: 'Get-ChildItem *' },
  { text: 'Remove-Item C:\\Temp\\build\\*', exact: true },
];
let port = 9223;
let key = true;

const entry = (minutes: number, thread: string, command: string, rest: Partial<ComputerCommand>): ComputerCommand => ({
  id: `c${minutes}`,
  at: new Date(Date.now() - minutes * 60_000).toISOString(),
  thread_id: 't-computer',
  thread,
  computer: 'WORK-PC',
  command,
  decided: 'rule',
  ended: 'done',
  exit: 0,
  ms: 210,
  ...rest,
});

const history = () => [
  entry(1, 'Menu page', 'Get-Content -Wait C:\\logs\\build.log', { decided: 'once', ended: undefined, ms: 0 }),
  entry(4, 'Menu page', 'Start-Process http://localhost:5173', { rule: 'Start-Process http://localhost:*' }),
  entry(8, 'Budget', 'Get-ChildItem $HOME\\Documents', { rule: 'Get-ChildItem *', ms: 340 }),
  entry(9, 'Budget', 'Remove-Item $HOME\\Documents\\old -Recurse', { decided: 'refused', ended: undefined, ms: 0 }),
  entry(12, 'Budget', 'npm test', { decided: 'once', exit: 1, ms: 14_200 }),
];

/** GET and PATCH /api/computer, its history and its script. */
export function mockComputer(
  method: string,
  { pathname, searchParams }: URL,
  body: ComputerChange,
  settings: Settings,
): Response {
  const answer = (status: number, value: unknown) =>
    new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const file = (name: string, text: string) =>
    new Response(text, { headers: { 'Content-Disposition': `attachment; filename="${name}"` } });
  if (!settings.my_computer) return answer(409, { error: 'My computer is turned off in Settings' });
  switch (pathname) {
    case '/api/computer/script':
      return file('uam-windows.ps1', '# UAM on your computer\n');
    case '/api/computer/history/download':
      return file(
        'uam-computer-history.jsonl',
        history()
          .map((c) => `${JSON.stringify(c)}\n`)
          .join(''),
      );
    case '/api/computer/history': {
      const q = (searchParams.get('q') ?? '').toLowerCase();
      return answer(200, { commands: history().filter((c) => `${c.command}\n${c.thread}`.toLowerCase().includes(q)) });
    }
  }
  if (method === 'PATCH') {
    const { add_rule: add, remove_rule: remove } = body;
    if (add?.startsWith('*'))
      return answer(400, { error: 'a rule must name the program: * cannot stand for the first word of a command' });
    if (add) rules = [...rules, { text: add }];
    if (remove) rules = rules.filter((r) => r.text !== remove.text || !!r.exact !== !!remove.exact);
    if (body.port) port = body.port;
    if (body.key !== undefined) key = body.key !== '';
  }
  const asked = new URLSearchParams(location.search).get('computer');
  const state =
    (['closed', 'no_answer', 'other', 'wrong_key'] as const).find((s) => s === asked) ?? (key ? 'ready' : 'no_key');
  const who =
    state === 'ready'
      ? { computer: 'WORK-PC', user: 'me', powershell: '5.1.26100.4061' }
      : { computer: '', user: '', powershell: '' };
  return answer(200, { port, state, ...who, has_key: key, rules } satisfies ComputerStatus);
}
