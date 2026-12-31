// The owner's Windows computer: the script that connects it, its key, the commands on the list, and what ran.
import {
  ButtonLink,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  Field,
  InlineForm,
  List,
  ListCell,
  ListItem,
  PlusIcon,
  SettingGroup,
  Table,
  Text,
} from '@nodaic/ui';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import {
  describeError,
  type ComputerChange,
  type ComputerCommand,
  type ComputerRule,
  type ComputerStatus,
} from '../../api';
import { saveBlob } from '../../lib/assist';
import { useCopied } from '../../lib/clipboard';
import { CopyRow } from '../CopyRow';
import { clockTime, dateTime, Skeleton, useSettings } from '../common';
import { Button } from '../ui/button';
import { Input, SearchInput } from '../ui/input';
import {
  Fault,
  NumberRow,
  Refusal,
  RowAnswer,
  Said,
  SettingRow,
  type AddSetting,
  type SearchSources,
  Mono,
} from './parts';
import { useKept, useLeft, useRows } from './save';

const DEFAULT_PORT = 9223;
/** The search waits this long after a key. */
const SEARCH_MS = 250;
/** While a command runs, the page reads again. */
const RUNS_MS = 5000;
const GUIDE = 'https://github.com/RandomCodeSpace/unified-agent-manager/blob/main/docs/guide/my-computer.md';

export function searchMyComputer(add: AddSetting, { settings }: SearchSources) {
  add('computer', 'my-computer-state', 'My computer', 'windows powershell script connect tunnel ssh');
  if (!settings.my_computer) return;
  add('computer', 'computer-key', 'Key of My computer', 'powershell script key secret');
  add('computer', 'computer-port', 'Port of My computer', 'computer powershell forwarding ssh 9223');
  const rules = 'allowed commands computer powershell list rule allow always';
  add('computer', 'computer-rules', 'Commands that run without a question', rules);
  add('computer', 'computer-history', 'What ran', 'history computer powershell commands log audit download');
}

/** 5.1 is the one that comes with Windows. */
const powershell = (version: string) =>
  (version.startsWith('5.') ? 'Windows PowerShell' : 'PowerShell') + ` ${version}`;

/** What to do while the computer does not answer as it must. */
function ConnectionFault({ status: { port, state } }: Readonly<{ status: ComputerStatus }>) {
  const start = 'Copy or download the script, and start it in PowerShell on your computer. Leave its window open.';
  const parts: Record<ComputerStatus['state'], [string, ReactNode]> = {
    ready: ['', null],
    closed: [
      `Port ${port} does not answer`,
      <div key="closed" className="flex flex-col gap-1.5">
        <span>{start} Then add this to the ssh command of your tunnel:</span>
        <CopyRow text={`-R ${port}:localhost:${DEFAULT_PORT}`} />
      </div>,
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
  };
  const [title, help] = parts[state];
  return (
    <Fault tone="warning" title={title}>
      {help}
    </Fault>
  );
}

export function MyComputer({ checks }: Readonly<{ checks: number }>) {
  const api = useApi();
  const { run } = useRows();
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, copy] = useCopied();
  const history = useHistory(checks);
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
  }, [api, checks]);
  const change = (id: string, next: ComputerChange, undo?: () => void) =>
    run(id, () => api.changeComputer(next).then(setStatus), { undo });
  async function script(take: (file: { blob: Blob; name: string }) => unknown) {
    try {
      await take(await api.computerScript());
      setError(null);
    } catch (e) {
      setError(`Could not read the script: ${describeError(e)}`);
    }
  }
  const ready = status?.state === 'ready';
  return (
    <>
      <SettingGroup
        data-setting="my-computer-state"
        title="My computer"
        detail={
          ready
            ? `${status.computer} answers. Commands run as ${status.user}, in ${powershell(status.powershell)}.`
            : 'Agents run PowerShell commands on your Windows computer, with your rights.'
        }
        aside={
          <>
            <ButtonLink size="small" variant="quiet" href={GUIDE} target="_blank">
              Read the guide
            </ButtonLink>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void script(async (file) => copy(await file.blob.text()))}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
              {copied ? 'Copied' : 'Copy the script'}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void script((file) => saveBlob(file.blob, file.name))}>
              <DownloadIcon />
              Download the script
            </Button>
          </>
        }
      >
        {error && <Refusal text={error} />}
        {!status && !error && <Skeleton label="Looking for your computer…" rows={2} />}
        <div role="status">
          {status && !ready && <ConnectionFault status={status} />}
          {history.runs.length > 0 && <Runs runs={history.runs} />}
        </div>
        {status && (
          <>
            <KeyRow status={status} save={(key) => change('computer-key', { key })} />
            <NumberRow
              id="computer-port"
              title="Port"
              help={ready ? `${status.computer} answers on port ${status.port}.` : 'The port that your tunnel opens.'}
              more="The port on this server that your tunnel opens, 1024 to 65535."
              empty={String(DEFAULT_PORT)}
              value={status.port}
              onSave={(port) =>
                change(
                  'computer-port',
                  { port: port ?? DEFAULT_PORT },
                  () => void change('computer-port', { port: status.port }),
                )
              }
            />
          </>
        )}
      </SettingGroup>
      {status && <Rules rules={status.rules} change={change} />}
      <History {...history} />
    </>
  );
}

