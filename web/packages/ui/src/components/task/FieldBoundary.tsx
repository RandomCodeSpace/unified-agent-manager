import { useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { LIVE, type SessionDetail } from '../../api';
import { draftKey, readDraft } from '../../lib/drafts';
import { Button } from '../ui/button';
import { Contained } from '../VisualBoundary';

/** The message field has the only Stop of a turn: without it, this one is there. */
function StopTurn({ session }: Readonly<{ session: SessionDetail }>) {
  const api = useApi();
  const [failed, setFailed] = useState(false);
  if (!LIVE.includes(session.state) || !session.capabilities.cancel) return null;
  return (
    <Button size="sm" variant="danger" onClick={() => void api.cancel(session.id).catch(() => setFailed(true))}>
      {failed ? 'Stop again' : 'Stop'}
    </Button>
  );
}

/** The message field of a thread fails alone, and what was typed in it can still be read. */
export const FieldBoundary = ({ session, children }: Readonly<{ session: SessionDetail; children: ReactNode }>) => (
  <Contained
    what="The message field"
    of={session.id}
    text={() => readDraft(draftKey(session.id))?.text ?? ''}
    action={<StopTurn session={session} />}
  >
    {children}
  </Contained>
);
