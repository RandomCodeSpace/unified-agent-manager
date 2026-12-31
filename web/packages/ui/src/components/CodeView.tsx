import {
  CodeFiles,
  type CodeFile,
  type CodeFilesControl,
  type CodeLines,
  type CodeRange,
  type DiffPlace,
} from '@nodaic/ui';
import { useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { codeLines, type CodeLine } from '../lib/codeLines';
import type { LensChange } from '../lib/lens';
import { markPlace, PlaceContext, placeName, type PanelPlace } from '../lib/threadPanel';
import { useHighlighter } from './common/codeBlock';

/** The highlight.js name for a path: its extension, or the whole name for `Makefile` and the like. */
function language(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
  return name.slice(name.lastIndexOf('.') + 1);
}

/** Lines highlighted per frame: a few KiB of code, so a 64 KiB preview never holds the page in one task. */
const CODE_SLICE = 150;
const NONE: readonly CodeLine[] = [];

/** The lines of a file with their colours, a slice per frame. The view draws the first ones, and then all at once. */
function useColours(path: string, lines: readonly string[]) {
  const highlighter = useHighlighter();
  const [lit, setLit] = useState({ path, lines: NONE });
  useEffect(() => {
    if (!highlighter) return;
    let done: CodeLine[] = [];
    const more = () => {
      const tree = highlighter.highlight(language(path), lines.slice(done.length, done.length + CODE_SLICE).join('\n'));
      // A language that it does not know stays plain.
      if (!tree) return;
      const first = !done.length;
      done = [...done, ...codeLines(tree)];
      const last = done.length >= lines.length;
      if (first || last) setLit({ path, lines: done });
      if (!last) frame = requestAnimationFrame(more);
    };
    let frame = requestAnimationFrame(more);
    return () => cancelAnimationFrame(frame);
  }, [highlighter, lines, path]);
  // A new version keeps the colours that it had: the view shows them only on a line with the same text.
  return lit.path === path ? lit.lines : NONE;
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
  variant?: 'well' | 'plain' | 'sheet';
  /** A cited line: marked, and scrolled to in place of the change in view. */
  line?: number;
  changes?: readonly LensChange[];
  /** The change in view, marked and scrolled to. */
  focus?: number;
  /** The reader opened the removed lines of a change: it is the one in view now. */
  onFocus?: (change: number) => void;
}>) {
  const lines = useMemo(() => (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n'), [text]);
  const colours = useColours(path, lines);
  /** The line that the removed lines of a change stand before: after the last one for the end of the file. */
  const last = lines.length + 1;
  const colors = useCallback((at: DiffPlace) => colours[at.line - 1], [colours]);
  const files = useMemo((): CodeFile[] => {
    const addedLines = changes?.filter((c) => c.added).map((c): CodeRange => [c.line, c.line + c.added - 1]);
    const gone = changes
      ?.filter((c) => c.removed.length)
      .map((c) => ({ before: Math.min(c.line, last), lines: c.removed }));
    return [{ path, code: lines, addedLines, gone }];
  }, [path, lines, changes, last]);
  const cited = line !== undefined && line >= 1 && line <= lines.length ? line : undefined;
  const change = focus === undefined ? undefined : changes?.[focus];
  const first = change && Math.min(change.line, lines.length);
  const from = cited ?? first;
  const to = first && !cited ? Math.min(first + Math.max(change.added, 1) - 1, lines.length) : cited;
  const selected = useMemo((): CodeLines | undefined => {
    if (!from || !to) return undefined;
    return { path, side: 'new', line: to, from: { side: 'new', line: from } };
  }, [path, from, to]);

  // The view goes to what is asked. A reader who has a place keeps it: when the tab comes back to the front, and when
  // marks come or move with a new version of the file.
  const asked = cited ? `line ${cited}` : change ? `change ${focus}` : '';
  const tab = useContext(PlaceContext);
  const [own] = useState<PanelPlace>(() => ({ top: 0 }));
  const place = tab ?? own;
  const view = useRef<CodeFilesControl>(null);
  // A press on the removed lines makes their change the one in view, and the text stays where it is.
  const pressed = useRef(false);
  const sought = useRef<{ asked: string; place: PanelPlace; changes?: readonly LensChange[] }>(null);
  const go = useEffectEvent(() => from && to && view.current?.goTo(path, [from, to]));
  useLayoutEffect(() => {
    const was = sought.current;
    const press = pressed.current;
    pressed.current = false;
    sought.current = { asked, place, changes };
    if (press || !asked) return;
    const stays = was?.place === place ? (was.changes === changes ? was.asked === asked : place.top > 0) : !!place.held;
    // The view draws its first lines before it can go to others.
    if (!stays) queueMicrotask(go);
  }, [asked, place, changes]);
  return (
    <CodeFiles
      label="File text"
      heads={false}
      variant={variant}
      className="min-h-64 flex-1"
      files={files}
      colors={colors}
      selected={selected}
      onGoneOpen={(_, before) => {
        const at = changes?.findIndex((c) => c.removed.length && Math.min(c.line, last) === before) ?? -1;
        if (at < 0 || at === focus) return;
        pressed.current = true;
        onFocus?.(at);
      }}
      memory={placeName(place)}
      onScroll={(e) => markPlace(place, { top: e.currentTarget.scrollTop })}
      control={view}
      search="keys"
    />
  );
}
