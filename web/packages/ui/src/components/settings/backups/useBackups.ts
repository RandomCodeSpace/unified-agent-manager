import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useApi } from '../../../ApiContext';
import { describeError, type Backups } from '../../../api';
import { backupEventsFor, backupsEvent, jobActive, mergeBackups, RESTART_WAIT_MS } from '../../../lib/backups';
import { useApp } from '../../common';
import { focusRow } from './parts';

/**
 * The Backups page's data: read when it is `enabled`, kept in step by the event stream, and by reads while a restore
 * restarts UAM; the backup whose import preview is open; and where the focus goes as that closes.
 */
export function useBackups(enabled: boolean) {
  const api = useApi();
  const { refreshMeta } = useApp();
  const [data, setData] = useState<Backups | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; name: string } | null>(null);
  const [stalled, setStalled] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const [reload, setReload] = useState(0);
  // Another service (a connected instance) starts afresh: nothing of the last one's list, preview or wait stays.
  const [forApi, setForApi] = useState(api);
  if (forApi !== api) {
    setForApi(api);
    setData(null);
    setLoadError(null);
    setPreview(null);
    setStalled(false);
    setGaveUp(false);
  }
  // Every read and applied frame takes a number; a read answered after a newer one is dropped.
  const seq = useRef(0);
  // The last SSE frame's own `seq`: an older frame is dropped. A read resets it (a restarted service counts anew).
  const frameSeq = useRef(0);
  // The page as last rendered, for the event listener: a frame merges into it, or a read fetches it first.
  const current = useRef<Backups | null>(null);
  useEffect(() => {
    current.current = data;
  });
  // Where focus goes when the preview closes: the row it was opened from, or the running restore.
  const returnTo = useRef<string | null>(null);

  const apply = useCallback((next: Backups) => {
    seq.current++;
    frameSeq.current = 0;
    setData(next);
    setLoadError(null);
  }, []);

  /** Reads the page; `quiet` leaves a failure unsaid (the service is restarting). */
  const refresh = useCallback(
    (quiet = false) => {
      const mine = ++seq.current;
      return api.backups().then(
        (next) => {
          if (mine !== seq.current) return;
          frameSeq.current = 0;
          setData(next);
          setLoadError(null);
        },
        (e: unknown) => {
          if (mine === seq.current && !quiet) setLoadError(describeError(e));
        },
      );
    },
    [api],
  );

  useEffect(() => {
    if (!enabled) return;
    // Starting a read; a new effect's read is newer than any still out from the last one.
    void refresh();
    const target = backupEventsFor(api);
    const onEvent = (e: Event) => {
      const frame = backupsEvent((e as CustomEvent).detail);
      if (!frame || !current.current) {
        void refresh();
        return;
      }
      if (frame.seq <= frameSeq.current) return;
      frameSeq.current = frame.seq;
      seq.current++;
      setData((d) => d && mergeBackups(d, frame));
    };
    target.addEventListener('backups', onEvent);
    return () => target.removeEventListener('backups', onEvent);
  }, [api, enabled, refresh, reload]);

  // A restore under way: the stream goes with the old process, so the page is read every 2 s until the job is gone.
  const restoring = data?.running?.kind === 'restore' && jobActive(data.running);
  useEffect(() => {
    if (!restoring || gaveUp) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started > RESTART_WAIT_MS) setStalled(true);
      void refresh(true);
    }, 2000);
    return () => clearInterval(timer);
  }, [restoring, gaveUp, refresh]);
  // Once it has gone, the wait is over and the catalogs (Copilot's sign-in) are read again.
  const [wasRestoring, setWasRestoring] = useState(false);
  if (restoring !== wasRestoring) {
    setWasRestoring(restoring);
    if (!restoring) {
      setStalled(false);
      setGaveUp(false);
    }
  }
  const readCatalogs = useEffectEvent(refreshMeta);
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current && !restoring) readCatalogs();
    ran.current = restoring;
  }, [restoring]);

  useEffect(() => {
    if (preview || !returnTo.current) return;
    const to = returnTo.current;
    returnTo.current = null;
    focusRow(to);
  }, [preview]);

  async function startRestore(run: () => Promise<unknown>) {
    await run();
    returnTo.current = 'running';
    setPreview(null);
    void refresh();
  }

  function openPreview(item: { id: string; name: string }) {
    returnTo.current = item.id;
    setPreview({ id: item.id, name: item.name });
  }

  return {
    data,
    loadError,
    retry: () => setReload((n) => n + 1),
    refresh,
    apply,
    /** A restore runs, or UAM restarts onto it. */
    restoring,
    /** UAM has not come back from a restore in time, and the owner still waits. */
    stalled: stalled && !gaveUp,
    stopWaiting: () => setGaveUp(true),
    preview,
    openPreview,
    closePreview: () => setPreview(null),
    startRestore,
  };
}
