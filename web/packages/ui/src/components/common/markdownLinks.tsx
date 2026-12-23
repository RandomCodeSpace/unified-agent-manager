import { Fragment, useContext, useMemo, type ReactNode } from 'react';
import { type ExtraProps } from 'react-markdown';
import { useApi } from '../../ApiContext';
import { cn } from '../../lib/cn';
import { gitLabWords, isGitLabCommitUrl, isGitLabProjectUrl, parseGitLabUrl } from '../../lib/gitlabRefs';
import { codeFile, decodePath, localPath, looksLikePath, tailOf, taskFile, hintPath } from '../../lib/filePaths';
import { certainFile, fileLabel, previewClick, tempFile } from '../../lib/preview';
import { TempRootContext, usePreview } from '../../lib/previewContext';
import { FileIcon } from '../FileIcon';
import { useFileDemand, useFileReference } from '../FileReferences';
import { GitLabItemsContext } from '../GitLabStrip';
import { InTableContext } from '../DataTable';
import { chipVariants } from '../ui/chip';
import {
  FileTailsContext,
  MdBaseContext,
  MdContext,
  SessionContext,
  SubagentLinkContext,
  WorkdirContext,
} from './codeBlock';
import { GitLabMark } from './status';

/** A temporary path is an explicit owner choice, never an image or discovery request. */
export function TempFileAction({
  file,
  children,
}: Readonly<{ file: { path: string; hash: string }; children?: ReactNode }>) {
  const preview = usePreview();
  return (
    <span className="inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 gap-y-1">
      {children}
      <button
        type="button"
        className="inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 rounded-xs text-left text-link underline decoration-link/40 underline-offset-2 hover:decoration-current transition-[scale] duration-100 active:scale-[0.97]"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          preview?.(
            {
              tempPath: file.path,
              hash: file.hash,
              name: file.path.split('/').pop() || file.path,
              description: file.path,
            },
            event.currentTarget,
          );
        }}
      >
        <span>Open temp file</span>
        <code className="break-all">{file.path}</code>
      </button>
    </span>
  );
}

/**
 * A compact resolved file label. The path remains the link's identity and accessible name; a
 * cited line (`#L12`) shows after the name, and a Markdown link's own words (`label`) replace
 * the name. An image the view route serves opens larger at once.
 */
/** A file name the preview opens as an image, larger at once. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg)$/i;

/**
 * A file's or folder's chip: 20px in its line, pressed over 24px (44px on a coarse pointer) through `after:`, so the line
 * keeps its height. Its fill is inline code's, so its edge shows and punctuation after it reads as set against it.
 */
const FILE_CHIP = cn(
  chipVariants(),
  'relative max-w-full min-w-0 bg-sunken px-1 align-middle text-file-link after:absolute after:inset-x-0 after:-inset-y-0.5 pointer-coarse:after:-inset-y-3',
);

/** The chip of a mention whose answer is to come: the link's box with the place of its icon, so nothing moves when it links. */
const WAITING_CHIP = cn(chipVariants(), 'max-w-full min-w-0 bg-sunken px-1 align-middle text-ink');

/** The tooltip's second line for a file that the Thread's worktree does not have; the panel says why. */
const FROM_PROJECT = "\nIn the project's folder";

/** A path in a table cell: its folder muted, and a line breaks only after a `/`, never inside a name ("review-" / "1201"). */
function TablePath({ path, name, line }: Readonly<{ path: string; name: string; line?: ReactNode }>) {
  const folders = path
    .slice(0, path.length - name.length)
    .split('/')
    .slice(0, -1);
  return (
    <>
      {folders.map((folder, i) => (
        <Fragment key={i}>
          <span className="whitespace-nowrap text-muted">{folder}/</span>
          <wbr />
        </Fragment>
      ))}
      <span className="whitespace-nowrap">
        {name}
        {line}
      </span>
    </>
  );
}

