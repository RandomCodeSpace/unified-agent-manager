import { Fragment, useContext, useMemo, type ReactNode } from 'react';
import { type ExtraProps } from 'react-markdown';
import { useApi } from '../../ApiContext';
import { cn } from '../../lib/cn';
import { gitLabWords, isGitLabCommitUrl, isGitLabProjectUrl, parseGitLabUrl } from '../../lib/gitlabRefs';
import { codeFile, decodePath, localPath, looksLikePath, outsideFile, taskFile, hintPath } from '../../lib/filePaths';
import { certainFile, previewClick, tempFile } from '../../lib/preview';
import { TempRootContext, usePreview } from '../../lib/previewContext';
import { useFileDemand, useFileReference } from '../FileReferences';
import { GitLabItemsContext } from '../GitLabStrip';
import { InTableContext } from '../DataTable';
import { MdBaseContext, MdContext, SessionContext, SubagentLinkContext, WorkdirContext, textOf } from './codeBlock';
import { FileLink, TablePath } from './fileLink';
import { GitLabMark } from './status';

/** The plain text of a hast element, as a link's words. */
function nodeText(node: ExtraProps['node']): string {
  return (
    node?.children
      .map((child) => (child.type === 'text' ? child.value : child.type === 'element' ? nodeText(child) : ''))
      .join('') ?? ''
  );
}

/** A link's words when they say more than its path does: not the path, its name, or the target as written. */
function linkWords(node: ExtraProps['node'], href: string | undefined, path: string): string | undefined {
  const words = nodeText(node).trim();
  const name = path.split('/').pop() ?? path;
  if (
    !words ||
    [href, path, name, decodePath(href ?? '', decodeURI)].includes(words) ||
    words.replace(/:\d+(?::\d+)?$/, '').endsWith(path) ||
    words.replace(/:\d+(?::\d+)?$/, '') === name
  )
    return undefined;
  return words;
}

function containsImage(node: ExtraProps['node']): boolean {
  return (
    !!node &&
    (node.tagName === 'img' || node.children.some((child) => child.type === 'element' && containsImage(child)))
  );
}

/** The longest piece of a GitLab link's words kept on one line. */
const WHOLE = 28;

/**
 * A link to an item of the Thread's GitLab project, or to the project or one of its commits: GitLab's mark, then the reply's own words, or
 * "MR !72" for a bare address. It opens GitLab in a new tab. A line never breaks between the mark and the first word, or
 * between a noun and its number ("pipeline #5", "MR !72"); a longer piece (an address, a SHA) wraps as text does.
 */

function GitLabLink({ href, words }: Readonly<{ href: string; words: string }>) {
  const gitlab = useContext(GitLabItemsContext);
  const ref = gitlab ? parseGitLabUrl(href, gitlab.origin) : null;
  const label = !words || /^https?:\/\//i.test(words) ? (ref ? gitLabWords(ref) : words) : words;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" data-gitlab-link="" title={href}>
      {label.split(/ (?![!#&]?\d)/).map((piece, i) => (
        <Fragment key={i}>
          {i > 0 && ' '}
          <span className={cn(piece.length <= WHOLE && 'whitespace-nowrap')}>
            {i === 0 && <GitLabMark className="mr-1" />}
            {piece}
          </span>
        </Fragment>
      ))}
    </a>
  );
}