/** What runs on the computer at this moment. */
function Runs({ runs }: Readonly<{ runs: ComputerCommand[] }>) {
  const on = runs[0]!.computer || 'your computer';
  return (
    <Fault
      tone="warning"
      title={`${runs.length === 1 ? '1 command runs' : `${runs.length} commands run`} on ${on} now`}
    >
      {runs.map((c) => (
        <div key={c.id}>
          <Mono>{c.command}</Mono> for {c.thread}, since {clockTime(c.at)}.
        </div>
      ))}
      <div>
        To end {runs.length === 1 ? 'it' : 'them'} and the access, close the window of the script on {on}. A log there
        keeps each command.
      </div>
    </Fault>
  );
}

/** The key is typed in and never shown again: the server does not send it back, and nothing here keeps it. */
function KeyRow({ status, save }: Readonly<{ status: ComputerStatus; save: (key: string) => Promise<boolean> }>) {
  const { waits } = useRows();
  const [draft, setDraft] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const busy = waits('computer-key');
  const saved = status.has_key && !status.key_error;
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!busy && draft?.trim()) void save(draft.trim()).then((ok) => ok && setDraft(null));
  }
  return (
    <SettingRow
      id="computer-key"
      title="Key"
      help={
        status.key_error ??
        (saved ? 'A key is saved. UAM never shows it again.' : 'The script shows it when it starts.')
      }
      question={
        asked
          ? {
              title: 'The saved key will be lost, and agents lose the computer.',
              text: <p>The script on your computer has the key. Paste it here to use the computer again.</p>,
              onCancel: () => setAsked(false),
              actions: (
                <Button
                  variant="destructive"
                  onClick={() => {
                    setAsked(false);
                    void save('');
                  }}
                >
                  Remove the key
                </Button>
              ),
            }
          : null
      }
    >
      {draft !== null || !saved ? (
        <form className="flex min-w-0 items-center gap-2 max-sm:flex-wrap" onSubmit={submit}>
          <Input
            type="password"
            className="w-64 max-w-full min-w-0"
            autoComplete="off"
            spellCheck={false}
            placeholder="The key that the script shows"
            readOnly={busy}
            value={draft ?? ''}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={busy || !draft?.trim()}>
            Save
          </Button>
          {saved && (
            <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </Button>
          )}
        </form>
      ) : (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDraft('')}>
            Change
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsked(true)}>
            Remove…
          </Button>
        </div>
      )}
    </SettingRow>
  );
}

const RULES = 'computer-rules';
const ruleKey = (rule: ComputerRule) => `${rule.exact ? 'exact' : 'open'} ${rule.text}`;
function ruleScope({ exact, text }: ComputerRule): string {
  if (exact || !text.includes('*')) return 'Only this text';
  return text.includes('**') ? 'Any text' : 'Any argument';
}

/** The commands that run without a question. */
function Rules({
  rules,
  change,
}: Readonly<{ rules: ComputerRule[]; change: (id: string, next: ComputerChange) => Promise<boolean> }>) {
  const { waits } = useRows();
  const [draft, setDraft] = useKept<string | null>(RULES, null);
  const { rows, leave, leftOf, forget } = useLeft(rules.map(ruleKey));
  /** Also the removed ones, which keep their place for a moment. */
  const [known, setKnown] = useState(new Map<string, ComputerRule>());
  const busy = waits(RULES);
  const close = () => setDraft(null);
  function remove(rule: ComputerRule) {
    const key = ruleKey(rule);
    // A * of an exact rule is only a character. The service has no way to add such a rule again, so it gets no Undo.
    if (!rule.exact) {
      setKnown(new Map(known).set(key, rule));
      leave(key);
    }
    void change(key, { remove_rule: rule }).then((ok) => ok || forget(key));
  }
  return (
    <SettingGroup
      data-setting={RULES}
      title="Commands that run without a question"
      detail={`${rules.length ? `${rules.length}. ` : ''}A * is one argument, ** is any text on one line.`}
      aside={
        <Button size="sm" variant="secondary" disabled={draft !== null} onClick={() => setDraft('')}>
          <PlusIcon />
          Add command
        </Button>
      }
    >
      {draft !== null && (
        <InlineForm
          aria-label="Allow a command"
          onCancel={close}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && draft.trim()) void change(RULES, { add_rule: draft.trim() }).then((ok) => ok && close());
          }}
          actions={
            <>
              <Button type="submit" variant="primary" loading={busy} disabled={!draft.trim()}>
                Save command
              </Button>
              <Button variant="secondary" disabled={busy} onClick={close}>
                Cancel
              </Button>
            </>
          }
        >
          <Field label="Command">
            <Input
              code
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="Get-ChildItem *"
              readOnly={busy}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </Field>
          <RowAnswer id={RULES} />
        </InlineForm>
      )}
      {!rows.length && draft === null && <Said>None. UAM asks you before each command.</Said>}
      {rows.length > 0 && (
        <List columns dense aria-label="Commands that run without a question">
          {rows.map((key) => {
            const rule = rules.find((r) => ruleKey(r) === key) ?? known.get(key)!;
            return (
              <ListItem
                key={key}
                title={<Mono translate="no">{rule.text}</Mono>}
                gone={leftOf(key, () => {
                  forget(key);
                  void change(key, { add_rule: rule.text });
                })}
                cells={<ListCell>{ruleScope(rule)}</ListCell>}
                actions={
                  <Button size="sm" variant="secondary" aria-label={`Remove ${rule.text}`} onClick={() => remove(rule)}>
                    Remove
                  </Button>
                }
              >
                <RowAnswer id={key} />
              </ListItem>
            );
          })}
        </List>
      )}
    </SettingGroup>
  );
}