/** Without `url` the answer is still to come (`WAITING_CHIP`); `folder` then says that a folder is meant. */
function FileLink({
  path,
  url,
  hash = '',
  label: words,
  folder = false,
  fromProject = false,
}: Readonly<{
  path: string;
  url?: string;
  hash?: string;
  label?: string;
  folder?: boolean;
  fromProject?: boolean;
}>) {
  const preview = usePreview();
  // In a table the whole path shows in code, its folder muted, with no chip or icon: two README.md read apart, and a column of paths alike.
  const inTable = useContext(InTableContext);
  const label = fileLabel(path);
  // Two files under one name in a reply: each shows the shortest tail of its path that tells it apart.
  const tail = tailOf(useContext(FileTailsContext), label.path);
  const parent = tail && tail !== label.name ? tail.slice(0, tail.length - label.name.length) : '';
  const [, line, end] = /#L(\d+)(?:-L?(\d+))?$/.exec(hash) ?? [];
  // A cited range shows whole ("25-30"); the label names its first line, where the preview opens.
  const lines = end ? `${line}-${end}` : line;
  const image = IMAGE_FILE.test(path);
  const lineText = line && <span className="text-muted">:{lines}</span>;
  const title = (line ? `${label.path}:${lines}` : label.path) + (fromProject ? FROM_PROJECT : '');
  const name = (
    <span className="min-w-0 truncate">
      {words ?? (
        <>
          {parent && <span className="text-muted">{parent}</span>}
          {label.name}
          {folder && '/'}
          {lineText}
        </>
      )}
    </span>
  );
  if (!url)
    return (
      <span title={title} className={WAITING_CHIP}>
        <span aria-hidden="true" className="size-3.5 shrink-0" />
        {name}
      </span>
    );
  return (
    <a
      href={url + hash}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      aria-label={`Open ${label.path}${line ? ` at line ${line}` : ''}`}
      className={inTable ? 'md-file' : FILE_CHIP}
      onClick={(event) => {
        if (preview && previewClick(event)) {
          event.preventDefault();
          preview(
            {
              url: url + hash,
              name: label.name,
              description: label.path,
              path: label.path,
              frameable: true,
              image,
            },
            event.currentTarget,
          );
        }
      }}
    >
      {inTable ? (
        <code>{words ?? <TablePath path={label.path} name={label.name} line={lineText} />}</code>
      ) : (
        <>
          <FileIcon path={label.path} className="size-3.5" />
          {name}
        </>
      )}
    </a>
  );
}

/** A folder of the Task's folder: a chip like a file's, with the folder glyph, that lists the folder in the preview panel. */
function FolderLink({
  path,
  label: words,
  fromProject = false,
}: Readonly<{ path: string; label?: string; fromProject?: boolean }>) {
  const preview = usePreview();
  const name = path.split('/').pop() || path;
  return (
    <button
      type="button"
      title={path + (fromProject ? FROM_PROJECT : '')}
      aria-label={`Open folder ${path}`}
      className={FILE_CHIP}
      onClick={(event) => preview?.({ folder: path, name, description: path }, event.currentTarget)}
    >
      <FileIcon path={path} folder className="size-3.5" />
      <span className="min-w-0 truncate">{words ?? `${name}/`}</span>
    </button>
  );
}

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