/** Local available files preview on an ordinary click; modified clicks and web links stay native. */
export function MdLink({ href, children, node }: Readonly<{ href?: string; children?: ReactNode } & ExtraProps>) {
  const api = useApi();
  const preview = usePreview();
  const tempRoots = useContext(TempRootContext);
  const sessionId = useContext(SessionContext);
  const workdir = useContext(WorkdirContext);
  const base = useContext(MdBaseContext);
  const { streaming } = useContext(MdContext);
  const gitlab = useContext(GitLabItemsContext);
  const temporary = sessionId && preview ? tempFile(href, workdir, tempRoots) : null;
  const named = temporary ? null : (taskFile(href, workdir, base) ?? outsideFile(href, workdir));
  const { eligible, waiting, answer } = useFileReference(named?.path, undefined, !streaming);
  // A subagent's name inside a link stays text: a button inside a link is not valid.
  const inner = <SubagentLinkContext.Provider value={null}>{children}</SubagentLinkContext.Provider>;
  if (temporary) {
    // An image that links to a file stays the image, beside the file.
    const image = containsImage(node);
    const link = (
      <FileLink
        kind="temp"
        path={temporary.path}
        hash={temporary.hash}
        label={image ? undefined : linkWords(node, href, temporary.path)}
      />
    );
    return image ? (
      <>
        {inner} {link}
      </>
    ) : (
      link
    );
  }
  if (
    href &&
    gitlab &&
    (parseGitLabUrl(href, gitlab.origin) ||
      isGitLabProjectUrl(href, gitlab.origin) ||
      isGitLabCommitUrl(href, gitlab.origin))
  )
    return <GitLabLink href={href} words={nodeText(node).trim()} />;
  const local = localPath(href);
  if (!local)
    return typeof href === 'string' && /^(https?:|mailto:)/i.test(href) ? (
      <a href={href} rel="noopener noreferrer" target="_blank">
        {inner}
      </a>
    ) : (
      inner
    );
  let link: ReactNode = inner;
  if (named && sessionId && !containsImage(node)) {
    // A bare name opens the one file it means.
    const path = answer?.target ?? named.path;
    const asFolder = answer ? answer.kind === 'directory' : local.endsWith('/');
    if ((answer || (waiting && certainFile(local, named.path))) && (preview || !(asFolder || answer?.matches)))
      link = (
        <FileLink
          path={path}
          kind={asFolder ? 'folder' : 'file'}
          matches={answer?.matches}
          more={answer?.more}
          waiting={waiting}
          hash={named.hash}
          label={linkWords(node, href, path)}
          fromProject={!!answer?.from_project}
          project={answer?.project}
        />
      );
  } else if (named && sessionId && answer && answer.kind === 'file') {
    // An image that links to a file stays the image.
    const path = answer.target ?? named.path;
    const url = api.viewFileUrl(sessionId, path, { project: answer.project?.id }) + named.hash;
    link = (
      <a
        href={url}
        rel="noopener noreferrer"
        target="_blank"
        onClick={(event) => {
          if (!preview || !previewClick(event)) return;
          event.preventDefault();
          preview(
            {
              url,
              name: path.split('/').pop() || path,
              description: path,
              frameable: true,
              ...(answer.project ? { badge: answer.project.name, alone: true } : { path }),
            },
            event.currentTarget,
          );
        }}
      >
        {inner}
      </a>
    );
  }
  return (
    <span key={named?.path} data-file-reference={eligible ? named?.path : undefined}>
      {link}
    </span>
  );
}

/**
 * Inline code that names a file of the Task's folder (`ai-news.html`, `out/report.html`)
 * opens it through the view route once the file is known to exist; when it does not, it is the
 * same plain code. Until then it has the link's box. Nothing is asked while its block is still streaming.
 */
