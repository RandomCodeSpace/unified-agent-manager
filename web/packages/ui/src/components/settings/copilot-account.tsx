import {
  ButtonLink,
  Card,
  CheckIcon,
  CopyIcon,
  ExternalIcon,
  Field,
  InlineForm,
  Link,
  Question,
  SettingGroup,
} from '@nodaic/ui';
import type { ReactNode } from 'react';
import type { ProviderAccount, ProviderInfo } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { Note, Skeleton, Spinner } from '../common';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Fault, Refusal, SettingRow, Mono } from './parts';
import { useCopilotAccount, type CopilotSignIn } from './useCopilotAccount';

/** GitHub's page for a new fine-grained personal access token. */
export const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';

/** How a signed-in Copilot gets its credential, in words after "Signed in as octocat, "; never the credential. */
export function sourceText(a: ProviderAccount): ReactNode {
  switch (a.source) {
    case 'stored':
      return 'through a sign-in that Copilot stored on this server.';
    case 'env':
      return (
        <>
          through the token in <Mono>{a.env_var || 'an environment variable'}</Mono>, set where the service starts.
        </>
      );
    case 'gh-cli':
      return 'through the GitHub CLI (gh) on this server.';
    default:
      return 'through a credential that the Copilot CLI found on this server.';
  }
}

/** What GitHub refused, by where the runtime got the sign-in. */
function rejectedText(a: ProviderAccount): string {
  switch (a.source) {
    case 'stored':
      return 'The saved sign-in';
    case 'env':
      return `The token in ${a.env_var || 'the service environment'}`;
    case 'gh-cli':
      return 'The GitHub CLI (gh) sign-in';
    default:
      return 'The sign-in';
  }
}

const GITHUB = 'https://github.com';

/** ` on <host>` for an account on another GitHub host than github.com, else nothing. */
const onHost = (host?: string) => (host && host !== GITHUB ? ` on ${host.replace(/^https?:\/\//, '')}` : '');

/** What the sign-in is, in the words that the page needs. */
function reading(account: ProviderAccount) {
  const { linked, env_var: env } = account;
  const stored = account.signed_in && account.source === 'stored';
  return {
    env,
    linked,
    host: onHost(account.host),
    // GitHub refuses the sign-in Copilot still reports (revoked or expired): it is signed in again like a signed-out one.
    rejected: account.signed_in && !!account.rejected,
    // Signed in as another account than the one this server is linked to: Copilot is unavailable until that is fixed.
    mismatch:
      account.signed_in &&
      !!linked &&
      (account.login?.toLowerCase() !== linked.login.toLowerCase() ||
        (account.host || GITHUB) !== (linked.host || GITHUB)),
    viaGh: account.signed_in && account.source === 'gh-cli' && !env,
    // Change account signs out only a stored sign-in; another stays signed in and its account is linked at once.
    unlinkSignsOut: stored,
    canSignOut: stored && !env,
  };
}
type Reading = ReturnType<typeof reading>;

/**
 * Whether the server's Copilot is signed in, as whom and how, read again each time the page opens; sign in with GitHub (a
 * device code approved on GitHub) or with a token (sent straight to Copilot, never kept here), and sign out of a stored
 * sign-in. Each applies to every thread on this server, so a replaced or removed sign-in asks first. Device sign-in is
 * offered only while signed out: its restart would cut open conversations. The server is linked to one account, the first
 * one signed in: a sign-in as another is refused, and Change account clears the link and signs out a stored sign-in.
 * `children` are more rows of this provider.
 */
export function CopilotAccount({
  provider,
  checks,
  children,
}: Readonly<{ provider: ProviderInfo; checks: number; children?: ReactNode }>) {
  const sign = useCopilotAccount(provider, checks);
  const { account, error, formError, done, deviceCapable, device, waiting, starting } = sign;
  const is = account && reading(account);
  const offerDevice = !!is && deviceCapable && !is.env && (!account.signed_in || is.rejected);
  return (
    <SettingGroup
      data-setting={`account-${provider.name}`}
      title={provider.display_name}
      detail={
        account?.signed_in &&
        !is?.rejected && (
          <span role="status">
            Signed in{account.login && ` as ${account.login}`}
            {is?.host}, {sourceText(account)}
          </span>
        )
      }
    >
      {!account && error && <Refusal text={`Could not read the Copilot sign-in: ${error}`} again={sign.readAgain} />}
      {!account && !error && <Skeleton label="Reading the Copilot sign-in…" rows={2} />}
      {is && (
        <>
          <Faults account={account} is={is} sign={sign} offerDevice={offerDevice} />
          {offerDevice && device?.state === 'failed' && (
            <Refusal
              text={`Could not sign in: ${device.error || 'GitHub did not confirm the sign-in.'}`}
              again={starting ? undefined : sign.startDevice}
            />
          )}
          {offerDevice && waiting && <DeviceCode sign={sign} />}
          {!is.env && !(offerDevice && waiting) && <TokenRow account={account} viaGh={is.viaGh} sign={sign} />}
          <SignOutRows account={account} is={is} sign={sign} />
          {formError && <Refusal text={formError} />}
          {done && (
            <Note role="status" className="py-2">
              {done}
            </Note>
          )}
          {!deviceCapable && (
            <Note className="py-2">
              Signing in with a code shown in the browser is not supported here. To use it, run{' '}
              <Mono>copilot login</Mono> on the server as the user that runs UAM, then choose Check again.
            </Note>
          )}
        </>
      )}
      {children}
    </SettingGroup>
  );
}

