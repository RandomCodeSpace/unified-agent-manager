// What the work column has to show, each part kept while what it shows is unchanged, so a change in one renders neither
// the transcript nor the other sections; and the counts of it that the line over the composer says.

import { use } from 'react';
import type { Changes, GitLabPipelineState, Project, SessionDetail } from '../../api';
import { backgroundCommands, commandRunning, workCount } from '../../lib/subagents';
import { changedTurns } from '../../lib/todos';
import { checksResult, evidenceResult, type useTurnEvidence } from '../Finish';
import { scheduleCount } from '../Schedules';
import { hasGitLab } from '../GitLabStrip';
import type { WorkCounts } from '../StatusLine';
import type { WorkFacts } from '../task/ThreadTabs';
import { useSpecFeature } from '../task/useSpecFeature';
import { TaskList } from '../taskActions';
import { childRow } from '../transcript/childThread';
import { hasAgents } from './agents';
import { changeTotals } from './changes';
import { hasLinks, type WorkLinks } from './links';
import { useCurrentTodos, useSame } from './useTodos';

export function useWorkContent({
  session,
  live,
  changes,
  noGit,
  turnEvidence,
  gitlabState,
}: {
  session: SessionDetail;
  live: boolean;
  changes: Changes | null;
  noGit: Project['no_git'];
  turnEvidence: ReturnType<typeof useTurnEvidence>;
  gitlabState: GitLabPipelineState | undefined;
}) {
  const todos = useCurrentTodos(session);
  const todoTurns = changedTurns(todos.timings);
  const todoCounts = todos.view?.counts ?? todoTurns.at(-1)?.todo;
  const commands = backgroundCommands(session.background_tasks);
  // Only a thread that started others follows the list for them.
  const sessions = session.child_threads?.length ? use(TaskList).sessions : [];
  const threads = session.child_threads?.map((t) => childRow(t, sessions));
  const totals = noGit ? null : changeTotals(changes);
  const spec = useSpecFeature(session, live, changes);
  // Without git no Changes section leads to the evidence: its row stands for claims, files and a failed read too.
  const checks = checksResult(turnEvidence.evidence) ?? (noGit ? evidenceResult(turnEvidence) : null);
  const nextLinks: WorkLinks = {
    checks: checks ? { ...checks, at: session.turn_timings?.at(-1)?.ended_at } : undefined,
    pages: session.artifacts ?? 0,
    issue: session.issue,
    ship: session.ship,
  };
  const links = useSame(nextLinks);
  const linksShown = hasLinks(links, hasGitLab(gitlabState));
  const counts: WorkCounts = {
    todos: todoCounts?.total ? { done: todoCounts.done ?? 0, total: todoCounts.total } : undefined,
    agents: hasAgents(session)
      ? {
          ...workCount(session.subagents.map((s) => s.status === 'running')),
          failed: session.subagents.filter((s) => s.status === 'failed').length,
        }
      : undefined,
    threads: threads?.length ? workCount(threads.map((t) => t.running)) : undefined,
    schedules: scheduleCount(session.schedules, session.open),
    commands: commands.length ? workCount(commands.map(commandRunning)) : undefined,
    spec: spec ?? undefined,
    changes: totals ?? undefined,
    links: linksShown,
  };
  const any =
    !!counts.schedules ||
    !!spec ||
    !!todos.view ||
    todoTurns.length > 0 ||
    !!(counts.agents || counts.threads || counts.commands) ||
    !!totals ||
    !!session.computer ||
    linksShown;
  const usage = !!(session.usage || session.capabilities.usage_metrics || session.capabilities.usage);
  const tab = useSame<WorkFacts | undefined>(any || usage ? { todos: counts.todos } : undefined);
  return {
    usage,
    todos,
    spec,
    links,
    counts,
    /** Whether the column has anything at all. */
    any,
    /** What its tab says; none without content. */
    tab,
  };
}
export type WorkContent = ReturnType<typeof useWorkContent>;
