// Browser and computer: the browser and the Windows computer of the owner, and the Chrome on the server. One that is off is
// not here (SettingsNav.tsx shownPages).
import { RefreshIcon } from '@nodaic/ui';
import { useState } from 'react';
import { useSettings } from '../common';
import { Button } from '../ui/button';
import { MyBrowser, ServerBrowser, useBrowsers } from './my-browser';
import { MyComputer } from './my-computer';
import { Page, Refusal } from './parts';

export function ComputerPage() {
  const { my_browser, my_computer } = useSettings();
  const [checks, setChecks] = useState(0);
  const browsers = useBrowsers();
  return (
    <Page
      tools={
        <Button
          size="sm"
          variant="secondary"
          loading={browsers.busy === 'check'}
          onClick={() => {
            browsers.run('check');
            setChecks((n) => n + 1);
          }}
        >
          <RefreshIcon />
          Check again
        </Button>
      }
    >
      {browsers.error && <Refusal text={browsers.error} />}
      {my_browser && <MyBrowser browsers={browsers} />}
      <ServerBrowser browsers={browsers} />
      {my_computer && <MyComputer checks={checks} />}
    </Page>
  );
}
