import { Ellipsis, Square } from 'lucide-react';
import type { SessionDetail } from '../../api';
import { Appear } from '../ui/appear';
import { Button } from '../ui/button';
import { Menu } from '../ui/menu';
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

/** Stop, beside Send: it rises in with what it can stop. */
export function StopButton(props: Readonly<StopProps>) {
  const { session, stop, busy, locked } = props;
  const { cancel } = session.capabilities;
  return (
    <Appear show={stop.shown} className="shrink-0">
      <Tip
        label={
          !cancel
            ? 'This provider cannot cancel a turn'
            : stop.backgroundOnly
              ? 'Stop this thread’s background work and the threads it started'
              : 'Stop the turn and the agent’s attached background shells, and hold the waiting messages'
        }
      >
        <Button
          ref={stop.button}
          size="icon-md"
          variant="danger"
          aria-label={stopLabel(props)}
          className="rounded-full"
          loading={busy === 'stop'}
          disabled={stop.waits || locked || !cancel}
          onClick={stop.stop}
        >
          <Square className="!size-3" fill="currentColor" />
        </Button>
      </Tip>
    </Appear>
  );
}

/** The answer row's menu with Stop: beside Decline and Answer a slip would stop the turn. */
export function StopMenu(props: Readonly<StopProps>) {
  const { session, stop, locked } = props;
  const { cancel } = session.capabilities;
  if (!stop.shown) return null;
  return (
    <Menu.Root modal={false}>
      <Tip label="More actions">
        <Menu.Trigger
          render={
            <Button
              size="icon-md"
              variant="subtle"
              aria-label="More actions"
              className="text-muted"
              disabled={locked}
            />
          }
        >
          <Ellipsis />
        </Menu.Trigger>
      </Tip>
      <Menu.Content side="top" align="end">
        <Menu.Actions
          items={[
            {
              key: 'stop',
              label: stopLabel(props),
              danger: true,
              disabled: stop.waits || !cancel,
              reason: cancel ? undefined : 'This provider cannot cancel a turn',
              onSelect: stop.stop,
            },
          ]}
        />
      </Menu.Content>
    </Menu.Root>
  );
}
