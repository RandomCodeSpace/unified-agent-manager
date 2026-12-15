// A composer draft kept per Task in localStorage (`uam.draft.<id>`), so switching Tasks or
// reloading keeps what was typed; a new Task's, which has no id until its first Send, per
// Project (`uam.draft.new.<projectId>`). Rules, and the Tasks deleted while this page is open;
// the Composer owns the storage calls.

import type { Model, PromptSettings, TaskSettings } from '../api';
import type { Kind } from './attachments';

export const DRAFT_PREFIX = 'uam.draft.';
const NEW_PREFIX = `${DRAFT_PREFIX}new.`;

export const draftKey = (taskId: string): string => `${DRAFT_PREFIX}${taskId}`;
export const newTaskKey = (projectId: string): string => `${NEW_PREFIX}${projectId}`;

// A composer still open on a deleted Task writes its draft as it closes; that write must not
// bring the deleted Task's draft back.
const forgotten = new Set<string>();
export function forgetDraft(taskId: string): void {
  forgotten.add(draftKey(taskId));
}
export const draftForgotten = (key: string): boolean => forgotten.has(key);

/** A finished upload: its stored id is enough to send it again after a reload. */
export interface DraftAttachment {
  id: string;
  name: string;
  size: number;
  kind: Kind;
}

export interface Draft {
  text: string;
  files: string[];
  attachments: DraftAttachment[];
  settings?: PromptSettings;
}

const KINDS: ReadonlySet<string> = new Set(['image', 'pdf', 'text', 'file']);

export const draftEmpty = (d: Draft): boolean =>
  !d.text.trim() && d.files.length === 0 && d.attachments.length === 0 && !d.settings;

/** The stored form, or null when there is nothing worth keeping (the key goes). */
export function serializeDraft(d: Draft): string | null {
  return draftEmpty(d) ? null : JSON.stringify(d);
}

/** A draft read back from storage; anything malformed reads as no draft. */
export function parseDraft(raw: string | null): Draft | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const text = typeof o.text === 'string' ? o.text : '';
    const files = Array.isArray(o.files) ? o.files.filter((f): f is string => typeof f === 'string' && !!f) : [];
    const attachments = Array.isArray(o.attachments)
      ? o.attachments.flatMap((a): DraftAttachment[] => {
          if (!a || typeof a !== 'object') return [];
          const { id, name, size, kind } = a as Record<string, unknown>;
          return typeof id === 'string' && id && typeof name === 'string' && KINDS.has(String(kind))
            ? [{ id, name, size: typeof size === 'number' ? size : 0, kind: kind as Kind }]
            : [];
        })
      : [];
    const settings = o.settings && typeof o.settings === 'object' ? (o.settings as Record<string, unknown>) : null;
    const d: Draft = { text, files, attachments };
    if (
      settings &&
      typeof settings.model === 'string' &&
      typeof settings.effort === 'string' &&
      typeof settings.context_size === 'string'
    ) {
      d.settings = { model: settings.model, effort: settings.effort, context_size: settings.context_size };
    }
    return draftEmpty(d) ? null : d;
  } catch {
    return null;
  }
}

/**
 * Whether a snapshot may drop this browser's drafts, review keys, cached archives and marks of
 * Tasks it does not list: not while the service cannot save, as then its list may be an empty
 * state started after the saved one was set aside.
 */
export function sweepsStale(snapshot: { save_error?: string }): boolean {
  return !snapshot.save_error;
}

/** Draft keys whose Task (or, for a new Task's, Project) is gone, from every storage key and the ids that still exist. */
export function staleDraftKeys(
  keys: readonly string[],
  liveIds: Iterable<string>,
  liveProjects: Iterable<string>,
): string[] {
  const live = new Set(liveIds);
  const projects = new Set(liveProjects);
  return keys.filter((k) =>
    k.startsWith(NEW_PREFIX)
      ? !projects.has(k.slice(NEW_PREFIX.length))
      : k.startsWith(DRAFT_PREFIX) && !live.has(k.slice(DRAFT_PREFIX.length)),
  );
}

/**
 * A new Task's settings after a picker change, by the service's rule for a Task's: an effort
 * or context size not given survives a model change only where the new model offers it.
 */
export function changeSettings(
  s: TaskSettings,
  body: Partial<Omit<TaskSettings, 'provider'>>,
  next?: Pick<Model, 'efforts' | 'context_sizes'>,
): TaskSettings {
  const out = { ...s, ...body };
  if (body.model !== undefined && body.model !== s.model) {
    if (body.effort === undefined && !next?.efforts?.includes(out.effort)) out.effort = '';
    if (body.context_size === undefined && !next?.context_sizes?.some((c) => c.id === out.context_size))
      out.context_size = 'default';
  }
  return out;
}

/** The create request for a new Task's first Send: its settings and custom agent, no prompt (the message follows once it exists). */
export function createRequest(
  projectId: string,
  s: TaskSettings & {
    agent?: string;
    output_style?: string;
    skills?: string[];
    budget?: { credits: number; quota_percent: number };
    autopilot?: boolean;
  },
  requestId: string,
) {
  return {
    project_id: projectId,
    provider: s.provider,
    model: s.model || undefined,
    effort: s.effort,
    context_size: s.context_size,
    mode: s.mode,
    ...(s.agent ? { agent: s.agent } : {}),
    ...(s.output_style ? { output_style: s.output_style } : {}),
    ...(s.skills ? { skills: s.skills } : {}),
    ...(s.budget ? { budget: s.budget } : {}),
    ...(s.autopilot ? { autopilot: true } : {}),
    request_id: requestId,
  };
}
