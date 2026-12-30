import { FileLink as NdFileLink, Menu, MenuGroup } from '@nodaic/ui';
import { Fragment, createContext, useContext, useRef, type MouseEvent } from 'react';
import { useApi } from '../../ApiContext';
import { tailOf } from '../../lib/filePaths';
import { fileLabel, previewClick } from '../../lib/preview';
import { usePreview } from '../../lib/previewContext';
import { FileIcon } from '../FileIcon';
import { ActionItems } from '../ui/actions';
import { FileTailsContext, SessionContext } from './codeBlock';

/** A file name the preview opens as an image, larger at once. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg)$/i;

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

/**
 * A file or folder that opens in the preview, as Nodaic's `FileLink`: its icon and its name, in a reply and wherever else a
 * file is named. Its whole path is in the tooltip and the accessible name. Two files under one name in a reply show the
 * shortest path that tells them apart, and the lines that `hash` cites (`#L12`) stand behind the name; a Markdown link
 * keeps its own words (`label`).
 *
 * - `file` is a file of the Thread's folder, and `temp` one of the temporary folder, by its absolute path: only a click on
 *   it asks for its access.
 * - `folder` lists in the preview panel.
 * - `project` is the other Project whose folder has the file `path`: its name stands before the file's. `written` is then
 *   the absolute path that names the file.
 * - `matches` are the files that the name can mean: a click offers them.
 * - `waiting` is a mention whose answer is to come: only the name, in the box of its link.
 * - `row` names the file inside a row that is itself the control.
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
  label,
  fromProject = false,
  project,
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
  label?: string;
  fromProject?: boolean;
  project?: { id: string; name: string };
}>) {
  const file = useOpenFile();
  const preview = usePreview();
  const trigger = useRef<HTMLButtonElement>(null);
  const { name } = fileLabel(path);
  const folder = kind === 'folder';
  // Two files of one other Project are told apart by the folders in it; the Project itself is named already.
  const told = tailOf(useContext(FileTailsContext), project ? written : path);
  const tail = told && told.length > path.length ? path : told;
  const [, line, end] = /#L(\d+)(?:-L?(\d+))?$/.exec(hash) ?? [];
  // A cited range shows whole ("25-30"); the label names its first line, where the preview opens.
  const lines = end ? `${line}-${end}` : line;
  const look = {
    path: (project ? `${project.name}/` : '') + (tail || name) + (folder ? '/' : ''),
    label,
    lines: label === undefined ? lines : undefined,
    note: kind === 'temp' ? 'temporary' : undefined,
    // Nodaic gives it the size that fits the words.
    icon: <FileIcon path={path} folder={folder} className="" />,
    title:
      (line ? `${path}:${lines}` : path) +
      (fromProject ? FROM_PROJECT : '') +
      (project ? `\nIn the project ${project.name}` : ''),
  };
  // With the address that it can get, it has the box of the link, so no word moves when the answer comes.
  if (waiting) return <NdFileLink waiting href={folder ? undefined : file.url(path, hash, project)} {...look} />;
  if (row)
    return (
      <span data-row-file={path} className="contents">
        <span aria-hidden="true" className="contents">
          <NdFileLink plain {...look} />
        </span>
        <span className="sr-only">{path + (folder ? '/' : '')}</span>
      </span>
    );
  /** What a screen reader says: the words that show, what the link opens, and where that is. */
  const spoken = (what: string) =>
    (label === undefined ? `Open ${what}` : `${label}, open ${what}`) +
    (project ? ` of the project ${project.name}` : '') +
    (fromProject ? ", from the project's folder" : '');
  const button = (what: string, open: (opener: HTMLElement) => void) => (
    <NdFileLink
      {...look}
      aria-label={spoken(what)}
      onClick={(event) => {
        // A temporary image can stand inside a link of its own.
        event.preventDefault();
        event.stopPropagation();
        open(event.currentTarget);
      }}
    />
  );
  if (kind === 'temp')
    return button(`temporary file ${path}`, (opener) =>
      preview?.({ tempPath: path, hash, name, description: path }, opener),
    );
  if (folder) return button(`folder ${path}`, (opener) => preview?.({ folder: path, name, description: path }, opener));

  if (matches)
    return (
      <Menu
        trigger={
          <NdFileLink
            {...look}
            ref={trigger}
            title={`${more ? 'More than ' : ''}${matches.length} files have this name`}
            aria-label={`${spoken(path)}, one of ${more ? 'more than ' : ''}${matches.length} files`}
          />
        }
      >
        <MenuGroup label={more ? `The first ${matches.length} files with this name` : 'Files with this name'}>
          <ActionItems
            items={matches.map((path) => ({
              key: path,
              label: path,
              icon: <FileIcon path={path} />,
              takesFocus: true,
              onSelect: () => trigger.current && file.open?.(path, trigger.current, hash),
            }))}
          />
        </MenuGroup>
      </Menu>
    );
  return (
    <NdFileLink
      {...look}
      href={file.url(path, hash, project)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={spoken(path + (line ? ` at line ${line}` : ''))}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (!file.open || !previewClick(event)) return;
        event.preventDefault();
        file.open(path, event.currentTarget, hash, project);
      }}
    />
  );
}
