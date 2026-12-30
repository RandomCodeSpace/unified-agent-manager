import { Prose } from '@nodaic/ui';
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toJsxRuntime } from 'hast-util-to-jsx-runtime';
import { urlAttributes } from 'html-url-attributes';
import { defaultUrlTransform, type Components, type Options } from 'react-markdown';
import { Fragment as JsxFragment, jsx, jsxs } from 'react/jsx-runtime';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import remarkRehype from 'remark-rehype';
import { unified } from 'unified';
import { TABLE_FENCES } from '../../lib/fence-table';
import { remarkGitLabRefs, type GitLabOrigin } from '../../lib/gitlabRefs';
import { sameTails, type FileTails } from '../../lib/filePaths';
import { UAM_NAME } from '../../lib/words';
import { parseSimpleParagraph, plainParser, splitBlocks } from '../../lib/markdown';
import { displayMath, MATH_OPTIONS, texDelimiters } from '../../lib/math';
import { plainPaths, remarkPlainPaths, replyTails } from '../../lib/plainPaths';
import { remarkReferences } from '../../lib/references';
import { commandsOf, markSections, outlineOf, remarkRich } from '../../lib/richMarkdown';
import { useFileDemand } from '../FileReferences';
import { GitLabItemsContext } from '../GitLabStrip';
import { MdCite, useCites } from '../ReferenceCite';
import { remarkUam, Uam } from '../ui/uam';
import {
  CodeBlock,
  CommandRows,
  DataFence,
  FileTailsContext,
  MdContext,
  MdStrong,
  MdTable,
  MermaidBlock,
  SHELL,
  SessionContext,
  languageOf,
  textOf,
} from './codeBlock';
import {
  MdArrow,
  MdAside,
  MdDelta,
  MdFacts,
  MdItem,
  MdLabel,
  MdLead,
  MdList,
  MdParagraph,
  MdQuote,
  MdTitle,
  OutlineCard,
  OutlineContext,
  echoLeave,
  echoOver,
} from './markdownBlocks';
import { MdImage } from './markdownImages';
import { InlineCode, MdLink, PathText } from './markdownLinks';
import { MdMath } from './markdownMath';

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

/** HTML comments are notes to the writer, never shown: a comment block or inline comment is dropped; other raw HTML stays as text. */
function remarkDropComments() {
  const strip = (node: MdNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type !== 'html' || !child.value?.includes('<!--')) {
        strip(child);
        return [child];
      }
      const value = child.value.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
      return value.trim() ? [{ ...child, value }] : [];
    });
  };
  return (tree: MdNode) => strip(tree);
}

// Frozen unified pipelines reused across every MarkdownBlock render: avoids rebuilding remarkParse,
// remarkGfm, and remarkRehype per block or streaming delta without retaining any rendered VNodes.
const mdParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath, MATH_OPTIONS).freeze();
const dropCommentsTransform = remarkDropComments();
const breaksTransform = remarkBreaks();
const richTransforms = {
  ff: remarkRich({ first: false, tally: false }),
  ft: remarkRich({ first: false, tally: true }),
  tf: remarkRich({ first: true, tally: false }),
  tt: remarkRich({ first: true, tally: true }),
};
const gitlabTransforms = new WeakMap<GitLabOrigin, (tree: MdNode) => void>();
const referenceTransforms = new WeakMap<ReadonlyMap<string, number>, (tree: MdNode) => void>();
interface RehypeRunner {
  runSync(tree: never, file?: string): unknown;
}
const defaultRehype: RehypeRunner = unified().use(remarkRehype, { allowDangerousHtml: true }).freeze();
const customRehype = new WeakMap<NonNullable<Options['rehypePlugins']>, RehypeRunner>();

function gitlabTransformOf(origin: GitLabOrigin): (tree: MdNode) => void {
  let fn = gitlabTransforms.get(origin);
  if (!fn) {
    fn = remarkGitLabRefs(origin)();
    gitlabTransforms.set(origin, fn);
  }
  return fn;
}

function referenceTransformOf(cited: ReadonlyMap<string, number>): (tree: MdNode) => void {
  let fn = referenceTransforms.get(cited);
  if (!fn) {
    fn = remarkReferences(cited)();
    referenceTransforms.set(cited, fn);
  }
  return fn;
}

