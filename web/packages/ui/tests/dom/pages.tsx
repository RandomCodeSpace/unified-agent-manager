// A page of the work column on its own ("Context and usage", "Agent and MCP servers"): the service client and the app
// context that it reads, around the thread that a test gives. In the app the message field and Work open it.
import { render } from '@testing-library/react';
import { createRef } from 'react';
import { ApiContext } from '../../src/ApiContext';
import { api, type SessionDetail } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { Page } from '../../src/components/workColumn/pages';

export const pageApp = { settings: {}, dispatch: () => {} } as unknown as AppContextValue;

interface PageProps {
  kind: 'usage' | 'setup';
  session: SessionDetail;
  client?: typeof api;
  app?: AppContextValue;
}

const opener = createRef<HTMLElement>();
export const pageTree = ({ kind, session, client = api, app = pageApp }: PageProps) => (
  <ApiContext.Provider value={client}>
    <AppProvider value={app}>
      <Page to={{ kind }} session={session} todos={{ names: new Map() }} onBack={() => {}} opener={opener} />
    </AppProvider>
  </ApiContext.Provider>
);

/** Draws the page; `select` draws it again with another state of the Thread, or another one. */
export function drawPage(kind: PageProps['kind'], selected: SessionDetail, client = api, app = pageApp) {
  const view = render(pageTree({ kind, session: selected, client, app }));
  return { ...view, select: (session: SessionDetail) => view.rerender(pageTree({ kind, session, client, app })) };
}
