// What an open thread offers for its Ship. Apart from the menu of the rows, which the first load has.
import { CircleStop, Ship as ShipIcon } from 'lucide-react';
import { readOnly, type SessionSummary } from '../api';
import { shipping } from '../lib/ship';
import type { TaskActions } from './taskActions';
import type { ActionItem } from './ui/actions';

/**
 * Ship, and Stop shipping while one runs, for the header's menu and Changes; none for a Thread that cannot ship. A stuck
 * Ship offers both: a new click starts it again.
 */
export function shipActions(s: SessionSummary, a: TaskActions): ActionItem[] {
  const { ship, stopShip } = a;
  const disabled = !!a.busy[s.id];
  const items: ActionItem[] = [];
  if (ship && s.ship_base && !readOnly(s) && (!shipping(s) || s.ship?.state === 'needs_you'))
    items.push({ key: 'ship', label: 'Ship…', icon: <ShipIcon />, disabled, onSelect: () => ship(s.id) });
  if (stopShip && shipping(s))
    items.push({
      key: 'stop-ship',
      label: 'Stop shipping',
      icon: <CircleStop />,
      disabled,
      onSelect: () => stopShip(s.id),
    });
  return items;
}
