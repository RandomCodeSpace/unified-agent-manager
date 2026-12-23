import { useApi } from '../../ApiContext';
import { useState } from 'react';
import { describeError } from '../../api';
import { Note, useApp } from '../common';
import { Button } from '../ui/button';

/** Subagents only Copilot's record still lists: read a page at a time, only when asked, and merged into the groups above. */
export function OlderSubagents({ sessionId, before }: Readonly<{ sessionId: string; before: string }>) {
  const api = useApi();
  const { dispatch } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function load() {
    setBusy(true);
    setError(null);
    try {
      const page = await api.olderSubagents(sessionId, before);
      dispatch({ type: 'subagents_older', sessionId, before, page });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-start gap-1 px-2 pt-1">
      <Button size="sm" loading={busy} onClick={() => void load()}>
        Show older subagents
      </Button>
      {error && (
        <Note tone="error" role="alert">
          Could not load older subagents: {error}
        </Note>
      )}
    </div>
  );
}
