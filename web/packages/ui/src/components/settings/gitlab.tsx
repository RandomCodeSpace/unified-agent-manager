// GitLab: how UAM signs in to each host, and what the last check of the connection said.
import {
  CheckIcon,
  DescriptionList,
  Field,
  InlineForm,
  List,
  ListItem,
  PlusIcon,
  SettingGroup,
  Text,
  type Description,
  Code,
} from '@nodaic/ui';
import { useEffect, useState, type SubmitEvent } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  type GitLabAuthSource,
  type GitLabHostPatch,
  type GitLabHostSetting,
  type GitLabStatus,
} from '../../api';
import { dateTime, Note, Skeleton, useSettings } from '../common';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { Fault, Refusal, RowAnswer, Said, type RowQuestion } from './parts';
import { useKept, useRows } from './save';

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
const ID = 'gitlab-host';

/** The host that is added or edited; `original` is its saved name. Its token is no part of it: that is not kept. */
interface HostDraft {
  original?: string;
  /** The name that the form opened with: of a host that is saved, or that only the server knows. */
  opened?: string;
  host: string;
  auth_source: GitLabAuthSource;
  clear: boolean;
}
const usesToken = (source: GitLabAuthSource) => source === 'auto' || source === 'pat' || source === '';
/** The service keeps the token of a host that is sent without one. */
const asSaved = ({ host, auth_source }: GitLabHostSetting): GitLabHostPatch => ({ host, auth_source });

export function GitLab({ checks }: Readonly<{ checks: number }>) {
  const hosts = useSettings().gitlab_hosts ?? [];
  const { save, waits } = useRows();
  const [draft, setDraft] = useKept<HostDraft | null>(ID, null);
  const [asked, setAsked] = useState<string | null>(null);
  const [saves, setSaves] = useState(0);
  const { status, busy, error, again } = useStatus(checks + saves);
  const edit = (host: string) => {
    const saved = hosts.find((h) => h.host === host);
    setDraft({ original: saved?.host, opened: host, host, auth_source: saved?.auth_source || 'auto', clear: false });
  };
  const send = (list: GitLabHostPatch[]) =>
    save(ID, { gitlab_hosts: list as GitLabHostSetting[] }, true).then((ok) => {
      if (ok) setSaves((n) => n + 1);
      return ok;
    });
  // The check is of one host: the one that glab or the saved list names first.
  const checked = status?.hostname ?? '';
  const failed = !!status && !busy && !status.authenticated;
  const names = [...new Set([...hosts.map((h) => h.host), ...(checked && status?.authenticated ? [checked] : [])])];
  const buttons = (name: string) => {
    const saved = hosts.some((h) => h.host === name);
    const word = failed && name === checked ? 'Sign in again' : 'Edit';
    return (
      <>
        <Button
          size="sm"
          variant="secondary"
          disabled={!!draft}
          aria-label={`${word} ${name}`}
          onClick={() => edit(name)}
        >
          {word}
        </Button>
        {saved && (
          <Button
            size="sm"
            variant="secondary"
            disabled={!!draft || waits(ID)}
            aria-label={`Remove ${name}`}
            onClick={() => setAsked(name)}
          >
            Remove…
          </Button>
        )}
      </>
    );
  };
  const removal = (name: string, token: boolean): RowQuestion => ({
    title: token ? 'The saved token will be lost.' : 'UAM forgets how it signs in to this host.',
    text: <p>Pipelines, reviews and issues of this host stop until UAM can sign in to it again.</p>,
    onCancel: () => setAsked(null),
    actions: (
      <Button
        variant="destructive"
        onClick={() => {
          setAsked(null);
          void send(hosts.filter((h) => h.host !== name).map(asSaved));
        }}
      >
        Remove {name}
      </Button>
    ),
  });
  const form = (
    <HostForm
      draft={draft}
      setDraft={setDraft}
      hosts={hosts}
      busy={waits(ID)}
      onSave={(host) =>
        send(
          draft?.original
            ? hosts.map((h) => (h.host === draft.original ? host : asSaved(h)))
            : [...hosts.map(asSaved), host],
        )
      }
    />
  );
  return (
    <SettingGroup
      data-setting="gitlab"
      title="GitLab"
      info="For a host that is not saved here, UAM uses GITLAB_TOKEN or GL_TOKEN, Git Credential Manager or the glab CLI of the server, where it finds one."
      aside={
        <Button
          size="sm"
          variant="secondary"
          disabled={!!draft}
          onClick={() => setDraft({ host: '', auth_source: 'auto', clear: false })}
        >
          <PlusIcon />
          Add host
        </Button>
      }
    >
      {draft && !hosts.some((h) => h.host === draft.original) && form}
      {names.map((name) => {
        const saved = hosts.find((h) => h.host === name);
        if (draft?.original === name) return <div key={name}>{form}</div>;
        if (failed && name === checked && asked !== name)
          return (
            <Fault key={name} tone="danger" title={name} action={buttons(name)}>
              {status.message ?? 'The host did not accept the sign-in.'}
            </Fault>
          );
        return (
          <List key={name} aria-label={name}>
            <ListItem
              mark={
                status?.authenticated && name === checked ? (
                  <Text as="span" tone="success">
                    <CheckIcon />
                  </Text>
                ) : undefined
              }
              title={name}
              actions={buttons(name)}
              question={asked === name ? removal(name, !!saved?.token_present) : null}
            >
              {saved
                ? [
                    SOURCES.find((s) => s.value === (saved.auth_source || 'auto'))?.label,
                    saved.token_present && 'token saved',
                  ]
                    .filter(Boolean)
                    .join(', ')
                : 'Not saved here: the sign-in of the server answers.'}
              {saved?.token_error && <Note tone="error">{saved.token_error}</Note>}
            </ListItem>
          </List>
        );
      })}
      <RowAnswer id={ID} />
      {!names.length && !draft && <Said>No hosts.</Said>}
      {/* A host that is not in the list still says why it does not answer. */}
      {failed && !names.includes(checked) && status.message && <Said>{status.message}</Said>}
      {!status && !error && <Skeleton label="Checking GitLab access…" rows={2} />}
      {error && <Refusal text={error} again={again} />}
      {status && <Facts status={status} busy={busy} />}
    </SettingGroup>
  );
}

