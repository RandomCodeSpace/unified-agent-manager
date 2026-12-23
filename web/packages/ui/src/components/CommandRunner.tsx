import { Square, SquareTerminal, X } from 'lucide-react';
import {
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from 'react';
import { describeError, isStatus, newRequestId, type CommandRunEvent, type Project } from '../api';
import { useApi } from '../ApiContext';
import { appendChunk, capRuns, commandHistory, formatDuration, type Logged } from '../lib/commandRunner';
import { OutputPre } from './CommandOutput';
import { Button } from './ui/button';
import { Chip } from './ui/chip';
import { AlertDialog, useConfirm } from './ui/dialog';
import { Input } from './ui/input';

/** What the Task header's Terminal control asks of the open terminal: close it (null), or move it to another Project's folder. */
export interface TerminalHandle {
  end: (to: Project | null) => void;
}

/** One command in the log. It runs until `done` or `problem` is set. */
interface Run extends Logged {
  id: string;
  command: string;
  startedAt: number;
  done?: { code: number; canceled: boolean; ms: number };
  /** Why it could not run or was ended, in the service's words. */
  problem?: string;
}

const running = (run: Run | undefined) => !!run && !run.done && run.problem === undefined;

/** How a command that is not running ended, for the header and its own line. */
function outcome(run: Run): { label: string; tone: 'success' | 'error' | 'muted' } {
  if (!run.done) return { label: 'Failed', tone: 'error' };
  if (run.done.canceled) return { label: 'Canceled', tone: 'muted' };
  return { label: `Exit ${run.done.code}`, tone: run.done.code === 0 ? 'success' : 'error' };
}

/** A running command's time so far. It ticks on its own, so the log does not render with it. */
function Elapsed({ since }: Readonly<{ since: number }>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  return formatDuration(Math.max(0, now - since));
}

/** A command, how it ended, and what it printed: stderr in `error`, in the order it came. */
const Entry = memo(function Entry({ run }: Readonly<{ run: Run }>) {
  const ended = running(run) ? null : outcome(run);
  return (
    <div className="pt-2">
      <div className="flex items-start gap-2">
        <span translate="no" className="min-w-0 flex-1 font-mono text-code-sm text-ink [overflow-wrap:anywhere]">
          <span aria-hidden="true" className="text-muted select-none">
            ${' '}
          </span>
          {run.command}
        </span>
        {ended && (
          <Chip tone={ended.tone}>
            {ended.label}
            {run.done && ` · ${formatDuration(run.done.ms)}`}
          </Chip>
        )}
      </div>
      {run.cut && <p className="text-caption text-muted">Earlier output was dropped.</p>}
      {run.chunks.length > 0 && (
        <OutputPre>
          {run.chunks.map((chunk, i) => (
            <span key={i} className={chunk.stream === 'stderr' ? 'text-error' : undefined}>
              {chunk.data}
            </span>
          ))}
        </OutputPre>
      )}
      {run.problem && (
        <p role="alert" className="text-caption text-error">
          {run.problem}
        </p>
      )}
    </div>
  );
});

/**
 * The terminal dock's content (Panes.tsx TerminalDock, under the Task view): commands run one at a
 * time in the Project folder, or the worktree Thread's. Each command is a shell of its own with no
 * input; the folder one ends in is where the next starts. A command lives as long as its request:
 * Stop cancels it, and so does anything that unmounts the dock.
 */
export function CommandRunner({
  project,
  thread,
  ref,
  onClose,
}: Readonly<{
  project: Project;
  thread?: { id: string; dir: string };
  ref?: Ref<TerminalHandle>;
  onClose: (to: Project | null) => void;
}>) {
  const api = useApi();
  const [runs, setRuns] = useState<Run[]>([]);
  const [input, setInput] = useState('');
  /** Where the next command starts, once a command has said; until then the service picks the Project's or the Thread's folder. */
  const [cwd, setCwd] = useState<string>();
  const [history] = useState(commandHistory);
  const field = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  /** Whether new output keeps the log at its end: the reader was there, or has just run a command. */
  const stick = useRef(true);
  const request = useRef<AbortController>(undefined);
  const last = runs.at(-1);
  const active = running(last) ? last : undefined;

  useEffect(() => {
    field.current?.focus();
    return () => request.current?.abort();
  }, []);
  useLayoutEffect(() => {
    if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [runs]);

  const update = (id: string, change: (run: Run) => Run) =>
    setRuns((all) => capRuns(all.map((run) => (run.id === id ? change(run) : run))));
  const start = () => {
    const command = input.trim();
    if (!command || active) return;
    history.push(command);
    setInput('');
    stick.current = true;
    const id = newRequestId();
    const control = new AbortController();
    request.current = control;
    setRuns((all) => capRuns([...all, { id, command, chunks: [], startedAt: Date.now() }]));
    const onEvent = (e: CommandRunEvent) => {
      if (e.type === 'output')
        return update(id, (run) => ({ ...run, chunks: appendChunk(run.chunks, { stream: e.stream, data: e.data }) }));
      setCwd(e.cwd);
      if (e.type === 'done')
        update(id, (run) => ({
          ...run,
          done: { code: e.exit_code, canceled: e.canceled, ms: e.duration_ms },
          problem: e.error || undefined,
        }));
    };
    api.runCommand(project.id, { command, cwd, taskId: thread?.id, runId: id }, onEvent, control.signal).then(
      () =>
        update(id, (run) =>
          run.done ? run : { ...run, problem: 'The connection closed before the command finished.' },
        ),
      (e: unknown) => {
        if (control.signal.aborted) return;
        // The folder may be what was refused: the next command starts from the Project's again.
        setCwd(undefined);
        update(id, (run) => (run.done ? run : { ...run, problem: describeError(e) }));
      },
    );
  };
  const stop = () => {
    if (!active) return;
    const { id } = active;
    api.cancelCommand(project.id, id).catch((e: unknown) => {
      // Not found: it ended on its own. Otherwise dropping the connection ends it too.
      if (isStatus(e, 404)) return;
      request.current?.abort();
      update(id, (run) => (run.done ? run : { ...run, problem: describeError(e) }));
    });
  };
  /** Empties the log; a running command stays, without what it has printed. */
  const clear = () =>
    setRuns((all) => all.flatMap((run) => (running(run) ? [{ ...run, chunks: [], cut: false }] : [])));

  // Close and moving to another Project's folder end a running command: they confirm first.
  const ending = useConfirm<Project | 'close'>();
  const end = (to: Project | null) => {
    if (active) ending.ask(to ?? 'close');
    else onClose(to);
  };
  useImperativeHandle(ref, () => ({ end }));
  const moving = ending.target && ending.target !== 'close' ? ending.target : null;

  /** Ctrl+L clears the log; Ctrl+C stops the running command, unless it would copy a selection. */
  const onKeys = (e: KeyboardEvent<HTMLElement>) => {
    if (!e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
    if (e.key === 'l') {
      e.preventDefault();
      clear();
    } else if (e.key === 'c' && active) {
      const typed = e.target instanceof HTMLInputElement && e.target.selectionStart !== e.target.selectionEnd;
      if (typed || window.getSelection()?.toString()) return;
      e.preventDefault();
      stop();
    }
  };
  const onFieldKeys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const next = history.step(e.key === 'ArrowUp' ? -1 : 1, input);
      if (next === null) return;
      e.preventDefault();
      setInput(next);
    } else onKeys(e);
  };

  const dir = cwd ?? thread?.dir ?? project.dir;
  // No Project's folders are UAM's own: the header names a folder only outside them.
  const shownDir = project.scratch && (dir === project.dir || dir.startsWith(`${project.dir}/`)) ? '' : dir;
  const ended = last && !active ? outcome(last) : null;
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-1.5 pr-1.5 pl-3 pointer-coarse:h-11 pointer-coarse:pr-2">
        <SquareTerminal aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <span className="text-title text-ink">Terminal</span>
        {/* RTL cuts a long path from its start, so the folder's own name stays in view; bdi keeps the path left-to-right. */}
        <span dir="rtl" className="min-w-0 flex-1 truncate text-left text-meta text-muted">
          <bdi title={shownDir || undefined}>{shownDir}</bdi>
        </span>
        {/* The time ticks beside the status, not in it: a live region would read every tick. */}
        <span className="flex shrink-0 items-center gap-1 text-meta text-muted">
          <output>{active ? 'Running' : ended?.label}</output>
          {active && (
            <span>
              · <Elapsed key={active.id} since={active.startedAt} />
            </span>
          )}
          {!active && last?.done && <span>· {formatDuration(last.done.ms)}</span>}
        </span>
        <Button size="sm" className="text-muted" disabled={!runs.length} onClick={clear}>
          Clear
        </Button>
        <span aria-hidden="true" className="fade-rule-y mx-1 h-5 w-px shrink-0" />
        <Button size="icon" aria-label="Close terminal" className="text-muted" onClick={() => end(null)}>
          <X />
        </Button>
      </div>
      <AlertDialog
        {...ending.props}
        title={moving ? 'Move the terminal?' : 'Close the terminal?'}
        description={`This stops the running command${moving ? `, then moves the terminal to ${moving.name}` : ''}.`}
        confirmLabel={moving ? 'Move terminal' : 'Close terminal'}
        onConfirm={() => {
          ending.close();
          if (ending.target) onClose(ending.target === 'close' ? null : ending.target);
        }}
      />
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- The log takes focus to scroll and select, and Ctrl+C and Ctrl+L are the terminal's there too. */}
      <div
        ref={log}
        role="log"
        aria-label="Command output"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A scrolling log must accept keyboard scrolling.
        tabIndex={0}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        onKeyDown={onKeys}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {runs.length === 0 && (
          <p className="text-caption text-muted">
            Each command runs in a shell of its own, without input. The folder it ends in is where the next one starts.
          </p>
        )}
        {runs.map((run) => (
          <Entry key={run.id} run={run} />
        ))}
      </div>
      <form
        className="flex shrink-0 items-center gap-2 px-3 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <span aria-hidden="true" className="font-mono text-code text-muted">
          $
        </span>
        <Input
          ref={field}
          aria-label="Command"
          size="md"
          className="font-mono text-code"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onFieldKeys}
        />
        {active ? (
          <Button variant="danger" aria-label="Stop command" onClick={stop}>
            <Square />
            Stop
          </Button>
        ) : (
          <Button type="submit" variant="secondary" disabled={!input.trim()}>
            Run
          </Button>
        )}
      </form>
    </>
  );
}
