// The Terminal's logic without its view (components/CommandRunner.tsx): the stream of a running
// command, the history of the commands run, and the cap on the output kept.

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
/** The most one chunk of output grows to before the next starts: a new chunk is a new node, so the ones before it are not laid out again. */
const CHUNK = 16 * 1024;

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

export interface OutputChunk {
  stream: 'stdout' | 'stderr';
  data: string;
}

/** What the cap needs of a logged command: its output, and whether its start was dropped. */
export interface Logged {
  chunks: OutputChunk[];
  cut?: boolean;
}

/** `chunks` with `chunk` at its end, joined to the last one while that is the same stream and short. */
export function appendChunk(chunks: OutputChunk[], chunk: OutputChunk): OutputChunk[] {
  const last = chunks.at(-1);
  if (last?.stream !== chunk.stream || last.data.length + chunk.data.length > CHUNK) return [...chunks, chunk];
  return [...chunks.slice(0, -1), { stream: last.stream, data: last.data + chunk.data }];
}

/** The newest MAX_RUNS of `runs` with MAX_OUTPUT of output at most: the oldest output goes first, and a command that lost some is marked `cut`. */
export function capRuns<R extends Logged>(runs: R[]): R[] {
  const kept = runs.slice(-MAX_RUNS);
  let over = kept.reduce((total, run) => total + run.chunks.reduce((n, c) => n + c.data.length, 0), 0) - MAX_OUTPUT;
  if (over <= 0) return kept;
  return kept.map((run) => {
    if (over <= 0 || !run.chunks.length) return run;
    const chunks: OutputChunk[] = [];
    for (const chunk of run.chunks) {
      if (over <= 0) chunks.push(chunk);
      else if (chunk.data.length <= over) over -= chunk.data.length;
      else {
        chunks.push({ stream: chunk.stream, data: chunk.data.slice(over) });
        over = 0;
      }
    }
    return { ...run, chunks, cut: true };
  });
}