/** The last check of the connection. Until the present one answers, the last one of this window stands. */
function useStatus(checks: number) {
  const api = useApi();
  const [last, setLast] = useKept<{ api: ReturnType<typeof useApi>; status: GitLabStatus } | null>(
    'last gitlab status',
    null,
  );
  const [tries, setTries] = useState(0);
  const now = checks + tries;
  const [answer, setAnswer] = useState<{ check: number; error?: string }>();
  useEffect(() => {
    let active = true;
    api.gitlabStatus().then(
      (status) => {
        if (!active) return;
        setLast({ api, status });
        setAnswer({ check: now });
      },
      (e: unknown) => {
        if (!active) return;
        // A failed check shows no earlier status, here or on the next open.
        setLast(null);
        setAnswer({ check: now, error: describeError(e) });
      },
    );
    return () => {
      active = false;
    };
  }, [api, now, setLast]);
  const busy = answer?.check !== now;
  // Another instance has another account.
  const status = last?.api === api ? last.status : null;
  return { status, busy, error: busy ? undefined : answer?.error, again: () => setTries((n) => n + 1) };
}

function HostForm({
  draft: d,
  setDraft,
  hosts,
  busy,
  onSave,
}: Readonly<{
  draft: HostDraft | null;
  setDraft: (draft: HostDraft | null) => void;
  hosts: GitLabHostSetting[];
  busy: boolean;
  onSave: (host: GitLabHostPatch) => Promise<boolean>;
}>) {
  /** Not kept: another page forgets it. */
  const [token, setToken] = useState('');
  if (!d) return null;
  const host = d.host.trim();
  // The service knows the token by the name of the host.
  const kept = !d.clear && hosts.some((h) => h.host === host && h.token_present);
  const change = (next: Partial<HostDraft>) => setDraft({ ...d, ...next });
  const source = hosts.find((h) => h.host === d.original)?.auth_source || 'auto';
  const written = host !== (d.opened ?? '') || d.auth_source !== source || d.clear || !!token;
  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    void onSave({
      host,
      auth_source: d!.auth_source,
      ...(token ? { token } : d!.clear ? { clear_token: true } : {}),
    }).then((ok) => ok && setDraft(null));
  }
  return (
    <InlineForm
      className="my-2"
      aria-label={d.original ? `Edit ${d.original}` : 'Add a GitLab host'}
      onSubmit={submit}
      onCancel={() => !busy && !written && setDraft(null)}
      actions={
        <>
          <Button type="submit" variant="primary" loading={busy}>
            Save host
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
        <Field label="Host">
          <Input
            required
            code
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="none"
            placeholder="gitlab.example.com"
            readOnly={busy}
            value={d.host}
            onChange={(e) => change({ host: e.target.value })}
          />
        </Field>
        <Field
          label="Sign in with"
          info="Auto tries a saved token, then GITLAB_TOKEN or GL_TOKEN, Git Credential Manager and the glab CLI."
        >
          <Select
            wide
            disabled={busy}
            value={d.auth_source || 'auto'}
            items={SOURCES}
            onValueChange={(source) => change({ auth_source: source as GitLabAuthSource })}
          />
        </Field>
        {usesToken(d.auth_source) && (
          <Field
            label="Personal access token"
            info="UAM keeps it on the server and never shows it again."
            // Only while there is something to lose, or something that stays.
            hint={
              token ? 'Another page forgets it before you save.' : kept ? 'Empty keeps the saved token.' : undefined
            }
          >
            <Input
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              required={d.auth_source === 'pat' && !kept && !d.clear}
              placeholder="glpat-…"
              readOnly={busy}
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                if (e.target.value && d.clear) change({ clear: false });
              }}
            />
          </Field>
        )}
      </div>
      {usesToken(d.auth_source) && (kept || d.clear) && !token && (
        <Checkbox checked={d.clear} disabled={busy} onCheckedChange={(clear) => change({ clear })}>
          Delete the saved token
        </Checkbox>
      )}
      <RowAnswer id={ID} />
    </InlineForm>
  );
}