function rehypeFor(plugins: Options['rehypePlugins']): RehypeRunner {
  if (!plugins?.length) return defaultRehype;
  let proc = customRehype.get(plugins);
  if (!proc) {
    proc = unified().use(remarkRehype, { allowDangerousHtml: true }).use(plugins).freeze() as unknown as RehypeRunner;
    customRehype.set(plugins, proc);
  }
  return proc;
}

interface HastLike {
  type: string;
  tagName?: string;
  value?: unknown;
  properties?: Record<string, unknown>;
  children?: HastLike[];
}

/**
 * react-markdown drops `file:` and `data:` URLs as unsafe. A `file:` URL is a path for the file routes, which MdImage and
 * MdLink decide on; a `data:image/` URL stays only as an image's source, which MdImage shows inline.
 */
const mdUrl = (url: string, key: string, tag: string): string =>
  /^file:\/\//i.test(url) || (key === 'src' && tag === 'img' && /^data:image\//i.test(url))
    ? url
    : defaultUrlTransform(url);

function sanitizeHast(node: HastLike) {
  const children = node.children;
  if (!children) return;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.type === 'raw') {
      children[i] = { type: 'text', value: String(child.value ?? '') };
      continue;
    }
    if (child.type === 'element') {
      const props = child.properties;
      if (props && child.tagName) {
        for (const key in urlAttributes) {
          if (Object.hasOwn(urlAttributes, key) && Object.hasOwn(props, key)) {
            const tags = urlAttributes[key];
            if (tags === null || tags.includes(child.tagName))
              props[key] = mdUrl(String(props[key] || ''), key, child.tagName);
          }
        }
      }
      sanitizeHast(child);
    }
  }
}

const TALLY_WORD = /\b(?:passed|failed|skipped|errors?)\b/i;

/** The elements that UAM's own rules make (remarkUam, remarkPlainPaths, remarkRich). */
const ownElements = {
  'uam-name': Uam,
  'file-path': PathText,
  'rich-arrow': MdArrow,
  'rich-delta': MdDelta,
  'rich-note': MdAside,
  'rich-lead': MdLead,
  'rich-label': MdLabel,
};

const mdComponents: Components & typeof ownElements = {
  ...ownElements,
  a: MdLink,
  img: MdImage,
  // GitLab HTML may carry `<picture><source srcset>`: drop the sources so every image goes through MdImage.
  source: () => null,
  table: MdTable,
  blockquote: MdQuote,
  ul: MdList,
  ol: MdList,
  dl: MdFacts,
  li: MdItem,
  p: MdParagraph,
  h1: MdTitle,
  strong: MdStrong,
  // Markdown carries no raw HTML: the only buttons are the cited numbers `remarkReferences` marks.
  button: MdCite,
  code: function MdCode({ className, children }) {
    // Text shown as typed (`rich` false) has no formulas: a ```math fence stays code.
    const { plain } = useContext(MdContext);
    const language = languageOf(className);
    const code = textOf(children);
    // `$$x$$` in a line (remark-math); a display formula is its `pre`'s.
    if (language === 'math' && code !== null && !plain) return <MdMath tex={code} display={false} />;
    // Fenced code ends in a newline and so never looks like a path: only inline code links.
    if (!language && code !== null) return <InlineCode text={code} className={className} />;
    return <code className={className}>{children}</code>;
  },
  pre: function MdPre({ node }) {
    const { plain } = useContext(MdContext);
    const code = node?.children[0];
    const language = code?.type === 'element' ? languageOf(code.properties.className) : undefined;
    // A `$$` block, a formula alone on its line, or a ```math fence; text shown as typed keeps it as code.
    if (language === 'math' && code?.type === 'element' && !plain) {
      const first = code.children[0];
      return <MdMath tex={first?.type === 'text' ? first.value : ''} display />;
    }
    if (language === 'mermaid' && code?.type === 'element') {
      const first = code.children[0];
      return <MermaidBlock source={first?.type === 'text' ? first.value : ''} position={node?.position} />;
    }
    const first = code?.type === 'element' ? code.children[0] : undefined;
    const source = first?.type === 'text' ? first.value : '';
    if (language && TABLE_FENCES.has(language) && source) return <DataFence language={language} source={source} />;
    const commands = language && SHELL.has(language) && source ? commandsOf(source) : null;
    if (commands) return <CommandRows commands={commands} />;
    // GitLab's ```suggestion:-0+0 fence: the lines a reviewer proposes.
    return (
      <CodeBlock
        title={language === 'suggestion' ? 'Suggested change' : undefined}
        language={language}
        code={source}
        fit
      />
    );
  },
};

