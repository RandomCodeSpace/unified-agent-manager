import { Fragment, createContext, useContext, useRef, type MouseEvent, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { cn } from '../../lib/cn';
import { tailOf } from '../../lib/filePaths';
import { fileLabel, previewClick } from '../../lib/preview';
import { usePreview } from '../../lib/previewContext';
import { InTableContext } from '../DataTable';
import { FileIcon } from '../FileIcon';
import { Menu } from '../ui/menu';
import { FileTailsContext, SessionContext } from './codeBlock';

/** A file name the preview opens as an image, larger at once. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg)$/i;

/**
 * The box of a file link: 23px high on the line's own baseline, so the line keeps its height, with the type, the height and
 * the side padding of inline code (index.css). When a mention links, only the icon and the colour come. A full stop still
 * fits behind one as wide as its line.
 */
const BOX =
  'inline-flex max-w-[calc(100%-1em)] min-w-0 items-baseline gap-1 rounded-xs px-1 font-mono text-[0.92em] leading-[23px]';

/** The link: pressed over 44px on a coarse pointer through `after:`. */
const LINK = cn(
  BOX,
  'relative cursor-pointer bg-fill text-left text-file-link transition-colors duration-100 forced-edge after:absolute after:inset-0 pointer-coarse:after:-inset-y-[10.5px]',
  'hover:bg-fill-strong focus-visible:bg-fill-strong active:bg-fill-press data-popup-open:bg-fill-strong',
);

/** The tooltip's second line for a file that the Thread's worktree does not have; the panel says why. */
const FROM_PROJECT = "\nIn the project's folder";

/** A path in a table cell: its folder muted, and a line breaks only after a `/`, never inside a name ("review-" / "1201"). */
export function TablePath({ path, name }: Readonly<{ path: string; name: string }>) {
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
      <span className="whitespace-nowrap">{name}</span>
    </>
  );
}

/** Hebrew, Arabic and the other scripts that run from right to left. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Where a long name is cut in two, the second part with its extension; 0 for one that stays whole. */
function middleOf(name: string): number {
  if (name.length < 16 || RIGHT_TO_LEFT.test(name)) return 0;
  const dot = name.lastIndexOf('.');
  const kept = dot > 0 ? Math.min(name.length - dot + 3, 14) : 5;
  if (name.length <= kept + 8) return 0;
  // Never inside a letter with its accent or an emoji.
  return graphemes.segment(name).containing(name.length - kept)?.index ?? 0;
}

/** A name on one line that is cut in its middle when it does not fit, so its extension stays; `before` stands muted before it. */
function Name({ before, name }: Readonly<{ before?: string; name: string }>) {
  const cut = middleOf(name);
  const muted = before && <span className="text-muted">{before}</span>;
  // The direction of a name is its own, whatever stands around it.
  if (!cut)
    return (
      <bdi className="min-w-0 truncate whitespace-pre">
        {muted}
        {name}
      </bdi>
    );
  return (
    <bdi className="flex min-w-0">
      <span className="min-w-0 truncate whitespace-pre">
        {muted}
        {name.slice(0, cut)}
      </span>
      <span className="shrink-0 whitespace-pre">{name.slice(cut)}</span>
    </bdi>
  );
}

/** Set inside a web link, which holds no control of its own. */
export const InLinkContext = createContext(false);

/** Opens a file of the Thread's folder, or that one file of another Project, in the preview. */
export function useOpenFile() {
  const api = useApi();
  const sessionId = useContext(SessionContext);
  const preview = usePreview();
  const url = (path: string, hash = '', project?: { id: string }) =>
    api.viewFileUrl(sessionId!, path, { project: project?.id }) + hash;
  const open =
    sessionId && preview
      ? (path: string, opener: HTMLElement, hash?: string, project?: { id: string; name: string }) =>
          preview(
            {
              url: url(path, hash, project),
              name: fileLabel(path).name,
              description: path,
              frameable: true,
              image: IMAGE_FILE.test(path),
              file: true,
              ...(project ? { badge: project.name, alone: true } : { path }),
            },
            opener,
          )
      : undefined;
  return { url, open };
}

/** Whether a click in a row landed on the file it names (`row`), which opens the file in place of the row's own action. */
export const onRowFile = (event: MouseEvent) =>
  (event.target as Element).closest?.('[data-row-file]') != null && previewClick(event);

/**
 * The one drawing of a file or folder that opens in the preview: a chip with its icon and its name, in a reply and wherever
 * else a file is named. Its whole path is in the tooltip and the accessible name. Two files under one name in a reply
 * show the shortest path that tells them apart, and the lines that `hash` cites (`#L12`) stand behind the name; a
 * Markdown link keeps its own words (`label`).
 *
 * - `file` is a file of the Thread's folder, and `temp` one of the temporary folder, by its absolute path: only a click on
 *   it asks for its access.
 * - `folder` lists in the preview panel.
 * - `project` is the other Project whose folder has the file `path`: its name stands before the file's. `written` is then
 *   the absolute path that names the file.
 * - `matches` are the files that the name can mean: a click offers them.
 * - `waiting` is a mention whose answer is to come: it reads as the code it is, with the place of its icon.
 * - `row` names the file inside a row that is itself the control (`onRowFile`).
 * - `onOpen` opens it in another way than the Thread's file view, and `title` then says what it opens.
 */
