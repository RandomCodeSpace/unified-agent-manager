// The browser section: the tab in the browser on the owner's computer that this thread uses, with the way to end it.
import { useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type ThreadBrowser } from '../../api';
import { Note } from '../common';
import { Button } from '../ui/button';
import { Head, SECTION } from './parts';

export function BrowserSection({ browser }: Readonly<{ browser: ThreadBrowser }>) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function disconnect() {
    setBusy(true);
    setError(null);
    try {
      await api.disconnectBrowser();
    } catch (e) {
      setError(`Could not disconnect: ${describeError(e)}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section data-work-section="browser" aria-label="Browser" className={SECTION}>
      <Head
        label="Browser"
        right={
          // For all threads: they share the one connection.
          <Button
            size="xs"
            variant="secondary"
            title="Disconnect the browser from all threads. The tabs stay open."
            loading={busy}
            onClick={() => void disconnect()}
          >
            Disconnect
          </Button>
        }
      />
      <p className="flex min-w-0 items-center gap-2 py-1 text-ui text-body">
        <span aria-hidden="true" className="mx-1 size-1.5 shrink-0 rounded-full bg-success" />
        {browser.name} on your computer
      </p>
      <p className="truncate pl-5.5 text-caption text-muted" title={browser.title}>
        Tab: {browser.title}
      </p>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </section>
  );
}
