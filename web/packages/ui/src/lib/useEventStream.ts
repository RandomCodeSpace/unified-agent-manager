import { useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import {
  UPDATE_EVENTS,
  isStatus,
  type ApiClient,
  type Aside,
  type SessionDetail,
  type SessionSummary,
  type SnapshotData,
  type ThreadData,
  type UpdateData,
} from '../api';
import { loggedIn, type Action, type Auth } from '../state';
import { forgetFiles } from './filesAway';
import { draftKey, forgetDraft, newTaskKey, staleDraftKeys, sweepsStale } from './drafts';
import { openEventStream } from './eventStream';
import { forgetArchive, retainArchive } from './historyArchive';
import { handleNotice, streamOpened, type Notice } from './notify';
import { sessionsUpdate } from './overlays';
import type { RecentTasks } from './recentTasks';
import { readJSON } from './storage';
import { keepAside, rereadAsides } from './asides';
import { backupEventsFor } from './backupEvents';
import { reviewKey, staleReviewKeys } from './reviewKeys';
import { forgetThread } from './kept';

/** An event stream with no snapshot after this long never answered (a proxy holding it, a stalled connection): it is reopened. */
const STREAM_STALL_MS = 20_000;

/** Streamed text and command output land at most this often (about four times a second); other frames at once. */
export const STREAM_BATCH_MS = 250;

/** Hoisted: the stream's retry timer sits five functions deep, and its updater would be a sixth. */
export const increment = (n: number) => n + 1;

/** The Thread or the Project of the draft `key` is gone: its draft goes with it, not at the next snapshot's sweep, and what else is stored of it (`others`). */
function dropDraft(key: string, ...others: string[]) {
  forgetDraft(key);
  forgetFiles(key);
  try {
    for (const one of [key, ...others]) localStorage.removeItem(one);
  } catch {
    // Storage unavailable: nothing to remove.
  }
}

/** What the Task list's storage sweep last covered: each reopened stream starts with a snapshot, and only a changed membership needs another full sweep. */
export type SweptMembership = { tasks: Set<string>; projects: Set<string> } | null;

/**
 * The service's event stream, one per page: it feeds the reducer, keeps this browser's caches, drafts and marks in step with what the service lists, follows the selected
 * Thread without reopening (watchEvents), and reopens itself after a stall or a lost connection. Returns the setter that reopens it.
 */
export function useEventStream({
  api,
  auth,
  selectedId,
  listed,
  dispatch,
  recentTasks,
  sweptMembership,
  confirmedDetail,
  checkVersion,
  markLooked,
  setAuth,
  setNotice,
  setFilter,
  FILTER_KEY,
  LOOKED_KEY,
}: {
  api: ApiClient;
  auth: Auth;
  selectedId: string | null;
  /** The Threads on screen now: a removed Project does not name its own. */
  listed: RefObject<readonly SessionSummary[]>;
  dispatch: Dispatch<Action>;
  recentTasks: RecentTasks;
  sweptMembership: RefObject<SweptMembership>;
  confirmedDetail: RefObject<SessionDetail | null>;
  checkVersion: (force: boolean) => void;
  markLooked: (id: string) => void;
  setAuth: Dispatch<SetStateAction<Auth>>;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setFilter: Dispatch<SetStateAction<string | null>>;
  FILTER_KEY: string;
  LOOKED_KEY: string;
}) {
  const [streamKey, setStreamKey] = useState(0);
  // Whether the stream has been down since it last opened.
  const wasDown = useRef(false);
  // The selected Thread, which the stream opens on and its frames are checked against; and the open stream's way to follow it.
  const selected = useRef(selectedId);
  const follow = useRef<(() => void) | null>(null);

  // A switch moves the open stream to the selected Thread; the workspace it carries is not sent again. Declared before the
  // stream's effect, so a stream opening on mount reads this selection. A layout effect, as the stream's below.
  useLayoutEffect(() => {
    selected.current = selectedId;
    follow.current?.();
  }, [selectedId]);

  // One EventSource at a time, opened on the selected Thread. Opened in a layout effect so the request
  // starts before the browser repaints the outgoing pane rather than waiting for passive effects after paint.
  useLayoutEffect(() => {
    if (auth !== 'in') return;
    const openedOn = selected.current;
    const es = openEventStream(api.eventsUrl(openedOn));
    let alive = true;
    let retry: number | undefined;
    // The stream's name from its latest snapshot (none from a service older than watchEvents), the Thread it follows or was
    // last asked to, and the count of watches sent, which orders them at the service.
    let name: string | undefined;
    let following = openedOn;
    let order = 0;
    let snapshotted = false;
    const followSelected = () => {
      const target = selected.current;
      // Before the first snapshot the stream's name is unknown: the snapshot calls this again.
      if (!alive || !snapshotted || target === following) return;
      // A service that cannot move a stream gets a new one on the selected Thread.
      if (!name) return setStreamKey(increment);
      following = target;
      const sent = name;
      api.watchEvents(sent, target, ++order).catch((err: unknown) => {
        // A newer snapshot (a reconnect) or watch took over; a closed stream is no longer this page's.
        if (!alive || sent !== name || following !== target) return;
        if (!isStatus(err, 404)) return setStreamKey(increment);
        // The Thread is gone (a stale link, one deleted elsewhere): dropped with a notice, as when a stream opens on it.
        if (!target || selected.current !== target) return;
        recentTasks.remove(target);
        forgetArchive(target);
        dispatch({ type: 'select', id: null });
        setNotice('That thread no longer exists.');
      });
    };
    follow.current = followSelected;
    // Opening a stream is a load; a retry after a failure keeps that failure on screen until the snapshot.
    // On normal thread switches `select` already set `connecting`, so this dispatch is a no-op.
    if (!wasDown.current) dispatch({ type: 'connection', status: 'connecting' });
    // A stream that never sends its snapshot would leave the load on screen for good: it is a lost connection, shown and reopened.
    const stalled = window.setTimeout(() => {
      if (!alive) return;
      es.close();
      sweptMembership.current = null;
      wasDown.current = true;
      dispatch({ type: 'connection', status: 'reconnecting' });
      setStreamKey(increment);
    }, STREAM_STALL_MS);
    es.onopen = () => {
      if (!alive) return;
      // The snapshot confirms this connection; opening TCP alone does not.
      if (wasDown.current) {
        wasDown.current = false;
        checkVersion(true);
      }
    };
    es.onerror = () => {
      if (!alive) return;
      // Missed removal events during a disconnect must not suppress the reconnect's cleanup.
      sweptMembership.current = null;
      wasDown.current = true;
      if (es.readyState !== EventSource.CLOSED) {
        dispatch({ type: 'connection', status: 'reconnecting' });
        return;
      }
      window.clearTimeout(stalled);
      // The browser gave up (non-200 response). A selected Task the service does not know (a stale
      // link, one deleted elsewhere) is dropped with a notice; otherwise re-check auth, then reopen.
      const later = () => {
        if (!alive) return;
        retry = window.setTimeout(() => {
          if (alive) setStreamKey(increment);
        }, 5000);
      };
      const reconnect = () => {
        if (!alive) return;
        dispatch({ type: 'connection', status: 'offline' });
        api
          .auth()
          .then((r) => {
            if (alive) {
              if (loggedIn(r)) later();
              else {
                recentTasks.clear();
                confirmedDetail.current = null;
                dispatch({ type: 'reset' });
                setAuth('out');
              }
            }
          })
          .catch(later);
      };
      const opened = selected.current;
      // The browser reconnected on the Thread this stream opened on, which a switch has left since: a new stream opens on the selected one.
      if (opened !== openedOn) return setStreamKey(increment);
      if (!opened) return reconnect();
      api.session(opened).then(reconnect, (err: unknown) => {
        if (!alive) return;
        if (!isStatus(err, 404)) return reconnect();
        recentTasks.remove(opened);
        forgetArchive(opened);
        dispatch({ type: 'select', id: null });
        setNotice('That thread no longer exists.');
        // No snapshot came on this stream: a new one opens on no Thread, with the Thread list.
        setStreamKey(increment);
      });
    };
    // Transcript updates wait for the next animation frame and land in one dispatch; any other
    // frame (and a snapshot) flushes them first, so the order on the wire is kept. Streamed text and
    // output land at most every STREAM_BATCH_MS: over a remote display each batch repaints the column,
    // so a reply grows in a few steps a second, and its last words come at once with the item that ends it.
    let queue: UpdateData[] = [];
    let frame = 0;
    let batch = 0;
    let flushed = 0;
    const flush = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(batch);
      frame = 0;
      batch = 0;
      if (!queue.length) return;
      flushed = performance.now();
      const data = queue;
      queue = [];
      dispatch({ type: 'updates', data });
    };
    es.addEventListener('snapshot', (e) => {
      if (!alive) return;
      window.clearTimeout(stalled);
      const data = JSON.parse((e as MessageEvent).data) as SnapshotData;
      flush();
      confirmedDetail.current = null;
      recentTasks.confirm(data);
      // Asides kept while the stream was down come with the next read.
      rereadAsides(api);
      // Open the Task as soon as its snapshot arrives; a transition would delay readiness.
      dispatch({ type: 'snapshot', data });
      setFilter((current) => {
        if (!current || data.projects.some((p) => p.id === current)) return current;
        localStorage.removeItem(FILTER_KEY);
        return null;
      });
      if (data.session && data.session.id === selected.current) markLooked(data.session.id);
      // A reconnect opens on the Thread the stream first opened on; a switch since then moves it on.
      snapshotted = true;
      name = data.stream;
      following = data.session?.id ?? null;
      followSelected();
      // This stream is new to the service: it learns again which Task this tab shows.
      streamOpened();
      if (!sweepsStale(data)) return;
      // Composer drafts of Tasks that no longer exist go with them.
      const taskIds = data.sessions.map((s) => s.id);
      const projectIds = data.projects.map((p) => p.id);
      const previous = sweptMembership.current;
      if (
        !previous ||
        previous.tasks.size !== taskIds.length ||
        previous.projects.size !== projectIds.length ||
        !taskIds.every((id) => previous.tasks.has(id)) ||
        !projectIds.every((id) => previous.projects.has(id))
      ) {
        // A failed sweep must retry even if the next snapshot lists the same IDs.
        sweptMembership.current = null;
        let swept = true;
        try {
          const storageKeys = Object.keys(localStorage);
          for (const key of staleDraftKeys(storageKeys, taskIds, projectIds)) localStorage.removeItem(key);
          for (const key of staleReviewKeys(storageKeys, taskIds)) localStorage.removeItem(key);
        } catch {
          // Storage unavailable: nothing to sweep.
          swept = false;
        }
        if (!retainArchive(taskIds)) swept = false;
        if (swept) sweptMembership.current = { tasks: new Set(taskIds), projects: new Set(projectIds) };
      }
      // So do their last-looked marks.
      const live = new Set(taskIds);
      try {
        const looked = readJSON<Record<string, string>>(LOOKED_KEY, {});
        if (!Object.keys(looked).every((id) => live.has(id)))
          localStorage.setItem(
            LOOKED_KEY,
            JSON.stringify(Object.fromEntries(Object.entries(looked).filter(([id]) => live.has(id)))),
          );
      } catch {
        // Storage unavailable: nothing to prune.
      }
    });
    // The Thread a watch moved the stream to: its detail, after every frame of the Thread it followed before.
    es.addEventListener('thread', (e) => {
      if (!alive) return;
      const data = JSON.parse((e as MessageEvent).data) as ThreadData;
      flush();
      confirmedDetail.current = null;
      if (data.session) recentTasks.remember(data.session);
      dispatch({ type: 'thread', data });
      if (data.session && data.session.id === selected.current) markLooked(data.session.id);
    });
    // An aside kept with the selected Task, from this page or another (AskAside).
    es.addEventListener('aside', (e) => {
      if (!alive) return;
      const data = JSON.parse((e as MessageEvent).data) as { session_id: string; aside: Aside };
      keepAside(api, data.session_id, data.aside);
    });
    // A backup's progress or the list changed: the open Backups page takes it (BackupsSettings).
    es.addEventListener('backups', (e) => {
      if (alive)
        backupEventsFor(api).dispatchEvent(
          new CustomEvent('backups', { detail: JSON.parse((e as MessageEvent).data) }),
        );
    });
    // A provider that was slow to start has answered: read what it offers.
    es.addEventListener('providers', () => {
      if (alive) checkVersion(true);
    });
    // A Task needs you or finished: a notification, when this browser asked for them (lib/notify.ts).
    es.addEventListener('notify', (e) => {
      if (alive) void handleNotice(JSON.parse((e as MessageEvent).data) as Notice);
    });
    for (const name of UPDATE_EVENTS) {
      es.addEventListener(name, (e) => {
        if (!alive) return;
        const data = { name, ...JSON.parse((e as MessageEvent).data) } as UpdateData;
        recentTasks.invalidate(data);
        if (data.name === 'session_removed' || data.name === 'project_removed') sweptMembership.current = null;
        if (data.name === 'session_removed') {
          forgetArchive(data.session_id);
          forgetThread(data.session_id);
          dropDraft(draftKey(data.session_id), reviewKey(data.session_id));
        }
        if (data.name === 'project_removed') {
          dropDraft(newTaskKey(data.project_id));
          for (const s of listed.current) if (s.project_id === data.project_id) forgetThread(s.id);
        }
        // A rewind may drop recorded events that cached archive pages still hold.
        if (data.name === 'session' && data.session.rewind) forgetArchive(data.session.id);
        // Invalidations precede React's commit. A click in between must not
        // put the old confirmed reference straight back into the cache.
        const current = confirmedDetail.current;
        if (
          current &&
          (((data.name === 'history' || data.name === 'items_trimmed' || data.name === 'session_removed') &&
            current.id === data.session_id) ||
            (data.name === 'project_removed' && current.project_id === data.project_id))
        )
          confirmedDetail.current = null;
        // A hidden tab gets no animation frames: apply at once there.
        if ((data.name === 'delta' || data.name === 'tool_output') && !document.hidden) {
          queue.push(data);
          if (!frame && !batch) {
            const wait = flushed + STREAM_BATCH_MS - performance.now();
            if (wait <= 0) frame = requestAnimationFrame(flush);
            else
              batch = window.setTimeout(() => {
                batch = 0;
                // Hidden since: no frame comes.
                if (document.hidden) flush();
                else frame ||= requestAnimationFrame(flush);
              }, wait);
          }
          return;
        }
        if (data.name === 'item' && !document.hidden) {
          queue.push(data);
          frame ||= requestAnimationFrame(flush);
          return;
        }
        flush();
        // Task row changes render in a transition; everything else commits at once.
        if (data.name === 'session' || data.name === 'session_removed')
          sessionsUpdate(() => dispatch({ type: 'update', data }));
        else dispatch({ type: 'update', data });
        if (data.name === 'project_removed') {
          setFilter((current) => {
            if (current !== data.project_id) return current;
            localStorage.removeItem(FILTER_KEY);
            return null;
          });
        }
        if (data.name === 'session' && data.session.id === selected.current) markLooked(data.session.id);
      });
    }
    return () => {
      alive = false;
      if (follow.current === followSelected) follow.current = null;
      es.close();
      window.clearTimeout(retry);
      window.clearTimeout(stalled);
      // Deltas still queued belong to this stream; the next one starts with a snapshot.
      cancelAnimationFrame(frame);
      window.clearTimeout(batch);
    };
  }, [
    auth,
    streamKey,
    markLooked,
    checkVersion,
    recentTasks,
    api,
    listed,
    FILTER_KEY,
    LOOKED_KEY,
    dispatch,
    setAuth,
    setNotice,
    setFilter,
    sweptMembership,
    confirmedDetail,
  ]);
  return setStreamKey;
}
