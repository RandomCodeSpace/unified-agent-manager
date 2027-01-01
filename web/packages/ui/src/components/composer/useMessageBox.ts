import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { newRequestId, type SessionDetail } from '../../api';
import { draftKey, newTaskKey, readDraft, sameMessage, sentOf, type SentMessage } from '../../lib/drafts';
import type { Browsing } from '../../lib/history';
import { usePage } from '../../lib/page';
import { NO_TAGS, nameable, readTags, writeTags, type ThreadTags } from '../../lib/threadTags';
import type { ComposerProps, Fill, NewTask } from './shared';

/**
 * What the message box holds: the text with its caret and the `@` files named in it. It starts as the draft this Task
 * left behind (useKeptDraft writes it), and it holds an answer or an edit while one of them has the box.
 */
export function useMessageBox(session: SessionDetail, newTask: NewTask | undefined) {
  const storageKey = newTask ? newTaskKey(newTask.place) : draftKey(session.id);
  // Read once, on mount: its text, `@` files, finished uploads and settings.
  const [draft] = useState(() => readDraft(storageKey));
  const [text, setText] = useState(draft?.text ?? '');
  const [caret, setCaret] = useState(draft?.text.length ?? 0);
  const [files, setFiles] = useState<string[]>(draft?.files ?? []);
  /** The Threads that `@Name` in the text means: those the owner picked go before one that only has the name. */
  const threads = usePage((s) => nameable(s.sessions));
  const [picked, setPicked] = useState(NO_TAGS);
  const tags = useMemo<ThreadTags>(() => new Map([...threads.tags, ...picked]), [threads, picked]);
  const tag = (...more: (readonly [name: string, id: string])[]) => {
    if (more.length) setPicked((before) => new Map([...before, ...more]));
  };
  /** Prompt history browsing (Up/Down/Escape); null until Up recalls an entry. */
  const [browsing, setBrowsing] = useState<Browsing | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  // Where the caret goes once the new text is in the DOM (placeCaret). A kept draft opens with the caret after it, as
  // `caret` says: what is typed next goes on from there.
  const pendingCaret = useRef<number | null>(draft?.text.length || null);
  useLayoutEffect(() => {
    const c = pendingCaret.current;
    if (c === null) return;
    pendingCaret.current = null;
    textarea.current?.setSelectionRange(c, c);
  }, [text]);
  /** The message that went before and may have arrived, also when the box holds another text now. */
  const [sent, drawSent] = useState(() => sentOf(draft));
  // The same for a second press that comes before the next render.
  const latestSent = useRef(sent);
  function setSent(next: SentMessage | undefined) {
    latestSent.current = next;
    drawSent(next);
  }
  /** The request ID a message goes under: its own when it is the one that went before, else a new one. The draft keeps it. */
  function requestFor(message: string, what: string): string {
    const before = latestSent.current;
    const id = sameMessage(before, message, what) ? before.id : newRequestId();
    setSent({ id, text: message, with: what });
    return id;
  }
  /** Replaces the text, the caret at its end unless told. A message that was sent shows the names of its Threads, not the links. */
  function put(next: string, at = next.length) {
    const read = readTags(next);
    tag(...read.tags);
    setText(read.text);
    setCaret(at);
  }
  /** The text that is being put in was not typed: its caret goes to `at` in the box too. */
  function placeCaret(at: number) {
    pendingCaret.current = at;
  }
  return {
    storageKey,
    draft,
    text,
    setText,
    caret,
    setCaret,
    files,
    setFiles,
    threads,
    tags,
    tag,
    /** The text as the message that goes: with a link for each Thread that it names. */
    linked: (words: string) => writeTags(words, tags),
    browsing,
    setBrowsing,
    form,
    textarea,
    put,
    placeCaret,
    sent,
    setSent,
    requestFor,
  };
}

export type MessageBoxState = ReturnType<typeof useMessageBox>;

/**
 * "Tell the agent why": the start of a reply goes first in the text box, once per press, with the caret at its end;
 * a draft already there stays after it. Text selected in a reply (QuoteBar) goes after the draft (useQuote).
 */
export function useFill({ text, caret, textarea, put }: MessageBoxState, given: ComposerProps['fill']) {
  const fill = given?.how ? undefined : given;
  const [filled, setFilled] = useState(fill?.n);
  if (fill && fill.n !== filled) {
    setFilled(fill.n);
    const next = text.startsWith(fill.text) ? text : text.trim() ? `${fill.text}\n\n${text}` : fill.text;
    put(next, next === text ? text.length : fill.text.length);
  }
  // Focus alone leaves the caret after a kept draft: it goes where the fill put it, after the start of the reply.
  const placeFillCaret = useEffectEvent(() => {
    textarea.current?.focus();
    textarea.current?.setSelectionRange(caret, caret);
  });
  useEffect(() => {
    if (fill?.n) placeFillCaret();
  }, [fill?.n]);
}

/** Text for the message from elsewhere on the page, once per press: a quote, the start of a side question, or as it is. A box that is sending takes it after. */
export function useQuote(
  { textarea }: MessageBoxState,
  fill: ComposerProps['fill'],
  busy: boolean,
  take: Record<NonNullable<Fill['how']>, (text: string) => void>,
) {
  const taken = useRef(fill?.n);
  const put = useEffectEvent((given: Fill) => {
    take[given.how!](given.text);
    textarea.current?.focus();
  });
  useEffect(() => {
    if (busy || !fill || fill.n === taken.current) return;
    taken.current = fill.n;
    if (fill.how) put(fill);
  }, [fill, busy]);
}
