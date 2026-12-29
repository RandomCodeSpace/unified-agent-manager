import { Check, Copy } from 'lucide-react';
import { Suspense, createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { drawnHeight } from '../../lib/diagramHeights';
import { fenceTable } from '../../lib/fence-table';
import type { HighlightTree } from '../../lib/highlight';
import type { FileTails } from '../../lib/filePaths';
import { fenceClosed } from '../../lib/markdown';
import { type Command } from '../../lib/richMarkdown';
import { magnitude } from '../../lib/table-visual';
import { DataTable, MarkdownTable } from '../DataTable';
import { VisualBoundary } from '../VisualBoundary';
import { Button } from '../ui/button';
import type { ActionItem } from '../ui/menu';
import { ContextActions, useLazyContextMenu } from '../ui/contextMenu';
import { lazyAgain } from '../../lib/lazyAgain';

/** A code block that shows a drawn diagram: hairlines above and below on the canvas, no well. */
export const DRAWN_BLOCK = 'rounded-none border-y border-hairline bg-transparent shadow-none';
const DiagramCard = lazyAgain(() => import('../Diagram').then((m) => ({ default: m.DiagramCard })));

/**
 * A code block (DESIGN.md `code-block`): the `code-bg` well with its inset ring, 10px radius,
 * a 24px header with the language when known and a copy button; right-click offers Copy code. The text
 * is read from the DOM, so it is exactly what is shown, unless `text` names what to copy.
 * The slots are for the diagram card: `head` is the header's middle (default: a spacer),
 * `body` replaces the `<pre>`, `foot` is a line under it.
 */
export function CodeBlock({
  language,
  className,
  text,
  head,
  body,
  foot,
  children,
}: Readonly<{
  language?: string;
  className?: string;
  text?: string;
  head?: ReactNode;
  body?: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}>) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, copy] = useCopied();
  const read = () => text ?? pre.current?.textContent ?? '';
  const items: ActionItem[] = [{ key: 'copy', label: 'Copy code', icon: <Copy />, onSelect: () => copy(read()) }];
  const context = useLazyContextMenu();
  return (
    <div
      className={cn(
        'group/code relative my-2.5 rounded-md bg-code-bg shadow-well',
        language !== 'mermaid' && 'in-[.transcript]:w-fit in-[.transcript]:max-w-full',
        className,
      )}
      {...context.shell}
    >
      <div className="flex min-h-8 items-center gap-2 px-3 py-1 text-code-sm text-muted">
        <span className="font-mono">{language ?? 'code'}</span>
        {head ?? <span className="flex-1" />}
        <Button
          size="icon-sm"
          variant="subtle"
          aria-label={copied ? 'Copied' : 'Copy code'}
          className={cn(
            'text-muted opacity-0 transition-opacity group-hover/code:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100',
            copied && 'opacity-100 text-success',
          )}
          onClick={() => copy(read())}
        >
          {copied ? <Check className="animate-glyph-in" /> : <Copy />}
        </Button>
      </div>
      {body ?? (
        <pre
          ref={pre}
          translate="no"
          className="!my-0 !rounded-none !rounded-b-md !shadow-none max-h-[480px] overflow-x-hidden overflow-y-auto px-3 pt-0.5 pb-2.5 font-mono text-code text-ink whitespace-pre-wrap [overflow-wrap:anywhere]"
        >
          {children}
        </pre>
      )}
      {foot}
      {context.menu(<ContextActions items={items} />)}
    </div>
  );
}

type Highlighter = typeof import('../../lib/highlight');
let highlighter: Highlighter | null = null;
let highlighterLoad: Promise<Highlighter> | null = null;

/** The highlighter module once it is here; the first caller starts the download. */
function useHighlighter(): Highlighter | null {
  const [mod, setMod] = useState(highlighter);
  useEffect(() => {
    if (mod) return;
    let on = true;
    // A failed download is forgotten, so the next block to mount tries again.
    highlighterLoad ??= import('../../lib/highlight').then(
      (m) => {
        highlighter = m;
        return m;
      },
      (err: unknown) => {
        highlighterLoad = null;
        throw err;
      },
    );
    highlighterLoad.then(
      (m) => on && setMod(m),
      () => {},
    );
    return () => {
      on = false;
    };
  }, [mod]);
  return mod;
}

