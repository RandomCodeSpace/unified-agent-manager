import { IconButton, Menu } from '@nodaic/ui';
import { Ellipsis, SlidersHorizontal, Square } from 'lucide-react';
import type { SessionDetail } from '../../api';
import type { ToolsTrigger } from '../ComposerTools';
import { Appear } from '../ui/appear';
import { Button } from '../ui/button';
import { ActionItems, type ActionItem } from '../ui/actions';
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

/** Stop, before Send and far enough from it that a press on one is never one on the other: it rises in with what it can stop. */
export function StopButton(props: Readonly<StopProps>) {
  const { session, stop, busy, locked } = props;
  const { cancel } = session.capabilities;
  return (
    <Appear show={stop.shown} className="me-5 shrink-0">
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

/**
 * The answer row's menu: Stop, as a slip beside Decline and Answer would stop the turn, and the Tools panel, which a
 * question can need, as one about the sign-in of an MCP server.
 */
export function StopMenu({ tools, ...props }: Readonly<StopProps & { tools: ToolsTrigger }>) {
  const { session, stop, locked } = props;
  const { cancel } = session.capabilities;
  const items: ActionItem[] = [];
  if (tools.tools.length)
    items.push({ key: 'tools', label: 'Tools', icon: <SlidersHorizontal />, onSelect: () => tools.open() });
  if (stop.shown)
    items.push({
      key: 'stop',
      label: stopLabel(props),
      icon: <Square />,
      danger: true,
      separator: items.length > 0,
      disabled: stop.waits || !cancel,
      reason: cancel ? undefined : 'This provider cannot cancel a turn',
      onSelect: stop.stop,
    });
  if (!items.length) return null;
  return (
    <Menu
      side="top"
      align="end"
      trigger={
        <Tip label="More actions">
          <Button
            ref={tools.anchor}
            size="icon-md"
            variant="subtle"
            aria-label="More actions"
            tone="neutral"
            disabled={locked}
          >
            <Ellipsis />
          </Button>
        </Tip>
      }
    >
      <ActionItems items={items} />
    </Menu>
  );
}
