// What is in the popup "Thread details", on its own: the service client and the app context that it reads, around the
// thread that a test gives. `usage` is the tabs Context and Usage together, `setup` Agent and MCP servers.
import { render } from '@testing-library/react';
import { useState } from 'react';
import { ApiContext } from '../../src/ApiContext';
import { api, type SessionDetail } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { PopupContent } from '../../src/components/workColumn/pages';
import { popupTabs } from '../../src/components/workColumn/popupTabs';

export const pageApp = { settings: {}, dispatch: () => {} } as unknown as AppContextValue;

interface PageProps {
  kind: 'usage' | 'setup';
  session: SessionDetail;
  client?: typeof api;
  app?: AppContextValue;
}

/** With Refresh, which the head of the popup has. */
function Parts({ kind, session }: Pick<PageProps, 'kind' | 'session'>) {
  const [asked, setAsked] = useState(0);
  return (
    <>
      {kind === 'usage' && (
        <button type="button" onClick={() => setAsked((n) => n + 1)}>
          Refresh
        </button>
      )}
      {popupTabs(session)
        .filter(({ value }) => (kind === 'usage') === (value === 'context' || value === 'usage'))
        .map(({ value }) => (
          <PopupContent key={value} tab={value} session={session} asked={asked} />
        ))}
    </>
  );
}

export const pageTree = ({ kind, session, client = api, app = pageApp }: PageProps) => (
  <ApiContext.Provider value={client}>
    <AppProvider value={app}>
      <Parts kind={kind} session={session} />
    </AppProvider>
  </ApiContext.Provider>
);

/** Draws the page; `select` draws it again with another state of the Thread, or another one. */
export function drawPage(kind: PageProps['kind'], selected: SessionDetail, client = api, app = pageApp) {
  const view = render(pageTree({ kind, session: selected, client, app }));
  return { ...view, select: (session: SessionDetail) => view.rerender(pageTree({ kind, session, client, app })) };
}
