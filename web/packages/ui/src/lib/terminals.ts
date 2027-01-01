// The owner's terminals: one for each folder that commands run in, a Project's or a worktree Thread's. They live outside
// the page, so a command goes on while another tab or another Thread shows. A command lives as long as its request: Stop
// ends it, and so does leaving the page.
import { useSyncExternalStore } from 'react';
import {
  describeError,
  isStatus,
  newRequestId,
  type ApiClient,
  type CommandRunEvent,
  type Project,
  type SessionSummary,
} from '../api';
import { appendOutput, capRuns, commandHistory, type Logged } from './commandRunner';
import { whenForgotten } from './kept';

/** One command in the log. It runs until `done` or `problem` is set. */
export interface Run extends Logged {
  id: string;
  command: string;
  startedAt: number;
  done?: { code: number; canceled: boolean; ms: number };
  /** Why it could not run or was ended, in the service's words. */
  problem?: string;
}

interface Log {
  runs: readonly Run[];
  /** Where the next command starts, once a command has said; until then the service picks the Project's or the Thread's folder. */
  cwd?: string;
}

export const isRunning = (run: Run | undefined): run is Run => !!run && !run.done && run.problem === undefined;

/** Output that comes faster than the screen draws is shown together. */
const SHOW_MS = 40;

export class Terminal {
  readonly project: string;
  /** The Thread whose worktree it runs in, instead of the Project's folder. */
  readonly thread?: string;
  /** What is typed and not run yet. */
  private typed = '';
  readonly history = commandHistory();
  private log: Log = { runs: [] };
  private readonly readers = new Set<() => void>();
  private request?: AbortController;
  private late?: ReturnType<typeof setTimeout>;

  constructor(project: string, thread?: string) {
    this.project = project;
    this.thread = thread;
  }

  readonly now = () => this.log;
  readonly subscribe = (read: () => void) => {
    this.readers.add(read);
    return () => void this.readers.delete(read);
  };

  readonly input = () => this.typed;
  readonly type = (text: string) => {
    this.typed = text;
    this.show();
  };

  get active(): Run | undefined {
    const last = this.log.runs.at(-1);
    return isRunning(last) ? last : undefined;
  }

  run(api: ApiClient, command: string) {
    if (this.active) return;
    this.history.push(command);
    const id = newRequestId();
    const control = new AbortController();
    this.request = control;
    this.set({ ...this.log, runs: capRuns([...this.log.runs, { id, command, output: '', startedAt: Date.now() }]) });
    const onEvent = (e: CommandRunEvent) => {
      if (e.type === 'output') return this.change(id, (run) => appendOutput(run, e.stream, e.data), true);
      this.log = { ...this.log, cwd: e.cwd };
      if (e.type === 'done')
        this.change(id, (run) => ({
          ...run,
          done: { code: e.exit_code, canceled: e.canceled, ms: e.duration_ms },
          problem: e.error || undefined,
        }));
      else this.show();
    };
    const fail = (problem: string) => this.change(id, (run) => (run.done ? run : { ...run, problem }));
    api
      .runCommand(this.project, { command, cwd: this.log.cwd, taskId: this.thread, runId: id }, onEvent, control.signal)
      .then(
        () => fail('The connection closed before the command finished.'),
        (e: unknown) => {
          if (control.signal.aborted) return;
          // The folder may be what was refused: the next command starts from the first one again.
          this.log = { ...this.log, cwd: undefined };
          fail(describeError(e));
        },
      );
  }

  stop(api: ApiClient) {
    const run = this.active;
    if (!run) return;
    api.cancelCommand(this.project, run.id).catch((e: unknown) => {
      // Not found: it ended on its own. Otherwise dropping the connection ends it too.
      if (isStatus(e, 404) || this.active?.id !== run.id) return;
      this.request?.abort();
      this.change(run.id, (was) => (was.done ? was : { ...was, problem: describeError(e) }));
    });
  }

  /** Empties the log; a running command stays, without what it has printed. */
  clear() {
    this.set({
      ...this.log,
      runs: this.log.runs.flatMap((run) =>
        isRunning(run) ? [{ ...run, output: '', stderr: undefined, cut: false }] : [],
      ),
    });
  }

  /** Its folder is gone, or the owner signed out: the command ends with it. */
  end() {
    this.request?.abort();
    clearTimeout(this.late);
    this.readers.clear();
  }

  private change(id: string, change: (run: Run) => Run, later = false) {
    this.log = { ...this.log, runs: capRuns(this.log.runs.map((run) => (run.id === id ? change(run) : run))) };
    if (!later) this.show();
    else this.late ??= setTimeout(() => this.show(), SHOW_MS);
  }

  private set(log: Log) {
    this.log = log;
    this.show();
  }

  private show() {
    clearTimeout(this.late);
    this.late = undefined;
    for (const read of this.readers) read();
  }
}

/** By the Thread of the worktree, else by the Project. */
const terminals = new Map<string, Terminal>();

/** The terminal of a Project's folder, or of a Thread's worktree. */
function terminalOf(project: string, thread?: string): Terminal {
  const key = thread ?? project;
  let terminal = terminals.get(key);
  if (!terminal) terminals.set(key, (terminal = new Terminal(project, thread)));
  return terminal;
}

/** The one that a Thread has: in its worktree, else in the folder of its Project. */
export const ownTerminal = (session: SessionSummary, project?: Project) =>
  project && terminalOf(project.id, session.worktree ? session.id : undefined);

const nothing = () => () => {};
/** Whether a command runs in it. */
export const useCommandRuns = (terminal?: Terminal) =>
  useSyncExternalStore(terminal?.subscribe ?? nothing, () => !!terminal?.active);

whenForgotten((id) => {
  for (const [key, terminal] of terminals)
    if (id === undefined || key === id) {
      terminal.end();
      terminals.delete(key);
    }
});
