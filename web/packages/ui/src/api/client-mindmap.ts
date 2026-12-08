import { enc, type Transport } from './transport.ts';
import type {
  MindMapActivityWeek,
  MindMapAskHit,
  MindMapAskResponse,
  MindMapEvidence,
  MindMapInboxCard,
  MindMapRule,
  MindMapRuleTarget,
  MindMapRulesResponse,
  MindMapRunRecord,
  MindMapSide,
  MindMapStatus,
  MindMapWireGraph,
} from './types-mindmap.ts';

type WireSide = Omit<MindMapSide, 'evidence'> & { evidence: MindMapEvidence[] | null };
type WireCard = Omit<MindMapInboxCard, 'options' | 'previous' | 'sides'> & {
  options: MindMapInboxCard['options'] | null;
  previous?: WireSide | null;
  sides?: WireSide[] | null;
};
type WireRule = Omit<MindMapRule, 'targets'> & { targets: string[] | null };

function normalizeSide(s: WireSide): MindMapSide {
  return { ...s, evidence: s.evidence ?? [] };
}

function normalizeCard(c: WireCard): MindMapInboxCard {
  return {
    ...c,
    options: c.options ?? [],
    previous: c.previous ? normalizeSide(c.previous) : undefined,
    sides: c.sides ? c.sides.map(normalizeSide) : undefined,
  };
}

export function mindMapEndpoints({ call }: Transport) {
  return {
    mindMapStatus: (signal?: AbortSignal) =>
      call<MindMapStatus>('GET', '/api/mindmap/status', undefined, false, signal),
    startMindMapRun: (body: { provider: string; model: string; effort?: string }) =>
      call<{ thread_id: string }>('POST', '/api/mindmap/runs', body),
    mindMapGraph: (signal?: AbortSignal) =>
      call<MindMapWireGraph>('GET', '/api/mindmap/graph', undefined, false, signal),
    mindMapConceptEvidence: async (id: string, signal?: AbortSignal): Promise<MindMapEvidence[]> =>
      (await call<MindMapEvidence[] | null>(
        'GET',
        `/api/mindmap/concepts/${enc(id)}/evidence`,
        undefined,
        false,
        signal,
      )) ?? [],
    mindMapInbox: async (signal?: AbortSignal): Promise<MindMapInboxCard[]> => {
      const raw = await call<WireCard[] | null>('GET', '/api/mindmap/inbox', undefined, false, signal);
      return (raw ?? []).map(normalizeCard);
    },
    answerMindMapCard: (id: string, option: string) =>
      call<void>('POST', `/api/mindmap/inbox/${enc(id)}/answer`, { option }),
    saveMindMapNote: (id: string, text: string) => call<void>('POST', `/api/mindmap/inbox/${enc(id)}/note`, { text }),
    acceptMindMapCards: (ids: string[], undo = false) =>
      call<{ changed: number }>('POST', '/api/mindmap/inbox/accept', { ids, undo }),
    mindMapRuns: async (signal?: AbortSignal): Promise<MindMapRunRecord[]> =>
      (await call<MindMapRunRecord[] | null>('GET', '/api/mindmap/runs', undefined, false, signal)) ?? [],
    mindMapActivity: async (signal?: AbortSignal): Promise<MindMapActivityWeek[]> =>
      (await call<MindMapActivityWeek[] | null>('GET', '/api/mindmap/activity', undefined, false, signal)) ?? [],
    mindMapRules: async (signal?: AbortSignal): Promise<MindMapRulesResponse> => {
      const raw = await call<{ rules: WireRule[] | null; targets: MindMapRuleTarget[] | null } | null>(
        'GET',
        '/api/mindmap/rules',
        undefined,
        false,
        signal,
      );
      return {
        rules: (raw?.rules ?? []).map((r) => ({ ...r, targets: r.targets ?? [] })),
        targets: raw?.targets ?? [],
      };
    },
    writeMindMapRules: async (only?: string[]): Promise<{ written: string[] }> => {
      const raw = await call<{ written: string[] | null }>('POST', '/api/mindmap/rules/write', only ? { only } : {});
      return { written: raw?.written ?? [] };
    },
    askMindMap: async (q: string, signal?: AbortSignal): Promise<MindMapAskResponse> => {
      const raw = await call<{ results: MindMapAskHit[] | null } | null>(
        'GET',
        `/api/mindmap/ask?q=${enc(q)}`,
        undefined,
        false,
        signal,
      );
      return { results: raw?.results ?? [] };
    },
  };
}
