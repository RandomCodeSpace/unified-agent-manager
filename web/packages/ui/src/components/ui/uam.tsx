import { Children, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { uamCallParts } from '../../lib/transcript';

const MARK_CLASS = 'inline-block size-[1em] shrink-0 align-[-0.15em]';
const STEM = 'M6 5.4V10.4A4 4 0 0 0 14 10.4V9.4';

/** The u mark alone, sized by the text around it unless `className` sizes it; its dot is always the accent. */
export function UamMark({ className }: Readonly<{ className?: string }>) {
  return (
    <svg aria-hidden="true" viewBox="3 3 14 14" className={cn(MARK_CLASS, className)}>
      <path d={STEM} fill="none" strokeWidth="2.6" strokeLinecap="round" className="stroke-current" />
      <circle cx="14" cy="5.4" r="1.9" className="fill-accent" />
    </svg>
  );
}

/** UAM named in the conversation: the u mark stands for the U (kept for screen readers and copying), then AM, sized by the text around it. "uam" reads the same: the name is always in capitals. */
export function Uam() {
  return (
    <span className="whitespace-nowrap">
      <UamMark />
      <span className="sr-only">U</span>
      AM
    </span>
  );
}

/**
 * A call of UAM's own tool by name: the u mark, then its plain word (`uamToolWord`), in the accent, so UAM's actions
 * stand apart from other tools. The tool's own name is its tooltip; a screen reader hears "UAM Publish". A word that
 * starts with UAM ("UAM", "UAM guide") lets the mark stand for its U.
 */
export function UamTool({ name, word, className }: Readonly<{ name: string; word: string; className?: string }>) {
  const own = word.startsWith('UAM');
  return (
    <span
      title={name}
      data-uam-tool={name}
      className={cn('inline-flex shrink-0 items-center whitespace-nowrap text-accent', !own && 'gap-1', className)}
    >
      <UamMark className="size-3.5" />
      <span className="sr-only">{own ? 'U' : 'UAM '}</span>
      {own ? word.slice(1) : word}
    </span>
  );
}

/** A line that names a tool's call (a caption, a request's title, the live line): a UAM tool after its lead drawn as UamTool (`uamCallParts`), any other line as it is. */
export function ToolText({ text }: Readonly<{ text: string }>) {
  const parts = uamCallParts(text);
  if (!parts) return text;
  return (
    <>
      {parts.lead}
      <UamTool name={parts.name} word={parts.word} />
      {parts.rest}
    </>
  );
}

/** The name in prose: "UAM", or "uam" standing alone. Part of a command, path, file or tool name (uam-web, ~/.config/uam, uam.log, uam_send) is not the name. */
export const UAM_NAME = /(\bUAM\b|(?<![\w./~@-])uam(?![\w/@-]|\.\w))/;

/** node with each "UAM" or "uam" of its text parts drawn as Uam; elements are left as they are. */
export function uamText(node: ReactNode): ReactNode {
  return Children.map(node, (child) =>
    typeof child === 'string' && UAM_NAME.test(child)
      ? child.split(UAM_NAME).map((part, i) => (i % 2 ? <Uam key={i} /> : part))
      : child,
  );
}

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

/** The mark and name as Markdown renders them: what Uam draws. */
const uamNode = (): MdNode => ({
  type: 'uamName',
  data: {
    hName: 'span',
    hProperties: { className: ['whitespace-nowrap'] },
    hChildren: [
      {
        type: 'element',
        tagName: 'svg',
        properties: { ariaHidden: 'true', viewBox: '3 3 14 14', className: MARK_CLASS.split(' ') },
        children: [
          {
            type: 'element',
            tagName: 'path',
            properties: {
              d: STEM,
              fill: 'none',
              strokeWidth: '2.6',
              strokeLinecap: 'round',
              className: ['stroke-current'],
            },
            children: [],
          },
          {
            type: 'element',
            tagName: 'circle',
            properties: { cx: '14', cy: '5.4', r: '1.9', className: ['fill-accent'] },
            children: [],
          },
        ],
      },
      {
        type: 'element',
        tagName: 'span',
        properties: { className: ['sr-only'] },
        children: [{ type: 'text', value: 'U' }],
      },
      { type: 'text', value: 'AM' },
    ],
  },
});

/** Draws each "UAM" or "uam" of a message's prose as Uam does; code and links keep their text. */
export function remarkUam() {
  const visit = (node: MdNode) => {
    if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
    node.children = node.children.flatMap((child): MdNode[] => {
      if (child.type !== 'text' || !child.value || !UAM_NAME.test(child.value)) {
        visit(child);
        return [child];
      }
      return child.value
        .split(UAM_NAME)
        .flatMap((part, i): MdNode[] => (i % 2 ? [uamNode()] : part ? [{ type: 'text', value: part }] : []));
    });
  };
  return (tree: MdNode) => visit(tree);
}
