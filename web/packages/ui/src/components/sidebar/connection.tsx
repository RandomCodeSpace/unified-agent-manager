import { CloudOff, RefreshCw } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { Connection } from '../../state';
import { Tip } from '../ui/tooltip';
import type { TipSide } from './controls';

export const CONNECTION_TEXT: Record<Connection, string> = {
  connecting: 'Connecting…',
  connected: 'Connected',
  reconnecting: 'Connection lost, reconnecting. Work continues on the server.',
  offline: 'Offline, retrying. Work continues on the server.',
};

/** What the banner says on a phone, where the whole sentence takes two lines and an open sheet covers the second. */
const CONNECTION_SHORT: Partial<Record<Connection, string>> = {
  reconnecting: 'Reconnecting. Work continues.',
  offline: 'Offline, retrying. Work continues.',
};

export const CONNECTION_TONE = {
  connecting: 'warning',
  connected: 'success',
  reconnecting: 'warning',
  offline: 'error',
} as const;

/** The connection's sentence in a banner, short on a phone. */
export function ConnectionWords({ connection }: Readonly<{ connection: Connection }>) {
  const short = CONNECTION_SHORT[connection];
  if (!short) return CONNECTION_TEXT[connection];
  return (
    <>
      <span className="sm:hidden">{short}</span>
      <span className="max-sm:hidden">{CONNECTION_TEXT[connection]}</span>
    </>
  );
}

/**
 * The rail's connection: silent while connected (the status is for screen readers), a warning or
 * error glyph with its sentence in a tip once the stream is lost. Colour is never the only sign.
 */
export function ConnectionMark({ connection, side }: Readonly<{ connection: Connection; side?: TipSide }>) {
  if (connection === 'connected' || connection === 'connecting')
    return <output className="sr-only">{CONNECTION_TEXT[connection]}</output>;
  const Icon = connection === 'offline' ? CloudOff : RefreshCw;
  return (
    <Tip label={CONNECTION_TEXT[connection]} side={side}>
      <output
        className={cn(
          'flex size-7 items-center justify-center',
          connection === 'offline' ? 'text-error' : 'text-warning',
        )}
      >
        <Icon aria-hidden="true" className="size-4" />
        <span className="sr-only">{CONNECTION_TEXT[connection]}</span>
      </output>
    </Tip>
  );
}
