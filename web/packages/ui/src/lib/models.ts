// Hidden models (issue #191): a display preference kept in Settings. Pure, so the unit tests run in node.

import type { Model, ModelUsage, ProviderInfo, SessionSummary } from '../api';
import type { Brand } from './modelMarks';

/** The models a provider offers for choosing: its catalog without the IDs hidden in Settings. */
export function visibleModels<T extends Pick<Model, 'id'>>(models: readonly T[], hidden?: readonly string[]): T[] {
  if (!hidden?.length) return models.slice();
  const set = new Set(hidden);
  return models.filter((m) => !set.has(m.id));
}

/** One row of a model picker; `note` says why a model that is not offered is still there. */
export interface ModelChoice {
  model: Model;
  note?: 'Hidden in Settings' | 'Not offered now';
}

/** A saved model the provider does not list now. */
export const unlistedModel = (id: string, name = id): Model => ({ id, name, efforts: [], context_sizes: [] });

/**
 * What a model picker lists: the visible catalog, led by the current model when it is hidden
 * or no longer listed, so a Task or a Project default keeps showing what it runs on without
 * offering it anywhere else.
 */
export function modelChoices(
  catalog: readonly Model[],
  hidden: readonly string[] | undefined,
  current: string,
): ModelChoice[] {
  const visible = visibleModels(catalog, hidden).map((model) => ({ model }));
  if (!current || visible.some((c) => c.model.id === current)) return visible;
  const listed = catalog.find((m) => m.id === current);
  return [
    { model: listed ?? unlistedModel(current), note: listed ? 'Hidden in Settings' : 'Not offered now' },
    ...visible,
  ];
}

const NAMES = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Models in reading order: by display name, numbers compared as numbers ("Claude Sonnet 5" before "Claude Sonnet 5.5"). */
export function byModelName(a: Pick<Model, 'id' | 'name'>, b: Pick<Model, 'id' | 'name'>): number {
  return NAMES.compare(a.name || a.id, b.name || b.id) || NAMES.compare(a.id, b.id);
}

const EFFORTS: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  'fusion-standard': 'Standard',
  'fusion-high': 'High',
  'fusion-max': 'Max',
};

/** A reasoning effort as a menu shows it; the stored value stays the provider's own ("xhigh" reads "Extra high"). */
export function effortLabel(effort: string): string {
  return EFFORTS[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** One effort of a model as a stop on its track; `reason` says why the account cannot select it. */
export interface EffortStop {
  effort: string;
  reason?: string;
}

const EFFORT_ORDER = Object.keys(EFFORTS);

/** A model's efforts in its own order, with the ones its account cannot select before the first that is higher. */
export function effortStops(model: Pick<Model, 'efforts' | 'unavailable_efforts'> | undefined): EffortStop[] {
  const stops: EffortStop[] = (model?.efforts ?? []).map((effort) => ({ effort }));
  for (const { effort, reason } of model?.unavailable_efforts ?? []) {
    const rank = EFFORT_ORDER.indexOf(effort);
    const higher = rank < 0 ? -1 : stops.findIndex((s) => EFFORT_ORDER.indexOf(s.effort) > rank);
    stops.splice(higher < 0 ? stops.length : higher, 0, { effort, reason: reason || 'Not available to your account.' });
  }
  return stops;
}

/** The Utility model's opt-out (`title_model` value `none`): the provider keeps its own title and UAM makes no AI call. */
export const UTILITY_NONE = 'none';

/**
 * The label of the unset Utility model, which the service resolves to the provider's cheapest priced model for its
 * jobs, with no fallback to the Task's own model.
 */
export function cheapestLabel(provider: Pick<ProviderInfo, 'display_name' | 'models' | 'cheapest_model'>): string {
  const id = provider.cheapest_model;
  if (!id) return 'Cheapest (none priced)';
  return `Cheapest (now ${provider.models.find((m) => m.id === id)?.name || id})`;
}

// Copilot's catalog names no vendor, so the brand comes from the model ID, in order (`gpt-oss` before any `oss` rule).
const BRANDS: [Brand, RegExp][] = [
  ['openai', /^(gpt|o\d|codex|chatgpt)/],
  ['claude', /^claude/],
  ['gemini', /^(gemini|gemma)/],
  ['qwen', /^(qwen|qwq)/],
  ['deepseek', /^deepseek/],
  ['kimi', /^(kimi|moonshot)/],
  ['grok', /^grok/],
  ['microsoft', /^(mai-|phi)/],
  ['meta', /^(llama|meta-llama)/],
  ['mistral', /^(mistral|codestral|devstral|magistral|ministral)/],
];

/** The brand whose mark shows beside a model, from its ID's last path segment (`ollama/deepseek-v4.1-flash`); null when none matches. */
export function modelBrand(id: string): Brand | null {
  const name = id.toLowerCase().split('/').pop() ?? '';
  if (name === 'auto') return 'copilot';
  return BRANDS.find(([, re]) => re.test(name))?.[0] ?? null;
}

/** One brand's share of a Thread's use: its models together, or one model no brand matches. */
export interface BrandUse {
  /** null for a model `modelBrand` does not know, which counts on its own under its ID. */
  brand: Brand | null;
  /** The brand's model with the most use: its mark is the brand's, its ID names an unknown model. */
  model: string;
  ai_units: number;
  requests: number;
}

/**
 * The brands of the models a Thread used, most AI units first, then most requests, then by brand: `shown` holds the first `max`
 * brands, `more` the rest with every model no brand matches. Every model of one brand is one brand. null while no
 * model is reported.
 */
export function brandUses(
  models: readonly ModelUsage[] | undefined,
  max = 2,
): { shown: BrandUse[]; more: BrandUse[] } | null {
  if (!models?.length) return null;
  const byBrand = new Map<string, BrandUse>();
  for (const m of models) {
    const brand = modelBrand(m.model);
    const key = brand ?? `model:${m.model}`;
    const use = byBrand.get(key);
    if (use) {
      use.ai_units += m.ai_units ?? 0;
      use.requests += m.requests ?? 0;
    } else byBrand.set(key, { brand, model: m.model, ai_units: m.ai_units ?? 0, requests: m.requests ?? 0 });
  }
  const all = [...byBrand.values()].sort(
    (a, b) =>
      b.ai_units - a.ai_units || b.requests - a.requests || NAMES.compare(a.brand ?? a.model, b.brand ?? b.model),
  );
  // A model with no brand has no mark: it always counts in `more`.
  const shown = all.filter((b) => b.brand).slice(0, max);
  return { shown, more: all.filter((b) => !shown.includes(b)) };
}

/** The brands on a Thread's row: those that it used, and before its first use (`used` false) the one of its chosen model. */
export function threadBrands({ models_used, last_model, model }: SessionSummary) {
  const uses = brandUses(models_used);
  if (uses) return { ...uses, used: true };
  const chosen = last_model || model;
  const brand = modelBrand(chosen);
  return brand && { shown: [{ brand, model: chosen, ai_units: 0, requests: 0 }], more: [], used: false };
}

export function sizeLabel(id: string): string {
  if (id === 'long_context') return 'Long context';
  if (id === 'default') return 'Default';
  return id;
}
