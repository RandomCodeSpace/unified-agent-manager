// What the work column has to show, each part kept while what it shows is unchanged, so a change in one renders neither
// the transcript nor the other sections; and the counts of it that the line over the composer says.

import type { Changes, GitLabPipelineState, Project, SessionDetail } from '../../api';
import { backgroundCommands, commandRunning } from '../../lib/subagents';
import { changedTurns } from '../../lib/todos';
import { checksResult, evidenceResult, type useTurnEvidence } from '../Finish';
import { hasGitLab } from '../GitLabStrip';
import type { WorkCounts } from '../StatusLine';
import { useSpecFeature } from '../task/useSpecFeature';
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
  const agentsShown = hasAgents(session);
  const commands = backgroundCommands(session.background_tasks);
  const running =
    session.subagents.filter((a) => a.status === 'running').length + commands.filter(commandRunning).length;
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
    agents: agentsShown ? { running, total: session.subagents.length + commands.length } : undefined,
    spec: spec ?? undefined,
    changes: totals ?? undefined,
    links: linksShown,
  };
  return {
    todos,
    spec,
    links,
    counts,
    /** Whether the column has anything at all. */
    any: !!spec || !!todos.view || todoTurns.length > 0 || agentsShown || !!totals || linksShown,
  };
}
export type WorkContent = ReturnType<typeof useWorkContent>;
