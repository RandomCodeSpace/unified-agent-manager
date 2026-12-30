import { Link, List, ListItem, Separator } from '@nodaic/ui';
import { Check, CircleAlert, Copy, Download } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type ComputerChange, type ComputerCommand, type ComputerStatus } from '../../api';
import { cn } from '../../lib/cn';
import { saveBlob } from '../../lib/assist';
import { useCopied } from '../../lib/clipboard';
import { clockTime, dateTime, Note, Skeleton } from '../common';
import { CopyRow } from '../CopyRow';
import { Button } from '../ui/button';
import { Input, SearchInput } from '../ui/input';
import { NumberRow, Section, type AddSetting } from './parts';

const DEFAULT_PORT = 9223;
/** The search waits this long after a key. */
const SEARCH_MS = 250;
const GUIDE = 'https://github.com/RandomCodeSpace/unified-agent-manager/blob/main/docs/guide/my-computer.md';

/** 5.1 is the one that comes with Windows. */
const powershell = (version: string) =>
  (version.startsWith('5.') ? 'Windows PowerShell' : 'PowerShell') + ` ${version}`;

/** What the look at the port found, and what to do. */
function Connection({
  status: { port, state, computer, user, powershell: version },
}: Readonly<{ status: ComputerStatus }>) {
  const start = 'Copy or download the script, and start it in PowerShell on your computer. Leave its window open.';
  const [title, help]: [string, ReactNode] = {
    ready: [`${computer} answers on port ${port}`, `${powershell(version)}. Commands run as ${user}.`],
    closed: [
      `Port ${port} does not answer`,
      <>
        <span>{start} Then add this to the ssh command of your tunnel:</span>
        <CopyRow text={`-R ${port}:localhost:${DEFAULT_PORT}`} />
      </>,
    ],
    no_answer: [`Port ${port} is open, but the script does not answer`, start],
    other: [`A different program answers on port ${port}`, 'Stop that program, or set a different port below.'],
    no_key: [
      'Your computer answers. UAM needs its key',
      'The script shows the key when it starts for the first time. Paste it below.',
    ],
    wrong_key: [
      'Your computer answers, but the key is wrong',
      'The key is in the file %LOCALAPPDATA%\\UAM\\key.txt on your computer. Paste it below.',
    ],
  }[state] as [string, ReactNode];
  const Icon = state === 'ready' ? Check : CircleAlert;
  return (
    <div role="status" className="flex min-w-0 flex-1 basis-72 items-start gap-2">
      <Icon
        aria-hidden="true"
        className={cn('mt-0.5 size-4 shrink-0', state === 'ready' ? 'text-success' : 'text-warning')}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-ui font-medium text-ink">{title}</span>
        <div className="flex flex-col gap-1.5 text-caption text-balance text-muted">{help}</div>
      </div>
    </div>
  );
}

