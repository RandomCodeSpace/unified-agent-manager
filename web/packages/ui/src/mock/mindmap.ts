// In-browser mock for the Mind Map API (`/api/mindmap/*`). Uses synthetic software-engineering fixtures only.

import type {
  MindMapActivityWeek,
  MindMapEvidence,
  MindMapInboxCard,
  MindMapRule,
  MindMapRuleTarget,
  MindMapRunRecord,
  MindMapStatus,
  MindMapWireGraph,
} from '../api';

type Json = Record<string, unknown>;

function json(status: number, body?: unknown): Response {
  if (body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fail = (status: number, error: string) => json(status, { error });

const NOTE_MAX = 4000;

function seedGraph(): MindMapWireGraph {
  const concepts: NonNullable<MindMapWireGraph['concepts']> = [
    {
      id: 'c-small-diffs',
      label: 'Keep pull requests small and focused',
      theme: 'work',
      kind: 'principle',
      scope: 'global',
      weight: 5,
      first_seen: '2026-09-05',
      last_seen: '2026-12-03',
      evidence_count: 14,
      promoted: true,
      evolution: [
        { date: '2026-09-05', text: 'Split unrelated cleanups into a separate commit before touching feature code.' },
        {
          date: '2026-10-28',
          text: 'Prefer one logical change per branch even when an agent offers to refactor nearby modules.',
          shift: true,
        },
      ],
      evidence: [
        {
          quote: 'Keep the diff tight—do not reformat neighboring files that we are not changing.',
          date: '2026-12-03',
          agent: 'copilot',
          project: 'sample-api',
          thread_id: 't1',
        },
        {
          quote: 'Let us land the schema migration first and wire the UI in a follow-up.',
          date: '2026-11-18',
          agent: 'copilot',
          project: 'sample-web',
          thread_id: 't2',
        },
      ],
    },
    {
      id: 'c-boundary-validation',
      label: 'Validate wire data at the system boundary',
      theme: 'build',
      kind: 'heuristic',
      scope: 'global',
      weight: 5,
      first_seen: '2026-09-12',
      last_seen: '2026-12-05',
      evidence_count: 11,
      promoted: true,
      evolution: [
        {
          date: '2026-09-12',
          text: 'Normalize nullable server slices in the client layer instead of sprinkling checks everywhere.',
        },
      ],
      evidence: [
        {
          quote: 'Treat Go nil slices as empty arrays right in the API client so components never crash on null.',
          date: '2026-12-05',
          agent: 'copilot',
          project: 'sample-web',
          thread_id: 't1',
        },
      ],
    },
    {
      id: 'c-behavior-tests',
      label: 'Test observable behavior over implementation details',
      theme: 'values',
      kind: 'principle',
      scope: 'global',
      weight: 4,
      first_seen: '2026-09-19',
      last_seen: '2026-11-29',
      evidence_count: 9,
      evolution: [
        {
          date: '2026-09-19',
          text: 'Query buttons and dialogs by accessible role and name instead of internal test ids.',
        },
      ],
      evidence: [
        {
          quote: 'Write DOM tests against roles and visible text rather than asserting internal hook state.',
          date: '2026-11-29',
          agent: 'copilot',
          project: 'sample-web',
          thread_id: 't4',
        },
      ],
    },
    {
      id: 'c-calm-chrome',
      label: 'Keep interface chrome neutral and readable',
      theme: 'taste',
      kind: 'preference',
      scope: 'global',
      weight: 4,
      first_seen: '2026-09-25',
      last_seen: '2026-12-04',
      evidence_count: 8,
      evolution: [{ date: '2026-09-25', text: 'Reserve saturated colour for data visualizations and urgent states.' }],
      evidence: [
        {
          quote: 'Avoid glass blur or decorative gradients; keep panels flat on the existing surface ladder.',
          date: '2026-12-04',
          agent: 'copilot',
          project: 'sample-web',
          thread_id: 't1',
        },
      ],
    },
    {
      id: 'c-no-hidden-retries',
      label: 'Never silently retry non-idempotent writes',
      theme: 'limits',
      kind: 'constraint',
      scope: 'global',
      weight: 4,
      first_seen: '2026-10-02',
      last_seen: '2026-11-22',
      evidence_count: 7,
      evolution: [
        { date: '2026-10-02', text: 'Surface the server failure and offer an explicit Retry button to the user.' },
      ],
      evidence: [
        {
          quote: 'If a POST times out, tell the user we do not know whether it completed and let them choose.',
          date: '2026-11-22',
          agent: 'copilot',
          project: 'sample-api',
          thread_id: 't2',
        },
      ],
    },
    {
      id: 'c-demand-rendering',
      label: 'Pause background canvas loops when idle',
      theme: 'limits',
      kind: 'constraint',
      scope: 'global',
      weight: 3,
      first_seen: '2026-10-14',
      last_seen: '2026-12-02',
      evidence_count: 5,
      evolution: [
        { date: '2026-10-14', text: 'Redraw WebGL canvases only while animating or during pointer interaction.' },
      ],
      evidence: [
        {
          quote: 'Stop requestAnimationFrame once motion settles and whenever the tab is hidden.',
          date: '2026-12-02',
          agent: 'copilot',
          project: 'sample-web',
          thread_id: 't1',
        },
      ],
    },
    {
      id: 'c-move-fast',
      label: 'Prototype end-to-end before hardening edges',
      theme: 'work',
      kind: 'heuristic',
      scope: 'global',
      weight: 3,
      first_seen: '2026-09-09',
      last_seen: '2026-11-15',
      evidence_count: 6,
      evolution: [
        { date: '2026-09-09', text: 'Get a vertical slice rendering with synthetic data before optimizing.' },
      ],
      evidence: [
        {
          quote: 'Wire the full flow with mock data first so we can inspect the layout early.',
          date: '2026-11-15',
          agent: 'copilot',
          project: 'sample-web',
          thread_id: 't4',
        },
      ],
    },
    {
      id: 'c-lazy-chunks',
      label: 'Defer heavy dependencies out of the startup bundle',
      theme: 'build',
      kind: 'decision',
      scope: 'global',
      weight: 4,
      first_seen: '2026-10-20',
      last_seen: '2026-12-06',
      evidence_count: 6,
      evolution: [
        { date: '2026-10-20', text: 'Lazy-load optional views and 3D renderers only when the user opens them.' },
      ],
      evidence: [
        {
          quote: 'Verify in the production build output that heavy visualization libraries stay out of the main chunk.',
          date: '2026-12-06',
          agent: 'copilot',
          project: 'sample-web',
          thread_id: 't1',
        },
      ],
    },
    {
      id: 'c-local-first',
      label: 'How much state belongs in URL fragments vs local storage?',
      theme: 'questions',
      kind: 'question',
      scope: 'global',
      weight: 2,
      first_seen: '2026-11-01',
      last_seen: '2026-11-30',
      evidence_count: 4,
      evolution: [
        {
          date: '2026-11-01',
          text: 'Top-level views belong in the URL hash; display preferences stay in localStorage.',
        },
      ],
      evidence: [
        {
          quote: 'Should sub-tabs live in the hash or stay ephemeral per visit so Back returns to the thread?',
          date: '2026-11-30',
          agent: 'copilot',
          project: 'sample-web',
          thread_id: 't2',
        },
      ],
    },
  ];

  const moteConcept: number[] = [];
  const moteDay: number[] = [];
  concepts.forEach((c, idx) => {
    for (let k = 0; k < c.evidence_count; k++) {
      moteConcept.push(idx);
      moteDay.push(Math.min(90, Math.round((k * 85) / Math.max(1, c.evidence_count)) + (idx % 7)));
    }
  });

  return {
    themes: [
      { id: 'work', label: 'How I work' },
      { id: 'values', label: 'Values' },
      { id: 'taste', label: 'Taste' },
      { id: 'build', label: 'Architecture' },
      { id: 'limits', label: 'Boundaries' },
      { id: 'questions', label: 'Open questions' },
    ],
    concepts,
    links: [
      { a: 'c-small-diffs', b: 'c-behavior-tests', kind: 'related' },
      { a: 'c-boundary-validation', b: 'c-no-hidden-retries', kind: 'related' },
      { a: 'c-calm-chrome', b: 'c-demand-rendering', kind: 'related' },
      { a: 'c-lazy-chunks', b: 'c-demand-rendering', kind: 'related' },
      { a: 'c-small-diffs', b: 'c-move-fast', kind: 'tension' },
      { a: 'c-behavior-tests', b: 'c-boundary-validation', kind: 'related' },
      { a: 'c-behavior-tests', b: 'c-no-hidden-retries', kind: 'related' },
      { a: 'c-behavior-tests', b: 'c-local-first', kind: 'related' },
      { a: 'c-behavior-tests', b: 'c-move-fast', kind: 'tension' },
      { a: 'c-behavior-tests', b: 'c-lazy-chunks', kind: 'tension' },
    ],
    motes: { concept: moteConcept, day: moteDay },
    range: { start: '2026-09-05', end: '2026-12-06' },
  };
}

function seedInbox(): MindMapInboxCard[] {
  return [
    {
      id: '101',
      type: 'shift',
      statement: 'Prefer one focused PR per concern instead of bundling adjacent refactors',
      kind: 'principle',
      group: 'Refactor API client',
      evidence: {
        quote: 'Skip the cleanup in the sibling module for now; I want this PR to touch only the new endpoint.',
        date: '2026-12-05',
        agent: 'copilot',
        project: 'sample-api',
        thread_id: 't1',
      },
      context: 'I noticed two older helper functions in the same folder that could be simplified.',
      conflicts_with: 'c-small-diffs',
      options: [
        {
          id: 'update',
          label: 'Update the existing concept',
          detail: 'Record this refinement as a shift on the concept.',
        },
        {
          id: 'separate',
          label: 'Keep as a separate concept',
          detail: 'Create a distinct node alongside the older view.',
        },
        { id: 'ignore', label: 'Ignore this prompt', detail: 'Leave the map unchanged.' },
      ],
      recommended: 'update',
      confidence: 0.88,
      explanation: {
        what_happened:
          'Earlier prompts allowed small cleanups in the same branch, while your latest prompts consistently ask to keep unrelated refactors out of feature PRs.',
        decide: 'Update the principle to reflect the stricter boundary?',
      },
      previous: {
        concept_id: 'c-small-diffs',
        label: 'Keep pull requests small and focused',
        evidence_count: 14,
        evidence: [
          {
            quote: 'Clean up tiny typos in files we already touch, but keep the diff easy to scan.',
            date: '2026-09-08',
            agent: 'copilot',
            project: 'sample-api',
            thread_id: 't2',
          },
        ],
      },
    },
    {
      id: '102',
      type: 'tension',
      statement: 'Shipping a quick end-to-end slice pulls against strict diff minimality',
      kind: 'heuristic',
      group: 'Dashboard prototype',
      evidence: {
        quote: 'Wire up the whole mock screen in one go so we can see how it feels on a phone.',
        date: '2026-12-04',
        agent: 'copilot',
        project: 'sample-web',
        thread_id: 't4',
      },
      conflicts_with: 'c-small-diffs',
      options: [
        {
          id: 'tension',
          label: 'Keep both as a known tension',
          detail: 'Draw a tension link between the two concepts.',
        },
        { id: 'prefer_small', label: 'Small diffs take priority', detail: 'Treat quick prototypes as an exception.' },
        { id: 'dismiss', label: 'Not a real tension', detail: 'Remove the tension link.' },
      ],
      recommended: 'tension',
      confidence: 0.81,
      explanation: {
        what_happened:
          'You value both shipping a complete vertical slice early and keeping pull requests narrowly scoped.',
        decide: 'Should the map track these two instincts as an explicit tension?',
      },
      sides: [
        {
          concept_id: 'c-small-diffs',
          label: 'Keep pull requests small and focused',
          evidence_count: 14,
          evidence: [
            {
              quote: 'Keep the diff tight—do not reformat neighboring files that we are not changing.',
              date: '2026-12-03',
              agent: 'copilot',
              project: 'sample-api',
              thread_id: 't1',
            },
          ],
        },
        {
          concept_id: 'c-move-fast',
          label: 'Prototype end-to-end before hardening edges',
          evidence_count: 6,
          evidence: [
            {
              quote: 'Wire the full flow with mock data first so we can inspect the layout early.',
              date: '2026-11-15',
              agent: 'copilot',
              project: 'sample-web',
              thread_id: 't4',
            },
          ],
        },
      ],
    },
    {
      id: '103',
      type: 'merge',
      statement: 'Always check for null arrays returned by Go JSON encoders',
      kind: 'heuristic',
      group: 'Client API hardening',
      evidence: {
        quote: 'Default nil slices to empty arrays when parsing responses so render code stays simple.',
        date: '2026-12-03',
        agent: 'copilot',
        project: 'sample-web',
        thread_id: 't1',
      },
      suggested: { concept_id: 'c-boundary-validation', similarity: 0.91 },
      options: [
        {
          id: 'merge',
          label: 'Merge into existing concept',
          detail: 'Attach this prompt as evidence on the existing concept.',
        },
        { id: 'new', label: 'Create a new concept', detail: 'Track it separately on the map.' },
      ],
      recommended: 'merge',
      confidence: 0.91,
    },
    {
      id: '104',
      type: 'promote',
      statement: 'Pause background canvas loops when idle or hidden',
      kind: 'constraint',
      group: 'Canvas performance',
      evidence: {
        quote: 'Never leave a 60fps requestAnimationFrame loop running when nothing is moving.',
        date: '2026-12-02',
        agent: 'copilot',
        project: 'sample-web',
        thread_id: 't1',
      },
      suggested: { concept_id: 'c-demand-rendering', similarity: 0.96 },
      options: [
        { id: 'promote', label: 'Promote to agent rule', detail: 'Add to the Proposed list under Rules.' },
        { id: 'keep', label: 'Keep on map only', detail: 'Do not propose as an instruction file rule.' },
      ],
      recommended: 'promote',
      confidence: 0.85,
      note: 'Especially important for remote desktop sessions.',
      note_status: 'reviewed',
    },
    {
      id: '105',
      type: 'new',
      statement: 'Pin exact dependency versions in workspace package manifests',
      kind: 'constraint',
      group: 'Dependency audit',
      evidence: {
        quote: 'Avoid caret ranges in package.json so upgrades stay intentional and auditable.',
        date: '2026-11-28',
        agent: 'copilot',
        project: 'sample-web',
        thread_id: 't2',
      },
      options: [
        { id: 'add', label: 'Add to map', detail: 'Create this concept on the map.' },
        { id: 'skip', label: 'Skip', detail: 'Do not add this concept.' },
      ],
      recommended: 'add',
      confidence: 0.93,
      answer: 'add',
      locked: true,
    },
  ];
}

function seedRuns(): MindMapRunRecord[] {
  return [
    {
      id: 14,
      date: '2026-12-06',
      provider: 'copilot',
      model: 'claude-sonnet-4.5',
      match_model: 'gpt-5-mini',
      thread_id: 't1',
      prompts: 42,
      calls: 9,
      match_calls: 4,
      cards: 4,
      auto_applied: 31,
      status: 'complete',
    },
    {
      id: 13,
      date: '2026-11-28',
      provider: 'copilot',
      model: 'claude-sonnet-4.5',
      match_model: 'gpt-5-mini',
      thread_id: 't2',
      prompts: 38,
      calls: 8,
      match_calls: 3,
      cards: 3,
      auto_applied: 29,
      status: 'partial',
    },
    {
      id: 12,
      date: '2026-11-19',
      provider: 'copilot',
      model: 'gpt-5',
      match_model: 'gpt-5-mini',
      thread_id: 't4',
      prompts: 55,
      calls: 11,
      match_calls: 5,
      cards: 5,
      auto_applied: 44,
      status: 'complete',
    },
  ];
}

function seedActivity(): MindMapActivityWeek[] {
  return [
    { week: '2026-09-07', prompts: 14 },
    { week: '2026-09-14', prompts: 22 },
    { week: '2026-09-21', prompts: 18 },
    { week: '2026-09-28', prompts: 29 },
    { week: '2026-10-05', prompts: 24 },
    { week: '2026-10-12', prompts: 35 },
    { week: '2026-10-19', prompts: 31 },
    { week: '2026-10-26', prompts: 27 },
    { week: '2026-11-02', prompts: 38 },
    { week: '2026-11-09', prompts: 33 },
    { week: '2026-11-16', prompts: 44 },
    { week: '2026-11-23', prompts: 39 },
    { week: '2026-11-30', prompts: 46 },
  ];
}

function seedRules(): { rules: MindMapRule[]; targets: MindMapRuleTarget[] } {
  return {
    targets: [
      { name: 'AGENTS.md', path: '~/.config/agents/AGENTS.md' },
      { name: 'CLAUDE.md', path: '~/.claude/CLAUDE.md' },
      { name: 'GEMINI.md', path: '~/.gemini/GEMINI.md' },
    ],
    rules: [
      {
        concept_id: 'c-demand-rendering',
        text: 'Stop canvas animation loops when idle or hidden, and honor prefers-reduced-motion.',
        targets: ['AGENTS.md', 'CLAUDE.md'],
        status: 'proposed',
      },
      {
        concept_id: 'c-no-hidden-retries',
        text: 'Surface write failures clearly with an explicit Retry action instead of retrying silently.',
        targets: ['AGENTS.md', 'GEMINI.md'],
        status: 'proposed',
      },
      {
        concept_id: 'c-small-diffs',
        text: 'Keep diffs tightly scoped to the requested change; avoid unrelated formatting or refactors.',
        targets: ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'],
        status: 'written',
      },
      {
        concept_id: 'c-boundary-validation',
        text: 'Normalize nullable API slices at the client boundary before handing data to UI views.',
        targets: ['AGENTS.md', 'CLAUDE.md'],
        status: 'covered',
        covered_by: 'Validate external payloads at the API boundary.',
      },
    ],
  };
}

export function mindMapMock(
  searchParams: URLSearchParams,
  createRunThread?: (provider: string, model: string) => string,
) {
  const graph = seedGraph();
  let inbox = seedInbox();
  const runs = seedRuns();
  const activity = seedActivity();
  const seededRules = seedRules();
  let rules = seededRules.rules;
  const targets = seededRules.targets;

  const unavailable = searchParams.has('mindmap_unavailable');
  const status: MindMapStatus = unavailable
    ? {
        available: false,
        reason: 'Configure a decision model in Settings before running Mind map.',
        pending_prompts: 18,
      }
    : {
        available: true,
        decision_model: 'gpt-5-mini',
        pending_prompts: 18,
        project_id: 'p1',
      };

  function route(method: string, url: URL, body: Json): Response | null {
    const path = url.pathname;
    if (!path.startsWith('/api/mindmap')) return null;

    if (path === '/api/mindmap/status' && method === 'GET') return json(200, status);
    if (path === '/api/mindmap/graph' && method === 'GET') return json(200, graph);
    if (path === '/api/mindmap/inbox' && method === 'GET') return json(200, inbox);
    if (path === '/api/mindmap/runs' && method === 'GET') return json(200, runs);
    if (path === '/api/mindmap/activity' && method === 'GET') return json(200, activity);
    if (path === '/api/mindmap/rules' && method === 'GET') return json(200, { rules, targets });

    if (path === '/api/mindmap/runs' && method === 'POST') {
      if (!status.available) return fail(409, status.reason ?? 'Mind map runs are unavailable.');
      const prov = String(body.provider ?? 'copilot');
      const model = String(body.model ?? 'gpt-5-mini');
      const threadId = createRunThread ? createRunThread(prov, model) : 't1';
      runs.unshift({
        id: (runs[0]?.id ?? 0) + 1,
        date: new Date().toISOString().slice(0, 10),
        provider: prov,
        model,
        match_model: status.decision_model ?? model,
        thread_id: threadId,
        prompts: status.pending_prompts,
        calls: 0,
        match_calls: 0,
        cards: 0,
        auto_applied: 0,
        status: 'open',
      });
      return json(200, { thread_id: threadId });
    }

    let match: RegExpMatchArray | null;
    if ((match = path.match(/^\/api\/mindmap\/concepts\/([^/]+)\/evidence$/)) && method === 'GET') {
      const id = decodeURIComponent(match[1]);
      const concept = (graph.concepts ?? []).find((c) => c.id === id);
      if (!concept) return fail(404, 'no such concept');
      const base = concept.evidence ?? [];
      const extra: MindMapEvidence[] = [
        ...base,
        {
          quote: `Synthetic supporting evidence for ${concept.label}.`,
          date: concept.first_seen,
          agent: 'me',
          project: 'sample-web',
          thread_id: 't2',
        },
      ];
      return json(200, extra);
    }

    if ((match = path.match(/^\/api\/mindmap\/inbox\/([^/]+)\/answer$/)) && method === 'POST') {
      const id = decodeURIComponent(match[1]);
      const card = inbox.find((c) => c.id === id);
      if (!card) return fail(404, 'no such card');
      if (card.locked) return fail(409, 'card locked by a later run');
      const opt = String(body.option ?? '');
      if (!card.options.some((o) => o.id === opt)) return fail(400, 'invalid option');
      inbox = inbox.map((c) => (c.id === id ? { ...c, answer: opt } : c));
      return json(204);
    }

    if ((match = path.match(/^\/api\/mindmap\/inbox\/([^/]+)\/note$/)) && method === 'POST') {
      const id = decodeURIComponent(match[1]);
      const card = inbox.find((c) => c.id === id);
      if (!card) return fail(404, 'no such card');
      if (card.locked) return fail(409, 'card locked by a later run');
      const text = String(body.text ?? '');
      if (text.length > NOTE_MAX) return fail(400, `note exceeds ${NOTE_MAX} characters`);
      const trimmed = text.trim();
      inbox = inbox.map((c) =>
        c.id === id ? { ...c, note: trimmed || undefined, note_status: trimmed ? 'queued' : undefined } : c,
      );
      return json(204);
    }

    if (path === '/api/mindmap/inbox/accept' && method === 'POST') {
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      const undo = Boolean(body.undo);
      let changed = 0;
      inbox = inbox.map((c) => {
        if (!ids.includes(c.id) || c.locked) return c;
        changed++;
        return { ...c, answer: undo ? undefined : c.recommended };
      });
      return json(200, { changed });
    }

    if (path === '/api/mindmap/rules/write' && method === 'POST') {
      const only = Array.isArray(body.only) ? new Set(body.only.map(String)) : null;
      const writtenTargetNames = new Set<string>();
      rules = rules.map((r) => {
        if (r.status !== 'proposed') return r;
        if (only && !only.has(r.concept_id)) return r;
        r.targets.forEach((t) => writtenTargetNames.add(t));
        return { ...r, status: 'written' };
      });
      const written = targets.filter((t) => writtenTargetNames.has(t.name)).map((t) => t.path);
      return json(200, { written });
    }

    if (path === '/api/mindmap/ask' && method === 'GET') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const hits = (graph.concepts ?? [])
        .filter(
          (c) => c.label.toLowerCase().includes(q) || (c.evidence ?? []).some((e) => e.quote.toLowerCase().includes(q)),
        )
        .map((c, rank) => ({ concept_id: c.id, rank }));
      return json(200, { results: hits });
    }

    return fail(404, `mock: no mindmap route for ${method} ${path}`);
  }

  return { route };
}
