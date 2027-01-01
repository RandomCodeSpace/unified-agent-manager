import { FileLink as NdFileLink } from '@nodaic/ui';
import { useContext, type MouseEvent } from 'react';
import { useApi } from '../../ApiContext';
import { fileLabel, previewClick } from '../../lib/preview';
import { usePreview } from '../../lib/previewContext';
import { FileIcon } from '../FileIcon';
import { SessionContext } from './codeBlock';

/** A file name the preview opens as an image, larger at once. */
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|svg)$/i;

/** Opens a file of the Thread's folder in the preview. */
export function useOpenFile() {
  const api = useApi();
  const sessionId = useContext(SessionContext);
  const preview = usePreview();
  const url = (path: string) => api.viewFileUrl(sessionId!, path);
  const open =
    sessionId && preview
      ? (path: string, opener?: HTMLElement) =>
          preview(
            {
              url: url(path),
              name: fileLabel(path).name,
              description: path,
              frameable: true,
              image: IMAGE_FILE.test(path),
              file: true,
              path,
            },
            opener,
          )
      : undefined;
  return { url, open };
}

/** A file or folder, inside a row that is itself the control: its icon and its name, and its whole path for a screen reader. */
export function FileName({ path, folder = false }: Readonly<{ path: string; folder?: boolean }>) {
  return (
    <span data-row-file={path} className="contents">
      <span aria-hidden="true" className="contents">
        <NdFileLink
          plain
          path={fileLabel(path).name + (folder ? '/' : '')}
          // Nodaic gives it the size that fits the words.
          icon={<FileIcon path={path} folder={folder} className="" />}
          title={path}
        />
      </span>
      <span className="sr-only">{path + (folder ? '/' : '')}</span>
    </span>
  );
}

/** A file that opens in the preview: its icon and its name, and its whole path in the tooltip and the accessible name. */
export function FileLink({ path }: Readonly<{ path: string }>) {
  const file = useOpenFile();
  return (
    <NdFileLink
      path={fileLabel(path).name}
      icon={<FileIcon path={path} className="" />}
      title={path}
      href={file.url(path)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open ${path}`}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => {
        if (!file.open || !previewClick(event)) return;
        event.preventDefault();
        file.open(path, event.currentTarget);
      }}
    />
  );
}
