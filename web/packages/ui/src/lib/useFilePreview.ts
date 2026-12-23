import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { useApi } from '../ApiContext';
import { ApiError, describeError, type FileGrant } from '../api';
import { fileKey } from './panelTabs';
import { previewMetadata, PreviewOwner, type PreviewMetadata, type TextPreview } from './preview';
import type { PreviewTarget } from './previewContext';

/** What was read of a file. */
interface FileRead {
  key: string;
  grant?: FileGrant;
  file?: PreviewMetadata & Partial<TextPreview>;
  error?: string;
  /** The error is that there is no such file any more. */
  gone?: boolean;
  /** Counts the contents, so a framed page loads again too. */
  revision?: number;
  /** The count of edits it was read after. */
  edits?: number;
  reloading?: boolean;
}

/**
 * The body of one open file. It is read as the file comes to the front, which another tab hid, and again when `edits`
 * or `digest`, what Changes says of the file, moves; what is shown stays until the new read answers. A temporary file's
 * access ends when it leaves the front. A link to another line of the file reads nothing.
 */
export function useFilePreview(
  sessionId: string,
  target: PreviewTarget,
  active: boolean,
  { edits, digest }: { edits: number; digest?: string },
) {
  const api = useApi();
  const [requests] = useState(() => new PreviewOwner());
  const key = fileKey(target) + (target.published ? `/${target.published.version}` : '');
  const [stored, setStored] = useState<FileRead>({ key });
  const read = stored.key === key ? stored : { key };
  if (read !== stored) setStored(read);
  // Unknown until Changes is read, which changes nothing.
  const [moved, setMoved] = useState({ digest, n: 0 });
  if (digest !== undefined && digest !== moved.digest)
    setMoved({ digest, n: moved.digest === undefined ? moved.n : moved.n + 1 });
  const { grant } = read;
  const shown = useMemo<PreviewTarget>(
    () =>
      target.tempPath === undefined || !grant
        ? target
        : {
            url: grant.url + (target.hash ?? ''),
            name: grant.name,
            description: target.tempPath,
            frameable: true,
            temporary: true,
          },
    [target, grant],
  );

  const load = async (asked: boolean) => {
    // An image shows at once; one that is a file is asked for as well.
    if ((target.image && !target.file) || target.folder !== undefined) return;
    const controller = requests.start();
    const answer = (next: (was: FileRead) => Partial<FileRead>) => {
      if (requests.owns(controller))
        setStored((was) => (was.key === key ? { ...was, reloading: false, ...next(was) } : was));
    };
    try {
      let { url } = target;
      let metadata: PreviewMetadata | undefined;
      if (target.tempPath !== undefined) {
        const grant = await api.createFileGrant(sessionId, target.tempPath, controller.signal);
        if (!requests.retain(controller, () => api.revokeFileGrant(sessionId, grant.id))) return;
        answer(() => ({ grant }));
        url = grant.url;
        metadata = previewMetadata(new Headers({ 'Content-Type': grant.mime, 'Content-Length': String(grant.size) }));
      }
      const file = await api.filePreview(url!, controller.signal, metadata);
      answer((was) => {
        const same =
          was.file?.stamp === file.stamp &&
          was.file?.size === file.size &&
          was.file?.fromProject === file.fromProject &&
          was.edits === edits;
        return {
          file,
          error: undefined,
          gone: undefined,
          edits,
          revision: (was.revision ?? 0) + (same && !asked ? 0 : 1),
        };
      });
    } catch (error) {
      // What the reader has stays while the server cannot be reached, unless they asked to read it again.
      const status = error instanceof ApiError ? error.status : undefined;
      answer((was) =>
        was.file && status === 0 && !asked ? {} : { error: describeError(error), gone: status === 404 },
      );
    }
  };
  /** Reads the file again now, also a page that is the same. */
  const reload = () => {
    if (!target.url || target.image) return;
    setStored({ ...read, reloading: true });
    void load(true);
  };
  const open = useEffectEvent(() => void load(false));
  useEffect(() => {
    if (!active) return;
    open();
    return () => requests.stop();
  }, [key, active, edits, moved.n, requests]);
  return { selection: { ...read, target: shown }, reload };
}
