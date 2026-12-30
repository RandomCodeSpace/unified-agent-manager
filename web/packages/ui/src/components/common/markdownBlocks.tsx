import {
  Card,
  DescriptionList,
  DiffCount,
  List,
  ListItem,
  Note,
  Prose,
  Row,
  RowList,
  Separator,
  ShareMeter,
  Text,
  flash,
  type Tone,
} from '@nodaic/ui';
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
  type ReactElement,
  type ReactNode,
} from 'react';
import { type ExtraProps } from 'react-markdown';
import { MdContext } from './codeBlock';
import { SEVERITY_ORDER, STATUS_ORDER, type CalloutKind, type Outline } from '../../lib/richMarkdown';

const CALLOUT: Record<CalloutKind, { title: string; Icon: LucideIcon; tone: Tone }> = {
  note: { title: 'Note', Icon: Info, tone: 'info' },
  tip: { title: 'Tip', Icon: Lightbulb, tone: 'success' },
  important: { title: 'Important', Icon: CircleAlert, tone: 'info' },
  warning: { title: 'Warning', Icon: TriangleAlert, tone: 'warning' },
  caution: { title: 'Caution', Icon: OctagonAlert, tone: 'danger' },
  question: { title: 'Question', Icon: CircleHelp, tone: 'info' },
  blocker: { title: 'Blocker', Icon: Ban, tone: 'attention' },
};

/** A GitHub alert (`> [!WARNING]`, marked by remarkRich) as a note with its title; any other quote as written. */
export function MdQuote({ node, children }: Readonly<{ children?: ReactNode } & ExtraProps>) {
  const kind = node?.properties.dataCallout as CalloutKind | undefined;
  const callout = kind && CALLOUT[kind];
  if (!callout) return <blockquote>{children}</blockquote>;
  return (
    <Note role="note" data-callout={kind} tone={callout.tone} title={callout.title} icon={<callout.Icon />}>
      <Words>{children}</Words>
    </Note>
  );
}

type HastNode = NonNullable<ExtraProps['node']>;
interface Mark {
  tone: Tone;
  /** What the count line calls it. */
  count: string;
}
const STATUS_MARK: Record<(typeof STATUS_ORDER)[number], Mark & { Icon: LucideIcon; words: string }> = {
  fail: { Icon: X, tone: 'danger', words: 'failed', count: 'failed' },
  warn: { Icon: TriangleAlert, tone: 'warning', words: 'warning', count: 'warning' },
  skip: { Icon: SkipForward, tone: 'neutral', words: 'skipped', count: 'skipped' },
  ok: { Icon: Check, tone: 'success', words: 'passed', count: 'passed' },
};
const SEVERITY_MARK: Record<(typeof SEVERITY_ORDER)[number], Mark> = {
  critical: { tone: 'danger', count: 'critical' },
  high: { tone: 'danger', count: 'high' },
  medium: { tone: 'warning', count: 'medium' },
  low: { tone: 'neutral', count: 'low' },
};
/** The count line tells what needs a look in its tone. */
const LOUD: readonly Tone[] = ['danger', 'warning'];

/** The written words in a row or a value: they look as in the rest of the reply, or dim. */
const Words = ({ quiet, children }: Readonly<{ quiet?: boolean; children?: ReactNode }>) => {
  const { large } = useContext(MdContext);
  const words = (
    <Prose compact size={large ? 'large' : 'medium'}>
      {children}
    </Prose>
  );
  return quiet ? (
    <Text as="div" tone="neutral">
      {words}
    </Text>
  ) : (
    words
  );
};

/** A mark in its tone. */
const Toned = ({ tone, Icon }: Readonly<{ tone: Tone; Icon: LucideIcon }>) => (
  <Text as="span" tone={tone}>
    <Icon aria-hidden="true" className="size-3.5" strokeWidth={2.25} />
  </Text>
);

/**
 * A status or severity list's count line: each state with rows, in the list's order, the
 * failures and warnings (critical, high, medium) in their tone. Null for a list of fewer than
 * five rows, which reads at a glance.
 */
