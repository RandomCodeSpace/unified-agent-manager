import type {
  MindMapAgent,
  MindMapConcept,
  MindMapGraph,
  MindMapRange,
  MindMapTheme,
  MindMapWireGraph,
} from '../../api';

/** The map's own theme colours — kept exclusively for the 3D map and its legend; all chrome stays neutral. */
export const THEME_COLORS: Readonly<Record<string, string>> = {
  work: '#6ea8ff',
  values: '#3ddc97',
  taste: '#ffb454',
  build: '#c792ea',
  limits: '#ff6b8b',
  questions: '#7fdbff',
};

const FALLBACK_THEME_COLOR = '#8f9bb6';
const DAY_MS = 86_400_000;

export interface NormalizedGraph {
  graph: MindMapGraph;
  byId: Record<string, MindMapConcept>;
  themeById: Record<string, MindMapTheme>;
  totalDays: number;
  dayOf: (iso: string) => number;
}

function parseUtcDay(iso: string): number {
  return Date.parse((iso ?? '').slice(0, 10) + 'T00:00:00Z');
}

export function normalizeGraph(wire: MindMapWireGraph | null | undefined): NormalizedGraph {
  const today = new Date().toISOString().slice(0, 10);
  const rawThemes = wire?.themes ?? [];
  const themes: MindMapTheme[] = rawThemes.map((t) => ({
    ...t,
    color: THEME_COLORS[t.id] ?? FALLBACK_THEME_COLOR,
  }));
  const themeById: Record<string, MindMapTheme> = Object.fromEntries(themes.map((t) => [t.id, t]));

  const concepts: MindMapConcept[] = (wire?.concepts ?? []).map((c) => {
    if (!themeById[c.theme]) {
      const fallback: MindMapTheme = { id: c.theme, label: c.theme, color: FALLBACK_THEME_COLOR };
      themes.push(fallback);
      themeById[c.theme] = fallback;
    }
    return {
      ...c,
      evolution: c.evolution ?? [],
      evidence: c.evidence ?? [],
    };
  });
  const byId: Record<string, MindMapConcept> = Object.fromEntries(concepts.map((c) => [c.id, c]));

  const range: MindMapRange = {
    start: wire?.range?.start || today,
    end: wire?.range?.end || today,
  };
  const startMs = parseUtcDay(range.start);
  const dayOf = (iso: string): number => {
    const ms = parseUtcDay(iso);
    if (Number.isNaN(ms) || Number.isNaN(startMs)) return 0;
    return Math.round((ms - startMs) / DAY_MS);
  };
  const totalDays = Math.max(1, dayOf(range.end) || 1);

  const links = (wire?.links ?? []).filter((l) => Boolean(byId[l.a] && byId[l.b]));
  const conceptMotes = wire?.motes?.concept ?? [];
  const dayMotes = wire?.motes?.day ?? [];
  const moteLen = Math.min(conceptMotes.length, dayMotes.length);

  const graph: MindMapGraph = {
    themes,
    concepts,
    links,
    range,
    motes: {
      concept: Uint16Array.from(conceptMotes.slice(0, moteLen)),
      day: Uint16Array.from(dayMotes.slice(0, moteLen)),
    },
  };
  return { graph, byId, themeById, totalDays, dayOf };
}

const dateFormatter = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export function fmtDate(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso.slice(0, 10) + 'T00:00:00Z');
  return Number.isNaN(+d) ? '' : dateFormatter.format(d);
}

export function fmtDay(rangeStart: string, dayOffset: number): string {
  const start = parseUtcDay(rangeStart);
  if (Number.isNaN(start)) return '';
  return dateFormatter.format(new Date(start + Math.round(dayOffset) * DAY_MS));
}

export function agentName(agent: MindMapAgent | string): string {
  if (agent === 'me') return 'You';
  if (agent === 'copilot') return 'Copilot';
  return agent ? agent[0].toUpperCase() + agent.slice(1) : '';
}

export function promptCountLabel(n: number): string {
  return `${n} prompt${n === 1 ? '' : 's'}`;
}
