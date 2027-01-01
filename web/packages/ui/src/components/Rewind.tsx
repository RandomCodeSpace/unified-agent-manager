import { List, ListItem, Text, type Tone } from '@nodaic/ui';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useApi } from '../ApiContext';
import {
  describeError,
  type RewindMode,
  type RewindPreview,
  type RewindReceipt,
  type RewindResult,
  type SessionSummary,
} from '../api';
import { cn } from '../lib/cn';
import { plural } from '../lib/plural';
import { LineCounts, Note } from './common';
import type { RewindRead } from './composer/useRewind';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';

const OUTCOME: Record<string, string> = {
  success: 'Rewound.',
  'checkpoint-cleanup-failed': 'Rewound. Copilot could not clean up its checkpoints.',
  'snapshot-prune-failed': 'Rewound. Copilot could not remove its old file snapshots.',
  'truncation-failed': 'Files were restored, but the conversation was not rewound.',
  'rollback-incomplete': 'Restoring files failed and could not be fully undone. Check the files below.',
  'files-rolled-back': 'Nothing changed: restoring files failed and was undone.',
  'session-busy': 'Nothing changed: the conversation was busy.',
  'file-change-tracking-disabled': 'Nothing changed: this conversation does not track file changes.',
  'unsupported-remote-session': 'Nothing changed: this conversation cannot rewind here.',
};
const SKIP: Record<string, string> = {
  'user-modified': 'changed after Copilot’s last write; left as it is',
  'skipped-capture': 'no faithful copy was captured; left as it is',
};
const UNAVAILABLE: Record<string, string> = {
  'file-change-tracking-disabled': 'This conversation does not track file changes.',
  'unsupported-remote-session': 'File restore is not supported for this conversation.',
  'shared-folder':
    'Another active thread shares this folder. Use a worktree or settle the other thread to rewind files.',
  'shared-folder-check-failed': 'Could not check whether another active thread shares this folder.',
};
/** The preview was old: a new one is on the form. */
export const REWIND_STALE = 'The conversation or its files changed. Check what goes away, then press again.';
const RELEASE_REWIND =
  'The conversation could not be read back to settle this rewind. You can release the thread without knowing what the rewind did: the conversation may already be shortened and files may be partly restored. Check them before you continue; UAM does not rewind again.';
export const UNCERTAIN_REWIND =
  'The rewind result was lost. The conversation and files may or may not have changed, and UAM will not try again. Check the files, then reread the conversation.';

/** Every native outcome in words. */
export function rewindOutcome(receipt: RewindReceipt): string {
  if (receipt.state === 'uncertain' || receipt.state === 'pending') return UNCERTAIN_REWIND;
  return OUTCOME[receipt.result?.outcome ?? ''] ?? `Copilot reported ${receipt.result?.outcome ?? 'no outcome'}.`;
}

/** Truncation landed: the discarded turns are gone. */
export const rewound = (receipt: RewindReceipt) =>
  ['success', 'checkpoint-cleanup-failed', 'snapshot-prune-failed'].includes(receipt.result?.outcome ?? '');

/** What happened to each file. */
function RewindFiles({ result }: Readonly<{ result: RewindResult }>) {
  const { restored_files: restored, skipped_files: kept, restored_omitted, skipped_omitted } = result;
  if (!restored.length && !kept.length && !restored_omitted && !skipped_omitted) return null;
  return (
    <>
      <List compact aria-label="Files">
        {restored.map((path) => (
          <ListItem key={`r${path}`} title={<FilePath path={path} />} actions={<Said tone="success">restored</Said>} />
        ))}
        {kept.map(({ path, reason }) => (
          <ListItem key={`s${path}`} title={<FilePath path={path} />} actions={<Said tone="warning">kept</Said>}>
            {SKIP[reason] ?? reason}
          </ListItem>
        ))}
      </List>
      {!!restored_omitted && <Note>{restored_omitted} more restored</Note>}
      {!!skipped_omitted && <Note>{skipped_omitted} more kept as they are</Note>}
    </>
  );
}

/** The complete path when there is no `folder`. */
const FilePath = ({ path, name = path, folder }: Readonly<{ path: string; name?: string; folder?: string }>) => (
  <span translate="no" title={path} className="font-mono text-ui [overflow-wrap:anywhere]">
    {name}
    {folder && <span className="ms-2 font-sans text-muted">{folder}</span>}
  </span>
);

/** The word at the end of a file's row. */
const Said = ({ tone = 'neutral', children }: Readonly<{ tone?: Tone; children: ReactNode }>) => (
  <Text as="span" size="s" tone={tone}>
    {children}
  </Text>
);

function inside(path: string, workdir: string) {
  const root = workdir.endsWith('/') ? workdir : `${workdir}/`;
  return !!workdir && path.startsWith(root);
}

/** What the button of a rewind says: how much goes away. */
export function rewindWords({ preview, mode }: Pick<RewindRead, 'preview' | 'mode'>): string {
  if (!preview) return 'Rewind';
  const files = mode === 'conversation-and-files' && preview.files.files;
  return `Rewind ${plural(preview.turns, 'message')}${files ? ` and ${plural(files, 'file')}` : ''}`;
}

