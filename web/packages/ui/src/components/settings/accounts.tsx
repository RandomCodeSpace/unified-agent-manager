// Accounts: the sign-ins of the server, to GitHub Copilot and to GitLab, with one "Check again" for all.
import { RefreshIcon } from '@nodaic/ui';
import { useState } from 'react';
import { useApp } from '../common';
import { Button } from '../ui/button';
import { CopilotAccount } from './copilot-account';
import { CopilotCli } from './copilot-cli';
import { GitLab } from './gitlab';
import { CatalogError, Page } from './parts';
import { accountProviders } from './names';

export function AccountsPage() {
  const { meta, metaError } = useApp();
  const [checks, setChecks] = useState(0);
  return (
    <Page
      ready={!!meta || !!metaError}
      tools={
        <Button size="sm" variant="secondary" onClick={() => setChecks((n) => n + 1)}>
          <RefreshIcon />
          Check again
        </Button>
      }
    >
      <CatalogError />
      {accountProviders(meta).map((p) => (
        <CopilotAccount key={p.name} provider={p} checks={checks}>
          {p.capabilities.cli_update && <CopilotCli provider={p} checks={checks} />}
        </CopilotAccount>
      ))}
      <GitLab checks={checks} />
    </Page>
  );
}
