import { Pencil, X } from 'lucide-react';
import { Fragment } from 'react';
import type { Attachment, RewindMode, RewindPreview } from '../api';
import { Note } from './common';
import { UNAVAILABLE, inside } from './Rewind';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';

/** A past owner prompt being edited in the composer. Opening or cancelling changes nothing but the draft. */
export interface Editing {
  sessionId: string;
  userItemId: string;
  /** The whole original prompt, read on demand. */
  text: string;
  attachments: Attachment[];
  time: string;
  onDone: () => void;
}

const clock = (at: string) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** What sending the edit costs: the later prompts, and the files the agent edited since. */
function cost(preview: RewindPreview, mode: RewindMode) {
  const later = preview.turns - 1;
  const files = preview.files.files ?? 0;
  const parts = [later > 0 ? `Removes this prompt and the ${later} after it` : 'Removes this prompt and its reply'];
  if (files && mode === 'conversation-and-files') parts.push(`restores ${files} ${files === 1 ? 'file' : 'files'}`);
  if (files && mode === 'conversation') parts.push('files stay as they are');
  return parts.join(' · ');
}

/** How many file names the strip lists before "and N more". */
const NAMES = 12;

/** The files the edit's rewind restores, or would with Conversation and files: by name, before the owner chooses. */
function FileNames({
  preview,
  mode,
  workdir,
}: Readonly<{ preview: RewindPreview; mode: RewindMode; workdir: string }>) {
  const entries = (preview.files.entries ?? []).slice(0, NAMES);
  if (!preview.files_available || !entries.length) return null;
  const more = Math.max(0, (preview.files.files ?? 0) - entries.length);
  return (
    <p className="text-caption text-muted">
      {mode === 'conversation-and-files' ? 'Restores ' : 'Conversation and files would restore '}
      {entries.map((f, i) => {
        const within = inside(f.path, workdir);
        return (
          <Fragment key={f.path}>
            {i > 0 && ', '}
            <span className="font-mono break-all text-body">
              {within ? f.path.slice(workdir.length).replace(/^\//, '') : f.path}
            </span>
            {!within && <span className="text-warning"> (outside the project)</span>}
          </Fragment>
        );
      })}
      {more > 0 && ` and ${more} more`}
    </p>
  );
}

/** The flat strip above the composer while a past prompt is edited (one strip at a time: the status line hides). */
export function EditStrip({
  editing,
  preview,
  error,
  mode,
  onMode,
  disabled,
  note,
  workdir,
}: Readonly<{
  /** The Thread's folder: a file outside it is named in full and marked. */
  workdir: string;
  editing: Editing;
  preview: RewindPreview | null;
  error: string;
  mode: RewindMode;
  onMode: (mode: RewindMode) => void;
  disabled: boolean;
  note?: { tone: 'warn' | 'error' | 'muted'; text: string } | null;
}>) {
  const unsendable = editing.attachments.filter((a) => !a.id).length;
  return (
    <div role="group" aria-label="Editing a past prompt" className="flex flex-col gap-1 px-3.5 pt-2 pb-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-caption text-muted">
        <Pencil aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
        <span className="font-medium text-ink">Editing your prompt from {clock(editing.time)}</span>
        <span role="status" className="min-w-56 flex-1 max-sm:order-last max-sm:basis-full">
          {preview ? cost(preview, mode) : error ? '' : 'Reading what sending would rewind…'}
        </span>
        {preview?.files_available && (
          <Segmented
            size="sm"
            aria-label="What to rewind"
            className="max-sm:order-last max-sm:basis-full"
            value={mode}
            onValueChange={(v) => onMode(v as RewindMode)}
            disabled={disabled}
            items={[
              { value: 'conversation', label: 'Conversation only' },
              { value: 'conversation-and-files', label: 'Conversation and files' },
            ]}
          />
        )}
        <Button
          size="icon-sm"
          aria-label="Stop editing"
          className="text-muted max-sm:ml-auto"
          disabled={disabled}
          onClick={editing.onDone}
        >
          <X />
        </Button>
      </div>
      {preview && <FileNames preview={preview} mode={mode} workdir={workdir} />}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      {preview && !preview.files_available && !!preview.files.files && (
        <Note>
          Files stay as they are. {UNAVAILABLE[preview.files_reason ?? ''] ?? 'This conversation cannot restore them.'}
        </Note>
      )}
      {!!unsendable && (
        <Note>
          {unsendable === 1
            ? '1 attachment of the original prompt has no stored copy and'
            : `${unsendable} attachments of the original prompt have no stored copy and`}{' '}
          cannot be sent again.
        </Note>
      )}
      {note && (
        <Note tone={note.tone} role="alert">
          {note.text}
        </Note>
      )}
      <Note>Nothing changes until you send. Your other draft comes back when you finish editing.</Note>
    </div>
  );
}
