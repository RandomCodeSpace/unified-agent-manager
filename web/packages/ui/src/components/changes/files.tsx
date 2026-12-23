import { useState } from 'react';
import { ChevronRight, MessageSquare, MessageSquareDashed, ShieldAlert } from 'lucide-react';
import type { ChangeFile } from '../../api';
import { PHONE_LINES, cn } from '../../lib/cn';
import { riskOf } from '../../lib/review';
import { LineCounts, Note } from '../common';
import { FileIcon } from '../FileIcon';
import { rowClass } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Counts, StatusLetter, changeCounts, splitPath } from './fileFacts';

/** Runs of files sharing a folder, in the listing's order. */
export function byFolder(files: ChangeFile[]): { dir: string; files: ChangeFile[] }[] {
  const out: { dir: string; files: ChangeFile[] }[] = [];
  for (const f of files) {
    const dir = splitPath(f.path).dir;
    if (out.at(-1)?.dir === dir) out.at(-1)?.files.push(f);
    else out.push({ dir, files: [f] });
  }
  return out;
}

/** One changed file in the list: what happened to it, its name, what to know before opening it, its counts, and Viewed. */
export function FileRow({
  file: f,
  current,
  viewed,
  comments,
  unfinished,
  quiet,
  onOpen,
  onViewed,
}: Readonly<{
  file: ChangeFile;
  current: boolean;
  viewed: 'viewed' | 'changed' | 'unviewed';
  comments: number;
  /** Whether a comment is being written in it. */
  unfinished: boolean;
  /** Whether whitespace changes are hidden: a file with no others says so. */
  quiet: boolean;
  onOpen: () => void;
  onViewed: (viewed: boolean) => void;
}>) {
  const risk = riskOf(f.path);
  const notes = [
    quiet && f.only_whitespace && 'Only whitespace',
    f.old_path && `from ${f.old_path}`,
    viewed === 'changed' && 'Changed since viewed',
    f.committed && (f.committed === 'committed' ? 'Committed' : 'Partly committed'),
    f.session_tracked && 'Session tracking',
  ].filter(Boolean);
  const { dir, name } = splitPath(f.path);
  return (
    <li className="flex items-center">
      <button
        type="button"
        data-change-file={f.path}
        aria-current={current || undefined}
        title={f.path}
        className={cn(rowClass, 'min-h-8 flex-1 pointer-coarse:min-h-11')}
        onClick={onOpen}
      >
        <StatusLetter status={f.status} />
        <span className={cn('min-w-0 truncate', viewed === 'viewed' ? 'text-muted' : 'font-medium text-ink')}>
          {name}
        </span>{' '}
        {risk && (
          <span className="inline-flex shrink-0 items-center gap-1 text-meta text-warning" title={risk.detail}>
            <ShieldAlert aria-hidden="true" className="size-3" />
            {risk.label}
          </span>
        )}{' '}
        {/* The notes give way before the name does. */}
        <span className="min-w-0 flex-1 shrink-[99] truncate text-meta text-muted">{notes.join(' · ')}</span>{' '}
        {comments > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 text-meta font-medium text-file-link tabular-nums">
            <MessageSquare aria-hidden="true" className="size-3" />
            {comments}
            <span className="sr-only"> {comments === 1 ? 'comment' : 'comments'}</span>
          </span>
        )}{' '}
        {unfinished && (
          <span className="shrink-0 text-file-link" title="Unfinished comment">
            <MessageSquareDashed aria-hidden="true" className="size-3" />
            <span className="sr-only">Unfinished comment</span>
          </span>
        )}{' '}
        <Counts file={f} />
        <span className="sr-only">
          , {f.status}
          {dir && `, in ${dir}`}
        </span>
      </button>
      <span className="flex size-8 shrink-0 items-center justify-center pointer-coarse:size-11">
        <Checkbox aria-label={`Viewed ${f.path}`} checked={viewed === 'viewed'} onCheckedChange={onViewed} />
      </span>
    </li>
  );
}

/** A group's head: what it holds and its line counts, and for committed files the Thread's commits holding them. */
export function GroupHead({
  group,
  files,
  commits,
}: Readonly<{
  group: 'open' | 'committed';
  files: ChangeFile[];
  commits?: { hash: string; subject: string; files: number }[];
}>) {
  const known = files.every((f) => !f.counts_unknown);
  const adds = files.reduce((n, f) => n + f.additions, 0),
    dels = files.reduce((n, f) => n + f.deletions, 0);
  return (
    <div className="flex flex-col gap-1 px-2 pt-1">
      <h3 className="flex items-baseline gap-1.5 text-caption">
        <span className="text-meta font-medium tracking-wide text-muted uppercase">
          {group === 'open' ? 'Not committed' : 'Committed'}
        </span>
        <span className="text-muted tabular-nums">
          {files.length} {files.length === 1 ? 'file' : 'files'}
          {commits?.length ? ` · ${commits.length} ${commits.length === 1 ? 'commit' : 'commits'}` : ''}
          {known && (
            <>
              {' '}
              · <LineCounts additions={adds} deletions={dels} />
            </>
          )}
        </span>
      </h3>
      {commits && commits.length > 0 && (
        <ul className="flex flex-col">
          {commits.map((c) => (
            <li key={c.hash} className="flex items-baseline gap-2 text-caption">
              <code className="shrink-0 font-mono text-code-sm text-muted">{c.hash}</code>
              <span className={cn('min-w-0 flex-1 truncate text-ink', PHONE_LINES)} title={c.subject}>
                {c.subject}
              </span>
              <span className="shrink-0 text-muted tabular-nums">
                {c.files} {c.files === 1 ? 'file' : 'files'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The folder's other changed files, behind one line: read-only, attributed to no Thread. */
export function OtherFiles({ files }: Readonly<{ files: ChangeFile[] }>) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Also changed in this folder" className="-mx-2 mt-3 flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        className={cn(rowClass, 'text-caption text-muted pointer-coarse:min-h-11')}
        onClick={() => setOpen((o) => !o)}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3.5 shrink-0 transition-transform duration-100', open && 'rotate-90')}
        />
        <span className="min-w-0 flex-1">
          <span className="tabular-nums">{files.length}</span> other changed {files.length === 1 ? 'file' : 'files'} in
          this folder, not by this thread
        </span>
      </button>
      {open && (
        <>
          <Note className="px-2 pb-1">
            Not attributed to this thread: neither its edit tools nor its session tracking list these files.
          </Note>
          <ul className="flex flex-col">
            {files.map((f) => (
              <li key={f.path} className="flex min-h-7 items-center gap-2 px-2 text-ui">
                <FileIcon path={f.path} />
                <span className={cn('min-w-0 flex-1 truncate text-muted', PHONE_LINES)} title={f.path}>
                  {f.path}
                </span>
                <span className="shrink-0 text-caption tabular-nums text-muted">{changeCounts(f)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
