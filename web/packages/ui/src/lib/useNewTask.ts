import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import {
  assistedUnavailable,
  provider,
  resolveTaskDefaults,
  type ApiClient,
  type Settings,
  type TaskDefaults,
} from '../api';
import type { FirstMessage } from '../components/Composer';
import type { StartIssue } from '../components/OpenIssues';
import { freePlace, projectOfDraft } from './drafts';
import { usePage, useStore } from './page';
import type { Creating } from './createThread';
import type { useCatalog } from './useMeta';
import type { useNoticeLine } from './useNoticeLine';
import type { PageCode } from './usePageCode';
import type { ViewState } from './useViewState';

/** A touch screen: focusing the composer would raise the keyboard over the conversation just opened. */
export const COARSE = '(pointer: coarse)';

/** A new Thread's draft: its Project, the settings it starts on, and `tick`, which refocuses its composer when New thread is chosen again. */
export interface NewTaskDraft {
  projectId: string;
  /** Where its text is kept (lib/drafts.ts `newTaskKey`). */
  place: string;
  /** Another number for another draft; the same one for a draft that goes to another Project. */
  page: number;
  defaults: TaskDefaults;
  tick: number;
  /** Its provider had not answered yet, so the defaults name no model; they are read again once it has. */
  unanswered?: boolean;
}

/**
 * A new Thread, from its draft to its first Send: `startTask` opens an empty draft for a Project and `openDraft` the one
 * that was left at a place; its composer takes focus, and `createTask` creates the Thread and sends the message when the draft is sent.
 */
export function useNewTask({
  api,
  catalog: { meta, metaError, refreshMeta },
  view: { newTask, viewOpen, set },
  select,
  noticeLine: { setNotice, setFirstSendNotice },
  code: { views },
}: {
  api: ApiClient;
  catalog: ReturnType<typeof useCatalog>;
  view: ViewState;
  select: (id: string | null) => void;
  noticeLine: ReturnType<typeof useNoticeLine>;
  /** The code of a Thread, once it is here. */
  code: PageCode;
}) {
  // The draft's pane can show: its composer takes the focus from then on.
  const paneReady = !!views;
  const { setNewTask } = set;
  const store = useStore();
  const { dispatch } = store;
  const newTaskTick = useRef(0);
  const shown = useRef(newTask);
  useLayoutEffect(() => {
    shown.current = newTask;
  }, [newTask]);
  // A draft opened before the provider list has loaded: it opens once that has, unless another view was opened meanwhile.
  const early = useRef<string | null>(null);
  const draftOf = useCallback(
    (settings: Settings) => {
      const defaults = resolveTaskDefaults(meta, settings.task_defaults, settings.hidden_models);
      if (!defaults) return null;
      const from = provider(meta, defaults.provider);
      // An Assisted default the provider cannot offer starts in Safe, never Allow all, and says so.
      const why = defaults.mode === 'assisted' ? assistedUnavailable(from) : '';
      return { defaults: why ? { ...defaults, mode: 'safe' as const } : defaults, why, unanswered: !!from?.starting };
    },
    [meta],
  );
  // One create per project at a time.
  const creating = useRef<Creating>(new Map());
  /**
   * The draft at `place` on the Task defaults of Settings, with its composer focused; no request until its first Send.
   * `moved`: the draft on the screen went there, with what was chosen for it.
   */
  const openDraft = useCallback(
    (place: string, moved = false) => {
      if (!meta && !metaError) {
        select(null);
        early.current = place;
        return;
      }
      const projectId = projectOfDraft(place);
      const { projects, settings } = store.now();
      const draft = projects.some((p) => p.id === projectId) && draftOf(settings);
      if (!draft) {
        setNotice(
          `Could not start a thread: ${meta ? 'No provider is available.' : 'The provider list has not loaded yet.'}`,
        );
        return;
      }
      select(null);
      const { defaults, why, unanswered } = draft;
      const tick = ++newTaskTick.current;
      const before = shown.current;
      const page = before && (moved || before.place === place) ? before.page : tick;
      setNewTask({ projectId, place, page, defaults, tick, unanswered });
      if (why) setNotice(`Assisted is unavailable (${why}), so this thread starts in Safe.`);
    },
    [store, draftOf, meta, metaError, select, setNotice, setNewTask],
  );
  /** New thread: an empty draft. One that was left stays in the list. */
  const startTask = useCallback((projectId: string) => openDraft(freePlace(projectId)), [openDraft]);
  useEffect(() => {
    const place = early.current;
    if (!place || (!meta && !metaError)) return;
    early.current = null;
    // Not over another view than Home.
    if (!store.now().selectedId && !viewOpen) openDraft(place);
  }, [store, meta, metaError, viewOpen, openDraft]);
  /** The settings while a draft waits for its provider, whose answer gives it the defaults of then. */
  const awaited = usePage((s) => (newTask?.unanswered ? s.settings : null));
  useEffect(() => {
    const draft = awaited && draftOf(awaited);
    if (draft && !draft.unanswered) setNewTask((d) => d && { ...d, defaults: draft.defaults, unanswered: false });
  }, [awaited, draftOf, setNewTask]);
  // Read at a press, so the Thread actions keep their identity (and the rows their renders) as Projects or Settings change.
  const latestOpenDraft = useRef(openDraft);
  useLayoutEffect(() => {
    latestOpenDraft.current = openDraft;
  }, [openDraft]);
  const draftTick = newTask?.tick;
  useEffect(() => {
    if (paneReady && draftTick !== undefined && !window.matchMedia(COARSE).matches)
      document.getElementById('composer-text')?.focus();
  }, [paneReady, draftTick]);

  /** Creates the Thread of the draft and sends its first message (lib/createThread.ts): its pane is here only with that code. */
  const createTask = useCallback(
    (...of: [projectId: string, first: FirstMessage, issue?: Parameters<StartIssue>[1]]): Promise<string> =>
      views!.createThread(
        {
          api,
          meta,
          refreshMeta,
          dispatch,
          select,
          setNotice,
          setFirstSendNotice,
          creating: creating.current,
          folder: store.now().projects.find((p) => p.id === of[0])?.branch,
        },
        ...of,
      ),
    [views, select, meta, api, refreshMeta, dispatch, setNotice, setFirstSendNotice, store],
  );
  return { startTask, openDraft, latestOpenDraft, createTask };
}