function ListCounts({ node, rich }: Readonly<{ node: HastNode; rich: 'status' | 'severity' }>) {
  const items = node.children.filter((li) => li.type === 'element');
  if (items.length < 5) return null;
  const marks: Record<string, Mark> = rich === 'status' ? STATUS_MARK : SEVERITY_MARK;
  const order: readonly string[] = rich === 'status' ? STATUS_ORDER : SEVERITY_ORDER;
  const counts = new Map<string, number>();
  for (const li of items) {
    const state = String(li.properties[rich === 'status' ? 'dataStatus' : 'dataSeverity']);
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  return (
    <Text size="s" tone="neutral" data-counts="">
      {order
        .filter((state) => counts.get(state))
        .map((state, i) => {
          const { tone, count } = marks[state];
          const loud = LOUD.includes(tone);
          return (
            <span key={state}>
              {i > 0 && ' · '}
              <Text as="span" strong={loud} tone={loud ? tone : undefined}>
                {counts.get(state)} {count}
              </Text>
            </span>
          );
        })}
    </Text>
  );
}

/** The line counts of a file row, with a bar of what was added and removed. */
function FileCounts({ add, del }: Readonly<{ add: number; del: number }>) {
  return (
    <span className="flex items-center gap-1.5">
      <DiffCount added={add} removed={del} />
      {add + del > 0 && (
        <span className="w-10">
          <ShareMeter
            decorative
            parts={[
              { label: 'Added', value: add, tone: 'success' },
              { label: 'Removed', value: del, tone: 'danger' },
            ]}
          />
        </span>
      )}
    </span>
  );
}

/** Render list items from the reply as written. A Markdown checkbox preserves its author's mark. */
export function MdItem({
  node,
  className,
  children,
}: Readonly<{ className?: string; children?: ReactNode } & ExtraProps>) {
  const { dataStatus, dataSeverity, dataLabel, dataPath, dataAdd, dataDel } = node?.properties ?? {};
  const status = STATUS_MARK[dataStatus as keyof typeof STATUS_MARK];
  if (status)
    return (
      <ListItem
        data-status={dataStatus}
        mark={<Toned {...status} />}
        title={
          <>
            <Words quiet={dataStatus === 'ok'}>{children}</Words>
            <span className="sr-only">, {status.words}</span>
          </>
        }
      />
    );
  const severity = SEVERITY_MARK[dataSeverity as keyof typeof SEVERITY_MARK];
  if (severity)
    return (
      <ListItem
        data-severity={dataSeverity}
        mark={
          <Text as="span" size="xs" strong tone={severity.tone}>
            {String(dataLabel)}
            <span className="sr-only">:</span>
          </Text>
        }
        title={<Words>{children}</Words>}
      />
    );
  if (dataPath)
    return (
      <ListItem
        data-file=""
        title={<Words>{children}</Words>}
        actions={dataAdd == null ? undefined : <FileCounts add={Number(dataAdd)} del={Number(dataDel)} />}
      />
    );
  if (!className?.includes('task-list-item')) return <li>{children}</li>;
  const done = node?.children.some((c) => c.type === 'element' && c.tagName === 'input' && c.properties.checked);
  const rest = Children.toArray(children).filter((c) => !(isValidElement(c) && c.type === 'input'));
  return (
    <ListItem
      data-state={done ? 'done' : 'pending'}
      mark={<Toned tone={done ? 'success' : 'neutral'} Icon={done ? Check : Circle} />}
      title={
        <>
          <Words quiet={done}>{rest}</Words>
          <span className="sr-only">, {done ? 'done' : 'to do'}</span>
        </>
      }
    />
  );
}

/** Steps: a numbered list from 1 whose items all open with bold text. */
function areSteps(list: HastNode): boolean {
  const items = list.children.filter((child) => child.type === 'element');
  return (
    items.length > 1 &&
    items.every((item) => {
      let first: HastNode['children'][number] | undefined = item;
      // A list with space between its items has a paragraph in each.
      while (first?.type === 'element' && ['li', 'p'].includes(first.tagName))
        first = first.children.find((child) => child.type !== 'text' || child.value.trim());
      return first?.type === 'element' && first.tagName === 'strong';
    })
  );
}

/** A list as written, or as rows with a mark when each item has one (remarkRich, a checkbox), or numbered rows for steps. */
export function MdList({
  node,
  className,
  start,
  children,
}: Readonly<{ className?: string; start?: number; children?: ReactNode } & ExtraProps>) {
  const rich = node?.properties.dataRich;
  const { streaming, plain } = useContext(MdContext);
  // While the text arrives, and in the words of the owner, a list stays as written.
  if (node?.tagName === 'ol' && !rich && (start ?? 1) === 1 && !streaming && !plain && areSteps(node))
    return (
      <List compact lines marks="number" data-rich="steps">
        {holders(children).map((item, i) => (
          <ListItem key={i} title={<Words>{item.props.children}</Words>} />
        ))}
      </List>
    );
  if (rich === 'letters')
    return (
      <ol className="list-[upper-alpha]" data-rich="letters">
        {children}
      </ol>
    );
  if (rich || className?.includes('contains-task-list'))
    return (
      <>
        {node && (rich === 'status' || rich === 'severity') && <ListCounts node={node} rich={rich} />}
        <List compact lines={!!rich} marks={rich === 'severity' ? 'word' : 'icon'} data-rich={rich ?? 'tasks'}>
          {children}
        </List>
      </>
    );
  return node?.tagName === 'ol' ? <ol start={start}>{children}</ol> : <ul>{children}</ul>;
}

type Holder = ReactElement<{ children?: ReactNode }>;
/** The elements; the parser also puts line breaks between them. */
const holders = (children: ReactNode) =>
  Children.toArray(children).filter((child): child is Holder => isValidElement(child));

/** Facts (remarkRich `factsNode`): each child is a `div` with the name (`dt`) and the value (`dd`). */
export function MdFacts({ children }: Readonly<{ children?: ReactNode }>) {
  const items = holders(children).map((row, i) => {
    const [label, value] = holders(row.props.children);
    return { key: String(i), label: label.props.children, value: <Words>{value.props.children}</Words> };
  });
  return <DescriptionList compact items={items} />;
}

/** The arrow and the signed change of a fact that reads "old → new". */
export const MdArrow = () => (
  <Text as="span" tone="neutral">
    {' '}
    <span role="img" aria-label="to">
      →
    </span>{' '}
  </Text>
);
export const MdDelta = ({ children }: Readonly<{ children?: ReactNode }>) => (
  <>
    {' '}
    <Text as="span" size="s" tone="neutral" numeric data-delta="">
      {children}
    </Text>
  </>
);
/** The words after the path of a file row. */
export const MdAside = ({ children }: Readonly<{ children?: ReactNode }>) => (
  <Text as="span" tone="neutral" data-note="">
    {children}
  </Text>
);

/** The gist that opens a reply, set apart above the detail. */
export const MdLead = ({ children }: Readonly<{ children?: ReactNode }>) => (
  <div data-lead="">
    {children}
    <Separator />
  </div>
);
export const MdLabel = ({ children }: Readonly<{ children?: ReactNode }>) => <Text caption>{children}</Text>;

/**
 * Echo trace (r24): the mouse over inline code marks every other identical inline code span in the same
 * message, through a CSS Custom Highlight (no DOM change, nothing opens); nothing on touch or without the API.
 * The span under the pointer stays as it is, so plain code never reacts to hover as a link does.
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
    CSS.highlights.delete('nd-same');
    return;
  }
  e.currentTarget.dataset.ndSame = '';
  CSS.highlights.set(
    'nd-same',
    new Highlight(
      ...same
        .filter((c) => c !== code)
        .map((c) => {
          const range = new Range();
          range.selectNodeContents(c);
          return range;
        }),
    ),
  );
}

export function echoLeave() {
  if (typeof CSS !== 'undefined' && 'highlights' in CSS) CSS.highlights.delete('nd-same');
}

/** The reply's outline (`outlineOf`), when it has one: its title heading carries the section index, or the reply's top without a title. */
export const OutlineContext = createContext<Outline | null>(null);

const hastText = (node: HastNode | HastNode['children'][number]): string =>
  node.type === 'text' ? node.value : 'children' in node ? node.children.map(hastText).join('') : '';

/** An outline's numbered section index under the reply's title; a click brings the section into view and flashes its heading, found by its number (`data-section`): its words can show in another way, as a file's do. */
export function OutlineCard({ sections, children }: Readonly<{ sections: string[]; children?: ReactNode }>) {
  const show = (target: HTMLElement, i: number) => {
    const heading = target.closest('[data-markdown]')?.querySelectorAll('[data-section]')[i];
    if (!heading) return;
    heading.scrollIntoView({ block: 'start' });
    flash(heading);
  };
  return (
    <Card data-outline="">
      {children}
      <RowList label="Sections">
        {sections.map((section, i) => (
          <Row
            key={i}
            wrap
            mark={
              <Text as="span" size="s" tone="neutral" numeric>
                {String(i + 1).padStart(2, '0')}
              </Text>
            }
            onClick={(e) => show(e.currentTarget, i)}
          >
            {section}
          </Row>
        ))}
      </RowList>
    </Card>
  );
}

/** A long reply's title with the index of its sections under it. Any other heading as written. */
export function MdTitle({
  node,
  children,
  ...props
}: Readonly<{ children?: ReactNode } & ExtraProps & Omit<ComponentProps<'h1'>, 'children'>>) {
  const outline = useContext(OutlineContext);
  const title = <h1 {...props}>{children}</h1>;
  if (!outline?.title || !node || hastText(node).trim() !== outline.title) return title;
  return <OutlineCard sections={outline.sections}>{title}</OutlineCard>;
}

/**
 * A list's head (remarkRich `heads`), its glyph in its tone when it says what was or was not verified. Any
 * other paragraph as written: a test tally's failures are toned inside its sentence (remarkRich `toneFailures`).
 */
export function MdParagraph({
  node,
  children,
  ...props
}: Readonly<{ children?: ReactNode } & ExtraProps & Omit<ComponentProps<'p'>, 'children'>>) {
  const head = node?.properties.dataTone;
  if (head !== 'ok' && head !== 'warn') return <p {...props}>{children}</p>;
  const Icon = head === 'ok' ? Check : TriangleAlert;
  return (
    <Text strong tone={head === 'ok' ? 'success' : 'warning'} data-head={head} className="flex items-center gap-1.5">
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {children}
    </Text>
  );
}
