// Edit and resend: the whole original prompt is read on demand; entering or leaving edit mode changes only the composer.

import { useCallback, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SessionDetail } from '../../api';
import { useLeave } from '../../lib/visit';
import { CUT } from '../Details';
import type { Editing } from '../EditResend';

export function useEditResend(session: SessionDetail) {
  const api = useApi();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editError, setEditError] = useState('');
  const editRead = useRef(0);
  const stopEditing = useCallback(() => setEditing(null), []);
  const chooseEdit = useCallback(
    (userItemId: string) => {
      const read = ++editRead.current;
      setEditError('');
      api
        .itemBody(session.id, userItemId, '')
        .then(({ item }) => {
          if (read !== editRead.current) return;
          const text = item.text ?? '';
          if (item.kind !== 'user' || text.endsWith(CUT)) throw new Error('The full prompt could not be read.');
          setEditing({
            sessionId: session.id,
            userItemId,
            text,
            attachments: item.attachments ?? [],
            time: item.time,
            onDone: stopEditing,
          });
        })
        .catch((e: unknown) => {
          if (read === editRead.current) setEditError(`Could not edit that prompt: ${describeError(e)}`);
        });
    },
    [api, session.id, stopEditing],
  );
  // What was changed is kept (lib/editDraft), and one that is still read opens nothing.
  useLeave(() => {
    editRead.current++;
    if (editError) setEditError('');
    if (editing) stopEditing();
  });
  return { editing, editError, chooseEdit };
}
