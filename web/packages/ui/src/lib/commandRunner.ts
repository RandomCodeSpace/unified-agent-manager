// What the owner's terminal (lib/terminals.ts) needs of a command: its stream, the history of the commands run, and the cap
// on the output kept.

/**
 * Reads server-sent events from `body` until it ends, calling `onEvent` with each event's name and
 * data as it completes. A read may end anywhere, mid-line or mid-character; lines end in LF or CRLF.
 */
export async function streamSse(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: string, data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  let event = '';
  let data: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
    rest = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line === '') {
        if (data.length) onEvent(event || 'message', data.join('\n'));
        event = '';
        data = [];
      } else if (line.startsWith('event:')) event = line.slice(6).replace(/^ /, '');
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
  }
}

/** How many commands the history and the log keep. */
export const MAX_RUNS = 100;
/** How much output the log keeps across its commands, in characters. */
export const MAX_OUTPUT = 512 * 1024;
/**
 * The commands run, oldest first, stepped through with ↑ and ↓. What was being typed when the
 * stepping began comes back past the newest entry.
 */
export function commandHistory() {
  let entries: string[] = [];
  let at = 0;
  let draft = '';
  return {
    /** Records a command as it runs; the same command twice in a row is recorded once. */
    push(command: string) {
      if (entries.at(-1) !== command) entries = [...entries, command].slice(-MAX_RUNS);
      at = entries.length;
      draft = '';
    },
    /** The input after a step to the older (-1) or newer (1) entry from `current`; null with nowhere to step. */
    step(delta: -1 | 1, current: string): string | null {
      const next = at + delta;
      if (next < 0 || next > entries.length) return null;
      if (at === entries.length) draft = current;
      at = next;
      return at === entries.length ? draft : entries[at];
    },
  };
}

/** A command's time: `12ms`, `1.4s`, `1m 05s`. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(Math.floor(ms / 100) / 10).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

/** What the cap needs of a logged command: its output, and whether its start was dropped. */
export interface Logged {
  output: string;
  /** The parts of the combined output that came from standard error. */
  stderr?: readonly { start: number; end: number }[];
  cut?: boolean;
}

export function appendOutput<R extends Logged>(run: R, stream: 'stdout' | 'stderr', data: string): R {
  const output = run.output + data;
  if (stream === 'stdout' || !data) return { ...run, output };
  const stderr = [...(run.stderr ?? [])];
  const start = run.output.length;
  const last = stderr.at(-1);
  if (last?.end === start) stderr[stderr.length - 1] = { start: last.start, end: output.length };
  else stderr.push({ start, end: output.length });
  return { ...run, output, stderr };
}

/**
 * The newest MAX_RUNS of `runs` with MAX_OUTPUT of output at most: the oldest output goes first, and a command that lost
 * some is marked `cut`. A quarter goes at a time, at the end of a line: a text that loses its start with each letter that
 * comes would be laid out again each time.
 */
export function capRuns<R extends Logged>(runs: readonly R[]): readonly R[] {
  const kept = runs.length > MAX_RUNS ? runs.slice(-MAX_RUNS) : runs;
  const total = kept.reduce((n, run) => n + run.output.length, 0);
  if (total <= MAX_OUTPUT) return kept;
  let over = total - (MAX_OUTPUT * 3) / 4;
  return kept.map((run) => {
    if (over <= 0 || !run.output) return run;
    const end = over < run.output.length ? run.output.indexOf('\n', over) + 1 || over : run.output.length;
    over -= end;
    const stderr = run.stderr
      ?.filter((part) => part.end > end)
      .map((part) => ({
        start: Math.max(0, part.start - end),
        end: part.end - end,
      }));
    return { ...run, output: run.output.slice(end), stderr, cut: true };
  });
}
