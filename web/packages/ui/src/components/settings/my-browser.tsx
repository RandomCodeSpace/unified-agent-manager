// The two browsers that agents can use: the owner's own one, and one Chrome on the server.
import { ButtonLink, SettingGroup } from '@nodaic/ui';
import { useEffect, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type BrowserStatus, type OwnerBrowser, type PlaywrightCli } from '../../api';
import { counted } from '../../lib/worktrees';
import { CopyRow, inspectAddresses } from '../CopyRow';
import { Skeleton, useSettings } from '../common';
import { Button } from '../ui/button';
import {
  Fault,
  GroupQuestion,
  NumberRow,
  Said,
  SettingRow,
  SwitchRow,
  type AddSetting,
  type SearchSources,
  Mono,
} from './parts';
import { useRows } from './save';

const DEFAULT_PORT = 9222;
/** Also an update: the page names it for a program that is too old. */
const INSTALL_CLI = 'npm install -g @playwright/cli@latest';
/** How often the page looks while the owner starts the forwarding, or an agent works. */
const LOOK_MS = 2000;
const GUIDE = 'https://github.com/RandomCodeSpace/unified-agent-manager/blob/main/docs/guide/my-browser.md';

export function searchBrowsers(add: AddSetting, { settings }: SearchSources) {
  add('computer', 'my-browser-state', 'My browser', 'edge chrome setup connect forwarding ssh remote debugging');
  if (settings.my_browser)
    add('computer', 'browser-port', 'Port of My browser', 'browser forwarding ssh remote debugging 9222');
  const words = 'chrome chromium headless web page playwright playwright-cli uam_browser sandbox';
  add('computer', 'server-browser-state', 'Browser on the server', words);
}

/** What a button of the page does; the page shows the state after it. */
type Action = 'check' | 'disconnect' | 'close';

/**
 * The state of both browsers, when the page opens and after a change of a setting, then again and again: an installation,
 * the start of the forwarding and the work of the agents all happen elsewhere. To look never makes the browser ask.
 */
