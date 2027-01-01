// The state of the server's Copilot sign-in, and what a person can do with it.
import { useEffect, useEffectEvent, useRef, useState, type SubmitEvent } from 'react';
import { useApi } from '../../ApiContext';
import {
  ACCOUNT_NOT_LINKED,
  describeError,
  errorCode,
  type DeviceSignIn,
  type ProviderAccount,
  type ProviderInfo,
} from '../../api';
import { copyText } from '../../lib/clipboard';
import { useApp } from '../common';

/** The notice after a sign-in, by token or by device code. */
function signedInText(a: ProviderAccount): string {
  const who = a.login ? ` as ${a.login}` : '';
  return a.stored === false
    ? `Signed in${who} until the service restarts: Copilot could not store the sign-in on this server. Every thread on this server uses this account.`
    : `Signed in${who}. Every thread on this server uses this account from its next message.`;
}

const inProgress = (d: DeviceSignIn | null) => d?.state === 'starting' || d?.state === 'waiting';

/** `checks` counts Check again. */
export function useCopilotAccount(provider: ProviderInfo, checks: number) {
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
  const [asked, setAsked] = useState<'replace' | 'sign out' | 'change' | null>(null);
  const [device, setDevice] = useState<DeviceSignIn | null>(null);
  const [starting, setStarting] = useState(false);
  // What Sign in with GitHub did on its own: whether the code was copied (GitHub's page is opened either way).
  const [handed, setHanded] = useState<{ copied: boolean } | null>(null);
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
    setAsked(null);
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

  async function signOut() {
    setAsked(null);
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

  async function unlink(login: string, signsOut: boolean) {
    setAsked(null);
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
    if (account?.signed_in) setAsked('replace');
    else void signIn();
  }

  function closeForm() {
    setReplacing(false);
    setAsked(null);
    setToken('');
    setFormError(null);
  }

  return {
    account,
    error,
    readAgain: () => setReads((n) => n + 1),
    /** A request is on its way. */
    busy,
    formError,
    done,
    asked,
    setAsked,
    token,
    setToken,
    submit,
    signIn: () => void signIn(),
    signOut: () => void signOut(),
    unlink: (login: string, signsOut: boolean) => void unlink(login, signsOut),
    /** The form for another token is open. */
    replacing,
    openForm: () => setReplacing(true),
    closeForm,
    deviceCapable,
    device,
    starting,
    waiting,
    handed,
    copyButton,
    startDevice: () => void startDevice(),
    cancelDevice: () => void cancelDevice(),
  };
}
export type CopilotSignIn = ReturnType<typeof useCopilotAccount>;
