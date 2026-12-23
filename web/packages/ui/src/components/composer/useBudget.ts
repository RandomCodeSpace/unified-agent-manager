import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import type { SessionDetail } from '../../api';
import { formatCredits } from '../../lib/cost';

/**
 * With an AI-credit budget, the provider's estimate of a prompt's credits on the current model when it is more than
 * the budget has left; '' otherwise, while it is read, or when the provider has none. It never blocks a send.
 */
function useBudgetWarning(session: SessionDetail): string {
  const api = useApi();
  const b = session.budget;
  // left is the service's figure (budget.go); a peer that predates it gets no warning.
  const open = !!session.id && !!b?.credits && b.left !== undefined && !b.reached && !b.wrapping_up;
  const key = `${session.id}\u0000${session.model ?? ''}`;
  const [predicted, setPredicted] = useState<{ key: string; credits: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api.budgetPrediction(session.id, controller.signal).then(
      (r) => {
        if (!controller.signal.aborted && r.credits) setPredicted({ key, credits: r.credits });
      },
      () => {},
    );
    return () => controller.abort();
  }, [api, session.id, key, open]);
  if (!open || predicted?.key !== key) return '';
  const left = b?.left ?? 0;
  return predicted.credits > left
    ? `Estimate: a whole prompt on this model often uses about ${formatCredits(predicted.credits)} AI credits; the budget has ${formatCredits(left)} left.`
    : '';
}

/** The Thread's budget as a send meets it: the warning before one, and whether it is reached. `none` for a composer that sends nothing on it. */
export function useBudget(session: SessionDetail, none: boolean) {
  const warning = useBudgetWarning(session);
  // A send the service refused at the budget before this client saw it reached; it holds until the budget changes.
  const key = `${session.id}\u0000${JSON.stringify(session.budget ?? null)}`;
  const [refusedAt, setRefusedAt] = useState('');
  return {
    warning,
    reached: !none && (!!session.budget?.reached || refusedAt === key),
    refuse: () => setRefusedAt(key),
  };
}