function renderUnifiedMarkdown(
  text: string,
  opts: {
    breaks: boolean;
    streaming: boolean;
    first: boolean;
    tally: boolean;
    rich: boolean;
    uam: boolean;
    paths: boolean;
    origin?: GitLabOrigin;
    cited?: ReadonlyMap<string, number>;
    rehypePlugins?: Options['rehypePlugins'];
  },
): ReactNode {
  const source = opts.rich ? texDelimiters(text) : text;
  const mdast = (opts.rich ? mdParser : plainParser).parse(source) as unknown as MdNode;
  if (opts.rich) {
    markSections(mdast, source);
    displayMath(mdast);
  }
  if (opts.breaks) (breaksTransform as (tree: MdNode) => void)(mdast);
  dropCommentsTransform(mdast);
  if (!opts.streaming && opts.rich) {
    const key = `${opts.first ? 't' : 'f'}${opts.tally ? 't' : 'f'}` as keyof typeof richTransforms;
    richTransforms[key](mdast);
  }
  if (opts.origin) gitlabTransformOf(opts.origin)(mdast);
  if (opts.paths) remarkPlainPaths(mdast);
  if (opts.uam) remarkUam(mdast);
  if (opts.cited && !opts.streaming) referenceTransformOf(opts.cited)(mdast);
  const proc = rehypeFor(opts.rehypePlugins);
  const hast = (opts.rehypePlugins?.length
    ? proc.runSync(mdast as never, text)
    : proc.runSync(mdast as never)) as unknown as HastLike;
  sanitizeHast(hast);
  return toJsxRuntime(hast as never, {
    Fragment: JsxFragment,
    components: mdComponents as never,
    ignoreInvalidStyle: true,
    jsx,
    jsxs,
    passKeys: true,
    passNode: true,
  });
}

/** The nearest ancestor that scrolls vertically: the pane a reply is read in. */
function scrollPane(element: HTMLElement): HTMLElement | null {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}

const MarkdownBlock = memo(function MarkdownBlock({
  text,
  streaming,
  first,
  breaks,
  tally,
  rich,
  uam,
  large,
  rehypePlugins,
}: {
  text: string;
  streaming: boolean;
  first: boolean;
  breaks: boolean;
  tally: boolean;
  rich: boolean;
  uam: boolean;
  large: boolean;
  rehypePlugins?: Options['rehypePlugins'];
}) {
  const source = useMemo(() => ({ text, streaming, plain: !rich, large }), [text, streaming, rich, large]);
  // With the Thread's GitLab project known, "MR !72" and "pipeline #123" in the text link to it.
  const origin = useContext(GitLabItemsContext)?.origin;
  // A reply that ends its turn with its references in: each number it cites opens them.
  const cited = useCites()?.cited;
  // A Thread's reply, whose paths can be files of its folder. While it arrives they are its words.
  const paths = !!useContext(SessionContext) && rich && !streaming && plainPaths(text).length > 0;
  const canFast =
    !cited &&
    !paths &&
    !text.includes('$$') &&
    !rehypePlugins &&
    !origin &&
    (!uam || !UAM_NAME.test(text)) &&
    (streaming || !rich || !tally || !TALLY_WORD.test(text));
  const simple = canFast ? parseSimpleParagraph(text) : null;
  let content: ReactNode;
  if (simple) {
    content =
      simple.length === 1 && simple[0].kind === 'text' ? (
        <p>{simple[0].value}</p>
      ) : (
        <p>
          {simple.map((tok, i) =>
            tok.kind === 'text' ? (
              tok.value
            ) : tok.kind === 'code' ? (
              <InlineCode key={i} text={tok.value} />
            ) : (
              <MdStrong key={i}>{tok.value}</MdStrong>
            ),
          )}
        </p>
      );
  } else {
    content = renderUnifiedMarkdown(text, {
      breaks,
      streaming,
      first,
      tally,
      rich,
      uam,
      paths,
      origin,
      cited,
      rehypePlugins,
    });
  }
  return <MdContext.Provider value={source}>{content}</MdContext.Provider>;
});

