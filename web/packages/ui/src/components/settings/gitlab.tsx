import { Check, RefreshCw } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  type GitLabAuthSource,
  type GitLabHostPatch,
  type GitLabHostSetting,
  type GitLabStatus,
} from '../../api';
import { useApp, dateTime, Note, Skeleton } from '../common';
import { Field } from '../TaskDefaults';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { Switch } from '../ui/switch';
import { Section, type AddSetting, type SearchSources, type SettingsSave } from './parts';

const SOURCES = [
  { value: 'auto', label: 'Auto' },
  { value: 'pat', label: 'Personal access token' },
  { value: 'env', label: 'Environment variable (GITLAB_TOKEN, GL_TOKEN)' },
  { value: 'gcm', label: 'Git Credential Manager' },
  { value: 'glab', label: 'glab CLI' },
];
const SIGNED_IN: Record<string, string> = {
  pat: 'personal access token',
  env: 'environment variable',
  gcm: 'Git Credential Manager',
  glab: 'glab CLI',
};

/** A host being edited: `saved` is what the server holds for the host it was loaded as. */
interface HostDraft {
  key: string;
  host: string;
  auth_source: GitLabAuthSource;
  token: string;
  replacing: boolean;
  clear: boolean;
  saved?: GitLabHostSetting;
}
const draftOf = (saved: GitLabHostSetting | undefined, key: string): HostDraft => ({
  key,
  host: saved?.host ?? '',
  auth_source: saved?.auth_source || 'auto',
  token: '',
  replacing: false,
  clear: false,
  saved,
});
const usesToken = (source: GitLabAuthSource) => source === 'auto' || source === 'pat' || source === '';
/** A token typed in replaces the saved one; Clear drops it; otherwise the server keeps it. */
const patchOf = (d: HostDraft): GitLabHostPatch => ({
  host: d.host.trim(),
  auth_source: d.auth_source,
  ...(d.token ? { token: d.token } : d.clear ? { clear_token: true } : {}),
});

/** How UAM signs in to each GitLab host. Tokens are write-only: a saved one shows as Saved, never its value. */
function GitLabHosts({
  list,
  saving,
  onSave,
}: Readonly<{ list: GitLabHostSetting[]; saving: boolean; onSave: (hosts: GitLabHostPatch[]) => Promise<boolean> }>) {
  const [draft, setDraft] = useState<HostDraft[] | null>(null);
  const rows = draft ?? list.map((h) => draftOf(h, h.host));
  const edit = (key: string, change: Partial<HostDraft>) =>
    setDraft(rows.map((r) => (r.key === key ? { ...r, ...change } : r)));
  async function save(e: FormEvent) {
    e.preventDefault();
    if (await onSave(rows.map(patchOf))) setDraft(null);
  }
  return (
    <form aria-label="GitLab hosts" className="flex min-w-0 flex-col gap-2" onSubmit={(e) => void save(e)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-ui font-medium text-ink">Authentication</h3>
        <Button
          size="sm"
          variant="secondary"
          disabled={saving}
          onClick={() => setDraft([...rows, draftOf(undefined, `new-${Date.now()}`)])}
        >
          Add host
        </Button>
      </div>
      <Note>
        How UAM signs in to each GitLab host. Auto tries a saved token, then GITLAB_TOKEN or GL_TOKEN, Git Credential
        Manager and the glab CLI.
      </Note>
      {rows.map((r) => {
        const kept = !!r.saved?.token_present && r.saved.host === r.host.trim() && !r.clear;
        return (
          <section
            key={r.key}
            aria-label={r.host.trim() || 'New host'}
            className="flex min-w-0 flex-col gap-3 rounded-md bg-tint-well p-3"
          >
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
              <Field id={`gitlab-host-${r.key}`} label="Host">
                <Input
                  id={`gitlab-host-${r.key}`}
                  className="text-ui"
                  required
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="gitlab.example.com"
                  disabled={saving}
                  value={r.host}
                  onChange={(e) => edit(r.key, { host: e.target.value })}
                />
              </Field>
              <Field id={`gitlab-source-${r.key}`} label="Sign in with">
                <Select
                  id={`gitlab-source-${r.key}`}
                  disabled={saving}
                  value={r.auth_source || 'auto'}
                  items={SOURCES}
                  onValueChange={(auth_source) => edit(r.key, { auth_source: auth_source as GitLabAuthSource })}
                />
              </Field>
            </div>
            {usesToken(r.auth_source) &&
              (kept && !r.replacing ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Chip tone="success">
                    <Check aria-hidden="true" className="size-3.5" />
                    Saved
                  </Chip>
                  <span className="text-caption text-muted">Personal access token</span>
                  <span className="flex-1" />
                  <Button size="sm" disabled={saving} onClick={() => edit(r.key, { replacing: true })}>
                    Replace
                  </Button>
                  <Button size="sm" disabled={saving} onClick={() => edit(r.key, { clear: true, token: '' })}>
                    Clear
                  </Button>
                </div>
              ) : (
                <Field id={`gitlab-token-${r.key}`} label="Personal access token">
                  <Input
                    id={`gitlab-token-${r.key}`}
                    type="password"
                    className="text-ui"
                    autoComplete="new-password"
                    spellCheck={false}
                    required={r.auth_source === 'pat' && !kept && !r.clear}
                    disabled={saving}
                    placeholder={kept ? 'Leave blank to keep the saved token' : 'glpat-…'}
                    value={r.token}
                    onChange={(e) =>
                      edit(r.key, {
                        token: e.target.value,
                        ...(e.target.value && r.clear ? { clear: false, replacing: true } : {}),
                      })
                    }
                  />
                  <Note>
                    {r.clear
                      ? 'The saved token is removed when you save.'
                      : 'Saved privately on the server. The token is never shown again.'}
                  </Note>
                </Field>
              ))}
            {r.saved?.token_error && <Note tone="error">{r.saved.token_error}</Note>}
            <div className="flex justify-end">
              <Button
                size="sm"
                disabled={saving}
                aria-label={`Remove ${r.host.trim() || 'host'}`}
                onClick={() => setDraft(rows.filter((o) => o.key !== r.key))}
              >
                Remove
              </Button>
            </div>
          </section>
        );
      })}
      {draft && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" variant="primary" loading={saving}>
            Save hosts
          </Button>
          <Button size="sm" disabled={saving} onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </div>
      )}
    </form>
  );
}

