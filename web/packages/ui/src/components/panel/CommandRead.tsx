import { CommandLog, Note, type CommandLogControl, type CommandState } from '@nodaic/ui';
import { useLayoutEffect, useMemo, useRef } from 'react';
import type { SubagentStatus } from '../../api';
import type { useShellOutput } from '../../lib/useShellOutput';
import { MarkedCommand } from '../ask/MarkedCommand';
import { Loading, Markdown } from '../common';
import { outputHeading, type CommandOutput } from '../../lib/commandOutput';
import { Button } from '../ui/button';
import { PanelLine, useKeptLog, useKeptScroll } from '../ui/side-panel';

const STATE: Partial<Record<SubagentStatus, CommandState>> = {
  running: 'running',
  failed: 'failed',
  cancelled: 'stopped',
};

/** The output of an agent's command, which comes from the service in parts. */
export function ShellRead({
  output,
  read: { out, next, fromStart },
  status,
}: Readonly<{ output: CommandOutput; read: ReturnType<typeof useShellOutput>; status?: SubagentStatus }>) {
  const { text, state, error, skipped } = out;
  const command = outputHeading(output);
  // The last part read says that the shell ended before the list of commands does.
  const shown = state === 'done' && status === 'running' ? undefined : status && STATE[status];
  const entries = useMemo(
    () => [{ id: output.id, command, output: text, state: shown }],
    [output.id, command, text, shown],
  );
  const log = useRef<HTMLDivElement>(null);
  const control = useRef<CommandLogControl>(null);
  useKeptLog(log);
  /** Where the reader stays as the part comes that they asked for. The log goes to the end of all that is new by itself. */
  const stays = useRef<number | null>(null);
  useLayoutEffect(() => {
    const top = stays.current;
    if (top === null || !text) return;
    stays.current = null;
    // After the log, which goes to its end as it draws the new lines.
    queueMicrotask(() => log.current?.scrollTo({ top }));
  }, [text]);
  return (
    <>
      {skipped && (
        <PanelLine>
          Only the end is here.
          <Button
            size="sm"
            variant="subtle"
            flush
            onClick={() => {
              stays.current = 0;
              fromStart();
            }}
          >
            Read it from the start
          </Button>
        </PanelLine>
      )}
      <CommandLog
        ref={log}
        control={control}
        label={`Output of ${command}`}
        className="min-h-0 flex-1"
        entries={entries}
      />
      {state === 'reading' && !text && <Loading label="Reading output…" />}
      {state === 'more' && (
        <div className="flex shrink-0 gap-2 px-3 py-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              stays.current = log.current?.scrollTop ?? null;
              next();
            }}
          >
            Load more
          </Button>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              stays.current = null;
              control.current?.toEnd();
              next(true);
            }}
          >
            Jump to latest
          </Button>
        </div>
      )}
      {state === 'done' && !text && (
        <PanelLine>No output. The command printed nothing, or its output is no longer kept.</PanelLine>
      )}
      {state === 'cut' && <PanelLine>The rest of this output is no longer kept.</PanelLine>}
      {state === 'unreadable' && <PanelLine>This command’s output cannot be read here.</PanelLine>}
      {state === 'failed' && (
        <Note
          role="alert"
          tone="danger"
          className="mx-3 my-2 shrink-0"
          action={
            <Button size="sm" variant="secondary" onClick={() => next()}>
              Try again
            </Button>
          }
        >
          {error}
        </Note>
      )}
    </>
  );
}

/** What a command printed: a check of the last turn, or a `/command` of Copilot. Or a command that waits, with what it can do. */
export function CommandRead({ output }: Readonly<{ output: CommandOutput }>) {
  const scroller = useKeptScroll();
  const log = useRef<HTMLDivElement>(null);
  useKeptLog(log);
  const command = outputHeading(output);
  const entries = useMemo(() => [{ id: output.id, command, output: output.text }], [output.id, command, output.text]);
  if (output.markdown || output.reasons)
    return (
      <div
        key={output.id}
        ref={scroller}
        role="region"
        aria-label={output.reasons ? command : `Output of ${command}`}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain border-t border-hairline bg-canvas p-3"
      >
        {output.reasons ? (
          <MarkedCommand command={output.text} reasons={output.reasons} />
        ) : (
          <Markdown text={output.text} />
        )}
      </div>
    );
  return (
    <CommandLog key={output.id} ref={log} label={`Output of ${command}`} className="min-h-0 flex-1" entries={entries} />
  );
}
