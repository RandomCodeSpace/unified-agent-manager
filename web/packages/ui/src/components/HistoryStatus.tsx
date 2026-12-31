import { useEffect, useState } from 'react';
import { describeError, type SessionDetail } from '../api';
import { useApi } from '../ApiContext';
import { Note, Spinner, useApp } from './common';
import { Button } from './ui/button';

/** Reading or retrying history never reopens a Task or changes its settings. */
export function HistoryStatus({ session }: Readonly<{ session: SessionDetail }>) {
  const api = useApi();
  const { dispatch } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (session.history !== 'unavailable') return;
    const timer = window.setTimeout(() => setReady(true), 60_000);
    return () => window.clearTimeout(timer);
  }, [session.history, session.history_reason, attempt]);
  async function reload() {
    setBusy(true);
    setError('');
    setReady(false);
    setAttempt((n) => n + 1);
    try {
      dispatch({ type: 'detail_loaded', detail: await api.session(session.id) });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  if (session.history === 'loading')
    return (
      <Note role="status">
        <Spinner /> Loading recorded history…
      </Note>
    );
  if (session.history !== 'unavailable') return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Note role="status">
        {error || session.history_reason || 'Recorded history is unavailable.'}
        {!ready && !busy && ' You can retry in a minute.'}
      </Note>
      <Button size="sm" loading={busy} disabled={!ready} onClick={() => void reload()}>
        Retry history
      </Button>
    </div>
  );
}
