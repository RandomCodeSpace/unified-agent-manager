import { CopilotAccount } from '../CopilotAccount';
import { CopilotCli } from '../CopilotCli';
import { useApp } from '../common';
import { CatalogError, PendingSection, Section, type Catalog } from './parts';

/** The providers that sign in to an account. */
export const accountProviders = (meta: Catalog) => (meta?.providers ?? []).filter((p) => p.capabilities.account);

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
  return accountProviders(meta).map((p) => (
    <Section key={p.name} id={`account-${p.name}`} title={p.display_name}>
      <CopilotAccount provider={p} />
      {p.capabilities.cli_update && <CopilotCli provider={p} />}
    </Section>
  ));
}
