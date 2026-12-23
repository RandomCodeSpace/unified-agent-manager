import { useCallback, useState } from 'react';
import type { SessionSummary } from '../api';
import { shipAction, useTaskActions } from './taskActions';
import { Button } from './ui/button';
import { AlertDialog, rowAnchor } from './ui/dialog';

/** Ship, or Stop shipping, in the head of Changes; nothing for a Thread that cannot ship. A narrow panel keeps the glyph. */
export function ShipButton({ session }: Readonly<{ session: SessionSummary }>) {
  const action = shipAction(session, useTaskActions());
  if (!action) return null;
  return (
    <Button
      size="md"
      aria-label={action.label}
      title={action.label}
      disabled={action.disabled}
      className="text-muted"
      onClick={action.onSelect}
    >
      {action.icon}
      <span className="@max-[520px]/changes:sr-only">{action.label}</span>
    </Button>
  );
}

/** The Thread Ship asks about and the control that asked, for the confirmation's place. */
export function useShipConfirm() {
  const [target, setTarget] = useState<{ session: SessionSummary; anchor: Element | null } | null>(null);
  const [open, setOpen] = useState(false);
  const askShip = useCallback((session: SessionSummary) => {
    setTarget({ session, anchor: rowAnchor() });
    setOpen(true);
  }, []);
  return { askShip, shipConfirm: { target, open, onOpenChange: setOpen, onClosed: () => setTarget(null) } };
}

/**
 * Ship's one question. The click is the permission to push and to merge, in every permission mode, so the text says
 * both; the second choice opens the request and leaves the merge to the owner.
 */
export function ShipDialog({
  target,
  open,
  onOpenChange,
  onClosed,
  onShip,
}: Readonly<
  ReturnType<typeof useShipConfirm>['shipConfirm'] & {
    onShip: (id: string, merge: boolean) => void;
  }
>) {
  if (!target) return null;
  const { session, anchor } = target;
  const go = (merge: boolean) => {
    onOpenChange(false);
    onShip(session.id, merge);
  };
  return (
    <AlertDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      anchor={anchor}
      title="Ship this thread?"
      description={`The agent commits this thread's work, pushes ${session.branch} and opens a request into ${session.ship_base}. UAM merges it when its checks pass. You allow the push and the merge now, in every permission mode.`}
      confirmLabel="Ship"
      danger={false}
      onConfirm={() => go(true)}
      aside={
        <Button size="sm" variant="ghost" className="mr-auto -ml-1.5 text-muted" onClick={() => go(false)}>
          Open it, do not merge
        </Button>
      }
    />
  );
}
