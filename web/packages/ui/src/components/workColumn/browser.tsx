// The browser sections: the tab in the browser on the owner's computer that this thread uses, with the way to end it, and
// the one in the Chrome on the server.
import { useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type ThreadBrowser } from '../../api';
import { Note } from '../common';
import { Button } from '../ui/button';
import { Head, SECTION } from './parts';

const Tab = ({ place, title }: Readonly<{ place: string; title: string }>) => (
  <>
    <p className="flex min-w-0 items-center gap-2 py-1 text-ui text-body">
      <span aria-hidden="true" className="mx-1 size-1.5 shrink-0 rounded-full bg-success" />
      {place}
    </p>
    <p className="truncate pl-5.5 text-caption text-muted" title={title}>
      Tab: {title}
    </p>
  </>
);

/** The tab in the Chrome on the server, which has none of the owner's sign-ins: Settings can close it for all threads. */
export const ServerBrowserSection = ({ browser }: Readonly<{ browser: ThreadBrowser }>) => (
  <section data-work-section="server-browser" aria-label="Browser on the server" className={SECTION}>
    <Head label="Browser" />
    <Tab place={`${browser.name} on the server`} title={browser.title} />
  </section>
);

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
      <Tab place={`${browser.name} on your computer`} title={browser.title} />
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
    </section>
  );
}
