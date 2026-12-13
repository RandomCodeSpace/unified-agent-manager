import {
  Ban,
  Check,
  Circle,
  CircleAlert,
  CircleHelp,
  Info,
  Lightbulb,
  OctagonAlert,
  SkipForward,
  TriangleAlert,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { type ExtraProps } from 'react-markdown';
import { FLASH_MS } from '../ui/collapse';
import { cn } from '../../lib/cn';
import { SEVERITY_ORDER, STATUS_ORDER, type CalloutKind, type Outline } from '../../lib/richMarkdown';
import { FileIcon } from '../FileIcon';
import { Num } from './status';

const CALLOUT: Record<CalloutKind, { title: string; Icon: LucideIcon }> = {
  note: { title: 'Note', Icon: Info },
  tip: { title: 'Tip', Icon: Lightbulb },
  important: { title: 'Important', Icon: CircleAlert },
  warning: { title: 'Warning', Icon: TriangleAlert },
  caution: { title: 'Caution', Icon: OctagonAlert },
  question: { title: 'Question', Icon: CircleHelp },
  blocker: { title: 'Blocker', Icon: Ban },
};

/** A GitHub alert (`> [!WARNING]`, marked by remarkRich) as a toned callout with its title; any other quote as written. */
export function MdQuote({ node, children }: Readonly<{ children?: ReactNode } & ExtraProps>) {
  const kind = node?.properties.dataCallout as CalloutKind | undefined;
  const callout = kind && CALLOUT[kind];
  if (!callout) return <blockquote>{children}</blockquote>;
  return (
    <div role="note" className="md-callout" data-callout={kind}>
      <p className="md-callout-title">
        <callout.Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {callout.title}
      </p>
      {children}
    </div>
  );
}

type HastNode = NonNullable<ExtraProps['node']>;
const STATUS_MARK: Record<
  (typeof STATUS_ORDER)[number],
  { Icon: LucideIcon; tone: string; words: string; count: string }
> = {
  fail: { Icon: X, tone: 'text-error', words: 'failed', count: 'failed' },
  warn: { Icon: TriangleAlert, tone: 'text-warning', words: 'warning', count: 'warning' },
  skip: { Icon: SkipForward, tone: 'text-muted', words: 'skipped', count: 'skipped' },
  ok: { Icon: Check, tone: 'text-success', words: 'passed', count: 'passed' },
};
const SEVERITY_TONE: Record<(typeof SEVERITY_ORDER)[number], string> = {
  critical: 'text-error',
  high: 'text-error',
  medium: 'text-warning',
  low: 'text-muted',
};

/**
 * A status or severity list's count line: each state with rows, in the list's order, the
 * failures and warnings (critical, high, medium) in their tone. Null for any other list.
 */
function ListCounts({ node }: Readonly<{ node?: HastNode }>) {
  const kind = String(node?.properties.className ?? '');
  const key = kind.includes('md-status') ? 'dataStatus' : kind.includes('md-severity') ? 'dataSeverity' : null;
  if (!key || !node) return null;
  const order: readonly string[] = key === 'dataStatus' ? STATUS_ORDER : SEVERITY_ORDER;
  const counts = new Map<string, number>();
  for (const li of node.children)
    if (li.type === 'element')
      counts.set(String(li.properties[key]), (counts.get(String(li.properties[key])) ?? 0) + 1);
  const parts = order
    .filter((k) => counts.get(k))
    .map((k) => {
      const n = counts.get(k)!;
      if (key === 'dataStatus') {
        const mark = STATUS_MARK[k as keyof typeof STATUS_MARK];
        return { k, words: `${n} ${mark.count}`, tone: k === 'fail' || k === 'warn' ? mark.tone : '' };
      }
      const tone = SEVERITY_TONE[k as keyof typeof SEVERITY_TONE];
      return { k, words: `${n} ${k}`, tone: k === 'low' ? '' : tone };
    });
  return (
    <p className="md-counts">
      {parts.map((p, i) => (
        <span key={p.k}>
          {i > 0 && ' · '}
          <span className={cn(p.tone && `font-semibold ${p.tone}`)}>{p.words}</span>
        </span>
      ))}
    </p>
  );
}

/**
 * A file row (remarkRich `fileList`): the file's icon, the item as written (its path a file link, its note muted),
 * then its line counts without a zero side, with a bar on which each side that changed keeps at least 3px.
 */
function FileItem({
  node,
  className,
  children,
}: Readonly<{ node: HastNode; className?: string; children?: ReactNode }>) {
  const path = String(node.properties.dataPath);
  const add = node.properties.dataAdd == null ? null : Number(node.properties.dataAdd);
  const del = Number(node.properties.dataDel ?? 0);
  return (
    <li className={className}>
      <FileIcon path={path} className="md-file-icon" />
      <span className="md-file-body min-w-0 flex-1">{children}</span>
      {add != null && (
        <span className="md-file-counts">
          {add > 0 && (
            <span className="text-success">
              +<Num value={add} />
            </span>
          )}
          {add > 0 && del > 0 && ' '}
          {del > 0 && (
            <span className="text-error">
              −<Num value={del} />
            </span>
          )}
          <span aria-hidden="true" className="md-file-bar">
            <i
              style={{
                width: `${add + del ? (add / (add + del)) * 100 : 0}%`,
                ...(add && del ? { minWidth: '3px', maxWidth: 'calc(100% - 3px)' } : {}),
              }}
            />
          </span>
        </span>
      )}
    </li>
  );
}

/** Render list items from the reply as written. A Markdown checkbox preserves its author's mark. */
export function MdItem({
  node,
  className,
  children,
}: Readonly<{ className?: string; children?: ReactNode } & ExtraProps>) {
  const status = node?.properties.dataStatus as keyof typeof STATUS_MARK | undefined;
  if (status && STATUS_MARK[status]) {
    const mark = STATUS_MARK[status];
    return (
      <li className={className} data-status={status}>
        <mark.Icon aria-hidden="true" className={cn('md-mark', mark.tone)} strokeWidth={2.25} />
        {children}
        <span className="sr-only">, {mark.words}</span>
      </li>
    );
  }
  const severity = node?.properties.dataSeverity as keyof typeof SEVERITY_TONE | undefined;
  if (severity && SEVERITY_TONE[severity]) {
    return (
      <li className={className} data-severity={severity}>
        <span className={cn('md-level', SEVERITY_TONE[severity])}>
          {String(node?.properties.dataLabel ?? severity)}
          <span className="sr-only">:</span>
        </span>
        <span className="min-w-0">{children}</span>
      </li>
    );
  }
  if (node?.properties.dataPath)
    return (
      <FileItem node={node} className={className}>
        {children}
      </FileItem>
    );
  if (node?.properties.dataOption)
    return (
      <li className={className} data-option={String(node.properties.dataOption)}>
        {children}
      </li>
    );
  if (node?.properties.dataWhen) {
    return (
      <li className={className} data-gap={node.properties.dataGap ? true : undefined}>
        <time>{String(node.properties.dataWhen)}</time>
        <span aria-hidden="true" className="md-timeline-dot" />
        <span className="min-w-0">{children}</span>
      </li>
    );
  }
  if (!className?.includes('task-list-item')) return <li className={className}>{children}</li>;
  const done = node?.children.some((c) => c.type === 'element' && c.tagName === 'input' && c.properties.checked);
  const Icon = done ? Check : Circle;
  const rest = Children.toArray(children).filter((c) => !(isValidElement(c) && c.type === 'input'));
  return (
    <li className={className} data-state={done ? 'done' : 'pending'}>
      <Icon
        aria-hidden="true"
        className={cn('md-mark', done ? 'text-success' : 'text-faint')}
        strokeWidth={done ? 2.5 : undefined}
      />
      {rest}
      <span className="sr-only">, {done ? 'done' : 'to do'}</span>
    </li>
  );
}

export function MdOrdered({
  node,
  children,
  ...props
}: Readonly<{ children?: ReactNode } & ExtraProps & Omit<ComponentProps<'ol'>, 'children'>>) {
  const list = <ol {...props}>{children}</ol>;
  if (/md-(status|severity)/.test(String(props.className ?? '')))
    return (
      <>
        <ListCounts node={node} />
        {list}
      </>
    );
  return list;
}

export function MdList({
  node,
  className,
  children,
}: Readonly<{ className?: string; children?: ReactNode } & ExtraProps>) {
  const list = <ul className={className}>{children}</ul>;
  if (/md-(status|severity)/.test(className ?? ''))
    return (
      <>
        <ListCounts node={node} />
        {list}
      </>
    );
  return list;
}

/**
 * Echo trace (r24): the mouse over inline code underlines every identical inline code span in the same
 * message, through a CSS Custom Highlight (no DOM change, nothing opens); nothing on touch or without the API.
 */
export function echoOver(e: ReactPointerEvent<HTMLDivElement>) {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return;
  const code = e.pointerType === 'mouse' ? (e.target as Element).closest?.('code') : null;
  const text = code && !code.closest('pre') ? (code.textContent?.trim() ?? '') : '';
  const same =
    text.length >= 3
      ? [...e.currentTarget.querySelectorAll('code')].filter((c) => !c.closest('pre') && c.textContent?.trim() === text)
      : [];
  if (same.length < 2) {
    CSS.highlights.delete('echo');
    return;
  }
  CSS.highlights.set(
    'echo',
    new Highlight(
      ...same.map((c) => {
        const range = new Range();
        range.selectNodeContents(c);
        return range;
      }),
    ),
  );
}

export function echoLeave() {
  if (typeof CSS !== 'undefined' && 'highlights' in CSS) CSS.highlights.delete('echo');
}

/** The reply's outline (`outlineOf`), when it has one: its title heading carries the section index, or the reply's top without a title. */
export const OutlineContext = createContext<Outline | null>(null);

const hastText = (node: HastNode | HastNode['children'][number]): string =>
  node.type === 'text' ? node.value : 'children' in node ? node.children.map(hastText).join('') : '';

/** An outline's numbered section index; a click brings the section into view and flashes its heading (a repeated name finds its own heading). */
export function OutlineIndex({ sections }: Readonly<{ sections: string[] }>) {
  const show = (target: HTMLElement, i: number) => {
    const nth = sections.slice(0, i).filter((s) => s === sections[i]).length;
    const heading = [...(target.closest('.md')?.querySelectorAll('h2') ?? [])].filter(
      (h) => h.textContent?.trim() === sections[i],
    )[nth];
    if (!heading) return;
    heading.scrollIntoView({ block: 'start' });
    heading.classList.add('animate-flash');
    window.setTimeout(() => heading.classList.remove('animate-flash'), FLASH_MS);
  };
  return (
    <ol aria-label="Sections">
      {sections.map((section, i) => (
        <li key={i}>
          <button
            type="button"
            className="-mx-1.5 w-[calc(100%+0.75rem)] rounded-sm px-1.5 hover:bg-fill-hover hover:no-underline active:bg-fill-strong"
            onClick={(e) => show(e.currentTarget, i)}
          >
            <span aria-hidden="true" className="md-outline-n">
              {String(i + 1).padStart(2, '0')}
            </span>
            {section}
          </button>
        </li>
      ))}
    </ol>
  );
}

/** A long reply's title with the index of its sections under it. Any other heading as written. */
export function MdTitle({
  node,
  children,
  ...props
}: Readonly<{ children?: ReactNode } & ExtraProps & Omit<ComponentProps<'h1'>, 'children'>>) {
  const outline = useContext(OutlineContext);
  if (!outline?.title || !node || hastText(node).trim() !== outline.title) return <h1 {...props}>{children}</h1>;
  return (
    <div className="md-outline">
      <h1 {...props}>{children}</h1>
      <OutlineIndex sections={outline.sections} />
    </div>
  );
}

/**
 * A list's head (remarkRich `heads`), its glyph in its tone when it says what was or was not verified; a
 * paragraph with a test tally gets the count line above it, failures in their tone. Any other paragraph as written.
 */
export function MdParagraph({
  node,
  children,
  ...props
}: Readonly<{ children?: ReactNode } & ExtraProps & Omit<ComponentProps<'p'>, 'children'>>) {
  const tone = node?.properties.dataTone;
  const tally = node?.properties.dataTally;
  if (tone === 'ok' || tone === 'warn') {
    const Icon = tone === 'ok' ? Check : TriangleAlert;
    return (
      <p {...props} data-tone={tone}>
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
        {children}
      </p>
    );
  }
  if (typeof tally !== 'string') return <p {...props}>{children}</p>;
  const parts = tally.split(',');
  return (
    <>
      <p className="md-counts" aria-hidden="true">
        {parts.map((part, i) => (
          <span key={part}>
            {i > 0 && ' · '}
            <span className={cn(/^[1-9][\d]* (failed|errors)$/.test(part) && 'font-semibold text-error')}>{part}</span>
          </span>
        ))}
      </p>
      <p {...props}>{children}</p>
    </>
  );
}
