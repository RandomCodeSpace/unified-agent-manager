import { useApi } from '../ApiContext';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { describeError, isStatus } from '../api';
import { Note } from './common/primitives';
import { UamMark } from './ui/uam';
import { Button } from './ui/button';
import { Input } from './ui/input';

export function Login({ onLoggedIn, logoutError }: Readonly<{ onLoggedIn: () => void; logoutError?: string | null }>) {
  const api = useApi();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const message = error ?? logoutError;
  const field = useRef<HTMLInputElement>(null);
  // The page has one purpose; the field takes focus when it appears.
  useEffect(() => {
    field.current?.focus();
  }, []);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.login(token);
      setToken('');
      onLoggedIn();
    } catch (err) {
      if (isStatus(err, 401)) setError('That token was not accepted.');
      else if (isStatus(err, 429)) setError('Too many sign-in attempts. Wait a few minutes, then try again.');
      else setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-canvas px-6 py-10">
      <form className="flex w-full max-w-[360px] flex-col gap-5 animate-rise" onSubmit={submit}>
        <div className="flex flex-col gap-3">
          <h1 className="flex items-center gap-3 text-display-md" aria-label="Sign in to UAM">
            <span title="UAM">
              <UamMark className="size-9" />
            </span>
            Sign in
          </h1>
          <p className="text-ui text-muted">
            Enter the access token for this server. To see it, run{' '}
            <code className="rounded-xs bg-sunken px-1 font-sans text-caption text-ink">uam web</code> on the server; it
            prints the token whether or not the service is already running.
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="token" className="text-caption text-muted">
            Access token
          </label>
          <Input
            id="token"
            className="px-3 text-ui"
            type="password"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            required
            ref={field}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </div>
        {message && (
          <Note tone="error" role="alert">
            {message}
          </Note>
        )}
        <div>
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!token} className="min-w-28">
            Sign in
          </Button>
        </div>
      </form>
    </main>
  );
}
