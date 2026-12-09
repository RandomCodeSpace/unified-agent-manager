import { Children, type ReactNode } from 'react';

const MARK_CLASS = 'inline-block size-[1em] shrink-0 align-[-0.15em]';
const STEM = 'M6 5.4V10.4A4 4 0 0 0 14 10.4V9.4';

/** UAM named in the conversation: the u mark stands for the U (kept for screen readers and copying), then AM, sized by the text around it. `lower` is the name as agents often write it, "uam". */
export function Uam({ lower = false }: Readonly<{ lower?: boolean }>) {
  return (
    <span className="whitespace-nowrap">
      <svg aria-hidden="true" viewBox="3 3 14 14" className={MARK_CLASS}>
        <path d={STEM} fill="none" strokeWidth="2.6" strokeLinecap="round" className="stroke-current" />
        <circle cx="14" cy="5.4" r="1.9" className="fill-accent" />
      </svg>
      <span className="sr-only">{lower ? 'u' : 'U'}</span>
      {lower ? 'am' : 'AM'}
    </span>
  );
}

/** The name in prose: "UAM", or "uam" standing alone. Part of a command, path, file or tool name (uam-web, ~/.config/uam, uam.log, uam_send) is not the name. */
export const UAM_NAME = /(\bUAM\b|(?<![\w./~@-])uam(?![\w/@-]|\.\w))/;

/** node with each "UAM" or "uam" of its text parts drawn as Uam; elements are left as they are. */
export function uamText(node: ReactNode): ReactNode {
  return Children.map(node, (child) =>
    typeof child === 'string' && UAM_NAME.test(child)
      ? child.split(UAM_NAME).map((part, i) => (i % 2 ? <Uam key={i} lower={part === 'uam'} /> : part))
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
const uamNode = (lower: boolean): MdNode => ({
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
        children: [{ type: 'text', value: lower ? 'u' : 'U' }],
      },
      { type: 'text', value: lower ? 'am' : 'AM' },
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
        .flatMap((part, i): MdNode[] =>
          i % 2 ? [uamNode(part === 'uam')] : part ? [{ type: 'text', value: part }] : [],
        );
    });
  };
  return (tree: MdNode) => visit(tree);
}
