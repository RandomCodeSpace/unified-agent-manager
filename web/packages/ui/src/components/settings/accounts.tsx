// Accounts: the sign-ins of the server, to GitHub Copilot and to GitLab, with one "Check again" for all.
import { RefreshIcon } from '@nodaic/ui';
import { useState } from 'react';
import { useApp } from '../common';
import { Button } from '../ui/button';
import { CopilotAccount } from './copilot-account';
import { CopilotCli } from './copilot-cli';
import { GitLab } from './gitlab';
import { CatalogError, Page, type AddSetting, type Catalog, type SearchSources } from './parts';

/** The providers that sign in to an account. */
export const accountProviders = (meta: Catalog) => (meta?.providers ?? []).filter((p) => p.capabilities.account);

export function searchAccounts(add: AddSetting, { meta }: SearchSources) {
  for (const p of accountProviders(meta)) {
    const words = 'copilot account sign in out token change github device code';
    add('accounts', `account-${p.name}`, p.display_name, words);
    add('accounts', 'copilot-token', p.signed_out ? 'Sign in with a token' : 'Use another token', 'copilot github pat');
    if (p.capabilities.cli_update)
      add('accounts', 'copilot-cli', 'Copilot CLI', 'version update restart runtime connections stalled');
  }
  add('accounts', 'gitlab', 'GitLab', 'host token glab pat sign in authentication connection access check');
}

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
