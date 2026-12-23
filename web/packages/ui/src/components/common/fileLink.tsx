import { Fragment, useContext, useRef, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { cn } from '../../lib/cn';
import { tailOf } from '../../lib/filePaths';
import { fileLabel, previewClick } from '../../lib/preview';
import { usePreview, type PreviewTarget } from '../../lib/previewContext';
import { InTableContext } from '../DataTable';
import { FileIcon } from '../FileIcon';
import { chipVariants } from '../ui/chip';
import { Menu } from '../ui/menu';
import { FileTailsContext, SessionContext } from './codeBlock';

/** A file name the preview opens as an image, larger at once. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg)$/i;

/** A chip of 20px in its line, whose side padding is inline code's, so punctuation after it reads as set against it. */
const CHIP = cn(chipVariants(), 'max-w-full min-w-0 bg-sunken px-1 align-middle');

/**
 * A file's or folder's link: pressed over 24px (44px on a coarse pointer) through `after:`, so the line keeps its height.
 * Its fill is inline code's, so its edge shows.
 */
const LINK = cn(
  CHIP,
  'relative text-file-link after:absolute after:inset-x-0 after:-inset-y-0.5 pointer-coarse:after:-inset-y-3',
);

/** The tooltip's second line for a file that the Thread's worktree does not have; the panel says why. */
const FROM_PROJECT = "\nIn the project's folder";

/** A path in a table cell: its folder muted, and a line breaks only after a `/`, never inside a name ("review-" / "1201"). */
export function TablePath({ path, name, line }: Readonly<{ path: string; name: string; line?: ReactNode }>) {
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

/**
 * The one drawing of a file or folder that opens in the preview: in a reply, and wherever else a file is named. Its path is
 * its identity and accessible name; the name shows, with the lines that `hash` cites (`#L12`), or the words that a
 * Markdown link gives it (`label`).
 *
 * - `file` is a file of the Thread's folder, and `temp` one of the temporary folder, by its absolute path: only a click on
 *   it asks for its access.
 * - `folder` lists in the preview panel.
 * - `project` is the other Project whose folder has the file `path`.
 * - `matches` are the files that the name can mean: a click offers them.
 * - `waiting` is a mention whose answer is to come: the link's box with the place of its icon, so nothing moves when it
 *   links.
 */
export function FileLink({
  path,
  kind = 'file',
  matches,
  more = false,
  waiting = false,
  hash = '',
  label: words,
  fromProject = false,
  project,
}: Readonly<{
  path: string;
  kind?: 'file' | 'folder' | 'temp';
  matches?: readonly string[];
  /** There are other files of that name. */
  more?: boolean;
  waiting?: boolean;
  hash?: string;
  label?: ReactNode;
  fromProject?: boolean;
  project?: { id: string; name: string };
}>) {
  const api = useApi();
  const sessionId = useContext(SessionContext);
  const preview = usePreview();
  const trigger = useRef<HTMLButtonElement>(null);
  // In a table the whole path shows in code, its folder muted, with no chip or icon: two README.md read apart, and a column of paths alike.
  const inTable = useContext(InTableContext);
  const label = fileLabel(path);
  // Two files under one name in a reply: each shows the shortest tail of its path that tells it apart.
  const tail = tailOf(useContext(FileTailsContext), path);
  const parent = tail && tail !== label.name ? tail.slice(0, tail.length - label.name.length) : '';
  const [, line, end] = /#L(\d+)(?:-L?(\d+))?$/.exec(hash) ?? [];
  // A cited range shows whole ("25-30"); the label names its first line, where the preview opens.
  const lines = end ? `${line}-${end}` : line;
  const lineText = line && <span className="text-muted">:{lines}</span>;
  const title =
    (line ? `${path}:${lines}` : path) +
    (fromProject ? FROM_PROJECT : '') +
    (project ? `\nIn the project ${project.name}` : '');
  const open = (target: PreviewTarget, opener: HTMLElement) => preview?.(target, opener);

  if (kind === 'temp')
    return (
      <button
        type="button"
        className="inline-flex max-w-full flex-wrap items-baseline gap-x-1.5 rounded-xs text-left text-link underline decoration-link/40 underline-offset-2 hover:decoration-current transition-[scale] duration-100 active:scale-[0.97]"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          open({ tempPath: path, hash, name: label.name, description: path }, event.currentTarget);
        }}
      >
        <span>Open temp file</span>
        <code className="break-all">{path}</code>
      </button>
    );

  const folder = kind === 'folder';
  const content = (
    <>
      {waiting ? (
        <span aria-hidden="true" className="size-3.5 shrink-0" />
      ) : (
        <FileIcon path={path} folder={folder} className="size-3.5" />
      )}
      <span className="min-w-0 truncate">
        {words ?? (
          <>
            {!folder && parent && <span className="text-muted">{parent}</span>}
            {label.name}
            {folder && '/'}
            {lineText}
          </>
        )}
      </span>
    </>
  );
  if (waiting)
    return (
      <span title={title} className={cn(CHIP, 'text-ink')}>
        {content}
      </span>
    );
  if (folder)
    return (
      <button
        type="button"
        title={title}
        aria-label={`Open folder ${path}`}
        className={LINK}
        onClick={(event) => open({ folder: path, name: label.name, description: path }, event.currentTarget)}
      >
        {content}
      </button>
    );
  const viewUrl = (path: string) => api.viewFileUrl(sessionId!, path, { project: project?.id }) + hash;
  const openFile = (path: string, opener: HTMLElement) =>
    preview?.(
      {
        url: viewUrl(path),
        name: fileLabel(path).name,
        description: path,
        frameable: true,
        image: IMAGE_FILE.test(path),
        ...(project ? { badge: project.name, alone: true } : { path }),
      },
      opener,
    );
  if (matches)
    return (
      <Menu.Root modal={false}>
        <Menu.Trigger
          ref={trigger}
          title={`${more ? 'More than ' : ''}${matches.length} files have this name`}
          aria-label={`Open ${path}, one of ${more ? 'more than ' : ''}${matches.length} files`}
          className={LINK}
        >
          {content}
        </Menu.Trigger>
        <Menu.Content align="start">
          <Menu.Group>
            <Menu.Label>
              {more ? `The first ${matches.length} files with this name` : 'Files with this name'}
            </Menu.Label>
            <Menu.Actions
              items={matches.map((path) => ({
                key: path,
                label: path,
                icon: <FileIcon path={path} />,
                takesFocus: true,
                onSelect: () => trigger.current && openFile(path, trigger.current),
              }))}
            />
          </Menu.Group>
        </Menu.Content>
      </Menu.Root>
    );
  return (
    <a
      href={viewUrl(path)}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      aria-label={`Open ${path}${line ? ` at line ${line}` : ''}${project ? ` of the project ${project.name}` : ''}`}
      className={inTable ? 'md-file' : LINK}
      onClick={(event) => {
        if (!preview || !previewClick(event)) return;
        event.preventDefault();
        openFile(path, event.currentTarget);
      }}
    >
      {inTable ? <code>{words ?? <TablePath path={path} name={label.name} line={lineText} />}</code> : content}
    </a>
  );
}