/** The key is typed in and never shown again: the server does not send it back. */
function KeyRow({
  status,
  saving,
  save,
}: Readonly<{ status: ComputerStatus; saving: boolean; save: (change: ComputerChange) => Promise<boolean> }>) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const typing = draft !== null || !status.has_key || !!status.key_error;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (draft?.trim() && (await save({ key: draft.trim() }))) setDraft(null);
  }
  return (
    <form className="flex min-w-0 flex-col gap-1.5" onSubmit={(e) => void submit(e)}>
      <label htmlFor={typing ? id : undefined} className="text-ui font-medium text-ink">
        Key
      </label>
      {typing ? (
        <div className="flex max-w-xl flex-wrap items-center gap-2">
          <Input
            id={id}
            type="password"
            className="flex-1 basis-56"
            autoComplete="off"
            spellCheck={false}
            placeholder="The key that the script shows"
            disabled={saving}
            value={draft ?? ''}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" size="lg" variant="primary" disabled={saving || !draft?.trim()}>
            Save
          </Button>
          {status.has_key && !status.key_error && (
            <Button size="lg" disabled={saving} onClick={() => setDraft(null)}>
              Cancel
            </Button>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ui text-body">A key is saved</span>
          <Button variant="secondary" disabled={saving} onClick={() => setDraft('')}>
            Change
          </Button>
          <Button disabled={saving} onClick={() => void save({ key: '' })}>
            Remove
          </Button>
        </div>
      )}
      {status.key_error && <Note tone="error">{status.key_error}</Note>}
    </form>
  );
}

const focusNow = (el: HTMLInputElement | null) => el?.focus();
const HEADING = 'text-ui font-medium text-ink';
const CODE = 'min-w-0 font-mono text-caption [overflow-wrap:anywhere] whitespace-pre-wrap text-ink';

/** The commands that run without a question. */
function Rules({
  status: { rules },
  saving,
  save,
}: Readonly<{ status: ComputerStatus; saving: boolean; save: (change: ComputerChange) => Promise<boolean> }>) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (draft?.trim() && (await save({ add_rule: draft.trim() }))) setDraft(null);
  }
  return (
    <section aria-labelledby={id} data-setting="computer-rules" className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2">
        <h3 id={id} className={HEADING}>
          Allowed commands
        </h3>
        <span className="min-w-0 flex-1 text-caption text-muted">
          <code>*</code> is one argument, <code>**</code> is any text on one line
        </span>
        <Button variant="secondary" disabled={saving || draft !== null} onClick={() => setDraft('')}>
          Add
        </Button>
      </div>
      <Separator />
      {draft !== null && (
        <form className="flex flex-wrap items-center gap-2 py-2" onSubmit={(e) => void submit(e)}>
          <Input
            aria-label="Command to allow"
            className="flex-1 basis-56"
            code
            ref={focusNow}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="Get-ChildItem *"
            disabled={saving}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" size="lg" variant="primary" disabled={saving || !draft.trim()}>
            Save
          </Button>
          <Button size="lg" disabled={saving} onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </form>
      )}
      {draft !== null && <Separator />}
      {rules.length === 0 && draft === null && (
        <p className="py-2 text-caption text-muted">None. UAM asks you before each command.</p>
      )}
      <List compact lines>
        {rules.map((rule) => (
          <ListItem
            key={`${rule.exact} ${rule.text}`}
            className="min-h-8"
            title={
              <code translate="no" className={cn(CODE, 'block')}>
                {rule.text}
              </code>
            }
            actions={
              <>
                {rule.exact && <span className="text-caption text-muted">only this text</span>}
                <Button
                  size="sm"
                  flush="end"
                  aria-label={`Remove ${rule.text}`}
                  disabled={saving}
                  onClick={() => void save({ remove_rule: rule })}
                >
                  Remove
                </Button>
              </>
            }
          />
        ))}
      </List>
    </section>
  );
}

const DECIDED: Record<ComputerCommand['decided'], string> = {
  waiting: 'waits for you',
  rule: 'on the list',
  once: 'you, once',
  refused: 'refused',
  none: 'did not run',
};

