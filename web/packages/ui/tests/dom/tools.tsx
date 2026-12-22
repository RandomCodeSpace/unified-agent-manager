// ComposerTools on its own: the service client and app context it reads, around the props a test gives. The panel opens
// from a plain "Tools" button here; in the composer its rows are in the settings chip's menu.
import { render } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { ApiContext } from '../../src/ApiContext';
import { api, type SessionDetail } from '../../src/api';
import { AppContext, type AppContextValue } from '../../src/components/common';
import { ComposerTools } from '../../src/components/ComposerTools';

/** The opener a test presses: one button while the Task has a tab, as the settings menu has rows. */
export const toolsButton: ComponentProps<typeof ComposerTools>['children'] = ({ tools, open, anchor }) =>
  tools.length > 0 && (
    <button type="button" ref={anchor} onClick={() => open()}>
      Tools
    </button>
  );

export const toolsApp = { settings: {}, usage: null } as unknown as AppContextValue;

/** The panel for `session` under `client` and `app`; `onAgent` does nothing unless given. */
export function toolsTree({
  client = api,
  app = toolsApp,
  ...props
}: Partial<ComponentProps<typeof ComposerTools>> & {
  session: SessionDetail;
  client?: typeof api;
  app?: AppContextValue;
}) {
  return (
    <ApiContext.Provider value={client}>
      <AppContext.Provider value={app}>
        <ComposerTools onAgent={() => {}} {...props}>
          {toolsButton}
        </ComposerTools>
      </AppContext.Provider>
    </ApiContext.Provider>
  );
}

/** Draws the panel; `select` and `selectOwner` draw it again with another Task or service client. */
export function drawTools(selected: SessionDetail, client = api) {
  const view = render(toolsTree({ session: selected, client }));
  return {
    ...view,
    select: (session: SessionDetail) => view.rerender(toolsTree({ session, client })),
    selectOwner: (owner: typeof api) => view.rerender(toolsTree({ session: selected, client: owner })),
  };
}
