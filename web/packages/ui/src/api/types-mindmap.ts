/** Wire types for the Mind Map API (`/api/mindmap/*`). Field names are snake_case. */

export type MindMapAgent = 'copilot' | 'me';

export type MindMapKind =
  | 'principle'
  | 'heuristic'
  | 'preference'
  | 'decision'
  | 'goal'
  | 'constraint'
  | 'question'
  | 'idea';

export type MindMapScope = 'global' | 'project';

export interface MindMapTheme {
  id: string;
  label: string;
  /** UI-side colour assigned when normalizing the graph; not sent by the server. */
  color: string;
}

export interface MindMapEvidence {
  quote: string;
  date: string;
  agent: MindMapAgent;
  project?: string;
  thread_id: string;
}

export interface MindMapEvolutionStep {
  date: string;
  text: string;
  shift?: boolean;
}

export interface MindMapConcept {
  id: string;
  label: string;
  theme: string;
  kind: MindMapKind;
  scope: MindMapScope;
  project?: string;
  weight: number;
  first_seen: string;
  last_seen: string;
  evidence_count: number;
  evolution: MindMapEvolutionStep[];
  evidence: MindMapEvidence[];
  promoted?: boolean;
}

export interface MindMapLink {
  a: string;
  b: string;
  kind: 'related' | 'tension';
}

export interface MindMapMotes {
  concept: Uint16Array;
  day: Uint16Array;
}

export interface MindMapRange {
  start: string;
  end: string;
}

export interface MindMapGraph {
  themes: MindMapTheme[];
  concepts: MindMapConcept[];
  links: MindMapLink[];
  motes: MindMapMotes;
  range: MindMapRange;
}

export interface MindMapWireConcept extends Omit<MindMapConcept, 'evolution' | 'evidence'> {
  evolution: MindMapEvolutionStep[] | null;
  evidence: MindMapEvidence[] | null;
}

export interface MindMapWireGraph {
  themes: { id: string; label: string }[] | null;
  concepts: MindMapWireConcept[] | null;
  links: MindMapLink[] | null;
  motes?: {
    concept: number[] | null;
    day: number[] | null;
  } | null;
  range?: MindMapRange | null;
}

export type MindMapCardType = 'new' | 'merge' | 'shift' | 'tension' | 'promote';

export interface MindMapCardOption {
  id: string;
  label: string;
  detail?: string;
}

export interface MindMapSide {
  concept_id: string;
  label: string;
  evidence_count: number;
  evidence: MindMapEvidence[];
}

export interface MindMapInboxCard {
  id: string;
  type: MindMapCardType;
  statement: string;
  kind: MindMapKind;
  evidence: MindMapEvidence;
  context?: string;
  suggested?: { concept_id: string; similarity: number };
  conflicts_with?: string;
  group: string;
  options: MindMapCardOption[];
  recommended: string;
  confidence: number;
  answer?: string;
  explanation?: { what_happened: string; decide: string };
  previous?: MindMapSide;
  sides?: MindMapSide[];
  note?: string;
  note_status?: 'queued' | 'reviewed';
  locked?: boolean;
}

export interface MindMapStatus {
  available: boolean;
  reason?: string;
  decision_model?: string;
  pending_prompts: number;
  project_id?: string;
  run?: { id: number; thread_id: string };
}

export interface MindMapRunRecord {
  id: number;
  date: string;
  provider: string;
  model: string;
  match_model: string;
  thread_id: string;
  prompts: number;
  calls: number;
  match_calls: number;
  cards: number;
  auto_applied: number;
  status: 'complete' | 'partial' | 'open';
}

export interface MindMapActivityWeek {
  week: string;
  prompts: number;
}

export interface MindMapRule {
  concept_id: string;
  text: string;
  targets: string[];
  status: 'proposed' | 'written' | 'covered';
  covered_by?: string;
}

export interface MindMapRuleTarget {
  name: string;
  path: string;
}

export interface MindMapRulesResponse {
  rules: MindMapRule[];
  targets: MindMapRuleTarget[];
}

export interface MindMapAskHit {
  concept_id: string;
  rank: number;
}

export interface MindMapAskResponse {
  results: MindMapAskHit[];
}
