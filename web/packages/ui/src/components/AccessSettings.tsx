import { Check, Copy, KeyRound, LogOut, MonitorX } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, errorCode } from '../api';
import { useCopied } from '../lib/clipboard';
import { pushEndpoint } from '../lib/notify';
import { Note } from './common';
import { Row } from './TaskDefaults';
import { Button } from './ui/button';
import { AlertDialog, useConfirm } from './ui/dialog';

const CONFIRMS = {
  others: {
    title: 'Sign out all other browsers?',
    description:
      'Their open pages, file links and notifications stop at once. Threads keep running. If someone else can have the access token, make a new one instead.',
    confirmLabel: 'Sign out others',
  },
  token: {
    title: 'Make a new access token?',
    description:
      'The present token stops working and every other browser is signed out at once. Threads keep running and this browser stays signed in.',
    confirmLabel: 'Make a new token',
  },
} as const;

/**
 * Settings → Server → UAM and access, Access: this browser's sign-in, the other browsers' and the token all of them
 * sign in with. A new token is shown here once; leaving or Done forgets it.
 */
export function AccessSettings({ onLogout }: Readonly<{ onLogout: () => void }>) {
  const api = useApi();
  const confirm = useConfirm<keyof typeof CONFIRMS>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [othersOut, setOthersOut] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [copied, copy] = useCopied();

  async function run(what: keyof typeof CONFIRMS) {
    setBusy(true);
    setError(null);
    setOthersOut(false);
    setToken(null);
    try {
      const mine = await pushEndpoint();
      if (what === 'token') {
        const result = await api.newAccessToken(mine);
        setToken(result.token);
        setError(result.warning ?? null);
      } else {
        await api.signOutOthers(mine);
        setOthersOut(true);
      }
    } catch (e) {
      const failed = what === 'token' ? 'make a new access token' : 'sign out the other browsers';
      setError(
        errorCode(e) === 'notifications_not_saved' ? describeError(e) : `Could not ${failed}: ${describeError(e)}`,
      );
    } finally {
      setBusy(false);
      confirm.close();
    }
  }

  const ask = CONFIRMS[confirm.target ?? 'others'];
  return (
    <div className="flex flex-col gap-3">
      <Row id="logout" label="This browser" help="Log out ends this browser's sign-in to UAM.">
        <Button onClick={onLogout}>
          <LogOut aria-hidden="true" />
          Log out
        </Button>
      </Row>
      <Row
        id="logout-others"
        label="Other browsers"
        help="Ends the sign-in of every other browser and device at once, for example a lost phone. They can sign in again with the access token."
      >
        <Button disabled={busy} onClick={() => confirm.ask('others')}>
          <MonitorX aria-hidden="true" />
          Sign out all other browsers
        </Button>
      </Row>
      {othersOut && <Note role="status">All other browsers are signed out.</Note>}
      <Row
        id="access-token"
        label="Access token"
        help="What a browser signs in with. A new one replaces it at once and signs out all other browsers."
      >
        <Button disabled={busy} onClick={() => confirm.ask('token')}>
          <KeyRound aria-hidden="true" />
          Make a new access token
        </Button>
      </Row>
      {token && (
        <div role="status" className="flex flex-col gap-2 rounded-md bg-tint-well px-3 py-2">
          <Note>
            The new access token, shown once. On the server, <code className="font-mono">uam web</code> prints it again.
          </Note>
          <code className="font-mono text-ui break-all text-ink select-all">{token}</code>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              aria-label={`${copied ? 'Copied' : 'Copy'} the new access token`}
              onClick={() => copy(token)}
            >
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setToken(null)}>
              Done
            </Button>
          </div>
        </div>
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <AlertDialog {...confirm.props} {...ask} busy={busy} onConfirm={() => void run(confirm.target ?? 'others')} />
    </div>
  );
}
