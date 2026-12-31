import { Code, Field, PasswordInput, Translation } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { describeError, isStatus } from '../api';
import { NoticeLine } from './app/PageNotices';
import { PlainPage } from './PlainPage';
import { Button } from './ui/button';

const WORDS = { showPassword: 'Show the token' };

/** The computer as the address names it. A name such as `localhost` says nothing: a tunnel can lead to another computer. */
export function computerName(host = window.location.hostname): string | undefined {
  return /^(localhost|127\..*|\[::1\])$/.test(host) ? undefined : host;
}

export function Login({ onLoggedIn, logoutError }: Readonly<{ onLoggedIn: () => void; logoutError?: string | null }>) {
  const api = useApi();
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReactNode>(null);
  const field = useRef<HTMLInputElement>(null);
  const name = computerName();
  const computer = name ?? 'the computer of UAM';
  const command = <Code className="whitespace-nowrap">uam web</Code>;
  // The page has one purpose; the field takes focus when it appears.
  useEffect(() => {
    field.current?.focus();
  }, []);

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    if (busy) return;
    if (!token.trim()) {
      setError(
        <>
          Type or paste the access token. To see it, run {command} on {computer}.
        </>,
      );
      field.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.login(token);
      setToken('');
      onLoggedIn();
    } catch (err) {
      if (isStatus(err, 401))
        setError(
          <>
            This is not the token of {computer}. Run {command} there again and copy the token that it prints.
          </>,
        );
      else if (isStatus(err, 429)) setError('Too many sign-in attempts. Wait a few minutes, then try again.');
      else setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <PlainPage
      title={`Sign in to ${name ?? 'UAM'}`}
      text={name ? 'UAM needs the access token of this computer.' : 'UAM needs its access token.'}
    >
      <form className="mt-4 flex flex-col items-start gap-2" onSubmit={submit} noValidate>
        {logoutError && <NoticeLine line={{ tone: 'danger', title: 'Sign out failed:', text: logoutError }} />}
        <Translation words={WORDS}>
          <Field
            label="Access token"
            className="w-full"
            // The error takes the place of the help, and both have the room of two lines: the button stays where it is.
            hint={
              error ? undefined : (
                <>
                  To see it, run {command} on {computer}. It prints the token, also when UAM runs already.
                </>
              )
            }
            error={error}
          >
            <PasswordInput
              ref={field}
              autoComplete="off"
              autoCapitalize="off"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                setError(null);
              }}
            />
          </Field>
        </Translation>
        <Button type="submit" variant="primary" size="lg" loading={busy}>
          Sign in
        </Button>
      </form>
    </PlainPage>
  );
}
