import { Row } from '@nodaic/ui';
import { Square } from 'lucide-react';
import { memo, useId, useRef } from 'react';
import { cn } from '../../lib/cn';
import { commandRunning, commandStatus, workCount, workCountText, type BackgroundCommand } from '../../lib/subagents';
import { useStopCommand } from '../StopCommand';
import { STATUS_WORD, useActions, useScope } from '../Subagents';
import { shellOutput } from '../../lib/commandOutput';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { Head, ROW, SECTION } from './parts';
import { Elapsed, runMark, Runs } from './runs';

/**
 * A background command's row: its description over the command, and its time. A press opens its output, unless the
 * provider keeps none. While it runs, Stop is at the row's end and asks first: it kills the process. A command the
 * provider refused to stop has no Stop, and says so.
 */
function ShellRow({ sessionId, c, locked }: Readonly<{ sessionId: string; c: BackgroundCommand; locked: boolean }>) {
  const actions = useActions();
  const line = useId();
  const item = useRef<HTMLLIElement>(null);
  const { stop, ask, question } = useStopCommand(sessionId, c, () => {
    // The stopped command leaves for the finished ones: focus stays in the section.
    const own = item.current;
    const head = own?.closest('[data-work-section]')?.querySelector<HTMLElement>('[data-work-head]');
    return () => {
      if (document.activeElement === document.body || own?.contains(document.activeElement))
        head?.focus({ preventScroll: true });
    };
  });
  const running = commandRunning(c);
  const status = commandStatus(c);
  const name = c.description || c.command;
  const state = STATUS_WORD[status] ?? status;
  const stoppable = running && !locked && !c.stop_refused;
  const row = {
    size: 'small',
    mark: runMark(status),
    detail: c.description ? (
      // The room at the end is the stop button's.
      <code translate="no" className={cn('block truncate font-mono', stoppable && 'mr-6')}>
        {c.command}
      </code>
    ) : undefined,
  } as const;
  const clock = <Elapsed start={c.started_at} end={c.ended_at} running={running} />;
  return (
    <li ref={item} className="relative">
      {c.output_unreadable || !actions ? (
        <Row {...row} role="group" aria-label={`Background command ${name}, ${state}`} className={ROW} end={clock}>
          {name}
        </Row>
      ) : (
        <Row
          {...row}
          className={ROW}
          aria-describedby={c.stop_refused && running ? line : undefined}
          end={
            <>
              {clock}
              <span className="sr-only">, background command, {state}. Show its output</span>
            </>
          }
          onClick={() => actions.output(shellOutput(sessionId, c))}
        >
          {name}{' '}
        </Row>
      )}
      {stoppable && (
        <Tip label={stop?.step === 'requested' ? 'Stop requested' : 'Stop this command'}>
          <Button
            size="icon-sm"
            variant="subtle"
            aria-label={`Stop background command: ${name}`}
            // It asks first: the work column's sheet stays open under the question.
            aria-haspopup="dialog"
            className={cn('absolute -right-1', c.description ? 'bottom-0' : 'top-0.5')}
            tone="neutral"
            loading={stop?.step === 'pending'}
            disabled={stop?.step === 'requested'}
            onClick={ask}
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
      {question}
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
