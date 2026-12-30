import { CodeView as NodaicCodeView, type CodeRange } from '@nodaic/ui';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { codeLines, type CodeLine } from '../lib/codeLines';
import type { LensChange } from '../lib/lens';
import { PlaceContext, type PanelPlace } from '../lib/panelTabs';
import { useHighlighter } from './common/codeBlock';
import { useKeptScroll } from './ui/side-panel';

/** The highlight.js name for a path: its extension, or the whole name for `Makefile` and the like. */
function language(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  return name.slice(name.lastIndexOf('.') + 1);
}

/** Lines highlighted per frame: a few KiB of code, so a 64 KiB preview never holds the page in one task. */
const CODE_SLICE = 150;
const NONE: readonly (CodeLine | undefined)[] = [];

/** The lines of a file with their colours: plain at first, then a slice per frame from the top. */
function useColours(path: string, text: string, lines: readonly string[]) {
  const highlighter = useHighlighter();
  const [lit, setLit] = useState({ text, lines: NONE });
  const done = lit.text === text ? lit.lines : NONE;
  useEffect(() => {
    if (!highlighter || done.length >= lines.length) return;
    const frame = requestAnimationFrame(() => {
      const slice = lines.slice(done.length, done.length + CODE_SLICE);
      const tree = highlighter.highlight(language(path), slice.join('\n'));
      // A language that it does not know stays plain.
      setLit({ text, lines: tree ? [...done, ...codeLines(tree)] : lines.map(() => undefined) });
    });
    return () => cancelAnimationFrame(frame);
  }, [highlighter, done, lines, path, text]);
  return done;
}

/**
 * A file of a Thread. With `changes` (Lens) the Thread's changes are marked on it: added lines tinted, removed ones a
 * press away.
 */
export function CodeView({
  path,
  text,
  variant = 'well',
  line,
  changes,
  focus,
  onFocus,
}: Readonly<{
  path: string;
  text: string;
  variant?: 'well' | 'plain';
  /** A cited line: marked, and scrolled to in place of the change in view. */
  line?: number;
  changes?: readonly LensChange[];
  /** The change in view, marked and scrolled to. */
  focus?: number;
  /** The reader opened the removed lines of a change: it is the one in view now. */
  onFocus?: (change: number) => void;
}>) {
  const lines = useMemo(() => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n'), [text]);
  const colours = useColours(path, text, lines);
  const added = useMemo(
    () => changes?.filter((c) => c.added).map((c): CodeRange => [c.line, c.line + c.added - 1]),
    [changes],
  );
  /** The line that the removed lines of a change stand before: after the last one for the end of the file. */
  const last = lines.length + 1;
  const gone = useMemo(
    () => changes?.filter((c) => c.removed.length).map((c) => ({ before: Math.min(c.line, last), lines: c.removed })),
    [changes, last],
  );
  const cited = line !== undefined && line >= 1 && line <= lines.length ? line : undefined;
  const change = focus === undefined ? undefined : changes?.[focus];
  const first = change && Math.min(change.line, lines.length);
  const goal: CodeRange | undefined =
    cited ?? (first && [first, Math.min(first + Math.max(change.added, 1) - 1, lines.length)]);

  // The view goes to its goal by itself. A reader who has a place keeps it: when the tab comes back to the front, and
  // when marks come or move with a new version of the file.
  const asked = cited ? `line ${cited}` : change ? `change ${focus}` : '';
  const place = useContext(PlaceContext);
  // Each ask for the file is a new place.
  const [visit, setVisit] = useState({ place, count: 0 });
  if (visit.place !== place) setVisit({ place, count: visit.count + 1 });
  const keep = useKeptScroll();
  const box = useRef<HTMLDivElement>(null);
  const scroller = useCallback(
    (el: HTMLDivElement | null) => {
      box.current = el;
      return keep(el);
    },
    [keep],
  );
  // A press beside the text makes its change the one in view, and the text stays where it is.
  const pressed = useRef<number | null>(null);
  const sought = useRef<{ asked: string; place: PanelPlace | null; changes?: readonly LensChange[] }>(null);
  useLayoutEffect(() => {
    const was = sought.current;
    const press = pressed.current;
    pressed.current = null;
    sought.current = { asked, place, changes };
    if (!place || !box.current) return;
    if (press !== null) {
      box.current.scrollTop = press;
      return;
    }
    const stays =
      was?.place === place
        ? was.changes === changes
          ? was.asked === asked
          : place.top > 0
        : !!place.held || (!asked && place.top > 0);
    if (stays) box.current.scrollTop = place.top;
  }, [asked, place, changes, first]);
  return (
    <NodaicCodeView
      label={path}
      variant={variant}
      className="min-h-64 flex-1"
      code={lines}
      tokens={(at) => colours[at - 1]}
      added={added}
      gone={gone}
      onGoneOpen={(before) => {
        const at = changes?.findIndex((c) => c.removed.length && Math.min(c.line, last) === before) ?? -1;
        if (at < 0 || at === focus) return;
        pressed.current = box.current?.scrollTop ?? null;
        onFocus?.(at);
      }}
      line={goal}
      jump={`${visit.count} ${asked}`}
      scrollRef={scroller}
    />
  );
}
