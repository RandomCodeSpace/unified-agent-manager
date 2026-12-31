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

const stopLabel = ({ stop, autopilot }: StopProps) =>
  stop.backgroundOnly ? 'Stop thread' : autopilot ? 'Stop autopilot' : 'Stop turn';

/**
 * Stop, before Send and far enough from it that a press on one is never one on the other: it rises in with what it can
 * stop. `beside`: it stands at the start of a request's foot, where nothing sends.
 */
export function StopButton({ beside = false, ...props }: Readonly<StopProps & { beside?: boolean }>) {
  const { session, stop, busy, locked } = props;
  const { cancel } = session.capabilities;
  return (
    <Appear show={stop.shown} className={beside ? 'shrink-0' : 'me-5 shrink-0'}>
      <Tip
        label={
          !cancel
            ? 'This provider cannot cancel a turn'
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
          label={stopLabel(props)}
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