/** How the command ended: its time, and what is not a success before it. */
function ending({ decided, ended, exit, ms }: ComputerCommand): string {
  if (decided !== 'rule' && decided !== 'once') return '';
  const time = ms < 100 ? '< 0.1 s' : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`;
  switch (ended) {
    case undefined:
      return 'runs';
    case 'done':
      return exit ? `exit ${exit}, ${time}` : time;
    case 'errors':
      return exit ? `errors, exit ${exit}, ${time}` : `errors, ${time}`;
    case 'running':
      return 'can still run';
    case 'lost':
      return 'end not known';
    case 'timeout':
      return `time limit, ${time}`;
  }
  return `${ended}, ${time}`;
}

const today = (at: string) => new Date(at).toDateString() === new Date().toDateString();

function History({ looks }: Readonly<{ looks: number }>) {
  const api = useApi();
  const id = useId();
  const [query, setQuery] = useState('');
  const [list, setList] = useState<ComputerCommand[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(
      () =>
        api.computerHistory(query.trim(), controller.signal).then(
          ({ commands }) => {
            setList(commands);
            setError(null);
          },
          (e: unknown) => controller.signal.aborted || setError(`Could not read the history: ${describeError(e)}`),
        ),
      query ? SEARCH_MS : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, query, looks]);
  async function download() {
    try {
      const file = await api.computerHistoryFile();
      saveBlob(file.blob, file.name);
    } catch (e) {
      setError(`Could not download the history: ${describeError(e)}`);
    }
  }
  return (
    <section aria-labelledby={id} data-setting="computer-history" className="flex flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2">
        <h3 id={id} className={HEADING}>
          History
        </h3>
        <span className="min-w-0 flex-1 basis-48 text-caption text-muted">
          the newest 100 commands. Download has all of 90 days, at most 5,000
        </span>
        <SearchInput
          label="Find in the history"
          placeholder="Find"
          className="w-40"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Button variant="secondary" onClick={() => void download()}>
          Download
        </Button>
      </div>
      <Separator />
      {error && (
        <Note tone="error" role="alert" className="mt-2">
          {error}
        </Note>
      )}
      {list?.length === 0 && (
        <p className="py-2 text-caption text-muted">
          {query.trim() ? 'No command has this text.' : 'No commands yet.'}
        </p>
      )}
      <List compact lines>
        {list?.map((c) => (
          <ListItem
            key={c.id}
            title={
              <div className="grid grid-cols-[4.5rem_8rem_minmax(0,1fr)_auto] items-baseline gap-x-3 text-caption text-muted max-sm:grid-cols-[4.5rem_minmax(0,1fr)]">
                <time dateTime={c.at} title={dateTime(c.at)}>
                  {today(c.at)
                    ? clockTime(c.at)
                    : new Date(c.at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                </time>
                <span className="truncate text-ui text-body" title={c.thread}>
                  {c.thread}
                </span>
                {/* A long command is folded to three lines; the title and the download have all of it. */}
                <code translate="no" title={c.command} className={cn(CODE, 'line-clamp-3 max-sm:col-span-2')}>
                  {c.command}
                </code>
                <span className="flex gap-x-3 max-sm:col-span-2 sm:justify-end">
                  <span
                    className={cn(c.decided === 'refused' && 'text-warning')}
                    title={c.rule && `Allowed by ${c.rule}`}
                  >
                    {DECIDED[c.decided]}
                  </span>
                  <span className="tabular-nums sm:min-w-16 sm:text-right">{ending(c)}</span>
                </span>
              </div>
            }
          />
        ))}
      </List>
    </section>
  );
}

/** Settings → Server → My computer: the connection, the script and its key, the list, and what ran. */
function MyComputer() {
  const api = useApi();
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Counts the presses of Check again: the history reads again too. */
  const [looks, setLooks] = useState(0);
  const [copied, copy] = useCopied();

  useEffect(() => {
    const controller = new AbortController();
    api.computer(controller.signal).then(
      (next) => {
        setStatus(next);
        setError(null);
      },
      (e: unknown) =>
        controller.signal.aborted || setError(`Could not read the state of your computer: ${describeError(e)}`),
    );
    return () => controller.abort();
  }, [api, looks]);

  /** Runs one action of the page; false when it failed, with the reason on the page. */
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError(describeError(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const save = (change: ComputerChange) => run(async () => setStatus(await api.changeComputer(change)));

  return (
    <div className="flex flex-col gap-5">
      {status ? (
        <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
          <Connection status={status} />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void run(async () => copy(await (await api.computerScript()).blob.text()))}
            >
              {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy the script'}
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const file = await api.computerScript();
                  saveBlob(file.blob, file.name);
                })
              }
            >
              <Download aria-hidden="true" />
              Download the script
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setLooks((n) => n + 1)}>
              Check again
            </Button>
          </div>
        </div>
      ) : (
        !error && <Skeleton label="Looking for your computer…" rows={2} />
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      {status && (
        <>
          <KeyRow status={status} saving={busy} save={save} />
          <NumberRow
            id="computer-port"
            name="Port"
            label="Port"
            help="The port on this server that your tunnel opens, 1024 to 65535."
            empty={String(DEFAULT_PORT)}
            value={status.port}
            disabled={busy}
            onSave={(port) => save({ port: port ?? DEFAULT_PORT })}
          />
          <Rules status={status} saving={busy} save={save} />
        </>
      )}
      <History looks={looks} />
      <Note>
        Commands run with your rights. The window of the script shows each one, and a log on your computer keeps it.
        Close the window to end the access. Follow the rules of your company.{' '}
        <Link href={GUIDE} target="_blank" rel="noopener noreferrer">
          Read the guide
        </Link>
      </Note>
    </div>
  );
}

export function searchMyComputer(add: AddSetting) {
  add('my-computer', 'computer-port', 'Port', 'computer powershell forwarding ssh 9223');
  add('my-computer', 'computer-rules', 'Allowed commands', 'computer powershell list rule allow always');
  add('my-computer', 'computer-history', 'History', 'computer powershell commands log audit download');
}

export function MyComputerPage() {
  return (
    <Section
      id="my-computer"
      title="My computer"
      subtitle="Agents can run PowerShell commands on your Windows computer. Only commands on your list run without a question."
    >
      <MyComputer />
    </Section>
  );
}
