import { IconButton } from '@nodaic/ui';
import { Square } from 'lucide-react';
import type { SessionDetail } from '../../api';
import { Appear } from '../ui/appear';
import { Tip } from '../ui/tooltip';
import type { ComposerStop } from './useStop';

interface StopProps {
  session: SessionDetail;
  stop: ComposerStop;
  autopilot: boolean;
  busy: string | null;
  locked: boolean;
}

export const NO_CANCEL = 'This provider cannot cancel a turn';
export const stopLabel = (stop: ComposerStop, autopilot: boolean) =>
  stop.backgroundOnly ? 'Stop thread' : autopilot ? 'Stop autopilot' : 'Stop turn';

/**
 * Stop, before Send and far enough from it that a press on one is never one on the other: it rises in with what it can
 * stop.
 */
export function StopButton({ session, stop, autopilot, busy, locked }: Readonly<StopProps>) {
  const { cancel } = session.capabilities;
  return (
    <Appear show={stop.shown} className="me-5 shrink-0">
      <Tip
        label={
          !cancel
            ? NO_CANCEL
            : stop.backgroundOnly
              ? 'Stop this thread’s background work and the threads it started'
              : 'Stop the turn and the agent’s attached background shells, and hold the waiting messages'
        }
      >
        <IconButton
          ref={stop.button}
          round
          variant="secondary"
          tone="danger"
          label={stopLabel(stop, autopilot)}
          busy={busy === 'stop'}
          disabled={stop.waits || locked || !cancel}
          onClick={stop.stop}
        >
          <Square className="!size-3" fill="currentColor" />
        </IconButton>
      </Tip>
    </Appear>
  );
}
