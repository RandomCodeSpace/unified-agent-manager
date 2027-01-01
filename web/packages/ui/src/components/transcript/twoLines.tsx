// A message that goes into the conversation shows two lines until the reader wants more (owner, 2027-01-01): the owner's
// own ones, and those of a thread or a subagent.
import { markdownWith } from '@nodaic/chat/markdown';
import type { ConversationProps } from '@nodaic/chat/next';
import { Fragment, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';

/** The messages that the reader opened. The list takes a row out of the page while it is not in sight, so the row cannot keep it. */
const opened = new Set<string>();
const listeners = new Set<() => void>();
function listen(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
/** Shows a whole message, or its two lines again. */
export function openMessage(id: string, open = true) {
  if (opened.has(id) === open) return;
  if (open) opened.add(id);
  else opened.delete(id);
  for (const listener of listeners) listener();
}

/** `end` follows the words, for example the time. It does not count as a line, and with a button it stands beside that. */
export function TwoLines({
  id,
  end,
  className,
  children,
}: Readonly<{ id: string; end?: ReactNode; className?: string; children: ReactNode }>) {
  const boxId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const open = useSyncExternalStore(listen, () => opened.has(id));
  const cut = long && !open;
  // Before the first paint, so that a long message never shows whole for a moment.
  useLayoutEffect(() => {
    const outer = box.current!;
    // Always of the whole words alone. Some browsers give the cut text its two lines as its height, and then it was not
    // long any more, and long again, without end.
    const measure = () => {
      outer.dataset['measure'] = '';
      const last = (outer.querySelector(':scope > .nd-prose') ?? outer).lastElementChild;
      const height = (last?.getBoundingClientRect().bottom ?? 0) - outer.getBoundingClientRect().top;
      const line = Number.parseFloat(getComputedStyle(outer).lineHeight);
      delete outer.dataset['measure'];
      setLong(height > line * 2.3);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    return () => observer.disconnect();
  }, [children]);
  return (
    <div data-cut={cut || undefined}>
      <div
        ref={box}
        id={boxId}
        className={cn('nd-flow', className, cut && 'not-data-measure:line-clamp-2 not-data-measure:max-h-[2lh]')}
        // The Tab key can go to a link in the part that nobody sees.
        onFocus={({ target, currentTarget }) => {
          if (cut && target.getBoundingClientRect().top >= currentTarget.getBoundingClientRect().bottom)
            openMessage(id);
        }}
      >
        {children}
        {!long && end && <span className="in-data-measure:hidden">{end}</span>}
      </div>
      {long && (
        <div className="mt-1 flex items-center gap-3">
          <Button
            variant="link"
            className="text-caption"
            aria-expanded={open}
            aria-controls={boxId}
            onClick={() => openMessage(id, !open)}
          >
            {open ? 'Show less' : 'Show more'}
          </Button>
          {end}
        </div>
      )}
    </div>
  );
}

type Format = NonNullable<ConversationProps['userFormat']>;
type Block = ReturnType<Format['cut']>['blocks'][number];
type Whole = Block & { parts: readonly Block[] };
const partsOf = (block: Block) => (block as Whole).parts;

/** What a person types shows with its line breaks. */
const typed = markdownWith({ lineBreaks: true, forms: false });

/** The owner's own messages: all blocks of one are a single block, which has the cut. */
export const ownFormat: Format = {
  ...typed,
  cut: (text, growing) => {
    const { blocks: parts } = typed.cut(text, growing);
    return { blocks: parts.length ? [{ text, parts } as Whole] : [] };
  },
  Block: ({ block, about }) => (
    <TwoLines id={(about as { id: string }).id}>
      {partsOf(block).map((part, at) => (
        <Fragment key={at}>
          <typed.Block block={part} about={about} />
          {'\n'}
        </Fragment>
      ))}
    </TwoLines>
  ),
  // Two lines and the button.
  guess: (block, width) =>
    Math.min(
      partsOf(block).reduce((sum, part) => sum + typed.guess(part, width), 0),
      80,
    ),
  words: (block) =>
    partsOf(block)
      .map((part) => typed.words?.(part) ?? part.text)
      .join('\n'),
  has: (block, id) => partsOf(block).some((part) => typed.has?.(part, id)),
};
