// The pages of the work column and the tabs of the popup of the conversation, whose code loads apart from the thread (OpenPage.tsx, ThreadPopup.tsx).

import type { SessionDetail } from '../../api';
import { turnBusy } from '../../lib/turnState';
import type { PopupTab, WorkPage } from '../../lib/workPages';
import { AgentsPage } from './AgentsPage';
import type { PageFrame } from './ColumnPage';
import { AsidesPage } from './AsidesPage';
import { CommandsPage } from './CommandsPage';
import { AgentTab, ServersTab } from './AgentTabs';
import { TodosPage, type PageTodos } from './TodosPage';
import { ContextTab, UsageTab } from './UsageTabs';

/** The agents and the commands come from the scope of the thread. */
export function Page({
  to,
  session,
  todos,
  ...frame
}: Readonly<PageFrame & { to: WorkPage; session: SessionDetail; todos: PageTodos }>) {
  switch (to.kind) {
    case 'agents':
      return <AgentsPage {...frame} message={to.message} agent={to.agent} />;
    case 'commands':
      return <CommandsPage {...frame} />;
    case 'todos':
      return (
        <TodosPage {...frame} sessionId={session.id} working={turnBusy(session.state)} todos={todos} turn={to.turn} />
      );
    case 'asides':
      return <AsidesPage {...frame} sessionId={session.id} turn={to.turn} />;
  }
}

/** `asked` counts the presses on Refresh. */
export function PopupContent({
  tab,
  session,
  asked,
}: Readonly<{ tab: PopupTab; session: SessionDetail; asked: number }>) {
  switch (tab) {
    case 'context':
      return <ContextTab session={session} asked={asked} />;
    case 'usage':
      return <UsageTab session={session} asked={asked} />;
    case 'agent':
      return <AgentTab session={session} />;
    case 'servers':
      return <ServersTab session={session} />;
  }
}
