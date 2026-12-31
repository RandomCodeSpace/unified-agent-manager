// The address of the page: Back and Forward go through the views, and a reload opens the same view again, also the draft
// of a new thread.
import { useEffect, useRef, type RefObject } from 'react';
import type { Meta } from '../api';
import { usePage } from './page';
import { hashNewTask, useHashRoute } from './useHashRoute';
import type { ViewOpeners } from './useViewOpeners';
import { agentOf, type ViewState } from './useViewState';

export function useViewHistory({
  view: { agentView, settingsOpen, settingsAt, usageOpen, routinesFor, projectPage, newTask, set },
  openers: { showSettings, openUsage, showRoutines, showProject },
  pushView: pushViewRef,
  select,
  startTask,
  meta,
}: {
  view: ViewState;
  openers: ViewOpeners;
  /** Set by a move between views. */
  pushView: RefObject<boolean>;
  select: (id: string | null) => void;
  startTask: (projectId: string) => void;
  meta: Meta | null;
}) {
  const selectedId = usePage((s) => s.selectedId);
  const loaded = usePage((s) => s.loaded);
  const projects = usePage((s) => s.projects);
  useHashRoute({
    pushView: pushViewRef,
    selectedId,
    shownAgent: agentOf({ agentView }, selectedId),
    settingsPage: settingsOpen ? settingsAt.page : null,
    usageOpen,
    routinesFor,
    projectPage,
    newTaskFor: newTask?.projectId ?? null,
    select,
    showSettings,
    openUsage,
    showRoutines,
    showProject,
    startTask,
    setAgentView: set.setAgentView,
  });
  // A reload on a new Thread draft opens it again once the providers and Projects are known, in the same history entry.
  const draftOnLoad = useRef(hashNewTask());
  useEffect(() => {
    const projectId = draftOnLoad.current;
    if (!projectId || !meta || !loaded) return;
    draftOnLoad.current = null;
    if (!projects.some((p) => p.id === projectId)) return;
    startTask(projectId);
    pushViewRef.current = false;
  }, [meta, loaded, projects, startTask, pushViewRef]);
}
