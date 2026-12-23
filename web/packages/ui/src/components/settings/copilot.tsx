import { useState } from 'react';
import type { ProviderInfo } from '../../api';
import { CopilotAccount } from '../CopilotAccount';
import { CopilotCli } from '../CopilotCli';
import { SectionAction } from '../TaskDefaults';
import { useApp } from '../common';
import { Button } from '../ui/button';
import { CatalogError, PendingSection, Section, type Catalog } from './parts';

/** The providers that sign in to an account. */
export const accountProviders = (meta: Catalog) => (meta?.providers ?? []).filter((p) => p.capabilities.account);

/** A provider's account and its CLI, with one Check again for both. */
function AccountSection({ provider }: Readonly<{ provider: ProviderInfo }>) {
  const [checks, setChecks] = useState(0);
  return (
    <Section id={`account-${provider.name}`} title={provider.display_name}>
      <SectionAction>
        <Button size="sm" variant="secondary" onClick={() => setChecks((n) => n + 1)}>
          Check again
        </Button>
      </SectionAction>
      <CopilotAccount provider={provider} checks={checks} />
      {provider.capabilities.cli_update && <CopilotCli provider={provider} checks={checks} />}
    </Section>
  );
}

export function CopilotPage() {
  const { meta, metaError } = useApp();
  if (!meta)
    return metaError ? (
      <Section id="account" title="GitHub Copilot">
        <CatalogError />
      </Section>
    ) : (
      <PendingSection id="account" title="GitHub Copilot" label="Loading provider accounts…" />
    );
  return accountProviders(meta).map((p) => <AccountSection key={p.name} provider={p} />);
}
