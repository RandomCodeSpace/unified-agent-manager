// The page of the work column that is open. Its head is there at once; what it lists comes with the code of the pages,
// which is read ahead (useWorkColumn.ts).

import { memo } from 'react';
import { taskName, type SessionDetail } from '../../api';
import { PHONE } from '../../lib/phone';
import { sameFacts, sameProps } from '../../lib/sameProps';
import { useLateCode } from '../../lib/useLateCode';
import { PAGE_TITLE, useWorkPage } from '../../lib/workPages';
import { sameOutsideTranscript } from '../../state/same';
import { Skeleton, useMedia } from '../common';
import { useCodeLost } from '../common/primitives';
import { Contained } from '../VisualBoundary';
import { ColumnPage } from './ColumnPage';
import type { PageTodos } from './TodosPage';
import type { WorkColumnPlace } from './useWorkColumn';

export const loadPages = () => import('./pages');

interface OpenPageProps {
  column: Pick<WorkColumnPlace, 'pages' | 'opener' | 'closePage'>;
  session: SessionDetail;
  todos: PageTodos;
}

/** A streamed step of the conversation does not draw it. What it takes of the column stays the same for the thread. */
export const OpenPage = memo(Open, (a: Readonly<OpenPageProps>, b: Readonly<OpenPageProps>) =>
  sameProps(a, b, {
    column: (x, y) => x.pages === y.pages,
    session: sameOutsideTranscript,
    todos: sameFacts,
  }),
);

function Open({ column, session, todos }: Readonly<OpenPageProps>) {
  const page = useWorkPage(column.pages);
  const lost = useCodeLost();
  const frame = {
    above: useMedia(PHONE) ? taskName(session) : undefined,
    onBack: column.closePage,
    opener: column.opener,
  };
  const code = useLateCode(loadPages, () => {
    frame.onBack();
    lost();
  });
  if (!page) return null;
  if (!code)
    return (
      <ColumnPage {...frame} title={PAGE_TITLE[page.to.kind]}>
        <Skeleton label="Loading the page…" rows={6} className="gap-2 py-2" />
      </ColumnPage>
    );
  return (
    <Contained what="This page" of={page.n} close={{ label: 'Back to Work', onClose: frame.onBack }}>
      <code.Page key={page.n} to={page.to} session={session} todos={todos} {...frame} />
    </Contained>
  );
}
