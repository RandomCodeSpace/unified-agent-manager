import { Check, Circle, CircleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type BrowserStatus } from '../../api';
import { CopyRow, inspectAddresses } from '../CopyRow';
import { Note, Skeleton, useSettings } from '../common';
import { Button } from '../ui/button';
import { Spinner } from '../ui/spinner';
import { NumberRow, Section, type AddSetting, type SettingsSave } from './parts';

const DEFAULT_PORT = 9222;
/** How often the page looks while the browser asks, and while the owner starts the forwarding. */
const LOOK_MS = 2000;
const GUIDE = 'https://github.com/RandomCodeSpace/unified-agent-manager/blob/main/docs/guide/my-browser.md';

/** Where the browser's own switch is. The owner selects it: UAM cannot, and a link to the page is blocked. */
const Box = () => (
  <>
    <span>
      Select the box “Allow remote debugging for this browser instance” once. It is on a page of the browser: copy the
      address and paste it in the address bar.
    </span>
    {inspectAddresses().map((a) => (
      <CopyRow key={a.label} {...a} />
    ))}
  </>
);

type Mark = 'done' | 'problem' | 'waiting' | 'open';

/** One part of the setup: its mark, what is the case, and what to do. */
function CheckRow({ mark, title, children }: Readonly<{ mark: Mark; title: string; children?: ReactNode }>) {
  return (
    <li className="flex items-start gap-3 border-t border-hairline py-3 first:border-t-0 first:pt-0">
      <span aria-hidden="true" className="mt-0.5 flex size-4 shrink-0 items-center justify-center [&_svg]:size-4">
        {mark === 'done' && <Check className="text-success" />}
        {mark === 'problem' && <CircleAlert className="text-warning" />}
        {mark === 'waiting' && <Spinner className="border-2 border-current/22 border-t-current text-muted" />}
        {mark === 'open' && <Circle className="text-faint" />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="text-ui font-medium text-ink">{title}</span>
        {children && <div className="flex flex-col gap-1.5 text-caption text-muted">{children}</div>}
      </div>
    </li>
  );
}

function PortRow({ status: { port, port_state } }: Readonly<{ status: BrowserStatus }>) {
  switch (port_state) {
    case 'ready':
      return <CheckRow mark="done" title={`Port ${port} leads to a browser`} />;
    case 'no_answer':
      return (
        <CheckRow mark="problem" title={`Port ${port} is open, but no browser answers`}>
          Start Edge or Chrome on your computer, and select the box that is named below.
        </CheckRow>
      );
    case 'other':
      return (
        <CheckRow mark="problem" title={`A different program answers on port ${port}`}>
          Stop that program, or set a different port below.
        </CheckRow>
      );
  }
  return (
    <CheckRow mark="problem" title={`Port ${port} does not answer`}>
      <span>
        Add this to the ssh command of your tunnel, and keep the tunnel running. For the ssh config, use the second
        line.
      </span>
      <CopyRow label="Command" text={`-R ${port}:localhost:${DEFAULT_PORT}`} />
      <CopyRow label="Config" text={`RemoteForward ${port} localhost:${DEFAULT_PORT}`} />
    </CheckRow>
  );
}

function PermissionRow({ status: { permission, browser, version } }: Readonly<{ status: BrowserStatus }>) {
  switch (permission) {
    case 'allowed':
      return (
        <CheckRow mark="done" title={`${browser || 'The browser'} is connected`}>
          <span>{version && `Version ${version}. `}The browser shows a bar while the connection is open.</span>
        </CheckRow>
      );
    case 'waiting':
      return (
        <CheckRow mark="waiting" title="Press Allow in Edge or Chrome">
          The browser asks “Allow remote debugging?”. UAM waits up to 3 minutes. If you stop waiting, close the question
          in the browser with Cancel.
        </CheckRow>
      );
    case 'refused':
      return (
        <CheckRow mark="problem" title="The browser refused the connection">
          Somebody pressed Cancel. Press Check again, then Allow in the browser.
        </CheckRow>
      );
    case 'timeout':
      return (
        <CheckRow mark="problem" title="Nobody pressed Allow">
          Close the old question in the browser with Cancel. Then press Check again.
        </CheckRow>
      );
    case 'failed':
      return (
        <CheckRow mark="problem" title="The browser did not accept the connection">
          <Box />
          <span>Then press Check again.</span>
        </CheckRow>
      );
  }
  return (
    <CheckRow mark="open" title="Permission in the browser">
      <Box />
      <span>Then press Check again, and Allow in the browser.</span>
    </CheckRow>
  );
}

/**
 * Settings → Server → My browser: the two parts of the setup, each with its check. Opening the page only looks at the
 * port; Check again makes the browser ask.
 */
export function MyBrowser({ saving, save }: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  const api = useApi();
  const settings = useSettings();
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'check' | 'disconnect' | null>(null);
  const port = settings.browser_port ?? DEFAULT_PORT;

  // Looks when the page opens and after another port, then again and again: Allow, a lost connection and the start of
  // the forwarding all happen elsewhere.
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const look = async () => {
      if (!document.hidden)
        try {
          const next = await api.browserStatus(controller.signal);
          if (controller.signal.aborted) return;
          setStatus(next);
          setError(null);
        } catch (e) {
          if (controller.signal.aborted) return;
          setError(`Could not read the state of the browser: ${describeError(e)}`);
        }
      timer = window.setTimeout(() => void look(), LOOK_MS);
    };
    void look();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [api, port]);

  async function run(what: 'check' | 'disconnect') {
    setBusy(what);
    setError(null);
    try {
      if (what === 'disconnect') await api.disconnectBrowser();
      setStatus(await (what === 'check' ? api.checkBrowser() : api.browserStatus()));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }

  const connected = status?.permission === 'allowed';
  const waiting = status?.permission === 'waiting';
  return (
    <div className="flex flex-col gap-4">
      {status ? (
        <ul aria-label="Setup" aria-live="polite" className="flex flex-col">
          <PortRow status={status} />
          <PermissionRow status={status} />
        </ul>
      ) : (
        !error && <Skeleton label="Looking for the browser…" rows={2} />
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {connected || waiting ? (
          <Button
            variant="secondary"
            loading={busy === 'disconnect'}
            disabled={!!busy}
            onClick={() => void run('disconnect')}
          >
            {connected ? 'Disconnect' : 'Stop waiting'}
          </Button>
        ) : (
          <Button variant="secondary" loading={busy === 'check'} disabled={!!busy} onClick={() => void run('check')}>
            Check again
          </Button>
        )}
      </div>
      <NumberRow
        id="browser-port"
        name="Port"
        label="Port"
        help="The port on this server that your forwarding opens, 1024 to 65535. Other users and programs on this server can possibly reach it too. A change disconnects the browser."
        empty={String(DEFAULT_PORT)}
        value={port}
        disabled={saving}
        onSave={(browser_port) => save({ browser_port })}
      />
      <Note>
        After Allow, agents can use everything that this browser is signed in to. A page can try to give an agent
        instructions. Follow the rules of your company.{' '}
        <a href={GUIDE} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
          Read the guide
        </a>
      </Note>
    </div>
  );
}

export function searchMyBrowser(add: AddSetting) {
  add('my-browser', 'browser-port', 'Port', 'browser forwarding ssh remote debugging 9222');
}

export function MyBrowserPage(props: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  return (
    <Section
      id="my-browser"
      title="My browser"
      subtitle="Agents on this server can use the Edge or Chrome on your own computer."
    >
      <MyBrowser {...props} />
    </Section>
  );
}