/** Who UAM is on the checked host, and what the credential can do. */
function Facts({ status: s, busy }: Readonly<{ status: GitLabStatus; busy: boolean }>) {
  const items: Description[] = [];
  const add = (label: string, value: Description['value']) => items.push({ key: label, label, value });
  if (s.authenticated) {
    if (s.auth_source && SIGNED_IN[s.auth_source]) add('Signed in with', SIGNED_IN[s.auth_source]);
    add('Account', `${s.name ? `${s.name} ` : ''}@${s.username}`);
    if (s.project) {
      add('Project', s.project.path);
      let access = 'Could not verify project access';
      if (s.project.readable)
        access = s.project.access_level
          ? (ROLES[s.project.access_level] ?? `Access level ${s.project.access_level}`)
          : 'Readable, role not reported';
      add('Project access', access);
    }
    let scopes: Description['value'] = 'Not available';
    if (s.token?.scopes)
      scopes = s.token.scopes.length ? <Code plain>{s.token.scopes.join(' ')}</Code> : 'No standard scopes reported';
    add('Token scopes', scopes);
    const until = s.token?.expires_at;
    let expires = s.token ? 'No expiry reported' : 'Not available';
    if (until) expires = until.includes('T') ? dateTime(until) : until;
    add('Expires', expires);
  }
  return (
    <div aria-busy={busy} className="flex flex-col gap-2 py-2">
      {items.length > 0 && <DescriptionList orientation="between" items={items} />}
      <Note role="status">
        {s.authenticated && !s.token && 'GitLab did not return token details. '}
        {busy ? 'Checking again. ' : ''}Checked <time dateTime={s.checked_at}>{dateTime(s.checked_at)}</time>
      </Note>
    </div>
  );
}
