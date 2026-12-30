import { Card, Code, CodeBlock, ConfirmDialog } from '@nodaic/ui';
import { KeyRound, LogOut, MonitorX } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../ApiContext';
import { describeError, errorCode } from '../api';
import { pushEndpoint } from '../lib/notify';
import { Note } from './common';
import { Row } from './TaskDefaults';
import { Button } from './ui/button';
import { useConfirm } from './ui/confirm';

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
        <Card role="status" className="flex flex-col gap-2">
          <Note>
            The new access token, shown once. On the server, <Code>uam web</Code> prints it again.
          </Note>
          <CodeBlock code={token} copyLabel="Copy the new access token" wrap="anywhere" />
          <div>
            <Button size="sm" variant="ghost" onClick={() => setToken(null)}>
              Done
            </Button>
          </div>
        </Card>
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <ConfirmDialog {...confirm.props} {...ask} variant="danger" onConfirm={() => run(confirm.target ?? 'others')} />
    </div>
  );
}
