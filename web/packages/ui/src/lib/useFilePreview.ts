import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useApi } from '../ApiContext';
import { ApiError, describeError, subscribeAuthLoss } from '../api';
import { previewMetadata, PreviewOwner, type PreviewMetadata, type TextPreview } from './preview';
import type { OpenPreview, PreviewTarget } from './previewContext';

export interface PreviewSelection {
  owner: object;
  target: PreviewTarget;
  file?: PreviewMetadata & Partial<TextPreview>;
  error?: string;
  /** The error is that there is no such file any more. */
  gone?: boolean;
  /** Counts reloads, so a framed page loads again too. */
  revision?: number;
  reloading?: boolean;
}

const failure = (error: unknown) => ({
  error: describeError(error),
  gone: error instanceof ApiError && error.status === 404,
});

/** The selected task owns one request and body; replacing or disposing it aborts both. */
export function useFilePreview(
  sessionId: string,
  lifetime: string,
  active: boolean,
  onOpen: () => void,
  fallback: RefObject<HTMLElement | null>,
) {
  const api = useApi();
  const owner = useMemo(
    () => ({ sessionId, lifetime, active, requests: new PreviewOwner() }),
    [sessionId, lifetime, active],
  );
  const openerRef = useRef<HTMLElement | null>(null);
  const [selection, setSelection] = useState<PreviewSelection | null>(null);
  // A hidden/inactive task must release its last decoded body, not merely stop drawing it.
  if (selection && selection.owner !== owner) setSelection(null);
  const close = useCallback(
    (restoreFocus = true) => {
      const opener = openerRef.current;
      openerRef.current = null;
      owner.requests.stop();
      setSelection(null);
      if (restoreFocus && opener) {
        if (opener.isConnected) opener.focus({ preventScroll: true });
        else fallback.current?.focus({ preventScroll: true });
      }
    },
    [owner, fallback],
  );
  useLayoutEffect(() => {
    const unsubscribe = subscribeAuthLoss(() => close(false));
    return () => {
      unsubscribe();
      owner.requests.stop();
      openerRef.current = null;
    };
  }, [owner, close]);
  const open = useCallback<OpenPreview>(
    (target, opener) => {
      if (!active) return;
      const controller = owner.requests.start();
      openerRef.current = opener;
      onOpen();
      let next: PreviewSelection = { owner, target };
      setSelection(next);
      // A file's image shows at once, and is asked for as well: only that tells that it is gone.
      if ((target.image && !target.frameable) || target.folder !== undefined) return;
      const load = async () => {
        let metadata: PreviewMetadata | undefined;
        if (target.tempPath !== undefined) {
          const grant = await api.createFileGrant(sessionId, target.tempPath, controller.signal);
          if (!owner.requests.retain(controller, () => api.revokeFileGrant(sessionId, grant.id))) return;
          next = {
            owner,
            target: {
              url: grant.url + (target.hash ?? ''),
              name: grant.name,
              description: target.tempPath,
              frameable: true,
              temporary: true,
            },
          };
          setSelection(next);
          metadata = previewMetadata(new Headers({ 'Content-Type': grant.mime, 'Content-Length': String(grant.size) }));
        }
        if (!next.target.url) return;
        const file = await api.filePreview(next.target.url, controller.signal, metadata);
        if (owner.requests.owns(controller)) setSelection({ ...next, file });
      };
      void load().catch((error) => {
        if (owner.requests.owns(controller)) setSelection({ ...next, ...failure(error) });
      });
    },
    [active, owner, onOpen, api, sessionId],
  );
  // Reads the file again in place: what is shown stays until the new read answers.
  const reload = useCallback(() => {
    const current = selection;
    if (
      !current ||
      current.owner !== owner ||
      !current.target.url ||
      current.target.image ||
      current.target.temporary ||
      current.target.tempPath !== undefined
    )
      return;
    const controller = owner.requests.start();
    const revision = (current.revision ?? 0) + 1;
    setSelection({ ...current, reloading: true });
    api.filePreview(current.target.url, controller.signal).then(
      (file) => {
        if (owner.requests.owns(controller))
          setSelection({ ...current, file, error: undefined, gone: undefined, revision, reloading: false });
      },
      (error) => {
        if (owner.requests.owns(controller))
          setSelection({ ...current, ...failure(error), revision, reloading: false });
      },
    );
  }, [selection, owner, api]);
  return { open, close, reload, selection: active && selection?.owner === owner ? selection : null };
}
