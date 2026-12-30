import { MenuCheckboxItem, MenuContent, Separator } from '@nodaic/ui';
import type { ExecutionState } from '../../api';
import { formatCredits } from '../../lib/cost';
import { Button } from '../ui/button';
import type { ExecutionControl } from './useComposerPickers';

/**
 * Autopilot as one row with a switch, and under it what the switch cannot say: a mode that is neither on nor off, a
 * mode that is not known, and the objective. The switch follows what the runtime reports; it never submits the draft.
 */
export function AutopilotItems({
  execution,
  on,
  offered,
  control: { reason, error, retry },
  busy,
  onChange,
}: Readonly<{
  execution: ExecutionState | null | undefined;
  on: boolean;
  /** False while the Autopilot setting is off: the switch then only leaves Autopilot. */
  offered: boolean;
  control: ExecutionControl;
  busy: boolean;
  onChange: (mode: 'interactive' | 'autopilot') => void;
}>) {
  const objective = execution?.objective;
  const current = execution?.known === true;
  const mode = execution?.mode;
  const other = mode && mode !== 'interactive' && mode !== 'autopilot' ? mode : '';
  return (
    <>
      <MenuCheckboxItem
        mark="switch"
        checked={on}
        disabled={!!reason || busy || (!offered && !on)}
        // The reason stands in the detail's place, so the menu keeps its height while the commands load.
        detail={reason || (offered ? 'Keeps working between turns' : 'Off in Settings. You can only turn it off.')}
        onCheckedChange={(next) => onChange(next ? 'autopilot' : 'interactive')}
      >
        Autopilot
      </MenuCheckboxItem>
      {error && (
        <MenuContent label="The commands could not be read">
          <Button size="xs" variant="secondary" onClick={retry}>
            Retry commands
          </Button>
        </MenuContent>
      )}
      {other && (
        <p className="px-2 py-1 text-caption text-muted">
          {current ? 'Mode now: ' : 'Last reported: '}
          {other}
        </p>
      )}
      {!current && !mode && <p className="px-2 py-1 text-caption text-muted">Execution status unavailable.</p>}
      {objective && <Separator className="my-1" />}
      {objective && (
        <div className="space-y-1 px-2 py-1 text-ui">
          <p className="text-caption text-muted">
            {current ? 'Objective: ' : 'Last reported objective: '}
            {objective.status}
          </p>
          <p className="break-words">{objective.objective}</p>
          <div className="space-y-1 text-caption text-muted">
            <p>
              {objective.turn_count} {objective.turn_count === 1 ? 'turn' : 'turns'} reported
              {objective.credits_used !== undefined ? ` · ${formatCredits(objective.credits_used)} credits used` : ''}
              {objective.credit_limit !== undefined ? ` · ${formatCredits(objective.credit_limit)} credit limit` : ''}
            </p>
            {objective.pause_reason && <p>{objective.pause_reason}</p>}
            {objective.completion_summary && <p className="whitespace-pre-wrap">{objective.completion_summary}</p>}
          </div>
        </div>
      )}
    </>
  );
}