/** Where a link goes: a Task file through the view route once it is known to exist, a web or mail address as it is, nothing otherwise. */
function linkTarget(
  api: ReturnType<typeof useApi>,
  href: string | undefined,
  file: ReturnType<typeof taskFile>,
  sessionId: string | undefined,
  exists: boolean,
): string | undefined {
  if (localPath(href)) return sessionId && file && exists ? api.viewFileUrl(sessionId, file.path) : undefined;
  return typeof href === 'string' && /^(https?:|mailto:)/i.test(href) ? href : undefined;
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
  const named = taskFile(href, workdir, base);
  const {
    eligible,
    waiting,
    exists,
    file: resolved,
    folder,
    fromProject,
  } = useFileReference(named?.path, undefined, !streaming);
  // A bare name opens the one file it means.
  const file = named && resolved ? { ...named, path: resolved } : named;
  const folderLink =
    folder && preview && file && !containsImage(node) ? (
      <FolderLink path={file.path} label={linkWords(node, href, file.path)} fromProject={fromProject} />
    ) : null;
  const temporary = !streaming && sessionId && preview ? tempFile(href, workdir, tempRoots) : null;
  if (temporary)
    return (
      <TempFileAction file={temporary}>
        <SubagentLinkContext.Provider value={null}>{children}</SubagentLinkContext.Provider>
      </TempFileAction>
    );
  if (
    href &&
    gitlab &&
    (parseGitLabUrl(href, gitlab.origin) ||
      isGitLabProjectUrl(href, gitlab.origin) ||
      isGitLabCommitUrl(href, gitlab.origin))
  )
    return <GitLabLink href={href} words={nodeText(node).trim()} />;
  const target = folder ? undefined : linkTarget(api, href, file, sessionId, exists);
  // A subagent's name inside a link stays text: a button inside a link is not valid.
  const inner = <SubagentLinkContext.Provider value={null}>{children}</SubagentLinkContext.Provider>;
  let link: ReactNode;
  if (folderLink) link = folderLink;
  else if (target && file && localPath(href) && !containsImage(node))
    link = (
      <FileLink
        path={file.path}
        url={target}
        hash={file.hash}
        label={linkWords(node, href, file.path)}
        fromProject={fromProject}
      />
    );
  else if (
    waiting &&
    preview &&
    sessionId &&
    named &&
    !containsImage(node) &&
    certainFile(localPath(href) ?? '', named.path)
  )
    link = (
      <FileLink
        path={named.path}
        hash={named.hash}
        label={linkWords(node, href, named.path)}
        folder={localPath(href)?.endsWith('/')}
      />
    );
  else if (target)
    link = (
      <a
        href={target + (localPath(href) && file ? file.hash : '')}
        rel="noopener noreferrer"
        target="_blank"
        onClick={(event) => {
          if (preview && file && localPath(href) && previewClick(event)) {
            event.preventDefault();
            preview(
              {
                url: target + file.hash,
                name: file.path.split('/').pop() || file.path,
                description: file.path,
                path: file.path,
                frameable: true,
              },
              event.currentTarget,
            );
          }
        }}
      >
        {inner}
      </a>
    );
  else link = inner;
  return localPath(href) ? (
    <span key={named?.path} data-file-reference={eligible ? named?.path : undefined}>
      {link}
    </span>
  ) : (
    <>{link}</>
  );
}

/**
 * Inline code that names a file of the Task's folder (`ai-news.html`, `out/report.html`)
 * opens it through the view route once the file is known to exist; when it does not, it is the
 * same plain code. Until then it has the link's box. Nothing is asked while its block is still streaming.
 */
export function InlineCode({ text, className }: Readonly<{ text: string; className?: string }>) {
  const api = useApi();
  const preview = usePreview();
  const tempRoots = useContext(TempRootContext);
  const sessionId = useContext(SessionContext);
  const workdir = useContext(WorkdirContext);
  const inTable = useContext(InTableContext);
  // The owner's own words are looked up as nothing, and a mention that is still arriving is not asked for yet.
  const { streaming, plain } = useContext(MdContext);
  const hintedPath = sessionId && !plain && !text.includes('/') ? hintPath(text, workdir ?? '') : undefined;
  let file: ReturnType<typeof codeFile> = null;
  if (sessionId && !plain) file = codeFile(text, workdir) ?? (hintedPath ? { path: hintedPath, hash: '' } : null);
  const {
    eligible,
    waiting,
    exists,
    file: resolved,
    folder,
    fromProject,
  } = useFileReference(file?.path, text, !streaming);
  // A bare name opens the one file it means.
  const target = resolved ?? file?.path;
  const url = sessionId && target ? api.viewFileUrl(sessionId, target) : undefined;
  const temporary =
    !streaming && !plain && sessionId && preview && text.startsWith('/')
      ? tempFile(text.split('/').map(encodeURIComponent).join('/'), workdir, tempRoots)
      : null;
  const subagent = useContext(SubagentLinkContext)?.(text, true);
  if (subagent && !plain) return subagent;
  if (temporary) return <TempFileAction file={temporary} />;
  // In a table a path that does not link (a deleted file) is drawn as the linked ones are, without the link's colour.
  const code = (
    <code className={className}>
      {inTable && file && !text.endsWith('/') ? <TablePath path={text} name={text.split('/').pop()!} /> : text}
    </code>
  );
  if (!file) return code;
  return (
    <span key={file?.path} data-file-reference={eligible ? file?.path : undefined}>
      {folder && preview && file ? (
        <FolderLink path={file.path} fromProject={fromProject} />
      ) : exists && !folder && url && file && target ? (
        <FileLink path={target} url={url} hash={file.hash} fromProject={fromProject} />
      ) : waiting && !inTable && preview && certainFile(text, file.path) ? (
        <FileLink path={file.path} hash={file.hash} folder={text.endsWith('/')} />
      ) : (
        code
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