export function FileLink({
  path,
  written = path,
  kind = 'file',
  matches,
  more = false,
  waiting = false,
  row = false,
  hash = '',
  label: words,
  fromProject = false,
  project,
  onOpen,
  title: said,
  className,
}: Readonly<{
  path: string;
  written?: string;
  kind?: 'file' | 'folder' | 'temp';
  matches?: readonly string[];
  /** There are other files of that name. */
  more?: boolean;
  waiting?: boolean;
  row?: boolean;
  hash?: string;
  label?: ReactNode;
  fromProject?: boolean;
  project?: { id: string; name: string };
  onOpen?: (opener: HTMLElement) => void;
  title?: string;
  className?: string;
}>) {
  const file = useOpenFile();
  const preview = usePreview();
  const trigger = useRef<HTMLButtonElement>(null);
  // A cell is as wide as the name, so a column of files is read down and never cut.
  const inTable = useContext(InTableContext);
  const { name } = fileLabel(path);
  const folder = kind === 'folder';
  // Two files of one other Project are told apart by the folders in it; the Project itself is named already.
  const told = tailOf(useContext(FileTailsContext), project ? written : path);
  const tail = told && told.length > path.length ? path : told;
  const parent = tail && tail !== name ? tail.slice(0, tail.length - name.length) : '';
  const before = (project ? `${project.name} ` : '') + parent;
  const [, line, end] = /#L(\d+)(?:-L?(\d+))?$/.exec(hash) ?? [];
  // A cited range shows whole ("25-30"); the label names its first line, where the preview opens.
  const lines = end ? `${line}-${end}` : line;
  const title =
    said ??
    (line ? `${path}:${lines}` : path) +
      (fromProject ? FROM_PROJECT : '') +
      (project ? `\nIn the project ${project.name}` : '');
  const box = cn(waiting ? cn(BOX, 'bg-sunken text-ink') : LINK, inTable && 'min-w-max', className);

  const content = (
    <>
      <span aria-hidden="true" className="flex size-3.5 shrink-0 self-center">
        {!waiting && <FileIcon path={path} folder={folder} className="size-3.5" />}
      </span>
      {words === undefined ? (
        <Name before={before} name={name + (folder ? '/' : '')} />
      ) : (
        <span className="min-w-0 truncate font-sans">{words}</span>
      )}
      {words === undefined && line && <span className="shrink-0 text-muted">:{lines}</span>}
      {kind === 'temp' && <span className="shrink-0 font-sans text-meta leading-[inherit] text-muted">temporary</span>}
    </>
  );
  if (waiting)
    return (
      <span title={title} className={box}>
        {content}
      </span>
    );
  if (row)
    return (
      <span title={title} data-row-file={path} className={box}>
        <span aria-hidden="true" className="contents">
          {content}
        </span>
        <span className="sr-only">{path + (folder ? '/' : '')}</span>
      </span>
    );
  /** What a screen reader says: the words that show, what the link opens, and where that is. */
  const spoken = (what: string) =>
    (typeof words === 'string' ? `${words}, open ${what}` : `Open ${what}`) +
    (project ? ` of the project ${project.name}` : '') +
    (fromProject ? ", from the project's folder" : '');
  const button = (label: string, open: (opener: HTMLElement) => void) => (
    <button
      type="button"
      title={title}
      aria-label={label}
      className={box}
      onClick={(event) => {
        // A temporary image can stand inside a link of its own.
        event.preventDefault();
        event.stopPropagation();
        open(event.currentTarget);
      }}
    >
      {content}
    </button>
  );
  if (onOpen) return button(spoken(path), onOpen);
  if (kind === 'temp')
    return button(spoken(`temporary file ${path}`), (opener) =>
      preview?.({ tempPath: path, hash, name, description: path }, opener),
    );
  if (folder)
    return button(spoken(`folder ${path}`), (opener) => preview?.({ folder: path, name, description: path }, opener));

  if (matches)
    return (
      <Menu.Root modal={false}>
        <Menu.Trigger
          ref={trigger}
          title={`${more ? 'More than ' : ''}${matches.length} files have this name`}
          aria-label={`${spoken(path)}, one of ${more ? 'more than ' : ''}${matches.length} files`}
          className={box}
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
                onSelect: () => trigger.current && file.open?.(path, trigger.current, hash),
              }))}
            />
          </Menu.Group>
        </Menu.Content>
      </Menu.Root>
    );
  return (
    <a
      href={file.url(path, hash, project)}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      aria-label={spoken(path + (line ? ` at line ${line}` : ''))}
      className={box}
      onClick={(event) => {
        if (!file.open || !previewClick(event)) return;
        event.preventDefault();
        file.open(path, event.currentTarget, hash, project);
      }}
    >
      {content}
    </a>
  );
}
