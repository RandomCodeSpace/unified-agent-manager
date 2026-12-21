// The mount for a connected list inside a uam_surface card (Surface.tsx, List case). Small on
// purpose: the views load on first use, and until then the list shows as the agent drew it.

import { Suspense, lazy, useMemo, type ReactNode } from 'react';
import { connectedLists, type ConnectedData } from '../lib/connected';
import { sourceKey } from '../lib/selection';

const ConnectedResult = lazy(() => import('./ConnectedResult'));

const NO_LISTS: ReadonlyMap<string, ConnectedData> = new Map();

/**
 * The card's opted-in lists, the same objects while their data is the same: a keystroke elsewhere in
 * the card changes the model but must not redraw or re-lay-out a connected view. The data is plain
 * JSON, so its text is its identity.
 */
export function useConnectedLists(
  components: Parameters<typeof connectedLists>[0],
  model: unknown,
): ReadonlyMap<string, ConnectedData> {
  const text = useMemo(() => {
    const lists = connectedLists(components, model);
    return lists.size ? JSON.stringify([...lists]) : '';
  }, [components, model]);
  return useMemo(() => (text ? new Map(JSON.parse(text) as [string, ConnectedData][]) : NO_LISTS), [text]);
}

export function ConnectedSurfaceList({
  data,
  sessionId,
  callId,
  authored,
}: Readonly<{ data: ConnectedData; sessionId: string; callId: string; authored: ReactNode }>) {
  const key = sourceKey(sessionId, callId, data.listId);
  return (
    <Suspense fallback={authored}>
      <ConnectedResult key={key} data={data} sourceKey={key} authored={authored} />
    </Suspense>
  );
}
