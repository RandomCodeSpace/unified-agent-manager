import { CommandLog, CommandPrompt, PaneFoot, type CommandEntry, type CommandLogControl } from '@nodaic/ui';
import {
  memo,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react';
import { useApi } from '../../ApiContext';
import { formatDuration } from '../../lib/commandRunner';
import { isRunning, type Run, type Terminal } from '../../lib/terminals';
import { useOnce } from '../../lib/visit';
import { Button } from '../ui/button';
import { PanelFrameContext, useKeptLog } from '../ui/side-panel';

/** A command as the log draws it: how it ended, at the end of its line. */
function entryOf(run: Run): CommandEntry {
  const { id, command, cut, done, problem } = run;
  const output = cut ? `(Earlier output was dropped.)\n${run.output}` : run.output;
  const entry = {
    id,
    command,
    output: problem ? `${output}${output && !output.endsWith('\n') ? '\n' : ''}${problem}` : output,
  };
  if (isRunning(run)) return { ...entry, state: 'running' };
  if (!done) return { ...entry, state: 'failed', result: 'failed' };
  const time = formatDuration(done.ms);
  if (done.canceled) return { ...entry, state: 'stopped', result: `stopped, ${time}` };
  return done.code || problem
    ? { ...entry, state: 'failed', result: `exit ${done.code}, ${time}` }
    : { ...entry, state: 'done', result: time };
}

/** The output goes to the agent as text: its end, when it is long. */
const MOST = 8000;
/** A command and what it printed, as text for a message. */
export function commandText({ command, output, done }: Pick<Run, 'command' | 'output' | 'done'>): string {
  const cut = output.length > MOST;
  const tail = output.slice(-MOST);
  const line = cut && output.at(-MOST - 1) !== '\n' ? tail.indexOf('\n') + 1 : 0;
  const end = line && tail.slice(line).trim() ? tail.slice(line) : tail;
  const body = `$ ${command}\n${cut ? '(only the end of the output)\n' : ''}${end.trimEnd()}`;
  // Longer than any fence in the output.
  const fence = '`'.repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map(([run]) => run.length + 1)));
  const code = done?.code ? `This command ended with exit ${done.code}:\n\n` : '';
  return `${code}${fence}\n${body}\n${fence}`;
}

/** CommandLog takes plain text. A screen reader can also read standard error on its own. */
const StandardError = memo(function StandardError({ run }: { run: Run }) {
  if (!run.stderr?.length) return null;
  return (
    <div className="sr-only" role="note" aria-label={`Standard error from ${run.command}`}>
      {run.stderr.map(({ start, end }) => run.output.slice(start, end)).join('')}
    </div>
  );
});

/** What the owner's terminal has now. */
export const useTerminal = (terminal: Terminal) => useSyncExternalStore(terminal.subscribe, terminal.now);

/** The time of a running command so far. It ticks on its own, so the log does not render with it. */
export function RunningTime({ since }: Readonly<{ since: number }>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return formatDuration(Math.max(0, Math.floor((now - since) / 1000) * 1000)).replace(/\.0s$/, 's');
}

/**
 * The owner's own commands, one at a time in the folder of the Project, or of the worktree Thread. Each is a shell of its
 * own without input; the folder one ends in is where the next starts.
 */
export function OwnTerminal({
  terminal,
  asked,
  onAdd,
}: Readonly<{
  terminal: Terminal;
  /** The owner opened it: its field takes the focus as it comes. Later the frame gives it (task/ThreadFrame.tsx). */
  asked: boolean;
  /** Puts a command and its output in the message; absent where the Thread takes none. */
  onAdd?: (text: string) => void;
}>) {
  const api = useApi();
  const { leave } = useContext(PanelFrameContext);
  const { runs } = useTerminal(terminal);
  const input = useSyncExternalStore(terminal.subscribe, terminal.input);
  const log = useRef<CommandLogControl>(null);
  const lines = useRef<HTMLDivElement>(null);
  useKeptLog(lines);
  const field = useRef<HTMLInputElement>(null);
  useOnce(true, () => {
    if (asked) field.current?.focus({ preventScroll: true });
  });
  const active = isRunning(runs.at(-1));
  // Only a command that changed is a new entry, so that the others are not drawn again.
  const [drawn] = useState(() => new WeakMap<Run, CommandEntry>());
  const entries = useMemo(
    () =>
      runs.map((run) => {
        const entry = drawn.get(run) ?? entryOf(run);
        drawn.set(run, entry);
        return entry;
      }),
    [runs, drawn],
  );
  const last = runs.at(-1);

  /** Ctrl+L clears the log; Ctrl+C stops the running command, unless it would copy a selection. */
  const onKeys = (e: KeyboardEvent<HTMLElement>) => {
    if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'l') {
      e.preventDefault();
      terminal.clear();
    } else if (e.key === 'c' && active) {
      const typed = e.target instanceof HTMLInputElement && e.target.selectionStart !== e.target.selectionEnd;
      if (typed || window.getSelection()?.toString()) return;
      e.preventDefault();
      terminal.stop(api);
    }
  };
  return (
    <div data-terminal="" className="flex min-h-0 flex-1 flex-col" role="presentation" onKeyDown={onKeys}>
      <CommandLog
        ref={lines}
        label="Your terminal"
        className="min-h-0 flex-1"
        entries={entries}
        control={log}
        actions={
          onAdd && last && !isRunning(last) ? (
            <Button size="sm" variant="subtle" onClick={() => onAdd(commandText(last))}>
              Add to message
            </Button>
          ) : undefined
        }
      />
      {runs.map((run) => (
        <StandardError key={run.id} run={run} />
      ))}
      <PaneFoot>
        <CommandPrompt
          ref={field}
          data-terminal-prompt=""
          className="min-w-0 flex-1"
          label="Command"
          placeholder="Command, runs without input"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={input}
          onValueChange={terminal.type}
          onKeyDown={(e) => {
            // What is typed stays for the next time.
            if (e.key === 'Escape' && leave && !e.nativeEvent.isComposing) {
              e.preventDefault();
              leave();
            }
            if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
            const next = terminal.history.step(e.key === 'ArrowUp' ? -1 : 1, input);
            if (next === null) return;
            e.preventDefault();
            terminal.type(next);
          }}
          onRun={(command) => {
            // One at a time: the next one waits in the field.
            if (active) return;
            terminal.run(api, command);
            terminal.type('');
            log.current?.toEnd();
          }}
        />
      </PaneFoot>
    </div>
  );
}
