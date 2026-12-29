import { Check, Circle, CircleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  type BrowserStatus,
  type OwnerBrowser,
  type PlaywrightCli,
  type ServerBrowserStatus,
} from '../../api';
import { CopyRow, inspectAddresses } from '../CopyRow';
import { Note, Skeleton, useSettings } from '../common';
import { Button } from '../ui/button';
import { Spinner } from '../ui/spinner';
import { NumberRow, Section, SwitchRow, type AddSetting, type SearchSources, type SettingsSave } from './parts';

const DEFAULT_PORT = 9222;
/** Also an update: the page names it for a program that is too old. */
const INSTALL_CLI = 'npm install -g @playwright/cli@latest';
/** How often the page looks while the owner starts the forwarding, or an agent works. */
const LOOK_MS = 2000;
const GUIDE = 'https://github.com/RandomCodeSpace/unified-agent-manager/blob/main/docs/guide/my-browser.md';

export const SERVER_BROWSER_HELP =
  'Agents can use a Chrome on this server, without your sign-ins. UAM starts it when an agent needs it, and closes it after 10 minutes without use. It needs playwright-cli on the server. Turning this off closes it at once. A conversation that is open now gets this when it opens again. Off by default.';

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

function PortRow({ owner: { port, port_state } }: Readonly<{ owner: OwnerBrowser }>) {
  switch (port_state) {
    case 'ready':
      return <CheckRow mark="done" title={`Port ${port} leads to a browser`} />;
    case 'no_answer':
      return (
        <CheckRow mark="problem" title={`Port ${port} is open, but no browser answers`}>
          Start the browser on your computer in one of the two ways below.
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

/** Whether the browser asks, or how to start it so that agents can use it. */
function StartRow({ owner: { port_state, asks, cut } }: Readonly<{ owner: OwnerBrowser }>) {
  if (cut)
    return (
      <CheckRow mark="problem" title="You disconnected the browser">
        Agents can use it again after Check again.
      </CheckRow>
    );
  if (port_state !== 'ready')
    return (
      <CheckRow mark="open" title="Start the browser for agents, in one of two ways">
        <span>
          In its settings: select the box “Allow remote debugging for this browser instance” once. Copy the address of
          the page and paste it in the address bar. The browser then asks you for each thread.
        </span>
        {inspectAddresses().map((a) => (
          <CopyRow key={a.label} {...a} />
        ))}
        <span>
          Or add these options at the end of the target of a shortcut of the browser. It then does not ask, and it has a
          profile of its own.
        </span>
        <CopyRow text={`--remote-debugging-port=${DEFAULT_PORT} --user-data-dir="%LOCALAPPDATA%\\agent-browser"`} />
      </CheckRow>
    );
  return asks ? (
    <CheckRow mark="done" title="The browser asks you for each thread">
      When a thread waits, press Allow in the browser. If an old question is open there, close it with Cancel first.
    </CheckRow>
  ) : (
    <CheckRow mark="done" title="The browser connects without a question">
      Each program on this server that can reach the port can control this browser.
    </CheckRow>
  );
}

/** `playwright-cli`, which both browsers need: whether UAM finds it, and what to do. */
function CliRow({ cli: { state, path, version, minimum, detail } }: Readonly<{ cli: PlaywrightCli }>) {
  switch (state) {
    case 'ready':
      return <CheckRow mark="done" title={`Version ${version} at ${path}`} />;
    case 'old':
      return (
        <CheckRow mark="problem" title={`Version ${version} is too old`}>
          <span>
            UAM needs {minimum} or later. It found {path}. Update it on the server:
          </span>
          <CopyRow text={INSTALL_CLI} />
        </CheckRow>
      );
    case 'broken':
      return (
        <CheckRow mark="problem" title="playwright-cli does not start">
          <span>
            UAM found {path}. The program needs Node.js on the PATH of the UAM service. It said: {detail}
          </span>
        </CheckRow>
      );
  }
  return (
    <CheckRow mark="problem" title="playwright-cli is not installed">
      <span>Install it on the server, as the user that runs UAM:</span>
      <CopyRow text={INSTALL_CLI} />
      <span className="[overflow-wrap:anywhere]">
        If it works in your terminal, the service has a different PATH. Start UAM again from that terminal. UAM looked
        in {detail}
      </span>
    </CheckRow>
  );
}

/**
 * The state of both browsers, when the page opens and after a change of `key`, then again and again: an installation,
 * the start of the forwarding and the work of the agents all happen elsewhere.
 */
function useLook(key: string) {
  const api = useApi();
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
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
  }, [api, key]);
  return { status, setStatus, error, setError };
}

/** What a button of the page does; the page shows the state after it. */
type Action = 'check' | 'disconnect' | 'close';
type Run = Readonly<{ busy: Action | null; run: (what: Action) => void }>;

/** How many threads use a browser, with the way to end that. */
const ThreadsRow = ({
  title,
  label,
  what,
  busy,
  run,
}: Readonly<{ title: string; label: string; what: Action }> & Run) => (
  <CheckRow mark="done" title={title}>
    <div>
      <Button size="sm" variant="secondary" loading={busy === what} disabled={!!busy} onClick={() => run(what)}>
        {label}
      </Button>
    </div>
  </CheckRow>
);

const threadsOf = (n: number) => `${n} ${n === 1 ? 'thread' : 'threads'}`;

/** The browser on the owner's computer: the parts of the setup, each with its check. To look never makes it ask. */
function MyBrowser({
  owner,
  saving,
  save,
  ...run
}: Readonly<Pick<SettingsSave, 'saving' | 'save'> & { owner?: OwnerBrowser }> & Run) {
  const settings = useSettings();
  return (
    <div className="flex flex-col gap-4">
      {owner && (
        <ul aria-label="Setup" aria-live="polite" className="flex flex-col">
          <PortRow owner={owner} />
          <StartRow owner={owner} />
          {owner.threads > 0 && (
            <ThreadsRow
              title={`Connected: ${threadsOf(owner.threads)}`}
              label="Disconnect"
              what="disconnect"
              {...run}
            />
          )}
        </ul>
      )}
      <NumberRow
        id="browser-port"
        name="Port"
        label="Port"
        help="The port on this server that your forwarding opens, 1024 to 65535. Other users and programs on this server can possibly reach it too. A change disconnects the browser."
        empty={String(DEFAULT_PORT)}
        value={settings.browser_port ?? DEFAULT_PORT}
        disabled={saving}
        onSave={(browser_port) => save({ browser_port })}
      />
      <Note>
        Agents can use everything that this browser is signed in to. A page can try to give an agent instructions.
        Follow the rules of your company.{' '}
        <a href={GUIDE} target="_blank" rel="noopener noreferrer" className="text-link hover:underline">
          Read the guide
        </a>
      </Note>
    </div>
  );
}

/** The Chrome on the server: what it is, what to do when it does not start, and the way to end it. */
function ServerBrowser({
  server,
  saving,
  save,
  ...run
}: Readonly<Pick<SettingsSave, 'saving' | 'save'> & { server?: ServerBrowserStatus }> & Run) {
  const settings = useSettings();
  return (
    <>
      {server && (
        <ul aria-label="Browser on the server" aria-live="polite" className="flex flex-col">
          {server.program ? (
            <CheckRow mark="done" title={`${server.version || 'A browser'} at ${server.program}`} />
          ) : (
            <CheckRow mark="problem" title="No Chrome or Chromium found">
              Install the package of Google Chrome or Chromium on the server. UAM does not install it.
            </CheckRow>
          )}
          {server.problem === 'sandbox' && (
            <CheckRow mark="problem" title="Chrome cannot make its sandbox">
              Do not run UAM as root. Install the package of Google Chrome, or ask the administrator to permit user
              namespaces for this program. If this is not possible, as in many containers, use the switch “Start Chrome
              without its sandbox”.
            </CheckRow>
          )}
          {server.problem === 'start' && (
            <CheckRow mark="problem" title="Chrome did not start">
              {server.detail}
            </CheckRow>
          )}
          {server.runs && (
            <ThreadsRow title={`Runs, ${threadsOf(server.threads)}`} label="Close it" what="close" {...run} />
          )}
        </ul>
      )}
      {(settings.server_browser_no_sandbox || server?.problem === 'sandbox') && (
        <SwitchRow
          id="server-browser-no-sandbox"
          label="Start Chrome without its sandbox"
          helpVisible
          help="High risk: a page that breaks out of Chrome then has the rights of the user that runs UAM. Many containers need this."
          checked={!!settings.server_browser_no_sandbox}
          disabled={saving}
          onChange={(server_browser_no_sandbox) => void save({ server_browser_no_sandbox })}
        />
      )}
    </>
  );
}

export function searchMyBrowser(add: AddSetting, { settings }: SearchSources) {
  if (settings.my_browser) add('my-browser', 'browser-port', 'Port', 'browser forwarding ssh remote debugging 9222');
}

/** Settings → Server → My browser: the program that both browsers need, then each browser. */
export function MyBrowserPage(props: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  const api = useApi();
  const settings = useSettings();
  const { status, setStatus, error, setError } = useLook(
    [settings.my_browser, settings.browser_port, settings.server_browser, settings.server_browser_no_sandbox].join(),
  );
  const [busy, setBusy] = useState<Action | null>(null);
  async function run(what: Action) {
    setBusy(what);
    try {
      if (what === 'disconnect') await api.disconnectBrowser();
      if (what === 'close') await api.closeServerBrowser();
      setStatus(await (what === 'check' ? api.checkBrowser() : api.browserStatus()));
      setError(null);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  }
  const actions = { ...props, busy, run: (what: Action) => void run(what) };
  return (
    <div className="flex flex-col gap-8">
      <Section
        id="playwright-cli"
        title="playwright-cli"
        subtitle="Agents use a browser with this program of Microsoft. Both browsers need it."
      >
        {status ? (
          <ul aria-label="playwright-cli" aria-live="polite" className="flex flex-col">
            <CliRow cli={status.cli} />
          </ul>
        ) : (
          !error && <Skeleton label="Looking for the browser…" rows={1} />
        )}
        {error && (
          <Note tone="error" role="alert">
            {error}
          </Note>
        )}
        <div>
          <Button variant="secondary" loading={busy === 'check'} disabled={!!busy} onClick={() => void run('check')}>
            Check again
          </Button>
        </div>
      </Section>
      {settings.my_browser && (
        <Section
          id="my-browser"
          title="My browser"
          subtitle="Agents on this server can use the Edge or Chrome on your own computer."
        >
          <MyBrowser owner={status?.owner} {...actions} />
        </Section>
      )}
      <Section
        id="server-browser-state"
        title="Browser on the server"
        subtitle="Agents can use one Chrome on this server. It has none of your sign-ins, and each thread has its own tab."
      >
        <SwitchRow
          id="server-browser-switch"
          label="Browser on the server"
          help={SERVER_BROWSER_HELP}
          checked={!!settings.server_browser}
          disabled={props.saving}
          onChange={(server_browser) => void props.save({ server_browser })}
        />
        <ServerBrowser server={status?.server} {...actions} />
      </Section>
    </div>
  );
}
