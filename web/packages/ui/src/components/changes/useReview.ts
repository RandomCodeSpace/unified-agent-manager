import { useCallback, useMemo, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, newRequestId, type ChangeFile, type SessionSummary } from '../../api';
import {
  commentsMessage,
  fileDigest,
  parseReview,
  serializeReview,
  viewState,
  written,
  type Review,
  type ReviewComment,
} from '../../lib/review';
import { reviewKey } from '../../lib/reviewKeys';

/** A review as this window has it, and what the storage had then: something else there is from another window. */
interface Kept {
  id: string;
  raw: string | null;
  review: Review;
}

function rawOf(id: string): string | null {
  try {
    return localStorage.getItem(reviewKey(id));
  } catch {
    return null;
  }
}

function readReview(id: string): Kept {
  const raw = rawOf(id);
  return { id, raw, review: parseReview(raw) };
}

function writeReview(id: string, r: Review): Kept {
  try {
    const raw = serializeReview(r);
    if (raw) localStorage.setItem(reviewKey(id), raw);
    else localStorage.removeItem(reviewKey(id));
  } catch {
    // Storage full or unavailable: the review lasts until reload.
  }
  return { id, raw: rawOf(id), review: r };
}

/** The comments that are being written, each in a box of its own. */
export interface CommentDrafts {
  /** They change with a box that opens, closes, or gets its first letter, and not with each letter. */
  all: ReviewComment[];
  /** They change with each letter. */
  live: () => ReviewComment[];
  subscribe: (changed: () => void) => () => void;
  open: (at: Omit<ReviewComment, 'id' | 'body'>) => void;
  write: (id: string, body: string) => void;
  close: (id: string) => void;
}

/** The person's review of a Thread's changes: the files marked Viewed, and the line comments until they are sent. */
export function useReview(session: SessionSummary) {
  const api = useApi();
  // Viewed marks and line comments, per Task in localStorage; every change writes through.
  const [stored, setStored] = useState(() => readReview(session.id));
  const review = (stored.id === session.id ? stored : readReview(session.id)).review;
  // The latest review, for a change that lands later (a comment send resolving): it must not undo marks made meanwhile,
  // here or in another window.
  const latest = useRef(stored);
  const now = useCallback(() => {
    const { id, raw } = latest.current;
    if (id !== session.id || raw !== rawOf(session.id)) latest.current = readReview(session.id);
    return latest.current.review;
  }, [session.id]);
  const readers = useRef(new Set<() => void>());
  const keepReview = useCallback(
    (change: (r: Review) => Review) => {
      latest.current = writeReview(session.id, change(now()));
      for (const read of readers.current) read();
    },
    [session.id, now],
  );
  const updateReview = useCallback(
    (change: (r: Review) => Review) => {
      keepReview(change);
      setStored(latest.current);
    },
    [keepReview],
  );
  const all = review.drafts;
  const drafts = useMemo<CommentDrafts>(
    () => ({
      all,
      live: () => now().drafts,
      subscribe: (changed) => {
        readers.current.add(changed);
        return () => readers.current.delete(changed);
      },
      open: (at) =>
        // A box with nothing in it gives way to the next one.
        updateReview((r) => ({ ...r, drafts: [...r.drafts.filter(written), { id: newRequestId(), ...at, body: '' }] })),
      write: (id, body) => {
        const kept = now().drafts.find((d) => d.id === id);
        // Another window drops an empty box when it opens its own.
        const before = kept ?? all.find((d) => d.id === id);
        const same = kept && written(kept) === written({ ...kept, body });
        // Every letter is kept, and only the file that is open draws it.
        (same ? keepReview : updateReview)((r) => ({
          ...r,
          drafts: kept
            ? r.drafts.map((d) => (d.id === id ? { ...d, body } : d))
            : [...r.drafts, ...(before ? [{ ...before, body }] : [])],
        }));
      },
      close: (id) => updateReview((r) => ({ ...r, drafts: r.drafts.filter((d) => d.id !== id) })),
    }),
    [all, now, keepReview, updateReview],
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
  /** Sends the comments that wait, or only the one that is being written. */
  const sendComments = (only?: ReviewComment) => {
    const current = now().comments;
    const batch = only ? [only] : comments.filter((c) => current.some((d) => d.id === c.id && d.body === c.body));
    // They went from another window.
    if (!batch.length) return updateReview((r) => r);
    const text = commentsMessage(batch);
    if (pendingSend.current?.text !== text) pendingSend.current = { text, id: newRequestId() };
    setSending(true);
    setSendNote(null);
    // Queue mode sends at once to an idle Task and waits for the end of a running turn.
    api
      .prompt(session.id, text, pendingSend.current.id, 'queue')
      .then((sub) => {
        if (sub.status !== 'accepted' && sub.status !== 'queued') {
          setSendNote({
            tone: 'error',
            text: sub.error || `The thread did not take the ${batch.length === 1 ? 'comment' : 'comments'}.`,
          });
          return;
        }
        pendingSend.current = null;
        // Words that came while it went are not sent, so their field stays.
        const sent = new Map(batch.map((c) => [c.id, c.body.trim()]));
        const stays = (c: ReviewComment) => sent.get(c.id) !== c.body.trim();
        updateReview((r) => ({ ...r, comments: r.comments.filter(stays), drafts: r.drafts.filter(stays) }));
        setSendNote({
          tone: 'info',
          text:
            sub.status === 'queued'
              ? `${batch.length === 1 ? 'Comment queued: it goes' : 'Comments queued: they go'} out after this turn.`
              : `${batch.length === 1 ? 'Comment' : 'Comments'} sent to the thread.`,
        });
      })
      .catch((e: unknown) => {
        setSendNote({
          tone: 'error',
          text: `Could not send the ${batch.length === 1 ? 'comment' : 'comments'}: ${describeError(e)}`,
        });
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
  /** It is written again: its field opens with its text. */
  const editComment = useCallback(
    (id: string) =>
      updateReview((r) => ({
        ...r,
        comments: r.comments.filter((c) => c.id !== id),
        // With a new name it is a new field, which takes the focus.
        drafts: [
          ...r.drafts.filter(written),
          ...r.comments.filter((c) => c.id === id).map((c) => ({ ...c, id: newRequestId() })),
        ],
      })),
    [updateReview],
  );
  const viewed = useCallback((f: ChangeFile) => viewState(review, f), [review]);
  return {
    viewed,
    comments,
    drafts,
    toggleViewed,
    addComment,
    editComment,
    removeComment,
    sending,
    sendNote,
    sendComments,
  };
}
