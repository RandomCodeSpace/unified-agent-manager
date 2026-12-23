import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { SessionDetail } from '../../api';
import { draftKey, newTaskKey, readDraft } from '../../lib/drafts';
import type { Browsing } from '../../lib/history';
import type { ComposerProps, NewTask } from './shared';

/**
 * What the message box holds: the text with its caret and the `@` files named in it. It starts as the draft this Task
 * left behind (useKeptDraft writes it), and it holds an answer or an edit while one of them has the box.
 */
export function useMessageBox(session: SessionDetail, newTask: NewTask | undefined) {
  const storageKey = newTask ? newTaskKey(newTask.projectId) : draftKey(session.id);
  // Read once, on mount: its text, `@` files, finished uploads and settings.
  const [draft] = useState(() => readDraft(storageKey));
  const [text, setText] = useState(draft?.text ?? '');
  const [caret, setCaret] = useState(draft?.text.length ?? 0);
  const [files, setFiles] = useState<string[]>(draft?.files ?? []);
  /** Prompt history browsing (Up/Down/Escape); null until Up recalls an entry. */
  const [browsing, setBrowsing] = useState<Browsing | null>(null);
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
  /** Replaces the text, the caret at its end unless told. */
  function put(next: string, at = next.length) {
    setText(next);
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
    browsing,
    setBrowsing,
    textarea,
    put,
    placeCaret,
  };
}

export type MessageBoxState = ReturnType<typeof useMessageBox>;

/**
 * "Tell the agent why": the start of a reply goes first in the text box, once per press, with the caret at its end;
 * a draft already there stays after it.
 */
export function useFill({ text, caret, textarea, put }: MessageBoxState, fill: ComposerProps['fill']) {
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
