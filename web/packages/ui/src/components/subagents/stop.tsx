import { Square } from 'lucide-react';
import { readOnly, type Subagent } from '../../api';
import { subagentName } from '../../lib/subagents';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import type { StopState, TaskInfo } from '../Subagents';

/** Cancellation requests never invent a terminal status; the provider's SSE owns it. */
export function StopSubagent({
  session,
  subagent,
  stopping,
  onStop,
  inRow = false,
}: Readonly<{
  session: TaskInfo;
  subagent: Subagent;
  stopping: StopState;
  onStop: () => void;
  /** In the opened row of the agent: only the words, in red. */
  inRow?: boolean;
}>) {
  const { busy, requested, error } = stopping;
  if (subagent.status !== 'running') return null;
  return (
    <Tip label={error ?? (requested ? 'Stop requested' : 'Stop this subagent')}>
      <Button
        size="sm"
        {...(inRow ? { variant: 'ghost', tone: 'danger' } : { variant: 'secondary' })}
        aria-label={`Stop subagent ${subagentName(subagent)}`}
        loading={busy}
        disabled={requested || readOnly(session)}
        onClick={onStop}
      >
        {!inRow && <Square className="!size-3" fill="currentColor" />}
        {requested ? 'Requested' : 'Stop'}
      </Button>
    </Tip>
  );
}