/**
 * Markdown for untrusted provider text: no raw HTML by default, safe links only, images by path served
 * from the Task's directory (`SessionContext`) and no image from another origin. Completed
 * messages mount as one document. Streaming text uses top-level blocks so only the last block
 * is parsed again per delta; it keeps those boundaries after completion to retain DOM state.
 * `breaks` keeps single newlines as line breaks, for text the owner typed; provider text stays CommonMark.
 */
/**
 * `tally`: false for text a person wrote (a user message, a GitLab comment), whose counts get no test tally.
 * `rich`: false to show the text as typed, as for a user message: no rich blocks (`remarkRich`), outline, formulas,
 *   or file and subagent links in inline code.
 */
export function Markdown({
  text,
  streaming = false,
  breaks = false,
  tally = true,
  rich = true,
  uam = false,
  quiet = false,
  strong = false,
  size,
  rehypePlugins,
  className,
  after,
}: Readonly<{
  text: string;
  streaming?: boolean;
  breaks?: boolean;
  tally?: boolean;
  rich?: boolean;
  /** The conversation's prose: each "UAM" or "uam" gets the mark. */ uam?: boolean;
  /** Smaller and dim: the thoughts of the agent. */ quiet?: boolean;
  /** With the weight of a title: a question. */ strong?: boolean;
  /** `reading` for a message or an answer, which is read for long; `page` for a file or a plan, with real titles too. */ size?:
    | 'reading'
    | 'page';
  rehypePlugins?: Options['rehypePlugins'];
  className?: string;
  /** Inline content after the last block, on its last line when that block is a paragraph (a turn's sign-off). */ after?: ReactNode;
}>) {
  const [hasStreamed, setHasStreamed] = useState(streaming);
  if (streaming && !hasStreamed) setHasStreamed(true);
  const blocks = useMemo(() => (hasStreamed ? splitBlocks(text) : [text]), [text, hasStreamed]);
  const fileDemand = useFileDemand(text, streaming);
  // The outline needs the whole reply (a streamed one renders in blocks), and waits for it to finish like other rich blocks.
  const outline = useMemo(() => (streaming || !rich ? null : outlineOf(text)), [text, streaming, rich]);
  // Files named under one base name show the shortest tail that tells them apart.
  const tails = useMemo(() => {
    const found = rich ? replyTails(text) : null;
    return found?.size ? found : null;
  }, [text, rich]);
  // Every link above takes them: while the reply grows they are the same object until a tail is another.
  const [kept, setKept] = useState<FileTails | null>(tails);
  const same = kept === tails || (!!kept && !!tails && sameTails(kept, tails));
  if (!same) setKept(tails);
  const root = useRef<HTMLDivElement | null>(null);
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      root.current = element;
      return fileDemand(element);
    },
    [fileDemand],
  );
  // The index earns its space only when a section starts out of view: the reply, less the index, is taller than its pane.
  const [tall, setTall] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!outline || !element) return;
    const pane = scrollPane(element);
    const measure = () => {
      const box = element.querySelector<HTMLElement>('[data-outline]');
      const index = box ? box.offsetHeight - (box.querySelector('h1')?.offsetHeight ?? 0) : 0;
      setTall(element.offsetHeight - index > (pane?.clientHeight ?? window.innerHeight));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (pane) observer.observe(pane);
    return () => observer.disconnect();
  }, [outline]);
  const shown = tall ? outline : null;
  return (
    <OutlineContext.Provider value={shown}>
      <FileTailsContext.Provider value={same ? kept : tails}>
        <Prose
          ref={attach}
          compact={size !== 'page'}
          size={size ? 'large' : 'medium'}
          {...(strong ? { strong } : { quiet })}
          data-markdown=""
          className={className}
          onPointerOver={echoOver}
          onPointerLeave={echoLeave}
        >
          {shown && shown.title === null && <OutlineCard sections={shown.sections} />}
          {blocks.map((block, i) => (
            <MarkdownBlock
              key={i}
              text={block}
              streaming={streaming && i === blocks.length - 1}
              first={i === 0}
              breaks={breaks}
              tally={tally}
              rich={rich}
              uam={uam}
              large={!!size}
              rehypePlugins={rehypePlugins}
            />
          ))}
          {after}
        </Prose>
      </FileTailsContext.Provider>
    </OutlineContext.Provider>
  );
}
