// Access: who can open UAM, and which domains the pages that agents make can reach.
import { Card, CodeBlock, InlineForm, List, ListItem, PlusIcon, SettingGroup, Field, Code } from '@nodaic/ui';
import { useCallback, useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, errorCode, type RememberedSecret } from '../../api';
import { pushEndpoint } from '../../lib/notifyPush';
import { usePage } from '../../lib/page';
import { Note, useSettings } from '../common';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Left } from '../ui/left';
import { ListGroup, Page, PageLists, Said, SettingRow, ifRefused } from './parts';
import { useKept, useLeft, useRows } from './save';

export function AccessPage({ onLogout }: Readonly<{ onLogout?: () => void }>) {
  return (
    <Page>
      {onLogout && <SignIns onLogout={onLogout} />}
      <PageLists
        label="Passwords and domains"
        lists={[
          {
            id: 'secrets',
            title: 'Saved passwords and tokens',
            settings: ['saved-secrets'],
            content: <SavedSecrets />,
          },
          { id: 'domains', title: 'Trusted domains', settings: ['trusted-domains'], content: <TrustedDomains /> },
        ]}
      />
    </Page>
  );
}

/** This browser's sign-in, the other browsers', and the token that all of them sign in with. */
function SignIns({ onLogout }: Readonly<{ onLogout: () => void }>) {
  const api = useApi();
  const { run, waits } = useRows();
  const [asked, setAsked] = useState<'others' | 'token' | null>(null);
  /** Shown once: Done and another page forget it. */
  const [made, setMade] = useState<{ token: string; warning?: string } | null>(null);
  const busy = waits('logout-others') || waits('access-token');
  // Some of it can be done when the notifications of this browser could not be saved: the service says what.
  const said = (what: string) => (e: unknown) => {
    if (errorCode(e) === 'notifications_not_saved') throw e;
    throw new Error(`Could not ${what}: ${describeError(e)}`);
  };
  const others = () =>
    run(
      'logout-others',
      async () => api.signOutOthers(await pushEndpoint()).catch(said('sign out the other browsers')),
      { doing: 'Signing out', done: 'All other browsers are signed out' },
    );
  const token = () =>
    run(
      'access-token',
      async () => setMade(await api.newAccessToken(await pushEndpoint()).catch(said('make a new access token'))),
      { doing: 'Making it', done: false },
    );
  const ask = (what: 'others' | 'token', title: string, text: string, label: string, act: () => unknown) =>
    asked === what
      ? {
          title,
          text: <p>{text}</p>,
          onCancel: () => setAsked(null),
          actions: (
            <Button
              variant="destructive"
              onClick={() => {
                setAsked(null);
                act();
              }}
            >
              {label}
            </Button>
          ),
        }
      : null;
  return (
    <SettingGroup split title="Who can open UAM">
      <SettingRow id="logout" title="This browser" help="Ends this browser's sign-in to UAM.">
        <Button size="sm" variant="secondary" onClick={onLogout}>
          Log out
        </Button>
      </SettingRow>
      <SettingRow
        id="logout-others"
        title="Other browsers"
        help="Ends every other sign-in at once, for example of a lost phone. Threads go on."
        more="The other browsers can sign in again with the access token."
        question={ask(
          'others',
          'All other browsers are signed out.',
          'Their open pages, file links and notifications stop at once. Threads go on. If someone else can have the access token, make a new one instead.',
          'Sign out others',
          others,
        )}
      >
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsked('others')}>
          Sign out all others…
        </Button>
      </SettingRow>
      <SettingRow
        id="access-token"
        title="Access token"
        help="What a browser signs in with. A new one signs out all other browsers."
        question={ask(
          'token',
          'The present token stops working, and all other browsers are signed out.',
          'Threads go on, and this browser stays signed in.',
          'Make a new token',
          token,
        )}
      >
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => {
            setMade(null);
            setAsked('token');
          }}
        >
          Make a new token…
        </Button>
      </SettingRow>
      {made && (
        <Card role="status" className="my-2 flex flex-col gap-2">
          <Note>
            The new access token, shown once. On the server, <Code plain>uam web</Code> prints it again.
          </Note>
          <CodeBlock code={made.token} copyLabel="Copy the new access token" wrap="anywhere" />
          {made.warning && (
            <Note tone="error" role="alert">
              {made.warning}
            </Note>
          )}
          <div>
            <Button size="sm" variant="secondary" onClick={() => setMade(null)}>
              Done
            </Button>
          </div>
        </Card>
      )}
    </SettingGroup>
  );
}

