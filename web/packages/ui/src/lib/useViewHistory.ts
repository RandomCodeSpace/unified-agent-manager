// The address of the page: Back and Forward go through the views, and a reload opens the same view again, also the draft
// of a new thread.
import { useEffect, useRef, type RefObject } from 'react';
import type { Meta } from '../api';
import type { State } from '../state';
import { hashNewTask, useHashRoute } from './useHashRoute';
import type { ViewOpeners } from './useViewOpeners';
import type { ViewState } from './useViewState';

export function useViewHistory({
  state,
  view: { shownAgent, settingsOpen, routinesFor, newTask, set },
  openers: { showSettings, showRoutines },
  pushView: pushViewRef,
  select,
  startTask,
  meta,
}: {
  state: State;
  view: ViewState;
  openers: ViewOpeners;
  /** Set by a move between views. */
  pushView: RefObject<boolean>;
  select: (id: string | null) => void;
  startTask: (projectId: string) => void;
  meta: Meta | null;
}) {
  useHashRoute({
    pushView: pushViewRef,
    selectedId: state.selectedId,
    shownAgent,
    settingsOpen,
    routinesFor,
    newTaskFor: newTask?.projectId ?? null,
    select,
    showSettings,
    showRoutines,
    startTask,
    setAgentView: set.setAgentView,
  });
  // A reload on a new Thread draft opens it again once the providers and Projects are known, in the same history entry.
  const draftOnLoad = useRef(hashNewTask());
  useEffect(() => {
    const projectId = draftOnLoad.current;
    if (!projectId || !meta || !state.loaded) return;
    draftOnLoad.current = null;
    if (!state.projects.some((p) => p.id === projectId)) return;
    startTask(projectId);
    pushViewRef.current = false;
  }, [meta, state.loaded, state.projects, startTask, pushViewRef]);
}
