import { Card } from '@nodaic/ui';
import { useState, type SubmitEvent } from 'react';
import { AccessSettings } from '../AccessSettings';
import { Note, useApp } from '../common';
import { SectionAction, useInlineForm } from '../TaskDefaults';
import { UamService } from '../UamService';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Section, type AddSetting, type SearchSources, type SettingsSave } from './parts';

/** Plain-English match description for one normalized trusted domain entry. */
export function describeTrustedDomain(domain: string): string {
  const wildcard = domain.startsWith('*.');
  const withoutWildcard = wildcard ? domain.slice(2) : domain;
  const colon = withoutWildcard.indexOf(':');
  const host = colon === -1 ? withoutWildcard : withoutWildcard.slice(0, colon);
  const port = colon === -1 ? '' : withoutWildcard.slice(colon + 1);
  if (wildcard) {
    return port
      ? `Any subdomain of ${host}, not ${host} itself, on port ${port} only`
      : `Any subdomain of ${host}, not ${host} itself`;
  }
  return port ? `This host, on port ${port} only` : 'This host only';
}

/**
 * Trusted domains for agent-made pages (published pages and opened HTML files).
 * Validation stays on the server: adding posts the candidate list and shows the server's message under the input.
 */
function TrustedDomains({
  domains,
  disabled,
  onSave,
}: Readonly<{ domains: string[]; disabled: boolean; onSave: (next: string[]) => Promise<string | null> }>) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [removed, setRemoved] = useState<string | null>(null);
  const busy = disabled || submitting;

  function cancel() {
    setAdding(false);
    setDraft('');
    setFieldError(null);
  }

  const formRef = useInlineForm<HTMLFormElement>(() => {
    if (!busy) cancel();
  }, adding);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    setFieldError(null);
    setRemoveError(null);
    setSubmitting(true);
    try {
      const err = await onSave([...domains, draft]);
      if (err) {
        setFieldError(err);
      } else {
        setAdding(false);
        setDraft('');
        setRemoved(null);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function remove(domain: string) {
    if (busy) return;
    setRemoveError(null);
    const err = await onSave(domains.filter((d) => d !== domain));
    if (err) setRemoveError(err);
    else setRemoved(domain);
  }

  return (
    <div className="flex flex-col gap-3">
      <SectionAction>
        <Button
          size="sm"
          variant="secondary"
          data-section-add=""
          disabled={busy || adding}
          onClick={() => {
            setFieldError(null);
            setRemoveError(null);
            setAdding(true);
          }}
        >
          Add domain
        </Button>
      </SectionAction>
      {domains.length === 0 ? (
        <Note>No trusted domains.</Note>
      ) : (
        <Card padding="none">
          <ul aria-label="Trusted domains" className="divide-y divide-hairline px-3">
            {domains.map((domain) => (
              <li key={domain} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-2 sm:flex-nowrap">
                <span className="min-w-0 shrink-0 break-all text-ui font-medium text-ink sm:w-56">{domain}</span>
                <span className="min-w-0 flex-1 text-caption text-muted">{describeTrustedDomain(domain)}</span>
                <Button size="sm" disabled={busy} aria-label={`Remove ${domain}`} onClick={() => void remove(domain)}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {adding && (
        <form
          ref={formRef}
          aria-label="Add trusted domain"
          noValidate
          className="flex flex-col gap-1.5"
          onSubmit={(e) => void submit(e)}
        >
          <label htmlFor="trusted-domain-input" className="text-caption text-muted">
            Domain
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="trusted-domain-input"
              className="min-w-0 flex-1"
              spellCheck={false}
              autoComplete="off"
              placeholder="grafana.corp.example.com"
              disabled={busy}
              aria-invalid={!!fieldError || undefined}
              aria-describedby={fieldError ? 'trusted-domain-error' : undefined}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                if (fieldError) setFieldError(null);
              }}
            />
            <Button type="submit" size="md" variant="primary" loading={submitting} disabled={busy}>
              Add
            </Button>
            <Button size="md" variant="secondary" disabled={busy} onClick={cancel}>
              Cancel
            </Button>
          </div>
          {fieldError && (
            <Note id="trusted-domain-error" tone="error" role="alert">
              {fieldError}
            </Note>
          )}
        </form>
      )}
      {removeError && (
        <Note tone="error" role="alert">
          {removeError}
        </Note>
      )}
      {removed ? (
        <Note role="status">Removed {removed}. A page already open can still reach it until you reopen the page.</Note>
      ) : (
        domains.length > 0 && (
          <Note>
            Applies to published pages and opened HTML files. A page already open uses a change after you reopen it.
          </Note>
        )
      )}
    </div>
  );
}

export function searchUam(add: AddSetting, { settings, access }: SearchSources) {
  add(
    'uam',
    'trusted-domains-title',
    'Trusted domains',
    'domain trusted allow list csp intranet',
    settings.trusted_domains?.length
      ? `${settings.trusted_domains.length} ${settings.trusted_domains.length === 1 ? 'domain' : 'domains'}`
      : 'None',
  );
  if (access) {
    add('uam', 'logout-others', 'Sign out all other browsers', 'log out lost device phone session revoke');
    add('uam', 'access-token', 'Make a new access token', 'rotate replace leaked sign in');
  }
}

export function UamPage({
  saving,
  saveChecked,
  onScreen,
  onLogout,
}: Readonly<Pick<SettingsSave, 'saving' | 'saveChecked'> & { onScreen: boolean; onLogout?: () => void }>) {
  const { settings, meta, loaded } = useApp();
  return (
    <>
      {/* A service too old to report its binary has no card: nothing to show or restart. */}
      {meta?.service && (
        <Section id="uam" title="UAM">
          <UamService shown={onScreen} />
        </Section>
      )}
      {loaded && (
        <>
          {onLogout && (
            <Section id="access" title="Access">
              <AccessSettings onLogout={onLogout} />
            </Section>
          )}
          <Section
            id="trusted-domains"
            title="Trusted domains"
            subtitle="Pages that agents make can load files from these domains, and can send data to them."
            help="This is for published pages and opened HTML files: their images, fonts, scripts and data. With no domains, those pages load only their own files."
          >
            <TrustedDomains
              domains={settings.trusted_domains ?? []}
              disabled={saving}
              onSave={(trusted_domains) => saveChecked({ trusted_domains })}
            />
          </Section>
        </>
      )}
    </>
  );
}
