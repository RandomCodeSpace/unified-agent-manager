// What the owner chose for a new Thread (permissions, model, place, agent), kept with its draft per Project
// (`uam.start.<projectId>`). Without it, a reload keeps the words and starts them with other permissions.
import {
  assistedUnavailable,
  provider,
  type Meta,
  type SessionSummary,
  type TaskDefaults,
  type ThreadPlace,
} from '../api';
import { START_PREFIX, hasNewDraft } from './drafts';
import { readJSON, writeJSON } from './storage';

const CHOICES = ['mode', 'model', 'effort', 'context_size', 'agent', 'output_style', 'skills', 'budget'] as const;
type Chosen = Partial<Pick<SessionSummary, (typeof CHOICES)[number]>>;
interface Start {
  /** Only what is not the default. */
  chosen?: Chosen;
  place?: ThreadPlace;
}

const startOf = (projectId: string): Start =>
  (hasNewDraft(projectId) && readJSON<Start | null>(START_PREFIX + projectId, null)) || {};

export function forgetStart(projectId: string) {
  try {
    localStorage.removeItem(START_PREFIX + projectId);
  } catch {
    // Storage unavailable: it has nothing.
  }
}

/** The choices of a draft that can still be had; the defaults stand for the others. */
export function keptChoices(projectId: string, defaults: TaskDefaults, meta: Meta | null): Chosen {
  const chosen = { ...startOf(projectId).chosen };
  const from = provider(meta, defaults.provider);
  if (chosen.mode === 'assisted' && assistedUnavailable(from)) chosen.mode = 'safe';
  if (chosen.model !== undefined && !from?.models?.some((m) => m.id === chosen.model)) {
    delete chosen.model;
    delete chosen.effort;
    delete chosen.context_size;
  }
  return chosen;
}
export const keptPlace = (projectId: string): ThreadPlace | null => startOf(projectId).place ?? null;

export function keepStart(projectId: string, session: Chosen, defaults: TaskDefaults, place: ThreadPlace | null) {
  const plain: Chosen = {
    mode: defaults.mode,
    model: defaults.model,
    effort: defaults.effort,
    context_size: defaults.context_size,
  };
  const names = CHOICES.filter((name) => session[name] !== undefined && session[name] !== plain[name]);
  const chosen = Object.fromEntries(names.map((name) => [name, session[name]]));
  // An effort and a context size belong to their model.
  if ('effort' in chosen || 'context_size' in chosen) chosen.model = session.model;
  if (!names.length && !place) return forgetStart(projectId);
  writeJSON(START_PREFIX + projectId, { chosen, ...(place && { place }) });
}
