// Development-only: the assist routes (suggested replies, Run again, Export as Markdown) for the
// in-browser mock service (install.ts). Not part of the production bundle.

import type { SessionSummary, Settings, TurnEvidence, TurnReceipts } from '../api';
import type { MockTask } from './data';

type Json = Record<string, unknown>;

/** What the assist routes need from the rest of the mock service. */
export interface AssistHost {
  broadcast: (name: string, payload: Json) => void;
  settings: () => Settings;
  task: (id: string) => MockTask | undefined;
  /** The create route, as POST /api/sessions answers; the Task it made is the newest. */
  create: (body: Json) => Response;
  newest: () => MockTask | undefined;
  summary: (t: MockTask) => SessionSummary;
}

function json(status: number, body?: unknown): Response {
  if (body === undefined) return new Response(null, { status });
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const fail = (status: number, error: string) => json(status, { error });

/** The replies whose tests claim the turn's record does not show (GET /api/sessions/{id}/receipts), by Task and item. */
const UNRECORDED: Record<string, { note: string; item_id?: string }> = {
  't3/i4': { note: 'no test command ran this turn' },
  't3/i6': { note: 'no test command ran this turn' },
  't15/h-done': { note: 'no test command ran in the main agent’s work · 1 subagent ran' },
  't20/f7': { note: 'no recorded test result', item_id: 'f5' },
};

/**
 * The service's reading of a turn (GET /api/sessions/{id}/evidence): t20's ran checks, t3's last
 * turn only claims; other Tasks show none, so a chat-only answer (t-chart) has no finish card.
 */
const EVIDENCE: Record<string, Omit<TurnEvidence, 'since'>> = {
  t3: {
    checks: [],
    claims: [
      {
        text: 'Covered by TestDoctorDumbTerminal, and the doctor tests pass.',
        verified: false,
        detail: 'Not verified · no test run in this turn',
      },
    ],
    files: [],
  },
  t20: {
    checks: [
      {
        item_id: 'f5',
        kinds: ['test'],
        command: 'go test ./internal/vterm/... -run Redraw',
        outcome: 'pass',
        exit: 0,
        counts: '1 package ok',
        took_ms: 1400,
        has_output: true,
      },
      {
        item_id: 'f6',
        kinds: ['vet'],
        command: 'go vet ./internal/vterm/... 2>&1 | tail -5',
        outcome: 'unclear',
        exit: 0,
        note: 'piped',
        has_output: true,
      },
    ],
    claims: [
      {
        text: 'TestRedrawReplaysFocusEvents covers it, and the vterm tests pass.',
        verified: true,
        detail: 'go test ./internal/vterm/... -run Redraw · exit 0',
      },
      { text: 'go vet is clean.', verified: false, detail: 'Not verified · the last run’s result is unclear' },
      {
        text: 'docs/terminal.md describes the new replay order.',
        verified: false,
        detail: 'Not verified · no edit to docs/terminal.md in this turn',
      },
    ],
    files: [
      { path: 'internal/vterm/redraw.go', additions: 3, deletions: 0 },
      { path: 'internal/vterm/redraw_test.go', additions: 12, deletions: 0 },
    ],
  },
};

/** Replies the mock suggests for a Task's last answer. */
const REPLIES = ['Run the whole test suite', 'Commit this with a short message', 'Show me the diff'];
/** A Task whose suggestion is longer than the empty composer holds. */
const LONG_REPLIES: Record<string, string[]> = {
  t21: [
    'Upload the .sig files next to each archive in the release job, then add a section to the install docs that explains how to fetch the public key and verify a downloaded archive with cosign before anyone runs it, and link it from the README.',
  ],
};

export function assistMock(host: AssistHost) {
  return function route(method: string, url: URL, body: Json): Response | null {
    const path = url.pathname;
    let r: RegExpMatchArray | null;
    if ((r = path.match(/^\/api\/sessions\/([^/]+)\/suggestions$/)) && method === 'POST') {
      const t = host.task(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const last = t.items.filter((i) => !i.agent_id).at(-1);
      const on = host.settings().suggest_replies !== false && t.state === 'completed' && last?.kind === 'assistant';
      return json(
        200,
        on ? { item_id: last.id, replies: LONG_REPLIES[t.id] ?? REPLIES } : { item_id: '', replies: [] },
      );
    }
    if ((r = path.match(/^\/api\/sessions\/([^/]+)\/diagram-graph$/)) && method === 'POST') {
      if (!host.task(decodeURIComponent(r[1]))) return fail(404, 'session not found');
      const source = String(body.source ?? '');
      if (source.startsWith('erDiagram'))
        return json(200, {
          direction: 'LR',
          groups: [],
          nodes: [
            { id: 'THREAD', label: 'THREAD\nid string PK\nproject_id string FK\nstate string', kind: 'step' },
            { id: 'PROJECT', label: 'PROJECT\nid string PK\ndir string', kind: 'step' },
            { id: 'ITEM', label: 'ITEM\nid string PK\nthread_id string FK\nkind string', kind: 'store' },
          ],
          edges: [
            { from: 'PROJECT', to: 'THREAD', label: 'holds', dashed: false, thick: false, head: 'end' },
            { from: 'THREAD', to: 'ITEM', label: 'records', dashed: false, thick: false, head: 'end' },
          ],
        });
      if (!source.startsWith('stateDiagram')) return fail(502, 'the model could not turn this diagram into a graph');
      return json(200, {
        direction: 'TB',
        groups: [],
        nodes: [
          { id: 'start', label: 'Start', kind: 'terminal' },
          { id: 'Working', label: 'Working', kind: 'step' },
          { id: 'NeedsAnswer', label: 'Needs answer', kind: 'decision' },
          { id: 'Finished', label: 'Finished', kind: 'step' },
          { id: 'end', label: 'End', kind: 'terminal' },
        ],
        edges: [
          { from: 'start', to: 'Working', dashed: false, thick: false, head: 'end' },
          { from: 'Working', to: 'NeedsAnswer', label: 'asks', dashed: false, thick: false, head: 'end' },
          { from: 'NeedsAnswer', to: 'Working', label: 'answered', dashed: false, thick: false, head: 'end' },
          { from: 'Working', to: 'Finished', dashed: false, thick: false, head: 'end' },
          { from: 'Finished', to: 'end', dashed: false, thick: false, head: 'end' },
        ],
      });
    }
    if ((r = path.match(/^\/api\/sessions\/([^/]+)\/evidence$/)) && method === 'GET') {
      const t = host.task(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const out: TurnEvidence = { ...(EVIDENCE[t.id] ?? { checks: [], claims: [], files: [] }) };
      const since = url.searchParams.get('since'),
        until = url.searchParams.get('until') ?? new Date().toISOString();
      const fresh = since ? t.items.filter((i) => !i.agent_id && i.time > since && i.time <= until) : [];
      if (fresh.length && t.id === 't20')
        out.since = {
          text: 'the agent finished, ran the tests plus 1 other command, and changed 2 files',
          ids: fresh.map((i) => i.id),
        };
      return json(200, out);
    }
    if ((r = path.match(/^\/api\/sessions\/([^/]+)\/receipts$/)) && method === 'GET') {
      const id = decodeURIComponent(r[1]);
      if (!host.task(id)) return fail(404, 'session not found');
      const none: TurnReceipts = { contradicted: [], unrecorded: [] };
      return json(
        200,
        Object.fromEntries(
          url.searchParams.getAll('reply').map((reply) => {
            const note = UNRECORDED[`${id}/${reply}`];
            return [reply, note ? { ...none, unrecorded: [{ kind: 'tests', claim: 'tests pass', ...note }] } : none];
          }),
        ),
      );
    }
    if ((r = path.match(/^\/api\/sessions\/([^/]+)\/rerun$/)) && method === 'POST') {
      const t = host.task(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const text = t.items.filter((i) => !i.agent_id && i.kind === 'user').at(-1)?.text;
      if (!text) return fail(409, 'this thread has no message to run again');
      const other = typeof body.model === 'string' && body.model && body.model !== t.model;
      const res = host.create({
        project_id: t.project_id,
        provider: t.provider,
        model: other ? body.model : t.model,
        effort: other ? '' : t.effort,
        context_size: other ? 'default' : t.context_size,
        mode: t.mode,
        prompt: text,
        request_id: body.request_id,
      });
      const made = host.newest();
      if (!res.ok || !made) return res;
      made.rerun_of = t.id;
      host.broadcast('session', { session: host.summary(made) });
      return json(201, host.summary(made));
    }
    if ((r = path.match(/^\/api\/sessions\/([^/]+)\/export$/)) && method === 'GET') {
      const t = host.task(decodeURIComponent(r[1]));
      if (!t) return fail(404, 'session not found');
      const lines = [`# ${t.name || t.title || 'New thread'}`, ''];
      for (const it of t.items) {
        if (it.kind === 'user') lines.push(`## You`, '', it.text ?? '', '');
        if (it.kind === 'assistant') lines.push(`## Assistant`, '', it.text ?? '', '');
        if (it.kind === 'tool' && it.tool)
          lines.push(
            `<details><summary>${it.tool.title ?? it.tool.name}</summary>`,
            '',
            '```text',
            it.tool.output ?? '',
            '```',
            '',
            '</details>',
            '',
          );
      }
      return new Response(lines.join('\n'), {
        status: 200,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Disposition': `attachment; filename="${(t.name || 'task').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md"`,
        },
      });
    }
    return null;
  };
}
