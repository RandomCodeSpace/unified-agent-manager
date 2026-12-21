import { useApi } from '../ApiContext';
import { Terminal } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { describeError, type BackgroundTasks as Snapshot } from '../api';
import { cn } from '../lib/cn';
import type { CommandOutput } from './CommandOutput';
import { Key } from './InlinePicker';
import { Button } from './ui/button';
import { AlertDialog, PHONE, useConfirm } from './ui/dialog';
import { PanelFoot, PanelHead } from './ui/panel';
import { AnchoredReader } from './ui/reader';
import { Tip } from './ui/tooltip';
import { Uam, uamText } from './ui/uam';

/**
 * The Task's background shells in the composer toolbar (DESIGN.md Background tasks): the
 * terminal glyph, `accent` and how many run while any runs (else the glyph alone), and on a
 * click an anchored reader (a bottom sheet on a phone) listing each with its status in words, command, Output
 * (its output, in the command output panel; only on a shell whose output can be read) and Stop.
 * A shell its agent waits on (`sync`) is not one: it is neither counted nor listed.
 * A shell the provider refused to stop is not counted and has no Stop: its row says so.
 */
/** The provider's task statuses in words; another reported word shows as it came. */
const STATUS: Record<string, string> = {
  running: 'Running',
  idle: 'Idle',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** Why Stop is disabled, or what it does. */
function stopTip(locked: boolean, known: boolean): string {
  if (locked) return 'This thread is read-only.';
  if (!known) return 'Refresh the connection to check this task before stopping it.';
  return 'Stop this background shell';
}

export function BackgroundTasks({
  sessionId,
  snapshot,
  locked,
  onOutput,
}: Readonly<{
  sessionId: string;
  snapshot: Snapshot | undefined;
  locked: boolean;
  /** Opens a shell's output in the command output panel. */ onOutput?: (output: CommandOutput) => void;
}>) {
  const api = useApi();
  const [response, setResponse] = useState<{ source: Snapshot | undefined; snapshot: Snapshot } | null>(null);
  const [requests, setRequests] = useState<Record<string, { pending?: boolean; requested?: boolean; error?: string }>>(
    {},
  );
  // A newer SSE observation wins over a cancellation response started from an older snapshot.
  const shown = response && response.source === snapshot ? response.snapshot : snapshot;
  // A shell its agent waits on is a step of the turn (its tool row), not a background task.
  const tasks = shown?.tasks.filter((task) => !task.sync) ?? [];
  // A shell the provider refused to stop is not counted: nothing here can act on it.
  const running = tasks.filter((task) => task.status === 'running' && !task.stop_refused).length;
  // A stop kills the shell, so it is confirmed first (DESIGN.md Confirmations).
  const stopConfirm = useConfirm<{ id: string; description: string; command: string }>();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [reader, setReader] = useState<{ open: boolean; phone: boolean } | null>(null);
  if (!shown || !tasks.length) return null;
  async function stop(id: string) {
    if (requests[id]?.pending || locked || !shown?.known) return;
    setRequests((r) => ({ ...r, [id]: { pending: true } }));
    try {
      const result = await api.cancelBackgroundTask(sessionId, id);
      setResponse({ source: snapshot, snapshot: result.background_tasks });
      setRequests((r) => ({ ...r, [id]: { requested: result.accepted } }));
    } catch (e) {
      setRequests((r) => ({ ...r, [id]: { error: describeError(e) } }));
    }
  }
  const active = shown.known && running > 0;
  const refused = tasks.filter((task) => task.status === 'running' && task.stop_refused).length;
  const status = shown.known
    ? `${running} running${refused ? ` · ${refused} UAM cannot stop` : ''}`
    : 'Status unavailable';
  const stopTarget = stopConfirm.target ? `“${stopConfirm.target.description}”` : 'this background task';
  return (
    <>
      <Tip label={`Background tasks · ${status}`} disabled={!!reader?.open}>
        <Button
          ref={setAnchor}
          id="composer-background-tasks"
          size="sm"
          variant="subtle"
          aria-label={`Background tasks: ${status}`}
          aria-haspopup="dialog"
          aria-expanded={!!reader?.open}
          aria-controls={reader?.open ? id : undefined}
          className="px-1.5 text-caption tabular-nums text-muted pointer-coarse:min-w-11"
          onClick={() => setReader({ open: true, phone: window.matchMedia(PHONE).matches })}
        >
          {/* The glyph turns `accent` while any runs; the list says which, on demand. */}
          <Terminal aria-hidden="true" className={active ? 'text-activity' : 'text-faint'} />
          {/* How many run, in words ("1 shell"); a folded row (a phone) keeps the number. With none running (or none known), the glyph alone. */}
          {active && (
            <span>
              {running}
              <span className="max-sm:hidden in-data-[fold~=model]:hidden">{running === 1 ? ' shell' : ' shells'}</span>
            </span>
          )}
        </Button>
      </Tip>
      {reader && (
        <AnchoredReader
          id={id}
          open={reader.open}
          sheet={reader.phone}
          anchor={anchor}
          side="top"
          label="Background tasks"
          className="w-96"
          initialFocus={heading}
          finalFocus={() => anchor}
          onClose={() => setReader({ ...reader, open: false })}
          onClosed={() => setReader(null)}
        >
          {(close) => (
            <>
              <PanelHead className={cn('gap-1 pt-2 pb-2 pl-4', reader.phone ? 'pr-2' : 'pr-3')}>
                <div className="flex min-h-7 min-w-0 items-center gap-2">
                  <Terminal aria-hidden="true" className="size-4 shrink-0 text-muted" />
                  <h2
                    ref={heading}
                    tabIndex={-1}
                    className="min-w-0 flex-1 truncate text-title text-ink outline-hidden"
                  >
                    Background tasks
                  </h2>
                  {close}
                </div>
                <p className="pl-6 text-caption tabular-nums text-muted">
                  {shown.known ? uamText(status) : 'Last reported tasks. Their current status is unavailable.'}
                </p>
              </PanelHead>
              <ul className="max-h-64 min-h-0 space-y-2 overflow-y-auto overflow-x-hidden overscroll-contain px-4 pt-1 pb-3 text-caption text-muted">
                {tasks.map((task) => (
                  <li key={task.id} className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-body" title={task.description || task.command}>
                        {task.description || 'Shell task'}
                      </span>
                      <span className="shrink-0">{shown.known ? (STATUS[task.status] ?? task.status) : 'Unknown'}</span>
                      {onOutput && !task.output_unreadable && (
                        <Button
                          size="sm"
                          variant="subtle"
                          aria-label={`Show output of background task: ${task.description || task.command}`}
                          onClick={() => {
                            onOutput({
                              id: `shell:${task.id}`,
                              name: 'shell',
                              title: task.command,
                              text: '',
                              markdown: false,
                              shell: { sessionId, taskId: task.id },
                            });
                            setReader({ ...reader, open: false });
                          }}
                        >
                          Output
                        </Button>
                      )}
                      {task.status === 'running' && !task.stop_refused && (
                        <Tip label={stopTip(locked, shown.known)}>
                          <Button
                            size="sm"
                            variant="subtle"
                            aria-label={`Stop background task: ${task.description || task.command}`}
                            loading={!!requests[task.id]?.pending}
                            disabled={locked || !shown.known || requests[task.id]?.requested}
                            onClick={() =>
                              stopConfirm.ask({
                                id: task.id,
                                description: task.description || 'Shell task',
                                command: task.command,
                              })
                            }
                          >
                            {requests[task.id]?.requested ? 'Stop requested' : 'Stop'}
                          </Button>
                        </Tip>
                      )}
                    </div>
                    <code className="block truncate font-mono text-code-sm" title={task.command}>
                      {task.command}
                    </code>
                    {task.stop_refused ? (
                      <p className="pt-1">
                        <Uam /> cannot stop this shell: Copilot refused the stop. It runs until it ends by itself.
                      </p>
                    ) : (
                      // A stop that failed no longer matters once the shell has ended.
                      task.status === 'running' &&
                      requests[task.id]?.error && (
                        <p role="alert" className="pt-1 text-error">
                          {requests[task.id].error}
                        </p>
                      )
                    )}
                  </li>
                ))}
              </ul>
              {!reader.phone && (
                <PanelFoot>
                  <span className="flex items-center gap-1.5">
                    <Key>Esc</Key>close
                  </span>
                </PanelFoot>
              )}
              {/* Inside the reader, so the confirmation nests in it. */}
              <AlertDialog
                {...stopConfirm.props}
                title={`Stop ${stopTarget}?`}
                description="This kills the process. Output it has not written yet is lost, and the agent is not told."
                confirmLabel="Stop task"
                onConfirm={() => {
                  const task = stopConfirm.target?.id;
                  stopConfirm.close();
                  if (task) void stop(task);
                }}
              >
                {stopConfirm.target && (
                  <code
                    className="mt-3 block truncate rounded-sm bg-sunken px-3 py-2 font-mono text-code-sm text-ink"
                    title={stopConfirm.target.command}
                  >
                    {stopConfirm.target.command}
                  </code>
                )}
              </AlertDialog>
            </>
          )}
        </AnchoredReader>
      )}
    </>
  );
}
