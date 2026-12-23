import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import type { Project, SpecFeature, SpecKitChoice } from '../../api';
import { specKitFor } from '../../lib/specKit';
import { useSettings } from '../common';
import type { ComposerTask } from './shared';

/** The features whose Build it the owner has put away, for this tab. */
const hidden = new Set<string>();

/**
 * Spec Kit on the composer: the choice for a Thread's first message, also when that did not go with its start, or Build
 * it once the Thread has written its tasks.
 */
export function useSpecKit(
  { session, newTask, answering, locked, live, waiting }: ComposerTask,
  { project, spec, kept }: { project?: Project; spec?: SpecFeature | null; kept?: SpecKitChoice },
) {
  const api = useApi();
  const settings = useSettings();
  const quiet = !live && !answering && !locked && !session.queue?.length && !session.subagents_running;
  const unused = !session.turn_timings?.length && !session.items?.some((it) => it.kind === 'user');
  const offered = newTask ? !!newTask.specKit : quiet && !waiting && unused && specKitFor(settings, project);
  const [choice, setChoice] = useState<SpecKitChoice | null>(kept ?? null);
  const [missing, setMissing] = useState(false);
  const id = newTask?.projectId ?? project?.id;
  useEffect(() => {
    if (!offered || !choice || !id) return;
    const controller = new AbortController();
    api.specKitStatus(id, controller.signal).then(
      (s) => setMissing(!s.specify && !s.ready),
      () => {}, // Said when the Thread starts.
    );
    return () => controller.abort();
  }, [api, offered, id, choice]);
  const key = `${session.id} ${spec?.folder}`;
  const [, redraw] = useState(0);
  return {
    offered,
    choice: offered ? choice : null,
    setChoice,
    missing,
    build: !newTask && quiet && spec?.build && !hidden.has(key) ? spec : null,
    hide: () => {
      hidden.add(key);
      redraw((n) => n + 1);
    },
  };
}
