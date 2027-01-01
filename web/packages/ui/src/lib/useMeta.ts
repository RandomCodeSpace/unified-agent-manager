import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch } from 'react';
import { describeError, type ApiClient, type CustomModel, type Meta } from '../api';
import type { Auth } from '../state';
import { draftsWait } from './drafts';
import { filesWait } from './filesAway';
import { editing, FRAME_DIALOG, popupOpen } from './overlays';
import { usePage } from './page';
import { checkDue, decideUpdate, reloadOrOffer, type UpdateBlockers, type UpdateDecision } from './update';
import { increment } from './useEventStream';

const blockers = (): UpdateBlockers => ({
  draft: !!document.querySelector('[data-draft=""]') || editing() || filesWait() || draftsWait(),
  popup: popupOpen() || !!document.querySelector(FRAME_DIALOG),
});

/**
 * What the service offers (providers, models, capabilities) and its version: read once signed in, again on a Retry or
 * a change to the custom models, and checked again after a reconnect or when the page comes back into view. A newer
 * version reloads the page or, with unsent work on it, sets `updated`.
 */
export function useMeta({
  api,
  auth,
  customModels,
}: {
  api: ApiClient;
  auth: Auth;
  /** The custom models of Settings as one string, or null before the first snapshot. */ customModels: string | null;
}) {
  const [{ meta, metaError }, setCatalog] = useState<{ meta: Meta | null; metaError: string | null }>({
    meta: null,
    metaError: null,
  });
  const latestRead = useRef<Promise<Meta> | null>(null);
  // The service version this page loaded with, the time of the last version check, and whether a newer
  // version waits for a Reload.
  const loadedVersion = useRef<string | null>(null);
  const lastCheck = useRef(0);
  const [updated, setUpdated] = useState(false);

  // `metaAttempt` is a Retry after a failure, or a change to the custom models: they are part of the model lists. The
  // list is unknown until the first snapshot, which only shows what the first read already had.
  const [metaAttempt, setMetaAttempt] = useState(0);
  const [readModels, setReadModels] = useState(customModels);
  if (customModels !== readModels) {
    setReadModels(customModels);
    if (customModels !== null && readModels !== null) setMetaAttempt(increment);
  }
  // Settings changes and reconnects can overlap. Only the newest read owns the catalog and its error.
  const readMeta = useCallback(
    (keepCatalog: boolean) => {
      lastCheck.current = Date.now();
      const read = api.meta();
      latestRead.current = read;
      read
        .then((next) => {
          if (read === latestRead.current) setCatalog({ meta: next, metaError: null });
        })
        .catch((e: unknown) => {
          if (read !== latestRead.current) return;
          setCatalog((prev) => (keepCatalog && prev.meta ? prev : { meta: null, metaError: describeError(e) }));
        });
    },
    [api],
  );
  useEffect(() => {
    if (auth !== 'in') return;
    readMeta(false);
    return () => {
      latestRead.current = null;
    };
  }, [auth, metaAttempt, readMeta]);

  /**
   * A redeploy shows as the stream reconnecting, so the version is read again once the stream
   * is back; a page coming back into view (a phone that slept through it) reads it too, at most
   * once a minute. A failed read keeps the providers on screen.
   */
  const checkVersion = useCallback(
    (force: boolean) => {
      if (force || checkDue(lastCheck.current, Date.now())) readMeta(true);
    },
    [readMeta],
  );
  useEffect(() => {
    if (auth !== 'in') return;
    const onVisible = () => document.visibilityState === 'visible' && checkVersion(false);
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [auth, checkVersion]);
  // A new version applies itself when nothing would be lost (no draft, no popup); otherwise the
  // snackbar over the pane offers Reload and the next check tries again.
  const apply = useCallback((decision: UpdateDecision) => {
    if (decision === 'reload') window.location.reload();
    else if (decision === 'offer') setUpdated(true);
  }, []);
  useEffect(() => {
    const version = meta?.version;
    if (!version) return;
    loadedVersion.current ??= version;
    apply(decideUpdate(loadedVersion.current, version, blockers()));
  }, [meta, apply]);
  /**
   * A file of this page did not come. A service that answers has other files by now, also under the same version (a local
   * build), and the page gives way to them. Rejects when the service does not answer: a new page would show nothing.
   */
  const replacePage = useCallback(() => api.meta().then(() => apply(reloadOrOffer(blockers()))), [api, apply]);

  // A refresh with the catalogs on screen keeps them on a failure (checkVersion); without them it is a retry of the first read.
  const refreshMeta = useCallback(
    () => (meta ? checkVersion(true) : setMetaAttempt((n) => n + 1)),
    [meta, checkVersion],
  );
  return { meta, metaError, checkVersion, refreshMeta, updated, replacePage };
}

/** The same for the page: with the custom models of Settings, and `onCodeLost` for a press whose code did not come. */
export function useCatalog(api: ApiClient, auth: Auth, setNotice: Dispatch<string | null>) {
  const loaded = usePage((s) => s.loaded);
  // Any settings frame replaces the settings object: the custom models keep one array while their JSON is unchanged.
  const customModelsJSON = usePage((s) => JSON.stringify(s.settings.custom_models ?? []));
  const customModels = useMemo<readonly CustomModel[]>(() => JSON.parse(customModelsJSON), [customModelsJSON]);
  const { replacePage, ...catalog } = useMeta({ api, auth, customModels: loaded ? customModelsJSON : null });
  const onCodeLost = useCallback(() => {
    replacePage().catch((e: unknown) => setNotice(`Could not open this: ${describeError(e)}`));
  }, [replacePage, setNotice]);
  return { ...catalog, customModels, onCodeLost };
}
