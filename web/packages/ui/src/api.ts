// Typed mirror of docs/reference/http-api.md plus the additions decided in
// issue #142 (projects, model catalog, titles, subagents). Field names are the
// wire names (snake_case). Paths keep the `sessions` name; the UI calls them
// Tasks.

import { sessionEndpoints } from './api/client-sessions.ts';
import { workspaceEndpoints } from './api/client-workspace.ts';
import { createTransport } from './api/transport.ts';
import {
  ATTENTION,
  type Meta,
  type Model,
  type ProviderInfo,
  type Settings,
  type TaskDefaults,
} from './api/types-platform.ts';
import type { SessionSummary } from './api/types-session.ts';
import { visibleModels } from './lib/models.ts';

export * from './api/types-events.ts';
export * from './api/types-interactions.ts';
export * from './api/types-platform.ts';
export * from './api/types-session.ts';
export * from './api/types-workspace.ts';

export {
  ApiError,
  LONG_WRITE_TIMEOUT_MS,
  PAGE_ID,
  PROMPT_TIMEOUT_MS,
  READ_TIMEOUT_MS,
  WRITE_TIMEOUT_MS,
  describeError,
  errorCode,
  isStatus,
  newRequestId,
  onUnauthorized,
  routeMissing,
  subscribeAuthLoss,
  uncommittedRefusal,
  unsavedRefusal,
} from './api/transport.ts';

export function createApiClient() {
  const transport = createTransport();
  return {
    ...workspaceEndpoints(transport),
    ...sessionEndpoints(transport),
  };
}
export type ApiClient = ReturnType<typeof createApiClient>;
export const api = createApiClient();

/** Display name of a Task: the user's name, else the provider title, else a placeholder. */
/** The name of a thread as every place of the page shows it. A value that is no text must not take the page away. */
export function taskName({ name, title }: Pick<SessionSummary, 'name' | 'title'>): string {
  const shown: unknown = name || title || '';
  return typeof shown === 'string' ? shown : 'Name not readable';
}

export function pendingCount(s: SessionSummary): number {
  return s.pending;
}

export function needsYou(s: SessionSummary): boolean {
  return ATTENTION.includes(s.state) || pendingCount(s) > 0;
}

export function provider(meta: Meta | null, name: string): ProviderInfo | undefined {
  return meta?.providers.find((p) => p.name === name);
}

/** Why a new Thread on `info` cannot start in Assisted; '' when it can. */
export function assistedUnavailable(info: ProviderInfo | undefined): string {
  if (info?.capabilities.assisted_unavailable) return info.capabilities.assisted_unavailable;
  return info?.capabilities.assisted_permissions ? '' : `${info?.display_name ?? 'This provider'} does not offer it`;
}

export function providerLabel(meta: Meta | null, name: string): string {
  return provider(meta, name)?.display_name ?? name;
}

export function modelCatalog(meta: Meta | null, providerName: string): Model[] {
  // `?? []` tolerates a server older than the catalog.
  return provider(meta, providerName)?.models ?? [];
}

/**
 * What a new Task starts with, from the Task defaults of Settings checked against the live catalog:
 * the default provider if listed and available, else the first available one; the default
 * model if offered and not hidden in Settings, keeping its effort and context size only
 * where still offered; a model no longer offered, or hidden, falls back to `auto` (else the
 * first visible model) with effort cleared and context size `default`. With the setting unset:
 * `auto`, no effort, `default`, safe. Null until the provider list has loaded.
 */
export function resolveTaskDefaults(
  meta: Meta | null,
  defaults?: TaskDefaults,
  hidden?: Settings['hidden_models'],
): TaskDefaults | null {
  const providers = meta?.providers ?? [];
  const chosen =
    (defaults && providers.find((p) => p.name === defaults.provider && p.available)) ??
    providers.find((p) => p.available) ??
    providers[0];
  if (!chosen) return null;
  const mode = defaults?.mode ?? 'safe';
  const offered = visibleModels(chosen.models, hidden?.[chosen.name]);
  const model = defaults && offered.find((m) => m.id === defaults.model);
  if (!defaults || !model) {
    const first = offered.some((m) => m.id === 'auto') ? 'auto' : (offered[0]?.id ?? '');
    return { provider: chosen.name, model: first, effort: '', context_size: 'default', mode };
  }
  const contextOffered =
    !!chosen.capabilities.context_size && !!model.context_sizes?.some((s) => s.id === defaults.context_size);
  return {
    provider: chosen.name,
    model: model.id,
    effort: model.efforts?.includes(defaults.effort) ? defaults.effort : '',
    context_size: contextOffered ? defaults.context_size : 'default',
    mode,
  };
}

export function modelName(meta: Meta | null, providerName: string, id: string): string {
  if (!id) return 'Default model';
  return modelCatalog(meta, providerName).find((m) => m.id === id)?.name ?? id;
}

/** A model as the picker names it, from any provider's catalog; an id no catalog lists stays raw. */
export function modelDisplayName(meta: Meta | null, id: string): string {
  return meta?.providers.flatMap((p) => p.models ?? []).find((m) => m.id === id)?.name ?? id;
}

/** The model that ran, as the picker names it; "Fusion → MAI-Code-1.1-Flash" when the chosen route (Fusion, Auto) picked it. */
export function ranModelName(meta: Meta | null, chosen: string | undefined, ran: string): string {
  const name = modelDisplayName(meta, ran);
  const route = chosen ? modelDisplayName(meta, chosen) : name;
  return route === name ? name : `${route} → ${name}`;
}

export const readOnly = (s: Pick<SessionSummary, 'stage'>): boolean => s.stage === 'settled' || s.stage === 'archived';
export const stageLabel = (s: SessionSummary): string => {
  if (s.stage === 'settled') return 'Settled';
  if (s.stage === 'archived') return 'Archived';
  return 'Active';
};
