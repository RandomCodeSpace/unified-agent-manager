// The last lines of Work: the pages of the conversation itself, each with what it says in short.

import type { SessionDetail } from '../../api';
import { useTaskAsides } from '../AskAside';
import { serversText } from '../../lib/mcp';
import { useActions } from '../Subagents';
import { PAGE_TITLE } from '../../lib/workPages';
import { hasSetup, hasUsage } from './hasSetup';
import { Head } from './parts';

export function MorePages({ session }: Readonly<{ session: SessionDetail }>) {
  const actions = useActions();
  const asides = useTaskAsides(session.id);
  if (!actions) return null;
  const { context } = session;
  const asked = asides.kept.length + (asides.local ? 1 : 0);
  const pages = [
    ...(asked ? [{ kind: 'asides' as const, right: String(asked) }] : []),
    ...(hasUsage(session)
      ? [
          {
            kind: 'usage' as const,
            right: context && context.limit > 0 ? `${Math.round((context.used / context.limit) * 100)}%` : undefined,
          },
        ]
      : []),
    ...(hasSetup(session) ? [{ kind: 'setup' as const, right: serversText(session.mcp_status?.servers) }] : []),
  ];
  return pages.map(({ kind, right }) => (
    <Head key={kind} label={PAGE_TITLE[kind]} right={right} action="Show it" onOpen={() => actions.open({ kind })} />
  ));
}
