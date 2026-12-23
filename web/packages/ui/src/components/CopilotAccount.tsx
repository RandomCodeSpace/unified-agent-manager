import { useApi } from '../ApiContext';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import {
  ACCOUNT_NOT_LINKED,
  describeError,
  errorCode,
  type DeviceSignIn,
  type ProviderAccount,
  type ProviderInfo,
} from '../api';
import { copyText, useCopied } from '../lib/clipboard';
import { Dot, Note, Skeleton, useApp, WorkingMark } from './common';
import { AlertDialog, useConfirm } from './ui/dialog';
import { HelpTip } from './ui/tooltip';
import { Button, buttonVariants } from './ui/button';
import { Input } from './ui/input';

/** GitHub's page for a new fine-grained personal access token. */
export const TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';

const codeClass = 'rounded-xs bg-sunken px-1 font-sans text-caption text-ink';

function Code({ children }: Readonly<{ children: ReactNode }>) {
  return <code className={codeClass}>{children}</code>;
}

/** How a signed-in Copilot gets its credential, in words; never the credential. */
export function sourceText(a: ProviderAccount): ReactNode {
  switch (a.source) {
    case 'stored':
      return 'Through a sign-in Copilot stored on this server.';
    case 'env':
      return (
        <>
          Through the token in <Code>{a.env_var || 'an environment variable'}</Code>, set where the service starts.
        </>
      );
    case 'gh-cli':
      return 'Through the GitHub CLI (gh) sign-in on this server.';
    default:
      return 'Through a credential the Copilot CLI found on this server.';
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

/** The notice after a sign-in, by token or by device code. */
function signedInText(a: ProviderAccount): string {
  const who = a.login ? ` as ${a.login}` : '';
  return a.stored === false
    ? `Signed in${who} until the service restarts: Copilot could not store the sign-in on this server. Every thread on this server uses this account.`
    : `Signed in${who}. Every thread on this server uses this account from its next message.`;
}

const GITHUB = 'https://github.com';

/** ` on <host>` for an account on another GitHub host than github.com, else nothing. */
const onHost = (host?: string) => (host && host !== GITHUB ? ` on ${host.replace(/^https?:\/\//, '')}` : '');

const inProgress = (d: DeviceSignIn | null) => d?.state === 'starting' || d?.state === 'waiting';

/**
 * Settings → GitHub Copilot: whether the server's Copilot is signed in, as whom and how, read again each time the
 * section opens; sign in with GitHub (a device code approved on GitHub) or with a token (sent straight to Copilot,
 * never kept here), and sign out of a stored sign-in. Each applies to every Task on this server, so a replaced or
 * removed sign-in is confirmed first. Device sign-in is offered only while signed out: its restart would cut open
 * conversations. The server is linked to one account, the first one signed in: a sign-in as another is refused, and
 * Change account (confirmed) clears the link and signs out a stored sign-in. `checks` counts the section's Check again.
 */
export function CopilotAccount({ provider, checks = 0 }: Readonly<{ provider: ProviderInfo; checks?: number }>) {
  const api = useApi();
  const { meta, refreshMeta } = useApp();
  const [account, setAccount] = useState<ProviderAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [checked, setChecked] = useState(checks);
  if (checked !== checks) {
    setChecked(checks);
    setDone(null);
  }
  const [replacing, setReplacing] = useState(false);
  const replace = useConfirm<true>();
  const signOut = useConfirm<true>();
  // The login being unlinked and what Change account does to the sign-in: the dialog keeps its words while it closes, after
  // the link is gone.
  const unlink = useConfirm<{ login: string; signsOut: boolean; text: string }>();
  const [device, setDevice] = useState<DeviceSignIn | null>(null);
  const [starting, setStarting] = useState(false);
  // What Sign in with GitHub did on its own: whether the code was copied (GitHub's page is opened either way).
  const [handed, setHanded] = useState<{ copied: boolean } | null>(null);
  const [copied, copy] = useCopied();
  const copyButton = useRef<HTMLButtonElement>(null);
  // Set by a click on Sign in with GitHub, so focus moves to Copy code once the code shows; never on a resumed one.
  const focusCopy = useRef(false);
  const name = provider.name;
  const deviceCapable = provider.capabilities.device_sign_in === true;
  const refresh = useRef(refreshMeta);
  useEffect(() => {
    refresh.current = refreshMeta;
  });

  // A service restart (its start time changes, not a reconnect to the same service) and a CLI no longer too old can
  // change the sign-in.
  const started = meta?.started;
  const tooOld = provider.cli_too_old === true;
  // Read on every open, Check again, service restart and CLI update; reading also brings the service's provider list
  // in line with it.
  useEffect(() => {
    let current = true;
    api
      .account(name)
      .then((a) => {
        if (!current) return;
        setAccount(a);
        setError(null);
      })
      .catch((e: unknown) => current && setError(describeError(e)));
    return () => {
      current = false;
    };
  }, [api, name, reads, checks, started, tooOld]);
  // The catalogs disagree with what was just read: reload them, so the signed-out banner and the models follow. A
  // sign-in GitHub refuses is listed as signed out.
  const listedOut = provider.signed_out === true;
  useEffect(() => {
    if (account && (account.signed_in && !account.rejected) === listedOut) refresh.current();
  }, [account, listedOut]);

  async function signIn() {
    replace.close();
    setBusy(true);
    setFormError(null);
    setDone(null);
    try {
      const a = await api.signIn(name, token.trim());
      setAccount(a);
      setReplacing(false);
      setDone(signedInText(a));
      refresh.current();
    } catch (e) {
      setFormError(`Could not sign in: ${describeError(e)}`);
      // The server removed a sign-in as another account than the linked one: read what is left.
      if (errorCode(e) === ACCOUNT_NOT_LINKED) {
        setReplacing(false);
        setReads((n) => n + 1);
        refresh.current();
      }
    } finally {
      // The field never keeps a token, accepted or not.
      setToken('');
      setBusy(false);
    }
  }

  // A device sign-in already waiting (started in another tab, or before a reload) shows its code again.
  useEffect(() => {
    if (!deviceCapable) return;
    let current = true;
    api
      .deviceSignIn(name)
      .then((d) => current && inProgress(d) && setDevice(d))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [api, name, deviceCapable]);

  function follow(d: DeviceSignIn) {
    if (d.state === 'signed_in') {
      setDevice(null);
      if (d.account) setAccount(d.account);
      else setReads((n) => n + 1);
      setDone(signedInText(d.account ?? { signed_in: true }));
      refresh.current();
    } else if (d.state === 'idle' || d.state === 'canceled') setDevice(null);
    else setDevice(d);
  }
  const polled = useEffectEvent(follow);

  // Poll while GitHub waits for the code; a hidden page skips its turns.
  const waiting = inProgress(device);
  useEffect(() => {
    if (!waiting) return;
    let current = true;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      api
        .deviceSignIn(name)
        .then((d) => current && polled(d))
        .catch(() => {});
    }, 2000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [api, name, waiting]);

  const code = device?.user_code;
  useEffect(() => {
    if (!code || !focusCopy.current) return;
    focusCopy.current = false;
    copyButton.current?.focus();
  }, [code]);

  async function startDevice() {
    setStarting(true);
    setFormError(null);
    setDone(null);
    setHanded(null);
    focusCopy.current = true;
    try {
      const d = await api.startDeviceSignIn(name);
      follow(d);
      // The click still counts as the person's action here: copy the code first, then open GitHub's page, which
      // takes the focus, so the code is ready to paste there. A browser that blocks either leaves the buttons below.
      if (d.state === 'waiting' && d.user_code && d.verification_uri) {
        const ok = await copyText(d.user_code);
        window.open(d.verification_uri, '_blank', 'noopener,noreferrer');
        setHanded({ copied: ok });
      }
    } catch (e) {
      focusCopy.current = false;
      setDevice(null);
      setFormError(`Could not sign in: ${describeError(e)}`);
    } finally {
      setStarting(false);
    }
  }

  async function cancelDevice() {
    setFormError(null);
    try {
      await api.cancelDeviceSignIn(name);
      setDevice(null);
    } catch (e) {
      setFormError(`Could not cancel the sign-in: ${describeError(e)}`);
    }
  }

  async function confirmSignOut() {
    signOut.close();
    setBusy(true);
    setFormError(null);
    setDone(null);
    try {
      setAccount(await api.signOut(name));
      setDone('Signed out. Threads on this server cannot run until Copilot is signed in again.');
      refresh.current();
    } catch (e) {
      setFormError(`Could not sign out: ${describeError(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function confirmUnlink() {
    const { login = 'the account', signsOut } = unlink.target ?? {};
    unlink.close();
    setBusy(true);
    setFormError(null);
    setDone(null);
    try {
      const a = await api.unlink(name);
      setAccount(a);
      setReplacing(false);
      const who = a.login ? ` as ${a.login}` : '';
      const next = 'Sign in with the account that this server uses from now on.';
      setDone(
        a.signed_in
          ? `Copilot is still signed in${who} in a way UAM cannot sign out, so this server uses that account now.`
          : signsOut
            ? `Signed out ${login}. ${next}`
            : `This server no longer uses ${login}. ${next}`,
      );
      refresh.current();
    } catch (e) {
      setFormError(`Could not change the account: ${describeError(e)}`);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!token.trim() || busy) return;
    if (account?.signed_in) replace.ask(true);
    else void signIn();
  }

  if (!account) {
    return error ? (
      <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Could not read the Copilot sign-in: {error}</span>
        <Button size="sm" variant="secondary" onClick={() => setReads((n) => n + 1)}>
          Retry
        </Button>
      </Note>
    ) : (
      <Skeleton label="Reading the Copilot sign-in…" rows={2} />
    );
  }

  const env = account.env_var;
  // GitHub refuses the sign-in Copilot still reports (revoked or expired): it is signed in again like a signed-out one.
  const rejected = account.signed_in && !!account.rejected;
  const offerDevice = deviceCapable && !env && (!account.signed_in || rejected);
  const showForm = !env && (!account.signed_in || replacing) && !(offerDevice && waiting);
  const host = onHost(account.host);
  const linked = account.linked;
  // Signed in as another account than the one this server is linked to: Copilot is unavailable until that is fixed.
  const mismatch =
    account.signed_in &&
    !!linked &&
    (account.login?.toLowerCase() !== linked.login.toLowerCase() ||
      (account.host || GITHUB) !== (linked.host || GITHUB));
  // The gh sign-in says how in the headline; another source in a line under it.
  const viaGh = account.signed_in && account.source === 'gh-cli' && !env;
  // Change account signs out only a stored sign-in; another stays signed in and its account is linked at once.
  const unlinkSignsOut = account.signed_in && account.source === 'stored';
  const canSignOut = unlinkSignsOut && !env;
  const unlinkText = !account.signed_in
    ? 'Copilot is already signed out. Every thread on this server uses the next account that signs in.'
    : unlinkSignsOut
      ? 'Copilot signs out on this server. Every thread on this server uses the next account that signs in.'
      : `Copilot stays signed in${account.login ? ` as ${account.login}` : ''} in a way UAM cannot sign out, so every thread on this server uses that account right away.`;
  const unlinkButton = linked && (
    <Button
      size={account.signed_in && !mismatch ? 'md' : 'sm'}
      disabled={busy}
      onClick={() => unlink.ask({ login: linked.login, signsOut: unlinkSignsOut, text: unlinkText })}
    >
      Change account
    </Button>
  );

  return (
    <>
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1" role="status">
          <span className="flex items-center gap-2 text-ui font-medium text-ink">
            <Dot tone={rejected ? 'error' : account.signed_in ? 'success' : 'warning'} />
            {account.signed_in ? (
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {rejected ? 'GitHub rejects the sign-in' : 'Signed in'}
                {account.login ? ` ${rejected ? 'for' : 'as'} ${account.login}` : ''}
                {host}
                {viaGh && ' · via gh'}
              </span>
            ) : (
              'Signed out'
            )}
            {viaGh && (
              <HelpTip label="gh sign-in">
                To sign this account out, run <code className="font-mono">gh auth logout</code> on the server.
              </HelpTip>
            )}
          </span>
          {rejected ? (
            <Note tone="error">
              {rejectedText(account)} was revoked or expired, so threads cannot start or run. {account.rejected}.
            </Note>
          ) : (
            !viaGh && (
              <Note>
                {account.signed_in ? sourceText(account) : 'Threads cannot start or run until Copilot is signed in.'}
                {!account.signed_in && account.message ? <> Copilot says: {account.message}</> : null}
              </Note>
            )
          )}
          {canSignOut && !mismatch && linked && (
            <Note>Sign out keeps this server for {linked.login}. Change account lets another account sign in.</Note>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {rejected && !env && !waiting && (
            <Button
              size="md"
              variant="primary"
              loading={starting}
              disabled={busy}
              onClick={() => (deviceCapable ? void startDevice() : setReplacing(true))}
            >
              Sign in again
            </Button>
          )}
          {account.signed_in && !rejected && !env && !replacing && (
            <Button size="md" variant="secondary" disabled={busy} onClick={() => setReplacing(true)}>
              Use another token
            </Button>
          )}
          {canSignOut && (
            <Button size="md" disabled={busy} onClick={() => signOut.ask(true)}>
              Sign out
            </Button>
          )}
          {account.signed_in && !mismatch && unlinkButton}
        </div>
      </div>
      {mismatch && linked && (
        <Note tone="warn" className="[overflow-wrap:anywhere]">
          GitHub Copilot is signed in as {account.login}
          {host}, but this server is linked to {linked.login}
          {onHost(linked.host)}. Sign in as {linked.login}, or change the account.
        </Note>
      )}
      {/* The linked account is said only when it is not the one signed in. */}
      {linked && (!account.signed_in || mismatch) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Note className="min-w-0 [overflow-wrap:anywhere]">
            Account of this server: {linked.login}
            {onHost(linked.host)}
          </Note>
          {unlinkButton}
        </div>
      )}
      {env && (
        <Note tone="warn">
          The token in <Code>{env}</Code>, set in the service environment, takes precedence over any sign-in made here,
          so signing in and out here is off. Change or remove it where the service starts, then restart the service.
        </Note>
      )}
      {offerDevice && (
        <div className="flex max-w-xl flex-col gap-3">
          {device?.state === 'failed' ? (
            <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">
                Could not sign in: {device.error || 'GitHub did not confirm the sign-in.'}
              </span>
              <Button size="sm" variant="secondary" loading={starting} onClick={() => void startDevice()}>
                Try again
              </Button>
            </Note>
          ) : waiting ? (
            <>
              {code && (
                <div
                  role="group"
                  aria-label="Device code"
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 animate-rise"
                >
                  <span className="min-w-0 select-all font-mono text-display-md text-ink [overflow-wrap:anywhere]">
                    {code}
                  </span>
                  <Button ref={copyButton} size="md" variant="secondary" onClick={() => copy(code)}>
                    {copied ? <Check className="animate-glyph-in" /> : <Copy />}
                    {copied ? 'Copied' : 'Copy code'}
                  </Button>
                </div>
              )}
              {code && (
                <Note>
                  {handed
                    ? `${handed.copied ? 'The code is copied. Paste it' : 'Enter the code'} on GitHub and approve Copilot CLI. If no GitHub tab opened, use Open GitHub. This page updates when you are done.`
                    : 'Enter the code on GitHub and approve Copilot CLI. This page updates when you are done.'}
                </Note>
              )}
              <div className="flex flex-wrap items-center gap-2 animate-rise">
                {code && device?.verification_uri && (
                  <a
                    href={device.verification_uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={buttonVariants({ variant: 'primary', size: 'md' })}
                  >
                    Open GitHub
                    <ExternalLink aria-hidden="true" />
                  </a>
                )}
                <Button size="md" variant="secondary" onClick={() => void cancelDevice()}>
                  Cancel
                </Button>
                <span role="status" className="flex items-center gap-2 text-caption text-warning">
                  <WorkingMark />
                  {code ? 'Waiting for approval on GitHub…' : 'Getting a code from GitHub…'}
                </span>
              </div>
            </>
          ) : rejected ? null : (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button
                  size="lg"
                  variant="primary"
                  loading={starting}
                  disabled={busy}
                  onClick={() => void startDevice()}
                >
                  Sign in with GitHub
                </Button>
                <Note className="min-w-0 flex-1 basis-60">
                  Get a code here, enter it on GitHub and approve Copilot CLI. Every thread on this server then uses
                  that account.
                </Note>
              </div>
              {linked && (
                <Note className="[overflow-wrap:anywhere]">
                  Use the GitHub account {linked.login}; this server is linked to it.
                </Note>
              )}
            </>
          )}
        </div>
      )}
      {showForm && (
        <form className="flex max-w-xl flex-col gap-3" onSubmit={submit}>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={`${name}-token`} className="text-ui font-medium text-ink">
              {offerDevice ? 'Or sign in with a token' : 'Sign in with a token'}
            </label>
            <Note id={`${name}-token-help`}>
              Use a fine-grained personal access token with the{' '}
              <strong className="font-medium text-body">Copilot Requests</strong> permission; classic tokens (
              <Code>ghp_…</Code>) do not work.{' '}
              <a
                href={TOKEN_PAGE}
                target="_blank"
                rel="noopener noreferrer"
                className="text-link underline underline-offset-2"
              >
                Create one on GitHub
              </a>
              . The token goes straight to Copilot, which checks it with GitHub and stores it; UAM does not keep it.
            </Note>
          </div>
          <div className="flex flex-wrap gap-2">
            <Input
              id={`${name}-token`}
              className="min-w-0 flex-1 basis-60"
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-describedby={`${name}-token-help ${name}-token-scope`}
              placeholder="github_pat_…"
              value={token}
              disabled={busy}
              onChange={(e) => setToken(e.target.value)}
            />
            <Button
              type="submit"
              size="lg"
              variant="primary"
              loading={busy}
              disabled={!token.trim()}
              className="min-w-24"
            >
              Sign in
            </Button>
            {replacing && (
              <Button
                size="lg"
                variant="secondary"
                disabled={busy}
                onClick={() => {
                  setReplacing(false);
                  setToken('');
                  setFormError(null);
                }}
              >
                Cancel
              </Button>
            )}
          </div>
          <Note id={`${name}-token-scope`} tone="warn">
            This changes the Copilot account for every thread on this server, and for the copilot command run as the
            same user here.
          </Note>
        </form>
      )}
      {formError && (
        <Note tone="error" role="alert">
          {formError}
        </Note>
      )}
      {done && <Note role="status">{done}</Note>}
      {!deviceCapable && (
        <Note>
          Signing in with a code shown in the browser is not supported here. To use it, run <Code>copilot login</Code>{' '}
          on the server as the user that runs UAM, then choose Check again.
        </Note>
      )}
      <AlertDialog
        {...replace.props}
        title="Replace the Copilot sign-in?"
        description={`Every thread on this server, and the copilot command run as the same user here, will use the token's account instead of ${account.login || 'the current one'}.`}
        confirmLabel="Sign in"
        danger={false}
        onConfirm={() => void signIn()}
      />
      <AlertDialog
        {...signOut.props}
        title="Sign out of GitHub Copilot?"
        description="Every thread on this server stops working until Copilot is signed in again, and the copilot command run as the same user here is signed out too."
        confirmLabel="Sign out"
        onConfirm={() => void confirmSignOut()}
      />
      <AlertDialog
        {...unlink.props}
        title={`Change the account from ${unlink.target?.login ?? 'the present one'}?`}
        description={unlink.target?.text ?? unlinkText}
        confirmLabel="Change account"
        onConfirm={() => void confirmUnlink()}
      />
    </>
  );
}