/** Beyond this many characters a block stays plain: highlighting runs again on every streamed delta. */
const MAX_HIGHLIGHT = 100_000;

function hastToReact(nodes: HighlightTree['children'], prefix = ''): ReactNode[] {
  return nodes.map((n, i) => {
    if (n.type === 'text') return n.value;
    if (n.type !== 'element') return null;
    const cls = n.properties.className;
    return (
      <span key={`${prefix}${i}`} className={Array.isArray(cls) ? cls.join(' ') : undefined}>
        {hastToReact(n.children, `${prefix}${i}.`)}
      </span>
    );
  });
}

/** While streaming, a block is highlighted again at most this often. */
const STREAM_HIGHLIGHT_MS = 250;

/** `value` while `on` is false; while it is true, `value` as it was at most `ms` ago. */
function useThrottled(value: string, ms: number, on: boolean): string {
  const [held, setHeld] = useState(value);
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  });
  const behind = on && held !== value;
  useEffect(() => {
    if (!behind) return;
    const timer = window.setTimeout(() => setHeld(latest.current), ms);
    return () => window.clearTimeout(timer);
  }, [behind, held, ms]);
  return on ? held : value;
}

/**
 * The code with `hljs-*` spans once the highlighter has loaded and knows the language; plain until then. While the
 * reply streams, only its finished lines are highlighted, at most every STREAM_HIGHLIGHT_MS, and the rest follows
 * as plain text; the whole block is highlighted once the reply ends.
 */
export function Highlighted({ language, code }: { language: string; code: string }) {
  const h = useHighlighter();
  const { streaming } = useContext(MdContext);
  const lines = useThrottled(
    streaming ? code.slice(0, code.lastIndexOf('\n') + 1) : code,
    STREAM_HIGHLIGHT_MS,
    streaming,
  );
  const done = code.startsWith(lines) ? lines : '';
  // The highlighted nodes change only with `done`, not with each streamed delta.
  const nodes = useMemo(() => {
    const tree = h && done && done.length <= MAX_HIGHLIGHT ? h.highlight(language, done) : null;
    return tree ? hastToReact(tree.children) : null;
  }, [h, language, done]);
  return nodes ? (
    <>
      {nodes}
      {code.slice(done.length)}
    </>
  ) : (
    <>{code}</>
  );
}

export interface MdSource {
  text: string;
  /** The text is still arriving: a fence that has not closed yet is not a diagram. */
  streaming: boolean;
  /** The text as written (the owner's own message): inline code stays code, never a file or subagent link. */
  plain?: boolean;
}

export const MdContext = createContext<MdSource>({ text: '', streaming: false });

/** The tails that tell apart the files a reply names under one base name (`sameNameTails`); null when none share one. */
export const FileTailsContext = createContext<FileTails | null>(null);

/** In a reply, the subagent its turn spawned that a whole bold (`code` false) or inline code span names, drawn as a link to it; null when it names none. */
export const SubagentLinkContext = createContext<((text: string, code: boolean) => ReactNode) | null>(null);

/** Bold text that is exactly one of the turn's subagents' names opens it. */
export function MdStrong({ children }: Readonly<{ children?: ReactNode }>) {
  const text = textOf(children);
  const link = useContext(SubagentLinkContext);
  return (text !== null && link?.(text, false)) || <strong>{children}</strong>;
}

/** The Task whose transcript is rendering: markdown images and links by file path are served from its directory. */
export const SessionContext = createContext<string | undefined>(undefined);

/** That Task's directory, so a link by absolute path inside it opens and one outside stays text. */
export const WorkdirContext = createContext<string | undefined>(undefined);

/** The folder, in the Task's directory, that relative links and images resolve from: "" for replies, a Markdown file's own folder when it renders. */
export const MdBaseContext = createContext('');

interface Span {
  start: { offset?: number };
  end: { offset?: number };
}

export function MermaidBlock({
  source,
  position,
  children,
}: Readonly<{ source: string; position?: Span; children: ReactNode }>) {
  const { text, streaming } = useContext(MdContext);
  const ready =
    !streaming || !position || fenceClosed(text, position.start.offset ?? 0, position.end.offset ?? text.length);
  // While the card's code loads, one drawn before already takes its height.
  const height = ready ? drawnHeight(source) : undefined;
  return (
    <Suspense
      fallback={
        <CodeBlock
          language="mermaid"
          text={source}
          className={height ? DRAWN_BLOCK : undefined}
          body={height ? <div style={{ height }} /> : undefined}
        >
          {children}
        </CodeBlock>
      }
    >
      <DiagramCard source={source} ready={ready}>
        {children}
      </DiagramCard>
    </Suspense>
  );
}