/** What happens to a file: the inverse of what the turns that go away did to it. */
const EFFECT: Record<string, string> = { created: 'is new and goes away', deleted: 'comes back' };

/** One file of a rewind: where it is, what happens to it, and the lines that this adds and removes. */
function FileRow({
  file: { path, kind, additions = 0, deletions = 0 },
  workdir,
  stays,
}: Readonly<{ file: NonNullable<RewindPreview['files']['entries']>[number]; workdir: string; stays: boolean }>) {
  const within = inside(path, workdir);
  const short = within ? path.slice(workdir.length).replace(/^\//, '') : '';
  const at = short.lastIndexOf('/') + 1;
  const outside = !within && !stays;
  return (
    <ListItem
      title={<FilePath path={path} name={short.slice(at) || path} folder={short.slice(0, at)} />}
      actions={
        <>
          <Said tone={outside ? 'warning' : undefined}>
            {stays ? 'stays as it is' : (EFFECT[kind] ?? 'goes back')}
            {outside && ', outside the project'}
          </Said>
          <span className={cn('min-w-20 text-end text-ui', stays && 'max-sm:hidden')}>
            {!stays && <LineCounts additions={deletions} deletions={additions} />}
          </span>
        </>
      }
    />
  );
}

/** What goes away with the message, and what happens to each file: what Rewind and Edit ask on the message field. */
export function RewindBody({
  rewind: { preview, error, mode, setMode },
  workdir,
  busy,
}: Readonly<{ rewind: RewindRead; workdir: string; busy: boolean }>) {
  if (!preview)
    return error ? (
      <Note tone="error" role="alert">
        {error}
      </Note>
    ) : (
      <Note role="status">Reading what goes away…</Note>
    );
  if (!preview.files_available)
    return (
      <Note>
        Files stay as they are.{' '}
        {UNAVAILABLE[preview.files_reason ?? ''] ?? 'File restore is unavailable for this conversation.'}
      </Note>
    );
  const { files, entries = [], omitted } = preview.files;
  if (!files) return <Note>No recorded file change to take back. Only the conversation goes back.</Note>;
  return (
    <>
      <Segmented
        wide="phone"
        aria-label="What to rewind"
        className="self-start max-sm:self-stretch"
        value={mode}
        onValueChange={(next) => setMode(next as RewindMode)}
        disabled={busy}
        items={[
          { value: 'conversation-and-files', label: 'Conversation and files' },
          { value: 'conversation', label: 'Conversation only' },
        ]}
      />
      <List compact="tight" aria-label={plural(files, 'file')}>
        {entries.map((file) => (
          <FileRow key={file.path} file={file} workdir={workdir} stays={mode === 'conversation'} />
        ))}
      </List>
      {!!omitted && <Note>{plural(omitted, 'more file', 'more files')} not shown.</Note>}
    </>
  );
}

/** What came of a rewind, above the message field until the owner takes it away. */
export function RewindDone({ receipt, onClose }: Readonly<{ receipt: RewindReceipt; onClose: () => void }>) {
  const { state, result } = receipt;
  return (
    <div className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Note tone={state === 'uncertain' ? 'warn' : rewound(receipt) ? 'info' : 'muted'} role="status">
          {rewindOutcome(receipt)}
        </Note>
        {result?.error && <p className="text-caption break-words text-muted">{result.error}</p>}
        {result && <RewindFiles result={result} />}
      </div>
      <Button size="icon-sm" variant="subtle" aria-label="Dismiss the result" onClick={onClose}>
        <X />
      </Button>
    </div>
  );
}

/** A Task held by a rewind until the conversation is read again. Reconciling never rewinds again. */
export function RewindHold({ session }: Readonly<{ session: SessionSummary }>) {
  const api = useApi();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hold = session.rewind;
  if (!hold) return null;
  const run = (op: (id: string, requestId: string) => Promise<unknown>) => {
    setBusy(true);
    setError('');
    op(session.id, hold.request_id)
      .catch((e: unknown) => setError(describeError(e)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Note tone={hold.state === 'uncertain' ? 'warn' : 'info'} role="status" className="min-w-0 flex-1">
        {hold.state === 'uncertain'
          ? UNCERTAIN_REWIND
          : 'Rereading the conversation after the rewind. Sending waits until it is read.'}
      </Note>
      <Button size="sm" variant="secondary" onClick={() => run(api.reconcileRewind)} loading={busy}>
        Reread conversation
      </Button>
      {error && (
        <Note tone="error" role="alert" className="basis-full">
          {error}
        </Note>
      )}
      {hold.reconcile_failed && (
        <>
          <Note tone="warn" className="basis-full">
            {RELEASE_REWIND}
          </Note>
          <Button size="sm" variant="secondary" onClick={() => run(api.releaseRewind)} loading={busy}>
            Release thread
          </Button>
        </>
      )}
    </div>
  );
}
