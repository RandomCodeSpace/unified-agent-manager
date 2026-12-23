import { useCallback, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, newRequestId, type ChangeFile, type SessionSummary } from '../../api';
import {
  commentsMessage,
  emptyReview,
  fileDigest,
  parseReview,
  serializeReview,
  viewState,
  type Review,
  type ReviewComment,
} from '../../lib/review';
import { reviewKey } from '../../lib/reviewKeys';

function readReview(id: string): Review {
  try {
    return parseReview(localStorage.getItem(reviewKey(id)));
  } catch {
    return emptyReview();
  }
}

function writeReview(id: string, r: Review) {
  try {
    const raw = serializeReview(r);
    if (raw) localStorage.setItem(reviewKey(id), raw);
    else localStorage.removeItem(reviewKey(id));
  } catch {
    // Storage full or unavailable: the review lasts until reload.
  }
}

/** The person's review of a Thread's changes: the files marked Viewed, and the line comments until they are sent. */
export function useReview(session: SessionSummary) {
  const api = useApi();
  // Viewed marks and line comments, per Task in localStorage; every change writes through.
  const [stored, setStored] = useState(() => ({ id: session.id, review: readReview(session.id) }));
  const review = stored.id === session.id ? stored.review : readReview(session.id);
  // The latest review, for a change that lands later (a comment send resolving): it must not undo marks made meanwhile.
  const latest = useRef(stored);
  const updateReview = useCallback(
    (change: (r: Review) => Review) => {
      const id = session.id;
      const next = change(latest.current.id === id ? latest.current.review : readReview(id));
      writeReview(id, next);
      latest.current = { id, review: next };
      setStored(latest.current);
    },
    [session.id],
  );
  const toggleViewed = (f: ChangeFile, viewed: boolean) =>
    updateReview((r) => {
      const marks = { ...r.viewed };
      if (viewed) marks[f.path] = fileDigest(f);
      else delete marks[f.path];
      return { ...r, viewed: marks };
    });
  const comments = review.comments;
  const [sending, setSending] = useState(false);
  const [sendNote, setSendNote] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  // A retry of the same batch reuses its request ID, so the service never takes it twice.
  const pendingSend = useRef<{ text: string; id: string } | null>(null);
  const sendComments = () => {
    const batch = comments;
    const text = commentsMessage(batch);
    if (pendingSend.current?.text !== text) pendingSend.current = { text, id: newRequestId() };
    setSending(true);
    setSendNote(null);
    // Queue mode sends at once to an idle Task and waits for the end of a running turn.
    api
      .prompt(session.id, text, pendingSend.current.id, 'queue')
      .then((sub) => {
        if (sub.status !== 'accepted' && sub.status !== 'queued') {
          setSendNote({ tone: 'error', text: sub.error || 'The thread did not take the comments.' });
          return;
        }
        pendingSend.current = null;
        const sent = new Set(batch.map((c) => c.id));
        updateReview((r) => ({ ...r, comments: r.comments.filter((c) => !sent.has(c.id)) }));
        setSendNote({
          tone: 'info',
          text:
            sub.status === 'queued' ? 'Comments queued: they go out after this turn.' : 'Comments sent to the thread.',
        });
      })
      .catch((e: unknown) => {
        setSendNote({ tone: 'error', text: `Could not send the comments: ${describeError(e)}` });
      })
      .finally(() => setSending(false));
  };
  const addComment = useCallback(
    (c: Omit<ReviewComment, 'id'>) => {
      setSendNote(null);
      updateReview((r) => ({ ...r, comments: [...r.comments, { ...c, id: newRequestId() }] }));
    },
    [updateReview],
  );
  const removeComment = useCallback(
    (id: string) => updateReview((r) => ({ ...r, comments: r.comments.filter((c) => c.id !== id) })),
    [updateReview],
  );
  const viewed = (f: ChangeFile) => viewState(review, f);
  return { viewed, comments, toggleViewed, addComment, removeComment, sending, sendNote, sendComments };
}
