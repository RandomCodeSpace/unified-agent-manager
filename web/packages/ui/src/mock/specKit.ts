// The in-browser fake of Spec Kit (docs/guide/spec-tools.md). `?mock&speckit=1` starts with the switch on and adds Thread
// t-spec, which wrote its tasks and waits for Build it; `?mock&speckit=missing` has no `specify` on the server.

import type { Project, Settings, SpecFeature } from '../api';
import type { MockTask } from './data';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const ALL_STEPS =
  'Build this with the Spec Kit skills of this project: specify, clarify, plan, tasks, analyze, implement and converge, one after another in this turn. When one is done, go on with the next by yourself. Correct what analyze finds before you implement, and do the tasks that converge adds. Ask me with ask_user only when a decision is really mine. At the end, say in short what is built and what is open. Do not commit unless I ask.';
export const PLAN_ONLY =
  'Build this with the Spec Kit skills of this project: specify, clarify, plan and tasks, one after another in this turn. When one is done, go on with the next by yourself. Ask me with ask_user only when a decision is really mine. Then stop and tell me in short what you plan. Do not commit unless I ask.';

const FEATURE: SpecFeature = {
  name: 'CSV export of the monthly report',
  folder: 'specs/004-csv-export',
  files: ['spec.md', 'plan.md', 'tasks.md', 'data-model.md', 'research.md'],
  tasks: { done: 0, total: 9 },
  build: true,
};

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

export function specKitMock({
  settings,
  tasks,
  projects,
}: {
  settings: () => Settings;
  tasks: () => MockTask[];
  projects: () => Project[];
}) {
  const mode = new URLSearchParams(window.location.search).get('speckit');
  const features = new Map<string, SpecFeature>([['t-spec', FEATURE]]);
  return {
    on: mode !== null,
    /** Thread t-spec, made from another finished Thread of the seed. */
    seed(like: MockTask): MockTask {
      return {
        ...like,
        id: 't-spec',
        conversation_id: 'conv-t-spec',
        name: 'Export the monthly report as CSV',
        state: 'completed',
        items: [
          {
            id: 'u0',
            kind: 'user',
            time: ago(19),
            text: '/speckit-constitution Read this repository and write a short constitution.',
          },
          {
            id: 'a0',
            kind: 'assistant',
            time: ago(17),
            text: 'The constitution has five principles: small packages, tests first, no new dependencies, plain words, and one owner for each file.',
          },
          {
            id: 'u1',
            kind: 'user',
            time: ago(16),
            text: `Export the monthly report as CSV. A user picks a range of months and the columns.\n\n${PLAN_ONLY}`,
          },
          {
            id: 'a1',
            kind: 'assistant',
            time: ago(9),
            text: 'The plan is ready. I add `internal/export` with one writer, a range picker on the report page and a download route. There are 9 tasks: 2 for the setup, 5 for the export and 2 for the page.\n\nOne decision was yours: the file has ISO 8601 dates.',
          },
        ],
        interactions: [],
        subagents: [],
        turn_timings: [
          {
            id: 'tt0',
            user_item_id: 'u0',
            started_at: ago(19),
            ended_at: ago(17),
            state: 'completed',
            uam_prompt: 'constitution',
          },
          { id: 'tt1', user_item_id: 'u1', started_at: ago(16), ended_at: ago(9), state: 'completed' },
        ],
        updated_at: ago(9),
        created_at: ago(20),
      } as MockTask;
    },
    /** The message as the service sends it. */
    message: (text: string, choice: unknown) =>
      choice === 'all' || choice === 'plan' ? `${text}\n\n${choice === 'all' ? ALL_STEPS : PLAN_ONLY}`.trim() : text,
    route(method: string, url: URL): Response | null {
      if (url.pathname === '/api/spec-kit' && method === 'GET')
        return json(200, {
          specify: mode !== 'missing',
          ready: projects().some((p) => p.id === url.searchParams.get('project') && p.id === 'p3'),
        });
      const m = /^\/api\/sessions\/([^/]+)\/spec$/.exec(url.pathname);
      if (!m || method !== 'GET') return null;
      const id = decodeURIComponent(m[1]);
      return json(
        200,
        settings().spec_kit && tasks().some((t) => t.id === id) && features.has(id)
          ? { feature: features.get(id) }
          : {},
      );
    },
  };
}
