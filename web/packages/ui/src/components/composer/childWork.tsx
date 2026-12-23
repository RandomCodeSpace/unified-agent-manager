import { createContext, useContext, type ReactNode } from 'react';
import { LIVE, type SessionSummary } from '../../api';
import { TaskList } from '../taskActions';

/** Whether a Thread that this one started works now: Stop ends it. */
const ChildWork = createContext(false);
export const useChildWork = () => useContext(ChildWork);

const busy = (s: Pick<SessionSummary, 'state' | 'subagents_running' | 'background_tasks_running'>) =>
  LIVE.includes(s.state) || s.subagents_running > 0 || (s.background_tasks_running ?? 0) > 0;

/** Reads the list of all Threads for the composer, which then draws again only when this one fact changes. */
export function ChildWorkScope({ id, children }: Readonly<{ id: string; children: ReactNode }>) {
  const { sessions } = useContext(TaskList);
  const runs = sessions.some((s) => s.spawned_by === id && (busy(s) || s.execution?.mode === 'autopilot'));
  return <ChildWork value={runs}>{children}</ChildWork>;
}
