// The pages of the work column, whose code loads apart from the thread (OpenPage.tsx).

import type { SessionDetail } from '../../api';
import { turnBusy } from '../../lib/turnState';
import type { WorkPage } from '../../lib/workPages';
import { AgentsPage } from './AgentsPage';
import type { PageFrame } from './ColumnPage';
import { AsidesPage } from './AsidesPage';
import { CommandsPage } from './CommandsPage';
import { SetupPage } from './SetupPage';
import { TodosPage, type PageTodos } from './TodosPage';
import { UsagePage } from './UsagePage';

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
    case 'usage':
      return <UsagePage {...frame} session={session} />;
    case 'setup':
      return <SetupPage {...frame} session={session} />;
  }
}
