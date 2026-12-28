import { CircleX, Square } from 'lucide-react';
import { memo, useId, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SubagentStatus } from '../../api';
import { cn } from '../../lib/cn';
import { commandRunning, workCount, workCountText, type BackgroundCommand } from '../../lib/subagents';
import { STATUS_WORD, useActions, useScope } from '../Subagents';
import { Button } from '../ui/button';
import { AlertDialog, useConfirm } from '../ui/dialog';
import { Tip } from '../ui/tooltip';
import { GLYPH, Head, ROW, SECTION } from './parts';
import { Elapsed, Runs } from './runs';

const commandStatus = (c: BackgroundCommand): SubagentStatus =>
  commandRunning(c) ? 'running' : (c.status as SubagentStatus);

/**
 * A background command's row: its description over the command, and its time. A press opens its output, unless the
 * provider keeps none. While it runs, Stop is at the row's end and asks first: it kills the process. A command the
 * provider refused to stop has no Stop, and says so.
 */
function ShellRow({ sessionId, c, locked }: Readonly<{ sessionId: string; c: BackgroundCommand; locked: boolean }>) {
  const api = useApi();
  const actions = useActions();
  const line = useId();
  const item = useRef<HTMLLIElement>(null);
  const confirm = useConfirm<true>();
  const [stop, setStop] = useState<{ step: 'pending' | 'requested' } | { step: 'failed'; error: string } | null>(null);
  const running = commandRunning(c);
  const status = commandStatus(c);
  const name = c.description || c.command;
  const state = STATUS_WORD[status] ?? status;
  const stoppable = running && !locked && !c.stop_refused;
  const kill = async () => {
    // The stopped command leaves for the finished ones: focus stays in the section.
    const head = item.current?.closest('[data-work-section]')?.querySelector<HTMLElement>('[data-work-head]');
    const own = item.current;
    setStop({ step: 'pending' });
    try {
      await api.cancelBackgroundTask(sessionId, c.id);
      setStop({ step: 'requested' });
      if (document.activeElement === document.body || own?.contains(document.activeElement))
        head?.focus({ preventScroll: true });
    } catch (e) {
      setStop({ step: 'failed', error: describeError(e) });
    }
  };
  const body = (
    <>
      {status === 'failed' && <CircleX aria-hidden="true" className={cn(GLYPH, 'text-error')} />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('truncate', running ? 'text-ink' : 'text-body')}>{name}</span>{' '}
        {c.description && (
          <code translate="no" className={cn('truncate font-mono text-meta text-muted', stoppable && 'pr-4')}>
            {c.command}
          </code>
        )}
      </span>{' '}
      <Elapsed start={c.started_at} end={c.ended_at} running={running} />
    </>
  );
  // Stop sits under the time; a command without a description has one line, so it sits beside it.
  const room = stoppable && !c.description && 'pr-8';
  return (
    <li ref={item} className="relative">
      {c.output_unreadable || !actions ? (
        <div
          role="group"
          aria-label={`Background command ${name}, ${state}`}
          className={cn(ROW, 'hover:bg-transparent', room)}
        >
          {body}
        </div>
      ) : (
        <button
          type="button"
          className={cn(ROW, room)}
          aria-describedby={c.stop_refused && running ? line : undefined}
          onClick={() =>
            actions.output({
              id: `shell:${c.id}`,
              name: 'shell',
              title: c.command,
              text: '',
              markdown: false,
              shell: { sessionId, taskId: c.id },
            })
          }
        >
          {body}
          <span className="sr-only">, background command, {state}. Show its output</span>
        </button>
      )}
      {stoppable && (
        <Tip label={stop?.step === 'requested' ? 'Stop requested' : 'Stop this command'}>
          <Button
            size="icon-sm"
            variant="subtle"
            aria-label={`Stop background command: ${name}`}
            // It asks first: the work column's sheet stays open under the question.
            aria-haspopup="dialog"
            className={cn('absolute -right-1 text-muted', c.description ? 'bottom-0' : 'top-0.5')}
            loading={stop?.step === 'pending'}
            disabled={stop?.step === 'requested'}
            onClick={() => confirm.ask(true)}
          >
            <Square aria-hidden="true" className="!size-3" fill="currentColor" />
          </Button>
        </Tip>
      )}
      {c.stop_refused && running && (
        <p id={line} className="pb-1 text-meta text-muted">
          UAM cannot stop it. It runs until it ends.
        </p>
      )}
      {/* A stop that failed no longer matters once the command has ended. */}
      {stoppable && stop?.step === 'failed' && (
        <p role="alert" className="pb-1 text-meta text-error">
          {stop.error}
        </p>
      )}
      <AlertDialog
        {...confirm.props}
        title={c.description ? `Stop “${c.description}”?` : 'Stop this command?'}
        description="This kills the process. Output it has not written yet is lost, and the agent is not told."
        confirmLabel="Stop command"
        onConfirm={() => {
          confirm.close();
          void kill();
        }}
      >
        <code
          translate="no"
          className="mt-3 block truncate rounded-sm bg-sunken px-3 py-2 font-mono text-code-sm text-ink"
          title={c.command}
        >
          {c.command}
        </code>
      </AlertDialog>
    </li>
  );
}

/**
 * Commands: the background commands, a row each. The head opens the agents sheet at the commands. A row opens the
 * command's output, and a running one has its Stop.
 */
export const CommandsSection = memo(function CommandsSection({
  sessionId,
  locked = false,
}: Readonly<{
  sessionId: string;
  /** A read-only Thread stops nothing. */
  locked?: boolean;
}>) {
  const actions = useActions();
  const commands = useScope((d) => d.background);
  if (!actions || !commands?.length) return null;
  return (
    <section data-work-section="commands" aria-label="Commands" className={SECTION}>
      <Head
        label="Commands"
        right={workCountText(workCount(commands.map(commandRunning)))}
        title="Show every command"
        action="Show the commands"
        popup="dialog"
        onOpen={() => actions.open({ kind: 'commands' })}
      />
      <Runs
        items={commands}
        status={commandStatus}
        row={(c) => <ShellRow key={c.id} sessionId={sessionId} c={c} locked={locked} />}
        storageKey={`${sessionId}:commands`}
      />
    </section>
  );
});
