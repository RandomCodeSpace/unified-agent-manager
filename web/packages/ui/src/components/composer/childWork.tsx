import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { LIVE, type SessionSummary } from '../../api';
import { TaskList } from '../taskActions';

/** What the Threads that this one started do now: `running`: Stop ends it; `working`: a spec step waits for it. */
const ChildWork = createContext({ running: false, working: false });
export const useChildWork = () => useContext(ChildWork);

/** Whether a Thread works now: its turn, a subagent or background task, or its open conversation's active objective. */
export function working(
  s: Pick<SessionSummary, 'state' | 'open' | 'subagents_running' | 'background_tasks_running' | 'execution'>,
): boolean {
  return busy(s) || (s.open && !!s.execution?.known && s.execution.objective?.status === 'active');
}

const busy = (s: Pick<SessionSummary, 'state' | 'subagents_running' | 'background_tasks_running'>) =>
  LIVE.includes(s.state) || s.subagents_running > 0 || (s.background_tasks_running ?? 0) > 0;

/** Reads the list of all Threads for the composer, which then draws again only when one of its two facts changes. */
export function ChildWorkScope({ id, children }: Readonly<{ id: string; children: ReactNode }>) {
  const started = useContext(TaskList).sessions.filter((s) => s.spawned_by === id);
  const runs = started.some((s) => busy(s) || s.execution?.mode === 'autopilot');
  const works = started.some(working);
  const value = useMemo(() => ({ running: runs, working: works }), [runs, works]);
  return <ChildWork value={value}>{children}</ChildWork>;
}