export function useBrowsers() {
  const api = useApi();
  const { my_browser, browser_port, server_browser_no_sandbox } = useSettings();
  const key = [my_browser, browser_port, server_browser_no_sandbox].join();
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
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
  async function act(what: Action) {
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
  return { status, error, busy, run: (what: Action) => void act(what) };
}
type Browsers = Readonly<{ browsers: ReturnType<typeof useBrowsers> }>;

/** The port of the forwarding, while no browser answers behind it. */
function PortFault({ owner: { port, port_state } }: Readonly<{ owner: OwnerBrowser }>) {
  if (port_state === 'no_answer')
    return (
      <Fault tone="warning" title={`Port ${port} is open, but no browser answers`}>
        Start the browser on your computer in one of the two ways below.
      </Fault>
    );
  if (port_state === 'other')
    return (
      <Fault tone="warning" title={`A different program answers on port ${port}`}>
        Stop that program, or set a different port below.
      </Fault>
    );
  return (
    <Fault tone="warning" title={`Port ${port} does not answer`}>
      <div className="flex flex-col gap-1.5">
        <span>
          Add this to the ssh command of your tunnel, and keep the tunnel running. For the ssh config, use the second
          line.
        </span>
        <CopyRow label="Command" text={`-R ${port}:localhost:${DEFAULT_PORT}`} />
        <CopyRow label="Config" text={`RemoteForward ${port} localhost:${DEFAULT_PORT}`} />
      </div>
    </Fault>
  );
}

/** How to start the browser so that agents can use it. */
const StartSteps = () => (
  <Fault tone="neutral" title="Start the browser for agents, in one of two ways">
    <div className="flex flex-col gap-1.5">
      <span>
        In its settings: select the box “Allow remote debugging for this browser instance” once. Copy the address of the
        page and paste it in the address bar. The browser then asks you for each thread.
      </span>
      {inspectAddresses().map((a) => (
        <CopyRow key={a.label} {...a} />
      ))}
      <span>
        Or add these options at the end of the target of a shortcut of the browser. It then does not ask, and it has a
        profile of its own.
      </span>
      <CopyRow text={`--remote-debugging-port=${DEFAULT_PORT} --user-data-dir="%LOCALAPPDATA%\\agent-browser"`} />
    </div>
  </Fault>
);

export function MyBrowser({ browsers: { status, error, busy, run } }: Browsers) {
  const settings = useSettings();
  const { save } = useRows();
  const [asked, setAsked] = useState(false);
  const owner = status?.owner;
  const ready = owner?.port_state === 'ready';
  const uses = owner?.threads
    ? `${counted(owner.threads, 'thread')} ${owner.threads === 1 ? 'uses' : 'use'} it now.`
    : '';
  const disconnect = !!owner?.threads && (
    <Button
      size="sm"
      variant="secondary"
      loading={busy === 'disconnect'}
      disabled={!!busy || asked}
      onClick={() => setAsked(true)}
    >
      Disconnect…
    </Button>
  );
  return (
    <SettingGroup
      data-setting="my-browser-state"
      title="My browser"
      detail="The Edge or Chrome on your computer, with everything it is signed in to."
      aside={
        <ButtonLink size="small" variant="quiet" href={GUIDE} target="_blank">
          Read the guide
        </ButtonLink>
      }
    >
      {!owner && !error && <Skeleton label="Looking for the browser…" rows={1} />}
      <div aria-live="polite" className="flex flex-col gap-2">
        {owner?.cut && (
          <Fault tone="warning" title="You disconnected the browser">
            Agents can use it again after Check again.
          </Fault>
        )}
        {owner && !ready && <PortFault owner={owner} />}
        {owner && !ready && !owner.cut && <StartSteps />}
        {asked && owner && (
          <GroupQuestion
            name="My browser"
            title={`${counted(owner.threads, 'thread loses', 'threads lose')} the browser at once.`}
            text={<p>Agents can use it again after Check again.</p>}
            onCancel={() => setAsked(false)}
            actions={
              <Button
                variant="destructive"
                onClick={() => {
                  setAsked(false);
                  run('disconnect');
                }}
              >
                Disconnect the browser
              </Button>
            }
          />
        )}
        {ready && !owner.cut && owner.asks && (
          <Fault tone="neutral" title="The browser asks you for each thread" action={disconnect}>
            {uses} When a thread waits, press Allow in the browser. If an old question is open there, close it with
            Cancel first.
          </Fault>
        )}
        {ready && !owner.cut && !owner.asks && (
          <Fault tone="warning" title="The browser connects without a question" action={disconnect}>
            Each program on this server that can reach port {owner.port} can control it. {uses}
          </Fault>
        )}
      </div>
      <NumberRow
        id="browser-port"
        title="Port"
        help={`${ready ? `Port ${owner.port} leads to a browser. ` : ''}A change disconnects it.`}
        more="The port on this server that your forwarding opens, 1024 to 65535. Other users and programs on this server can possibly reach it too. A page can try to give an agent instructions. Follow the rules of your company."
        empty={String(DEFAULT_PORT)}
        value={settings.browser_port ?? DEFAULT_PORT}
        onSave={(browser_port) => save('browser-port', { browser_port })}
      />
    </SettingGroup>
  );
}

/** `playwright-cli` drives both browsers: why it does not, and what to do. */
function CliFault({ cli: { state, path, version, minimum, detail } }: Readonly<{ cli: PlaywrightCli }>) {
  const parts: Record<PlaywrightCli['state'], [string, ReactNode]> = {
    ready: ['', null],
    old: [
      `playwright-cli ${version} is too old`,
      <>
        <span>
          Agents use a browser with this program. UAM needs {minimum} or later. It found {path}. Update it on the
          server:
        </span>
        <CopyRow text={INSTALL_CLI} />
      </>,
    ],
    broken: [
      'playwright-cli does not start',
      <span key="broken">
        UAM found {path}. The program needs Node.js on the PATH of the UAM service. It said: {detail}
      </span>,
    ],
    missing: [
      'playwright-cli is not installed',
      <>
        <span>
          Agents use a browser with this program of Microsoft. Install it on the server, as the user that runs UAM:
        </span>
        <CopyRow text={INSTALL_CLI} />
        <span className="[overflow-wrap:anywhere]">
          If it works in your terminal, the service has a different PATH. Start UAM again from that terminal. UAM looked
          in {detail}
        </span>
      </>,
    ],
  };
  const [title, text] = parts[state];
  return (
    <Fault tone="warning" title={title}>
      <div className="flex flex-col gap-1.5">{text}</div>
    </Fault>
  );
}

export function ServerBrowser({ browsers: { status, error, busy, run } }: Browsers) {
  const settings = useSettings();
  const [asked, setAsked] = useState(false);
  const { cli, server } = status ?? {};
  const uses = server && `${counted(server.threads, 'thread')} ${server.threads === 1 ? 'uses' : 'use'} it now.`;
  return (
    <SettingGroup
      data-setting="server-browser-state"
      title="Browser on the server"
      detail="One Chrome without your sign-ins. Each thread has its own tab."
    >
      {!status && !error && <Skeleton label="Looking for the browser…" rows={1} />}
      <div aria-live="polite" className="flex flex-col gap-2">
        {cli && cli.state !== 'ready' && <CliFault cli={cli} />}
        {server && !server.program && (
          <Fault tone="warning" title="No Chrome or Chromium found">
            Install the package of Google Chrome or Chromium on the server. UAM does not install it.
          </Fault>
        )}
        {server?.problem === 'sandbox' && (
          <Fault tone="warning" title="Chrome cannot make its sandbox">
            Do not run UAM as root. Install the package of Google Chrome, or ask the administrator to permit user
            namespaces for this program. If this is not possible, as in many containers, use the switch “Start Chrome
            without its sandbox”.
          </Fault>
        )}
        {server?.problem === 'start' && (
          <Fault tone="danger" title="Chrome did not start">
            {server.detail}
          </Fault>
        )}
      </div>
      {server?.program && (
        <SettingRow
          id="server-browser"
          title={server.version || 'A browser'}
          help={
            <>
              <Mono>{server.program}</Mono>
              {cli?.version && `, driven by playwright-cli ${cli.version}`}.{' '}
              {server.runs ? uses : 'It does not run now.'}
            </>
          }
          more="UAM starts it when an agent needs it, and closes it after 10 minutes without use."
          question={
            asked
              ? {
                  title: server.threads
                    ? `${counted(server.threads, 'thread loses its tab', 'threads lose their tabs')}.`
                    : 'Chrome closes.',
                  text: <p>UAM starts it again when an agent needs it.</p>,
                  onCancel: () => setAsked(false),
                  actions: (
                    <Button
                      variant={server.threads ? 'destructive' : 'primary'}
                      onClick={() => {
                        setAsked(false);
                        run('close');
                      }}
                    >
                      Close Chrome
                    </Button>
                  ),
                }
              : null
          }
        >
          {server.runs && (
            <Button
              size="sm"
              variant="secondary"
              loading={busy === 'close'}
              disabled={!!busy}
              onClick={() => setAsked(true)}
            >
              Close Chrome…
            </Button>
          )}
        </SettingRow>
      )}
      {server && !server.program && <Said>Agents have no browser on the server.</Said>}
      {(settings.server_browser_no_sandbox || server?.problem === 'sandbox') && (
        <SwitchRow
          risk
          id="server-browser-no-sandbox"
          title="Start Chrome without its sandbox"
          help="High risk: a page that breaks out of Chrome has the rights of the user that runs UAM."
          more="Many containers need this."
          on={!!settings.server_browser_no_sandbox}
          patch={(server_browser_no_sandbox) => ({ server_browser_no_sandbox })}
        />
      )}
    </SettingGroup>
  );
}
