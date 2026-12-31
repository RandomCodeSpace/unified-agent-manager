// One background command in Work and on the page Commands: a row that a press opens in its place, with the complete
// command, its output and Stop.

import { Code, CodeBlock, CopyButton, Row, Text } from '@nodaic/ui';
import { Check, Minus } from 'lucide-react';
import { memo } from 'react';
import { readOnly } from '../../api';
import { cn } from '../../lib/cn';
import { shellOutput } from '../../lib/commandOutput';
import { commandRunning, commandStatus, type BackgroundCommand } from '../../lib/subagents';
import { useStopCommand } from '../StopCommand';
import { STATUS_WORD, useActions, useScope } from '../Subagents';
import { Button } from '../ui/button';
import { GLYPH, ROW, RowContent } from './parts';
import { Elapsed, runMark } from './runs';

const ENDED = {
  completed: <Check aria-hidden="true" className={cn(GLYPH, 'text-success')} />,
  cancelled: <Minus aria-hidden="true" className={cn(GLYPH, 'text-faint')} />,
};

export const CommandRow = memo(function CommandRow({
  c,
  open,
  onOpen,
}: Readonly<{ c: BackgroundCommand; open: boolean; onOpen: (id: string, open: boolean) => void }>) {
  const actions = useActions();
  const task = useScope((d) => d.task);
  const { stop, ask, question } = useStopCommand(task?.id ?? '', c);
  const running = commandRunning(c);
  const status = commandStatus(c);
  const name = c.description || c.command;
  if (!actions || !task) return null;
  return (
    <>
      <Row
        size="small"
        className={ROW}
        mark={runMark(status) ?? ENDED[status as keyof typeof ENDED]}
        detail={
          open ? undefined : running && c.stop_refused ? (
            'UAM cannot stop it. It runs until it ends.'
          ) : c.description ? (
            <Code plain translate="no" className="block truncate">
              {c.command}
            </Code>
          ) : undefined
        }
        end={
          <>
            <Elapsed start={c.started_at} end={c.ended_at} running={running} />
            <span className="sr-only">, background command, {STATUS_WORD[status] ?? status}</span>
          </>
        }
        wrap={open}
        foldPlace="none"
        expanded={open}
        onExpandedChange={(next) => onOpen(c.id, next)}
        contentOf={() => (
          <RowContent>
            <CodeBlock translate="no" variant="quiet" copy="none" wrap="anywhere" height="small" code={c.command} />
            <div className="flex flex-wrap items-center gap-1 pointer-coarse:gap-4">
              {!c.output_unreadable && (
                <Button size="sm" variant="secondary" onClick={() => actions.output(shellOutput(task.id, c))}>
                  Show the output
                </Button>
              )}
              <CopyButton text={c.command} label="Copy the command" size="small" tone="neutral" />
              {running && !c.stop_refused && !readOnly(task) && (
                <Button
                  size="sm"
                  tone="danger"
                  aria-label={`Stop background command: ${name}`}
                  aria-haspopup="dialog"
                  className="ml-auto"
                  loading={stop?.step === 'pending'}
                  disabled={stop?.step === 'requested'}
                  onClick={ask}
                >
                  {stop?.step === 'requested' ? 'Requested' : 'Stop'}
                </Button>
              )}
            </div>
            {running && c.stop_refused && (
              <Text as="p" size="xs" tone="neutral">
                UAM cannot stop it. It runs until it ends.
              </Text>
            )}
            {/* A stop that failed no longer matters once the command has ended. */}
            {running && stop?.step === 'failed' && (
              <Text as="p" size="xs" tone="danger" role="alert">
                {stop.error}
              </Text>
            )}
          </RowContent>
        )}
      >
        {name}{' '}
      </Row>
      {question}
    </>
  );
});
