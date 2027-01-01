// The question that the owner started on one of their messages (lib/ownQuestion): one at a time. Opening or leaving one
// changes nothing but the message field and the line in the conversation.

import { useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SessionDetail } from '../../api';
import { messageStart } from '../../lib/ownMessages';
import type { BranchQuestion, Editing, OwnQuestion, RewindQuestion } from '../../lib/ownQuestion';
import { useLeave } from '../../lib/visit';
import { useStableHandlers } from '../composer/stable';
import { CUT } from '../../lib/heldText';

type Asked = Omit<RewindQuestion | BranchQuestion, 'cancel' | 'done'> | Omit<Editing, 'cancel' | 'done'>;

export function useOwnQuestion(session: SessionDetail) {
  const api = useApi();
  const [own, setOwn] = useState<OwnQuestion | null>(null);
  /** The message that a rewind took away, until the conversation is read again. */
  const [gone, setGone] = useState('');
  const [error, setError] = useState('');
  const read = useRef(0);

  function open(asked: Asked, from?: HTMLElement | null) {
    read.current++;
    // One that opened since is not closed by an answer to the one before.
    const close = () => setOwn((now) => (now?.cancel === cancel ? null : now));
    const cancel = () => {
      if (from?.isConnected) from.focus({ preventScroll: true });
      close();
    };
    const done = (rewound?: boolean) => {
      if (rewound) setGone(asked.userItemId);
      close();
    };
    setGone('');
    setError('');
    setOwn({ ...asked, cancel, done });
  }

  const actions = useStableHandlers({
    rewind: (userItemId: string, from: HTMLElement | null) =>
      open(
        { kind: 'rewind', sessionId: session.id, userItemId, start: messageStart(session.items, userItemId).text },
        from,
      ),
    branch: (userItemId: string, from: HTMLElement | null) =>
      open(
        { kind: 'branch', sessionId: session.id, userItemId, start: messageStart(session.items, userItemId).reply },
        from,
      ),
    edit: (userItemId: string) => {
      const now = ++read.current;
      setError('');
      api
        .itemBody(session.id, userItemId, '')
        .then(({ item }) => {
          if (now !== read.current) return;
          const text = item.text ?? '';
          if (item.kind !== 'user' || text.endsWith(CUT)) throw new Error('The full prompt could not be read.');
          const { attachments = [], time } = item;
          open({ kind: 'edit', sessionId: session.id, userItemId, text, attachments, time });
        })
        .catch((e: unknown) => {
          if (now === read.current) setError(`Could not edit that prompt: ${describeError(e)}`);
        });
    },
  });
  // What was changed in an edit is kept (lib/editDraft), and one that is still read opens nothing.
  useLeave(() => {
    read.current++;
    if (own) setOwn(null);
    if (gone) setGone('');
    if (error) setError('');
  });
  const reads = !!session.rewind && session.rewind.state !== 'uncertain';
  return {
    own,
    /** The message that goes away with all after it. */
    cut: own ? (own.kind === 'branch' ? '' : own.userItemId) : reads ? gone : '',
    error,
    ...actions,
  };
}
