import { usePage } from '../../lib/page';
import { plural } from '../../lib/plural';
import { isWorkingThread } from '../../lib/tasks';
import { readOnly } from '../../api';
import { WorkingMark } from '../common/status';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { showOnHome, type WorkspaceActions } from './controls';

/** How many Threads work, only while one does, on the rail; it opens Home with only these. */
export function WorkingButton({ actions }: Readonly<{ actions: WorkspaceActions }>) {
  const n = usePage((s) => s.sessions.filter((one) => !readOnly(one) && isWorkingThread(one)).length);
  const own = usePage((s) => s.modelCalls?.background ?? 0);
  if (!n) return null;
  const label = `${n} working`;
  return (
    <Tip label={own > 0 ? `${label}, and ${plural(own, 'call')} of Background AI` : label} side="right">
      <Button
        size="icon"
        aria-label={label}
        className="tabular-nums"
        tone="work"
        onClick={() => showOnHome(actions, 'work')}
      >
        <span className="inline-flex items-center gap-0.5">
          <WorkingMark />
          <span className="text-meta leading-none">{n}</span>
        </span>
      </Button>
    </Tip>
  );
}
