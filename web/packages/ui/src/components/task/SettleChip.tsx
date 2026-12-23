import { useId, type ReactNode } from 'react';
import type { SessionSummary } from '../../api';
import { cn } from '../../lib/cn';
import { relTime } from '../common';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Popover } from '../ui/popover';
import { Switch } from '../ui/switch';

/** The decision model's picks, as the last check's result. */
const CHECK: Record<string, string> = {
  done: 'looks finished',
  asks: 'asks you something',
  unfinished: 'work left to do',
  failed: 'failed or blocked',
};

/** "Last check: asks you something · 2h ago": the reason UAM keeps for a thread that can settle, else the pick. */
function lastCheck({ settle_suggestion, settle_check: check }: SessionSummary): string {
  if (!check) return settle_suggestion ? `Can settle: ${settle_suggestion}` : 'Not checked yet.';
  const ago = check.at && relTime(check.at);
  const when = ago ? ` · ${ago === 'now' ? 'just now' : `${ago} ago`}` : '';
  return `Last check: ${settle_suggestion || CHECK[check.choice ?? ''] || 'no clear answer'}${when}`;
}

/**
 * The state of a finished thread in its header, as a button: whether UAM thinks that it can settle, Check now, and
 * whether it goes on checking this thread. `children` is the state as it stands there without a button.
 */
export function SettleChip({
  session,
  phone,
  children,
}: Readonly<{ session: SessionSummary; phone: boolean; children: ReactNode }>) {
  const { checkSettle, settleSuggestions, busy } = useTaskActions();
  const id = useId();
  if (!checkSettle && !settleSuggestions) return children;
  const waits = !!busy[session.id];
  const on = !session.no_settle_suggestion;
  return (
    <Popover.Root>
      <Popover.Trigger
        render={
          <Button
            size="sm"
            variant="ghost"
            // Its look is the state's alone: the button adds what the pointer and the keyboard show, and no room of its own.
            className={cn('-mr-1 px-1 font-normal [&_svg]:size-3.5', phone && '-ml-1')}
          />
        }
      >
        {children}
      </Popover.Trigger>
      <Popover.Content side="bottom" align="start" aria-label="Settle suggestion" className="w-72 gap-2">
        <p id={id} aria-live="polite" className="text-caption text-muted [overflow-wrap:anywhere]">
          {lastCheck(session)}
        </p>
        <div className="flex items-center gap-2 pointer-coarse:min-h-11">
          {checkSettle && (
            <Button
              size="sm"
              variant="secondary"
              aria-describedby={id}
              loading={waits}
              disabled={waits || !on}
              onClick={() => checkSettle(session.id)}
            >
              Check now
            </Button>
          )}
          {settleSuggestions && (
            <span className="ml-auto flex items-center gap-2 text-ui text-ink">
              <span aria-hidden="true">Suggest settling</span>
              <Switch
                aria-label="Suggest settling"
                checked={on}
                disabled={waits}
                onCheckedChange={(checked) => settleSuggestions(session.id, checked)}
              />
            </span>
          )}
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}
