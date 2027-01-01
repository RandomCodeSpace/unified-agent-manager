// The address of the page: Back and Forward go through the views, and a reload opens the same view again, also the draft
// of a new thread.
import { useEffect, useRef, type RefObject } from 'react';
import type { Meta } from '../api';
import { projectOfDraft } from './drafts';
import { usePage } from './page';
import { hashNewTask, useHashRoute } from './useHashRoute';
import type { ViewOpeners } from './useViewOpeners';
import { agentOf, type ViewState } from './useViewState';

export function useViewHistory({
  view: { page, agentView, newTask, set },
  openers: { showPage },
  pushView: pushViewRef,
  select,
  openDraft,
  meta,
}: {
  view: ViewState;
  openers: ViewOpeners;
  /** Set by a move between views. */
  pushView: RefObject<boolean>;
  select: (id: string | null) => void;
  openDraft: (place: string) => void;
  meta: Meta | null;
}) {
  const selectedId = usePage((s) => s.selectedId);
  const loaded = usePage((s) => s.loaded);
  const projects = usePage((s) => s.projects);
  useHashRoute({
    pushView: pushViewRef,
    selectedId,
    shownAgent: agentOf({ agentView }, selectedId),
    page,
    newTaskFor: newTask?.place ?? null,
    select,
    showPage,
    openDraft,
    setAgentView: set.setAgentView,
  });
  // A reload on a new Thread draft opens it again once the providers and Projects are known, in the same history entry.
  const draftOnLoad = useRef(hashNewTask());
  useEffect(() => {
    const place = draftOnLoad.current;
    if (!place || !meta || !loaded) return;
    draftOnLoad.current = null;
    if (!projects.some((p) => p.id === projectOfDraft(place))) return;
    openDraft(place);
    pushViewRef.current = false;
  }, [meta, loaded, projects, openDraft, pushViewRef]);
}
