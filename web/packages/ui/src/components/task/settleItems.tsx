// The settle check of a finished thread, in the menu of its head.
import { Bell, BellOff, ListChecks } from 'lucide-react';
import type { SessionSummary } from '../../api';
import { shownState } from '../../lib/tasks';
import { relTime } from '../common';
import type { TaskActions } from '../taskActions';
import type { ActionItem } from '../ui/actions';

/** The decision model's picks, as the last check's result. */
const CHECK: Record<string, string> = {
  done: 'looks finished',
  asks: 'asks you something',
  unfinished: 'work left to do',
  failed: 'failed or blocked',
};

/** "Last check: asks you something · 2h ago": the reason UAM keeps for a thread that can settle, else the pick. */
function lastCheck({ settle_suggestion, settle_check: check }: SessionSummary): string {
  if (!check) return settle_suggestion ? `Can settle: ${settle_suggestion}` : 'Not checked yet';
  const ago = check.at && relTime(check.at);
  const when = ago ? ` · ${ago === 'now' ? 'just now' : `${ago} ago`}` : '';
  return `Last check: ${settle_suggestion || CHECK[check.choice ?? ''] || 'no clear answer'}${when}`;
}

/** Of a thread that the service checks, which ended and does not go on: whether it can settle, and whether UAM looks. */
export function settleItems(s: SessionSummary, { checkSettle, settleSuggestions, busy }: TaskActions): ActionItem[] {
  if ((s.stage ?? 'active') !== 'active' || s.waiting || shownState(s) !== 'completed') return [];
  const on = !s.no_settle_suggestion;
  const disabled = !!busy[s.id];
  const items: ActionItem[] = [];
  if (checkSettle && on)
    items.push({
      key: 'settle-check',
      label: 'Check now',
      detail: lastCheck(s),
      icon: <ListChecks />,
      disabled,
      onSelect: () => checkSettle(s.id),
    });
  if (settleSuggestions)
    items.push({
      key: 'settle-suggest',
      label: on ? 'Stop suggesting' : 'Suggest settling',
      alone: on ? 'Stop settle suggestions' : 'Suggest settling',
      icon: on ? <BellOff /> : <Bell />,
      disabled,
      onSelect: () => settleSuggestions(s.id, !on),
    });
  return items.length ? [{ key: 'settle-suggestion', label: 'Check for settling', icon: <ListChecks />, items }] : [];
}