/** A hast `className` (a list or one string) as one string. */
function classText(className: unknown): string {
  if (Array.isArray(className)) return className.join(' ');
  return typeof className === 'string' ? className : '';
}

export const languageOf = (className: unknown): string | undefined =>
  /language-([\w+-]+)/.exec(classText(className))?.[1];

/** The children as one string when they are text (a fenced block's, an inline code's); null when they hold elements. */
export function textOf(children: ReactNode): string | null {
  if (typeof children === 'string') return children;
  return Array.isArray(children) && children.every((c) => typeof c === 'string') ? children.join('') : null;
}

export function MdTable({ children }: Readonly<{ children?: ReactNode }>) {
  const { streaming } = useContext(MdContext);
  return <MarkdownTable streaming={streaming}>{children}</MarkdownTable>;
}

export const SHELL = new Set(['sh', 'bash', 'shell', 'console', 'zsh']);

/** One command row: `$`, the command, its own copy button, and the output lines under it, muted. */
function CommandRow({ command }: Readonly<{ command: Command }>) {
  const [copied, copy] = useCopied();
  return (
    <li className="md-cmd">
      <div className="flex items-start gap-2">
        <code className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
          <span aria-hidden="true" className="mr-2 text-faint select-none">
            $
          </span>
          {command.command}
        </code>
        <Button
          size="icon-sm"
          variant="subtle"
          aria-label={copied ? 'Copied' : `Copy ${command.command}`}
          className={cn('text-muted', copied && 'text-success')}
          onClick={() => copy(command.command)}
        >
          {copied ? <Check className="animate-glyph-in" /> : <Copy />}
        </Button>
      </div>
      {command.output.length > 0 && <pre className="md-cmd-out">{command.output.join('\n')}</pre>}
    </li>
  );
}

/** A shell session fence (`commandsOf`): a row per command, so each copies alone. */
export function CommandRows({ commands }: Readonly<{ commands: Command[] }>) {
  return (
    <ul translate="no" className="md-cmds">
      {commands.map((c, i) => (
        <CommandRow key={i} command={c} />
      ))}
    </ul>
  );
}

/**
 * A csv, tsv or json fence that reads as rows (`fenceTable`) shows as the reply's sortable table, with
 * the fence as written one press away. Any other, and one still streaming, is its code block.
 */
export function DataFence({
  language,
  source,
  children,
}: Readonly<{ language: string; source: string; children: ReactNode }>) {
  const { streaming } = useContext(MdContext);
  const [raw, setRaw] = useState(false);
  const data = useMemo(() => {
    const table = streaming ? null : fenceTable(language, source);
    if (!table) return null;
    const rows = table.rows.map((values, id) => ({
      id,
      values,
      cells: values.map((value) => (value === null ? '—' : String(value))),
    }));
    // A column of figures is right-aligned, as in a Markdown table.
    const figures = (index: number) => {
      const values = rows.map((row) => row.values[index]).filter((value) => value !== null && value !== '');
      return values.length > 0 && values.every((value) => magnitude(value) !== null);
    };
    return {
      columns: table.columns.map((name, index) => ({ name, align: figures(index) ? ('right' as const) : undefined })),
      rows,
    };
  }, [language, source, streaming]);
  if (!data) return <CodeBlock language={language}>{children}</CodeBlock>;
  const toggle = (
    <Button size="xs" className="text-muted" onClick={() => setRaw(!raw)}>
      {raw ? 'Show table' : `Show ${language.toUpperCase()}`}
    </Button>
  );
  if (raw)
    return (
      <CodeBlock
        language={language}
        head={
          <>
            <span className="flex-1" />
            {toggle}
          </>
        }
      >
        {children}
      </CodeBlock>
    );
  return (
    <div className="min-w-0 max-w-full">
      <VisualBoundary fallback={<DataTable {...data} />}>
        <DataTable {...data} visual />
      </VisualBoundary>
      <div className="-mt-1.5 mb-2.5 flex justify-end">{toggle}</div>
    </div>
  );
}
