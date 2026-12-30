import { Children, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { UAM_NAME } from '../../lib/words';
import { uamCallParts } from '../../lib/transcript/uamCalls';

/** The arrow of the logo: its own colour in the light and in the dark, as each brand mark has. */
const ARROW = 'light-dark(#4864e8, #8ca1ff)';

/**
 * Direction. The arrow carries the accent only for the product itself and its own actions. `className` gives the size,
 * else the mark is as high as the words beside it.
 */
export function UamMark({
  className = 'size-[1.1em]',
  mono,
  running,
}: Readonly<{ className?: string; mono?: boolean; running?: boolean }>) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={cn('inline-block shrink-0 align-[-0.2em]', className)}
    >
      <path d="M2 2h5v10a5 5 0 0 0 10 0v-1l5-5v6a10 10 0 0 1-20 0Z" />
      <path
        d="M9.5 2H22L9.5 14.5l2-7.5Z"
        data-running={running || undefined}
        data-arrow={mono ? undefined : ''}
        style={mono ? undefined : { fill: ARROW }}
      />
    </svg>
  );
}

/** Keep the original spelling for selection, search, and screen readers. */
export function Uam({ children = 'UAM' }: Readonly<{ children?: ReactNode }>) {
  return (
    <span data-uam-name="" title="UAM" className="whitespace-nowrap">
      <UamMark mono />
      <span className="sr-only">{children}</span>
    </span>
  );
}

export function UamTool({
  name,
  word,
  className,
  running,
}: Readonly<{ name: string; word: string; className?: string; running?: boolean }>) {
  const action = word.replace(/^UAM\b\s*/, '');
  return (
    <span
      title={name}
      data-uam-tool={name}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap',
        name !== 'skill' && 'text-accent',
        className,
      )}
    >
      <UamMark className="size-4" mono={name === 'skill'} running={running && name !== 'skill'} />
      <span className="sr-only">{action ? 'UAM ' : 'UAM'}</span>
      {action}
    </span>
  );
}

/** Only for trusted tool captions, never for a message body. */
export function ToolText({ text, running }: Readonly<{ text: string; running?: boolean }>) {
  const parts = uamCallParts(text);
  if (!parts) return uamText(text);
  return (
    <>
      {parts.lead}
      <UamTool name={parts.name} word={parts.word} running={running} />
      {parts.rest}
    </>
  );
}

/** Format prose without touching the contents of embedded controls, links or code. */
export function uamText(node: ReactNode): ReactNode {
  if (typeof node === 'string') {
    if (!UAM_NAME.test(node)) return node;
    return node.split(UAM_NAME).map((part, i) => (i % 2 ? <Uam key={i}>{part}</Uam> : part));
  }
  return Array.isArray(node) ? Children.map(node, uamText) : node;
}

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

/** Render Markdown through the same React component as UI prose. */
export function remarkUam(node: MdNode) {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = node.children.flatMap((child): MdNode[] => {
    if (child.type !== 'text' || !child.value || !UAM_NAME.test(child.value)) {
      remarkUam(child);
      return [child];
    }
    return child.value.split(UAM_NAME).flatMap((part, i): MdNode[] => {
      if (!part) return [];
      const text = { type: 'text', value: part };
      const mention = { type: 'uamName', data: { hName: 'uam-name' }, children: [text] };
      return [i % 2 ? mention : text];
    });
  });
}