const DECIDED: Record<ComputerCommand['decided'], string> = {
  waiting: 'waits for you',
  rule: 'the list',
  once: 'you, once',
  refused: 'refused',
  none: 'did not run',
};
const ran = (c: ComputerCommand) => c.decided === 'rule' || c.decided === 'once';

/** How the command ended: its time, and what is not a success before it. */
function ending(c: ComputerCommand): string {
  if (!ran(c)) return '';
  const { ended, exit, ms } = c;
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
function endTone(c: ComputerCommand) {
  if (!ran(c)) return undefined;
  if (!c.ended) return 'work';
  return c.ended === 'done' && !c.exit ? undefined : 'danger';
}

const today = (at: string) => new Date(at).toDateString() === new Date().toDateString();
const timeOf = (at: string) =>
  today(at) ? clockTime(at) : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** The commands that agents asked for, the newest first, read again at Check again and while one runs. */
function useHistory(checks: number) {
  const api = useApi();
  const [query, setQuery] = useState('');
  const [list, setList] = useState<ComputerCommand[] | null>(null);
  const [runs, setRuns] = useState<ComputerCommand[]>([]);
  const [reads, setReads] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const { my_computer } = useSettings();
  useEffect(() => {
    const controller = new AbortController();
    const text = query.trim();
    const timer = window.setTimeout(
      () =>
        api.computerHistory(text, controller.signal).then(
          ({ commands }) => {
            setList(commands);
            if (!text) setRuns(commands.filter((c) => ran(c) && !c.ended));
            setError(null);
          },
          (e: unknown) => controller.signal.aborted || setError(`Could not read the history: ${describeError(e)}`),
        ),
      text ? SEARCH_MS : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [api, query, checks, reads, my_computer]);
  useEffect(() => {
    if (!runs.length) return;
    const timer = window.setTimeout(() => setReads((n) => n + 1), RUNS_MS);
    return () => window.clearTimeout(timer);
  }, [runs, reads]);
  async function download() {
    try {
      const file = await api.computerHistoryFile();
      saveBlob(file.blob, file.name);
    } catch (e) {
      setError(`Could not download the history: ${describeError(e)}`);
    }
  }
  return { query, setQuery, list, runs, error, download };
}

function History({ query, setQuery, list, error, download }: Readonly<ReturnType<typeof useHistory>>) {
  return (
    <SettingGroup
      data-setting="computer-history"
      title="What ran"
      detail="The newest 100. The download has 90 days, at most 5,000."
      aside={
        <>
          <SearchInput
            label="Find a command"
            placeholder="Find a command"
            className="w-44"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button size="sm" variant="secondary" onClick={() => void download()}>
            <DownloadIcon />
            Download
          </Button>
        </>
      }
    >
      {error && <Refusal text={error} />}
      {list && (
        <Table
          plain
          size="small"
          caption="What ran"
          rows={list}
          rowKey={(c) => c.id}
          empty={query.trim() ? 'No command has this text.' : 'No commands yet.'}
          columns={[
            {
              key: 'time',
              header: 'Time',
              cell: (c) => (
                <time dateTime={c.at} title={dateTime(c.at)}>
                  {timeOf(c.at)}
                </time>
              ),
            },
            { key: 'thread', header: 'Thread', cell: (c) => c.thread },
            {
              key: 'command',
              header: 'Command',
              // A long command is folded to three lines; the title and the download have all of it.
              cell: (c) => (
                <code
                  translate="no"
                  title={c.command}
                  className="line-clamp-3 font-mono text-caption [overflow-wrap:anywhere] whitespace-pre-wrap"
                >
                  {c.command}
                </code>
              ),
            },
            {
              key: 'decided',
              header: 'Allowed by',
              cell: (c) => (
                <Text
                  as="span"
                  tone={c.decided === 'refused' ? 'attention' : undefined}
                  title={c.rule && `By ${c.rule}`}
                >
                  {DECIDED[c.decided]}
                </Text>
              ),
            },
            {
              key: 'result',
              header: 'Result',
              numeric: true,
              cell: (c) => (
                <Text as="span" tone={endTone(c)}>
                  {ending(c)}
                </Text>
              ),
            },
          ]}
        />
      )}
    </SettingGroup>
  );
}
