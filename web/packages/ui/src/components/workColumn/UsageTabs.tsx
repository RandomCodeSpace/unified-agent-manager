// The tabs Context and Usage of the popup "Thread details": what fills the context; the budget, and what the thread used.

import type { SessionDetail } from '../../api';
import { modelCatalog, readOnly } from '../../api';
import { BudgetPart } from '../Budget';
import { useApp } from '../common';
import { ContextPart } from '../Context';
import { UsagePart } from '../TaskUsage';

/** The numbers are of one conversation and one selection: another one starts without them. */
const numbersOf = (s: SessionDetail) => [s.conversation_id, s.model, s.effort, s.context_size, s.stage].join('\u0000');

/** The numbers are read again as they change, and with each new `asked`. */
type Numbers = Readonly<{ session: SessionDetail; asked: number }>;

export function ContextTab({ session, asked }: Numbers) {
  const { meta } = useApp();
  const model = modelCatalog(meta, session.provider).find((m) => m.id === session.model);
  return <ContextPart key={numbersOf(session)} session={session} model={model} asked={asked} />;
}

export function UsageTab({ session, asked }: Numbers) {
  const { capabilities } = session;
  return (
    <>
      {!readOnly(session) && <BudgetPart session={session} />}
      {(capabilities.usage || capabilities.usage_metrics || !!session.usage) && (
        <UsagePart key={numbersOf(session)} session={session} asked={asked} />
      )}
    </>
  );
}
