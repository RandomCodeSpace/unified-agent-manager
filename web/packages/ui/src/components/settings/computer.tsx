// Browser and computer: the browser and the Windows computer of the owner, and the Chrome on the server.
import { RefreshIcon, SettingGroup } from '@nodaic/ui';
import { useState } from 'react';
import { useSettings } from '../common';
import { Button } from '../ui/button';
import { MyBrowser, ServerBrowser, searchBrowsers, useBrowsers } from './my-browser';
import { MyComputer, searchMyComputer } from './my-computer';
import { Page, Refusal, type AddSetting, type SearchSources } from './parts';

export function searchComputer(add: AddSetting, sources: SearchSources) {
  searchBrowsers(add, sources);
  searchMyComputer(add, sources);
}

export function ComputerPage({ open }: Readonly<{ open: (page: string, setting: string) => void }>) {
  const { my_browser, my_computer } = useSettings();
  const [checks, setChecks] = useState(0);
  const browsers = useBrowsers();
  const off = (id: string, title: string, detail: string, setting: string) => (
    <SettingGroup
      data-setting={id}
      title={title}
      detail={detail}
      aside={
        <Button size="sm" variant="secondary" onClick={() => open('features', setting)}>
          Turn on in Features
        </Button>
      }
    />
  );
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
      {my_browser ? (
        <MyBrowser browsers={browsers} />
      ) : (
        off('my-browser-state', 'My browser', 'Off. Agents cannot use the browser on your computer.', 'my-browser')
      )}
      <ServerBrowser browsers={browsers} />
      {my_computer ? (
        <MyComputer checks={checks} />
      ) : (
        off(
          'my-computer-state',
          'My computer',
          'Off. Agents cannot run commands on your Windows computer.',
          'my-computer',
        )
      )}
    </Page>
  );
}