/** Why threads cannot run, or why the sign-in cannot change here, with the step that helps. */
function Faults({
  account,
  is: { rejected, env, host, linked, mismatch },
  sign: { waiting, starting, busy, deviceCapable, startDevice, openForm },
  offerDevice,
}: Readonly<{ account: ProviderAccount; is: Reading; sign: CopilotSignIn; offerDevice: boolean }>) {
  return (
    <>
      {rejected && (
        <Fault
          tone="danger"
          title={`GitHub rejects the sign-in${account.login ? ` for ${account.login}` : ''}${host}`}
          action={
            !env &&
            !waiting && (
              <Button
                size="sm"
                variant="secondary"
                loading={starting}
                disabled={busy}
                onClick={deviceCapable ? startDevice : openForm}
              >
                Sign in again
              </Button>
            )
          }
        >
          {rejectedText(account)} was revoked or expired, so threads cannot start or run. {account.rejected}.
        </Fault>
      )}
      {!account.signed_in && (
        <Fault
          tone="warning"
          role="status"
          title="Signed out"
          action={
            offerDevice &&
            !waiting && (
              <Button size="sm" variant="primary" loading={starting} disabled={busy} onClick={startDevice}>
                Sign in with GitHub
              </Button>
            )
          }
        >
          Threads cannot start or run until Copilot is signed in.
          {account.message && ` Copilot says: ${account.message}`}
          {offerDevice &&
            !waiting &&
            ' Get a code here, enter it on GitHub and approve Copilot CLI. Every thread on this server then uses that account.'}
          {linked && ` Use the GitHub account ${linked.login}${onHost(linked.host)}: this server is linked to it.`}
        </Fault>
      )}
      {mismatch && linked && (
        <Fault tone="warning" title={`This server is linked to ${linked.login}${onHost(linked.host)}`}>
          GitHub Copilot is signed in as {account.login}
          {host}. Sign in as {linked.login}, or change the account.
        </Fault>
      )}
      {env && (
        <Fault tone="warning" title="The service environment has a token">
          The token in <Mono>{env}</Mono> takes precedence over any sign-in made here, so signing in and out here is
          off. Change or remove it where the service starts, then restart the service.
        </Fault>
      )}
    </>
  );
}