export function InlineCode({ text, className }: Readonly<{ text: string; className?: string }>) {
  const preview = usePreview();
  const tempRoots = useContext(TempRootContext);
  const sessionId = useContext(SessionContext);
  const workdir = useContext(WorkdirContext);
  const inTable = useContext(InTableContext);
  // The owner's own words are looked up as nothing, and a mention that is still arriving is not asked for yet.
  const { streaming, plain } = useContext(MdContext);
  const hintedPath = sessionId && !plain && !text.includes('/') ? hintPath(text, workdir ?? '') : undefined;
  const temporary =
    !plain && sessionId && preview && text.startsWith('/')
      ? tempFile(text.split('/').map(encodeURIComponent).join('/'), workdir, tempRoots)
      : null;
  let file: ReturnType<typeof codeFile> = null;
  if (sessionId && !plain && !temporary)
    file = codeFile(text, workdir, true) ?? (hintedPath ? { path: hintedPath, hash: '' } : null);
  const { eligible, waiting, answer } = useFileReference(file?.path, text, !streaming);
  const subagent = useContext(SubagentLinkContext)?.(text, true);
  if (subagent && !plain) return subagent;
  if (temporary) return <FileLink kind="temp" path={temporary.path} hash={temporary.hash} />;
  // In a table a path that does not link (a deleted file) breaks only after a "/", its folder muted.
  const code = (
    <code className={className}>
      {inTable && file && !text.endsWith('/') ? <TablePath path={text} name={text.split('/').pop()!} /> : text}
    </code>
  );
  if (!file) return code;
  const asFolder = answer ? answer.kind === 'directory' : text.endsWith('/');
  const linked = (answer || (waiting && certainFile(text, file.path))) && (preview || !(asFolder || answer?.matches));
  return (
    <span key={file.path} data-file-reference={eligible ? file.path : undefined}>
      {linked ? (
        // A bare name opens the one file it means.
        <FileLink
          path={answer?.target ?? file.path}
          kind={asFolder ? 'folder' : 'file'}
          matches={answer?.matches}
          more={answer?.more}
          waiting={waiting}
          hash={file.hash}
          fromProject={!!answer?.from_project}
          project={answer?.project}
        />
      ) : (
        code
      )}
    </span>
  );
}

/** A path in the reply's prose (`remarkPlainPaths`): a link when that exact file exists, and the words as written when not. */
export function PathText({ children }: Readonly<{ children?: ReactNode }>) {
  const text = textOf(children) ?? '';
  const workdir = useContext(WorkdirContext);
  const { streaming } = useContext(MdContext);
  const file = codeFile(text, workdir, true);
  const { eligible, waiting, answer } = useFileReference(file?.path, text, !streaming, true);
  if (!file) return text;
  return (
    <span key={file.path} data-file-reference={eligible ? file.path : undefined} data-exact="">
      {answer || (waiting && certainFile(text, file.path)) ? (
        <FileLink
          path={answer?.target ?? file.path}
          waiting={waiting}
          hash={file.hash}
          fromProject={!!answer?.from_project}
          project={answer?.project}
        />
      ) : (
        text
      )}
    </span>
  );
}

/** A path outside Markdown (a review note's `path:line`) that links as inline code would once the file is known to exist. */
export function FileRef({ text, className }: Readonly<{ text: string; className?: string }>) {
  const fileDemand = useFileDemand(text);
  return (
    <span ref={fileDemand} className="min-w-0">
      <InlineCode text={text} className={className} />
    </span>
  );
}

const FILE_MENTION = /`([^`\n]{1,300})`|\[([^\]\n]{1,300})\]\(([^)\s]{1,2048})\)/g;

/**
 * Text too large to parse as Markdown (a whole message of megabytes), shown as written: only
 * its inline code and links that name files become file links, as they would in Markdown.
 */
export function PlainText({ text, className }: Readonly<{ text: string; className?: string }>) {
  const fileDemand = useFileDemand(text);
  const parts = useMemo(() => {
    const out: ReactNode[] = [];
    let at = 0;
    for (const m of text.matchAll(FILE_MENTION)) {
      const file = m[1] !== undefined ? looksLikePath(m[1]) : !!localPath(m[3]);
      if (!file) continue;
      out.push(text.slice(at, m.index));
      out.push(
        m[1] !== undefined ? (
          <InlineCode key={m.index} text={m[1]} />
        ) : (
          // The node carries the link's own words, as Markdown would give them.
          <MdLink
            key={m.index}
            href={m[3]}
            node={{
              type: 'element',
              tagName: 'a',
              properties: { href: m[3] },
              children: [{ type: 'text', value: m[2] }],
            }}
          >
            {m[2]}
          </MdLink>
        ),
      );
      at = m.index + m[0].length;
    }
    out.push(text.slice(at));
    return out;
  }, [text]);
  return (
    <p ref={fileDemand} className={cn('break-words whitespace-pre-wrap', className)}>
      {parts}
    </p>
  );
}