/** The passwords and tokens that UAM remembers for its commands, and the way to forget one. */
function SavedSecrets() {
  const api = useApi();
  const { run, answerOf, waits } = useRows();
  const projects = usePage((s) => s.projects);
  const [secrets, setSecrets] = useState<RememberedSecret[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(
    () =>
      api.savedSecrets().then(
        (answer) => {
          setSecrets(answer.secrets);
          setFailed(false);
        },
        () => setFailed(true),
      ),
    [api],
  );
  useEffect(() => void load(), [load]);
  return (
    <ListGroup
      data-setting="saved-secrets"
      title="Saved passwords and tokens"
      info="What UAM remembers for commands that need it. The values are only in the memory of UAM: a restart or 24 hours ends them, and nothing shows them. The card of such a command saves one."
    >
      {failed && <Note tone="error">Could not read the list.</Note>}
      {secrets?.length === 0 && <Said>None.</Said>}
      {!!secrets?.length && (
        <List dense aria-label="Saved passwords and tokens">
          {secrets.map(({ id, name, project_id, until, quiet_until }) => (
            <ListItem
              key={id}
              title={name}
              answer={ifRefused(answerOf(`saved-secret ${id}`))}
              actions={
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Forget ${name}`}
                  disabled={waits(`saved-secret ${id}`)}
                  onClick={() => void run(`saved-secret ${id}`, () => api.forgetSecret(id).then(load, load))}
                >
                  Forget
                </Button>
              }
            >
              {projects.find((project) => project.id === project_id)?.name ?? 'No project'}, <Left until={until} />
              {quiet_until && (
                <>
                  . A command runs without asking: <Left until={quiet_until} />
                </>
              )}
            </ListItem>
          ))}
        </List>
      )}
    </ListGroup>
  );
}

/** What a trusted domain matches, in words. */
export function describeTrustedDomain(domain: string): string {
  const wildcard = domain.startsWith('*.');
  const [host, port] = (wildcard ? domain.slice(2) : domain).split(':');
  const on = port ? `, on port ${port} only` : '';
  if (wildcard) return `Any subdomain of ${host}, not ${host} itself${on}`;
  return port ? `This host${on}` : 'This host only';
}

function TrustedDomains() {
  const domains = useSettings().trusted_domains ?? [];
  const { save, takeBack, answerOf, waits } = useRows();
  const [draft, setDraft] = useKept<string | null>('trusted-domains', null);
  const { rows, leave, leftOf, forget } = useLeft(domains);
  const refused = answerOf('trusted-domains');
  const busy = waits('trusted-domains');
  const close = () => setDraft(null);
  const idOf = (domain: string) => `trusted-domain ${domain}`;
  function add(domain: string) {
    // The service checks and writes the entry, so the list shows its answer only.
    void save('trusted-domains', { trusted_domains: [...domains, domain] }, true).then((ok) => ok && close());
  }
  function remove(domain: string) {
    leave(domain);
    void save(idOf(domain), { trusted_domains: domains.filter((d) => d !== domain) }).then(
      (ok) => ok || forget(domain),
    );
  }
  function putBack(domain: string) {
    const all = rows.filter((d) => d === domain || domains.includes(d));
    forget(domain);
    void takeBack(idOf(domain), { trusted_domains: all });
  }
  return (
    <ListGroup
      data-setting="trusted-domains"
      title="Trusted domains"
      info="Published pages and opened HTML files can load files from these domains, and can send data to them. A page that is open now takes a change when you open it again."
      aside={
        <Button size="sm" variant="secondary" disabled={draft !== null} onClick={() => setDraft('')}>
          <PlusIcon />
          Add domain
        </Button>
      }
    >
      {draft !== null && (
        <InlineForm
          aria-label="Add a trusted domain"
          noValidate
          // What the step permits, while the form is open.
          note="Pages can send data to this domain."
          onCancel={() => !draft.trim() && close()}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && draft.trim()) add(draft.trim());
          }}
          actions={
            <>
              <Button type="submit" variant="primary" loading={busy} disabled={!draft.trim()}>
                Add
              </Button>
              <Button variant="secondary" disabled={busy} onClick={close}>
                Cancel
              </Button>
            </>
          }
        >
          <Field
            label="Domain"
            info="*.example.com means each subdomain of example.com."
            error={refused?.kind === 'refused' ? refused.text : undefined}
          >
            <Input
              code
              className="w-80 max-w-full"
              spellCheck={false}
              autoComplete="off"
              autoCapitalize="none"
              placeholder="grafana.corp.example.com"
              readOnly={busy}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </Field>
        </InlineForm>
      )}
      {rows.length > 0 ? (
        <>
          <List dense aria-label="Trusted domains">
            {rows.map((domain) => (
              <ListItem
                key={domain}
                title={<Code plain>{domain}</Code>}
                gone={leftOf(domain, () => putBack(domain))}
                answer={ifRefused(answerOf(idOf(domain)))}
                actions={
                  <Button size="sm" variant="secondary" aria-label={`Remove ${domain}`} onClick={() => remove(domain)}>
                    Remove
                  </Button>
                }
              >
                {describeTrustedDomain(domain)}
              </ListItem>
            ))}
          </List>
        </>
      ) : (
        <Said>No domains.</Said>
      )}
    </ListGroup>
  );
}
