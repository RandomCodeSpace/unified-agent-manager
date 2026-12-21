import { type RefObject, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { uamMentions } from '../../lib/markdown';
import { Uam, UamMark } from '../ui/uam';

/** The attribute the layer sets on the textarea while it draws the text: the textarea's own text turns transparent. */
export const MARKS_ATTR = 'data-uam-marks';

type MentionPart = string | { text: string; index: number };

/**
 * text split into plain runs and the mentions drawn as the mark. A mention the caret sits inside (`caret`, strictly
 * between its first and last character) stays plain, so the owner sees the letters they edit.
 */
export function mentionParts(
  text: string,
  mentions: ReadonlyArray<{ index: number; text: string }>,
  caret: number | null,
): MentionPart[] {
  const parts: MentionPart[] = [];
  let start = 0;
  for (const m of mentions) {
    const end = m.index + m.text.length;
    if (m.index < start || (caret !== null && caret > m.index && caret < end)) continue;
    if (m.index > start) parts.push(text.slice(start, m.index));
    parts.push(m);
    start = end;
  }
  parts.push(text.slice(start));
  return parts;
}

/** A queued draft is still Markdown source, including literal code and links. */
export function QueuedText({ text }: Readonly<{ text: string }>) {
  return mentionParts(text, uamMentions(text), null).map((p) =>
    typeof p === 'string' ? p : <Uam key={p.index}>{p.text}</Uam>,
  );
}

interface View {
  focused: boolean;
  caret: number;
  selecting: boolean;
  width: number;
  height: number;
  scroll: number;
}

const sameView = (a: View, b: View) =>
  a.focused === b.focused &&
  a.caret === b.caret &&
  a.selecting === b.selecting &&
  a.width === b.width &&
  a.height === b.height &&
  a.scroll === b.scroll;

/**
 * Draws each standalone UAM or uam of the composer's text as the monochrome mark, under the textarea. The textarea
 * keeps the value, caret, selection, undo, clipboard and keys; while the layer draws, its text is transparent and its
 * caret stays visible. A selection, an IME composition or a disabled textarea shows the original text. The layer holds
 * its own state, so a caret move re-renders it alone.
 */
export function UamMentions({
  textarea,
  text,
  enabled,
  className,
}: Readonly<{ textarea: RefObject<HTMLTextAreaElement | null>; text: string; enabled: boolean; className?: string }>) {
  const [view, setView] = useState<View>({
    focused: false,
    caret: 0,
    selecting: false,
    width: 0,
    height: 0,
    scroll: 0,
  });
  const mentions = useMemo(() => (enabled ? uamMentions(text) : []), [enabled, text]);
  // Composition can start before the first mention exists.
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    const el = textarea.current;
    if (!el) return;
    const start = () => setComposing(true);
    const end = () => setComposing(false);
    el.addEventListener('compositionstart', start);
    el.addEventListener('compositionend', end);
    return () => {
      el.removeEventListener('compositionstart', start);
      el.removeEventListener('compositionend', end);
    };
  }, [textarea]);

  const active = mentions.length > 0 && !composing;
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el || !active) return;
    const read = () =>
      setView((v) => {
        const next: View = {
          focused: document.activeElement === el,
          caret: el.selectionStart,
          selecting: el.selectionEnd > el.selectionStart,
          width: el.clientWidth,
          height: el.clientHeight,
          scroll: el.scrollTop,
        };
        return sameView(v, next) ? v : next;
      });
    const onSelection = () => document.activeElement === el && read();
    const events = ['input', 'focus', 'blur', 'scroll', 'keyup', 'pointerup', 'select'] as const;
    for (const e of events) el.addEventListener(e, read);
    document.addEventListener('selectionchange', onSelection);
    // A value set in code (a pick, a suggestion) fires no input; its new height reaches the layer here.
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    resize?.observe(el);
    read();
    return () => {
      for (const e of events) el.removeEventListener(e, read);
      document.removeEventListener('selectionchange', onSelection);
      resize?.disconnect();
    };
  }, [textarea, active]);

  const plain = !active || view.selecting;

  // The textarea's text turns transparent only while the layer draws it.
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.toggleAttribute(MARKS_ATTR, !plain);
    return () => el.removeAttribute(MARKS_ATTR);
  }, [textarea, plain]);

  if (plain) return null;
  const parts = mentionParts(text, mentions, view.focused ? view.caret : null);
  return (
    <div
      aria-hidden="true"
      data-uam-mentions=""
      style={{ width: view.width || undefined, height: view.height || undefined }}
      className={`pointer-events-none absolute top-0 left-0 overflow-hidden whitespace-pre-wrap break-words select-none forced-colors:hidden ${className ?? ''}`}
    >
      <div style={{ transform: view.scroll ? `translateY(${-view.scroll}px)` : undefined }}>
        {parts.map((p, i) =>
          typeof p === 'string' ? (
            p
          ) : (
            <span key={i} data-uam-mention={p.text} className="relative text-transparent">
              {p.text}
              <UamMark
                mono
                className="absolute top-1/2 left-1/2 size-[1.18em] -translate-x-1/2 -translate-y-1/2 text-ink"
              />
            </span>
          ),
        )}
        {'\u200b'}
      </div>
    </div>
  );
}