const ROLES: Record<number, string> = {
  5: 'Minimal access',
  10: 'Guest',
  15: 'Planner',
  20: 'Reporter',
  25: 'Security Manager',
  30: 'Developer',
  40: 'Maintainer',
  50: 'Owner',
};

/** Each UAM instance's last GitLab check, by API client: the page shows it at once while it checks again. */
let lastStatus = new WeakMap<object, GitLabStatus>();
/** Forgets every instance's last check, as a reload does (tests start from none). */
export function forgetGitLabStatus() {
  lastStatus = new WeakMap();
}

export function GitLabSettings({
  automatic,
  hosts,
}: Readonly<{
  automatic?: { on: boolean; saving: boolean; onChange: (on: boolean) => void };
  hosts?: { list: GitLabHostSetting[]; saving: boolean; onSave: (hosts: GitLabHostPatch[]) => Promise<boolean> };
}>) {
  const api = useApi();
  const [check, setCheck] = useState(0);
  const [result, setResult] = useState<{ client: typeof api; check: number; status?: GitLabStatus; error?: string }>();
  const last = lastStatus.get(api);
  // Until this page's check answers, the instance's last one shows, as a check in progress.
  const current = result?.client === api ? result : last && { client: api, check: -1, status: last };
  const busy = current?.check !== check;
  const status = current?.status;

  useEffect(() => {
    let active = true;
    void api.gitlabStatus().then(
      (status) => {
        lastStatus.set(api, status);
        if (active) setResult({ client: api, check, status });
      },
      (error: unknown) => {
        // A failed check shows no earlier status, here or on the next open.
        lastStatus.delete(api);
        if (active) setResult({ client: api, check, error: describeError(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [api, check]);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {automatic && (
        <div data-setting="gitlab-auto" className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-1">
            <h3 className="text-ui font-medium text-ink">Automatic investigation</h3>
            <Note id="gitlab-auto-description">
              Start a Utility-model thread when a pipeline fails for a UAM commit. Off: choose Investigate on the
              thread's pipeline.
            </Note>
          </div>
          <Switch
            aria-label="Automatic investigation"
            aria-describedby="gitlab-auto-description"
            checked={automatic.on}
            disabled={automatic.saving}
            onCheckedChange={automatic.onChange}
            className="mt-0.5"
          />
        </div>
      )}
      {hosts && <GitLabHosts {...hosts} />}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-ui font-medium text-ink">Connection</h3>
        <Button variant="secondary" size="lg" loading={busy} onClick={() => setCheck((n) => n + 1)}>
          <RefreshCw aria-hidden="true" />
          Check access
        </Button>
      </div>
      {busy && !status && <Skeleton label="Checking GitLab access…" rows={4} />}
      {!busy && current?.error && (
        <Note tone="error" role="alert">
          {current.error} Try Check access again.
        </Note>
      )}
      {status && (
        <div aria-busy={busy} className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2" role="status">
            <span className="break-all text-ui font-medium text-ink">{status.hostname || 'GitLab connection'}</span>
            <Chip tone={busy ? 'muted' : status.authenticated ? 'success' : 'warning'}>
              {!busy && status.authenticated && <Check aria-hidden="true" className="size-3.5" />}
              {busy ? 'Checking…' : status.authenticated ? 'Authenticated' : 'Not verified'}
            </Chip>
          </div>
          {status.authenticated && status.auth_source && SIGNED_IN[status.auth_source] && (
            <Note>Signed in with {SIGNED_IN[status.auth_source]}</Note>
          )}
          {status.message && <Note tone="warn">{status.message}</Note>}
          {status.authenticated && (
            <>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-3 text-ui">
                <dt className="text-muted">Account</dt>
                <dd className="min-w-0 break-words text-ink">
                  {status.name && <span>{status.name} </span>}
                  <span className="text-muted">@{status.username}</span>
                </dd>
                {status.project && (
                  <>
                    <dt className="text-muted">Project</dt>
                    <dd className="break-all text-ink">{status.project.path}</dd>
                    <dt className="text-muted">Project access</dt>
                    <dd className="text-ink">
                      {status.project.readable
                        ? status.project.access_level
                          ? (ROLES[status.project.access_level] ?? `Access level ${status.project.access_level}`)
                          : 'Readable · role not reported'
                        : 'Could not verify project access'}
                    </dd>
                  </>
                )}
                <dt className="text-muted">Token scopes</dt>
                <dd className="min-w-0 break-words text-ink">
                  {status.token?.scopes ? (
                    status.token.scopes.length ? (
                      <span className="flex flex-wrap gap-x-3 gap-y-1">
                        {status.token.scopes.map((scope) => (
                          <code key={scope} className="break-all font-mono text-caption">
                            {scope}
                          </code>
                        ))}
                      </span>
                    ) : (
                      'No standard scopes reported'
                    )
                  ) : (
                    'Not available'
                  )}
                </dd>
                <dt className="text-muted">Expires</dt>
                <dd className="text-ink">
                  {status.token ? (
                    status.token.expires_at ? (
                      <time dateTime={status.token.expires_at}>
                        {status.token.expires_at.includes('T')
                          ? dateTime(status.token.expires_at)
                          : status.token.expires_at}
                      </time>
                    ) : (
                      'No expiry reported'
                    )
                  ) : (
                    'Not available'
                  )}
                </dd>
              </dl>
              {!status.token && (
                <Note>GitLab did not return token details. This instance or credential may not expose them.</Note>
              )}
            </>
          )}
          <Note>
            Checked <time dateTime={status.checked_at}>{dateTime(status.checked_at)}</time>
            {busy && ' · Checking again…'}
          </Note>
        </div>
      )}
    </div>
  );
}

export function searchGitLab(add: AddSetting, { settings }: SearchSources) {
  add('gitlab', 'gitlab-auto', 'Automatic investigation', 'failed pipelines', !!settings.gitlab_auto_investigate);
}

export function GitLabPage({ saving, save, saveList }: Readonly<Omit<SettingsSave, 'saveChecked'>>) {
  const { settings, loaded } = useApp();
  return (
    <Section id="gitlab" title="GitLab">
      <GitLabSettings
        automatic={
          loaded
            ? {
                on: !!settings.gitlab_auto_investigate,
                saving,
                onChange: (gitlab_auto_investigate) => void save({ gitlab_auto_investigate }),
              }
            : undefined
        }
        hosts={
          loaded
            ? {
                list: settings.gitlab_hosts ?? [],
                saving,
                onSave: (gitlab_hosts) => saveList({ gitlab_hosts }, 'the GitLab hosts'),
              }
            : undefined
        }
      />
    </Section>
  );
}
