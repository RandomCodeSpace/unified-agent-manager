// The page "Context and usage": what fills the context, the budget, and what the thread used.

import { IconButton } from '@nodaic/ui';
import { RotateCw } from 'lucide-react';
import { useState } from 'react';
import type { SessionDetail } from '../../api';
import { modelCatalog, readOnly } from '../../api';
import { BudgetPart } from '../Budget';
import { useApp } from '../common';
import { ContextPart } from '../Context';
import { UsagePart } from '../TaskUsage';
import { ColumnPage, type PageFrame } from './ColumnPage';

export function UsagePage({ session, ...frame }: Readonly<PageFrame & { session: SessionDetail }>) {
  const { meta } = useApp();
  const model = modelCatalog(meta, session.provider).find((m) => m.id === session.model);
  const { capabilities, id } = session;
  // The numbers are of one conversation and one selection: another one starts without them.
  const of = [session.conversation_id, session.model, session.effort, session.context_size, session.stage].join(
    '\u0000',
  );
  // The numbers are read again as they change; a press reads them now.
  const [asked, setAsked] = useState(0);
  return (
    <ColumnPage
      grouped
      {...frame}
      title="Context and usage"
      tools={
        <IconButton label="Refresh" size="small" tone="neutral" onClick={() => setAsked((n) => n + 1)}>
          <RotateCw />
        </IconButton>
      }
    >
      {(capabilities.context_breakdown || !!session.context?.limit) && (
        <ContextPart key={`context ${of}`} session={session} model={model} asked={asked} />
      )}
      {id && !readOnly(session) && <BudgetPart session={session} />}
      {(capabilities.usage || capabilities.usage_metrics || !!session.usage) && (
        <UsagePart key={`usage ${of}`} session={session} asked={asked} />
      )}
    </ColumnPage>
  );
}