/** The code to enter on GitHub, while GitHub waits for it. */
function DeviceCode({ sign: { device, handed, copyButton, cancelDevice } }: Readonly<{ sign: CopilotSignIn }>) {
  const [copied, copy] = useCopied();
  const code = device?.user_code;
  return (
    <Card className="my-2 flex flex-col gap-3">
      {code && (
        <>
          <div role="group" aria-label="Device code" className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <span className="min-w-0 font-mono text-display-md text-ink select-all [overflow-wrap:anywhere]">
              {code}
            </span>
            <Button ref={copyButton} variant="secondary" onClick={() => copy(code)}>
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? 'Copied' : 'Copy code'}
            </Button>
          </div>
          <Note>
            {handed
              ? `${handed.copied ? 'The code is copied. Paste it' : 'Enter the code'} on GitHub and approve Copilot CLI. If no GitHub tab opened, use Open GitHub. This page updates when you are done.`
              : 'Enter the code on GitHub and approve Copilot CLI. This page updates when you are done.'}
          </Note>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {code && device?.verification_uri && (
          <ButtonLink href={device.verification_uri} target="_blank" variant="primary">
            Open GitHub
            <ExternalIcon />
          </ButtonLink>
        )}
        <Button variant="secondary" onClick={cancelDevice}>
          Cancel
        </Button>
        <span role="status" className="flex items-center gap-2 text-caption text-warning">
          <Spinner />
          {code ? 'Waiting for approval on GitHub…' : 'Getting a code from GitHub…'}
        </span>
      </div>
    </Card>
  );
}

/** A sign-in with a token: the first one shows its form, another one after the press. */
function TokenRow({
  account,
  viaGh,
  sign: { token, setToken, busy, submit, asked, setAsked, signIn, replacing, openForm, closeForm },
}: Readonly<{ account: ProviderAccount; viaGh: boolean; sign: CopilotSignIn }>) {
  return (
    <>
      <SettingRow
        id="copilot-token"
        title={account.signed_in ? 'Use another token' : 'Sign in with a token'}
        help="Changes the account for every thread on this server."
        more={
          <>
            The <Mono>copilot</Mono> command run as the same user here uses it too.
            {viaGh && (
              <>
                {' '}
                To sign the present account out, run <Mono>gh auth logout</Mono> on the server.
              </>
            )}
          </>
        }
      >
        {account.signed_in && (
          <Button
            size="sm"
            variant="secondary"
            aria-expanded={replacing}
            disabled={busy}
            onClick={replacing ? closeForm : openForm}
          >
            Enter a token
          </Button>
        )}
      </SettingRow>
      {(!account.signed_in || replacing) && (
        <InlineForm
          aria-label="Sign in with a token"
          className="mb-2"
          onSubmit={submit}
          onCancel={account.signed_in ? closeForm : undefined}
          actions={
            <Question
              open={asked === 'replace'}
              title={`Every thread on this server will use the account of the token instead of ${account.login || 'the present one'}.`}
              onCancel={() => setAsked(null)}
              actions={
                <Button variant="primary" onClick={signIn}>
                  Sign in with it
                </Button>
              }
            >
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" loading={busy} disabled={!token.trim()}>
                  Sign in
                </Button>
                {account.signed_in && (
                  <Button variant="secondary" disabled={busy} onClick={closeForm}>
                    Cancel
                  </Button>
                )}
              </div>
            </Question>
          }
        >
          <Field
            label="Token"
            hint={
              <>
                A fine-grained personal access token with the <strong>Copilot Requests</strong> permission; classic
                tokens (<Mono>ghp_…</Mono>) do not work.{' '}
                <Link href={TOKEN_PAGE} target="_blank">
                  Create one on GitHub
                </Link>
                . It goes straight to Copilot, which checks it with GitHub and stores it; UAM does not keep it.
              </>
            }
          >
            <Input
              className="w-96 max-w-full"
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              placeholder="github_pat_…"
              value={token}
              readOnly={busy}
              onChange={(e) => setToken(e.target.value)}
            />
          </Field>
        </InlineForm>
      )}
    </>
  );
}

function SignOutRows({
  account,
  is: { linked, canSignOut, unlinkSignsOut },
  sign: { busy, asked, setAsked, signOut, unlink },
}: Readonly<{ account: ProviderAccount; is: Reading; sign: CopilotSignIn }>) {
  const onCancel = () => setAsked(null);
  let after = `Copilot stays signed in${account.login ? ` as ${account.login}` : ''} in a way UAM cannot sign out, so every thread on this server uses that account right away.`;
  if (!account.signed_in)
    after = 'Copilot is already signed out. Every thread on this server uses the next account that signs in.';
  else if (unlinkSignsOut)
    after = 'Copilot signs out on this server. Every thread on this server uses the next account that signs in.';
  return (
    <>
      {canSignOut && (
        <SettingRow
          id="copilot-sign-out"
          title="Sign out"
          help={`Threads stop until somebody signs in.${linked ? ` This server stays linked to ${linked.login}.` : ''}`}
          question={
            asked === 'sign out'
              ? {
                  title: 'Every thread on this server stops working until Copilot is signed in again.',
                  text: <p>The copilot command run as the same user here is signed out too.</p>,
                  onCancel,
                  actions: (
                    <Button variant="destructive" onClick={signOut}>
                      Sign out
                    </Button>
                  ),
                }
              : null
          }
        >
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsked('sign out')}>
            Sign out…
          </Button>
        </SettingRow>
      )}
      {linked && (
        <SettingRow
          id="copilot-change"
          title="Change account"
          help={
            unlinkSignsOut
              ? 'Signs out, and another account can sign in.'
              : `This server is linked to ${linked.login}${onHost(linked.host)}. Another account can take its place.`
          }
          question={
            asked === 'change'
              ? {
                  title: `This server no longer uses ${linked.login}.`,
                  text: <p>{after}</p>,
                  onCancel,
                  actions: (
                    <Button variant="destructive" onClick={() => unlink(linked.login, unlinkSignsOut)}>
                      Change account
                    </Button>
                  ),
                }
              : null
          }
        >
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsked('change')}>
            Change account…
          </Button>
        </SettingRow>
      )}
    </>
  );
}
