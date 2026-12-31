import { CodeBlock, ConfirmDialog } from '@nodaic/ui';
import { useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError } from '../api';
import type { BackgroundCommand } from '../lib/subagents';
import { useConfirm } from './ui/confirm';

type Stop = { step: 'pending' | 'requested' } | { step: 'failed'; error: string } | null;

/**
 * Stops an agent's background command, after a question: it kills the process. `leaving` runs as the stop goes out, and
 * what it returns once the service took it.
 */
export function useStopCommand(sessionId: string, command: BackgroundCommand | undefined, leaving?: () => () => void) {
  const api = useApi();
  const confirm = useConfirm<BackgroundCommand>();
  const [of, setStop] = useState<{ id: string; stop: Stop }>({ id: '', stop: null });
  const stop = of.id === command?.id ? of.stop : null;
  const kill = async ({ id }: BackgroundCommand) => {
    const left = leaving?.();
    setStop({ id, stop: { step: 'pending' } });
    try {
      await api.cancelBackgroundTask(sessionId, id);
      setStop({ id, stop: { step: 'requested' } });
      left?.();
    } catch (e) {
      setStop({ id, stop: { step: 'failed', error: describeError(e) } });
    }
  };
  const asked = confirm.target;
  return {
    stop,
    ask: () => command && confirm.ask(command),
    question: (
      <ConfirmDialog
        {...confirm.props}
        title={asked?.description ? `Stop “${asked.description}”?` : 'Stop this command?'}
        description="This kills the process. Output it has not written yet is lost, and the agent is not told."
        confirmLabel="Stop command"
        variant="danger"
        onConfirm={() => {
          confirm.close();
          if (asked) void kill(asked);
        }}
      >
        <CodeBlock
          translate="no"
          variant="quiet"
          copy="none"
          wrap="anywhere"
          height="small"
          code={asked?.command ?? ''}
          className="mt-3"
        />
      </ConfirmDialog>
    ),
  };
}
