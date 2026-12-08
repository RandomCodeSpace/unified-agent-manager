import type { MindMapConcept, MindMapLink } from '../../api';

// The Focus view's reading of the graph. Links are stored without a direction;
// the direction drawn for a related link is derived here, from the dates
// (docs/guide/mind-map.md "The map").

type Dated = Pick<MindMapConcept, 'id' | 'first_seen' | 'weight'>;

/**
 * Whether `a` is the base of a related link to `b`: the concept seen first is
 * the base and the later one builds on it. The same day goes to the heavier
 * concept, then to the smaller id. Tension links are never directed.
 */
export function isBase(a: Dated, b: Dated): boolean {
  if (a.first_seen !== b.first_seen) return a.first_seen < b.first_seen;
  if (a.weight !== b.weight) return a.weight > b.weight;
  return a.id < b.id;
}

/** A concept's neighbours: what it builds on, what it leads to, and what it is in tension with. */
export interface Neighbours {
  on: string[];
  to: string[];
  tension: string[];
}

/** Every given concept's neighbours, in link order. Links to a concept not given, to itself, or repeated are left out. */
export function neighbourMap(concepts: readonly Dated[], links: readonly MindMapLink[]): Map<string, Neighbours> {
  const byId = new Map(concepts.map((c) => [c.id, c]));
  const map = new Map<string, Neighbours>(concepts.map((c) => [c.id, { on: [], to: [], tension: [] }]));
  const add = (list: string[], id: string) => {
    if (!list.includes(id)) list.push(id);
  };
  for (const l of links) {
    const a = byId.get(l.a);
    const b = byId.get(l.b);
    if (!a || !b || a === b) continue;
    if (l.kind === 'tension') {
      add(map.get(a.id)!.tension, b.id);
      add(map.get(b.id)!.tension, a.id);
      continue;
    }
    const [base, later] = isBase(a, b) ? [a, b] : [b, a];
    add(map.get(base.id)!.to, later.id);
    add(map.get(later.id)!.on, base.id);
  }
  return map;
}

export const linkCount = (n: Neighbours | undefined) => (n ? n.on.length + n.to.length + n.tension.length : 0);

/** The concept in focus before anything is selected: the heaviest, then the one with most links, then by label. */
export function defaultFocus<T extends Dated & { label: string }>(
  concepts: readonly T[],
  near: ReadonlyMap<string, Neighbours>,
): T | undefined {
  return concepts.reduce<T | undefined>((best, c) => {
    if (!best) return c;
    const order =
      c.weight - best.weight ||
      linkCount(near.get(c.id)) - linkCount(near.get(best.id)) ||
      best.label.localeCompare(c.label);
    return order > 0 ? c : best;
  }, undefined);
}
