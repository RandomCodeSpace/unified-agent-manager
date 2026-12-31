import { ChangedFiles, CountFilter, Disclosure, Text, type ChangedFile } from '@nodaic/ui';
import { MessageSquare } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ChangeFile, Changes } from '../../api';
import { plural } from '../../lib/plural';
import { LARGE_CHANGE } from '../../lib/review';
import { Button } from '../ui/button';
import type { useReview } from './useReview';

const KINDS: Record<string, ChangedFile['kind']> = {
  added: 'new',
  untracked: 'new',
  deleted: 'deleted',
  renamed: 'renamed',
};

/** The changed files with their numbers: a press on one goes to its lines. */
export function FileList({
  changes,
  files,
  review: { viewed, comments, drafts },
  current,
  folders,
  onOpen,
}: Readonly<{
  changes: Changes;
  files: readonly ChangeFile[];
  review: ReturnType<typeof useReview>;
  current?: string;
  /** Each folder has a line of its own. */
  folders: boolean;
  onOpen: (path: string) => void;
}>) {
  const [only, setOnly] = useState<'new' | null>(null);
  const left = files.filter((f) => viewed(f) !== 'viewed');
  const listed = only ? left : files;
  const groups = useMemo(() => {
    const rows = (some: readonly ChangeFile[]) =>
      some.map((f): ChangedFile => ({
        path: f.path,
        added: f.additions,
        removed: f.deletions,
        kind: f.binary ? 'binary' : KINDS[f.status],
        viewed: viewed(f) === 'viewed',
      }));
    const done = listed.filter((f) => f.committed === 'committed');
    const open = listed.filter((f) => f.committed !== 'committed');
    return [
      ...(open.length ? [{ id: 'open', title: 'Not committed', files: rows(open) }] : []),
      ...(done.length ? [{ id: 'committed', title: 'Committed', files: rows(done) }] : []),
      ...(changes.others?.length
        ? [{ id: 'others', title: 'Also changed here, not by this thread', files: rows(changes.others), open: false }]
        : []),
    ];
  }, [listed, viewed, changes.others]);
  const noted = [...new Set([...comments, ...drafts.all].map((c) => c.path))];
  const lines = files.reduce((n, f) => n + f.additions + f.deletions, 0);
  const { commits } = changes;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 pt-2">
      {left.length > 0 && left.length < files.length && (
        <CountFilter
          label="Show only"
          className="px-1"
          options={[{ value: 'new', label: 'not viewed', count: left.length }]}
          value={only}
          onValueChange={setOnly}
        />
      )}
      <ChangedFiles
        label="Changed files"
        filterLabel="Filter by path"
        className="min-h-0 flex-1"
        folders={folders}
        groups={groups}
        current={current}
        onOpen={(path, group) => group !== 'others' && onOpen(path)}
      />
      {(noted.length > 0 || !!commits?.length || lines > LARGE_CHANGE) && (
        <div className="flex max-h-1/3 shrink-0 flex-col gap-1 overflow-y-auto px-2 pb-2">
          {noted.length > 0 && (
            <Text size="s" tone="neutral" className="flex flex-wrap items-center gap-x-2">
              <MessageSquare aria-hidden="true" className="size-3" />
              Comments in
              {noted.map((path) => (
                <Button key={path} size="sm" variant="link" onClick={() => onOpen(path)}>
                  {path.split('/').at(-1)}
                </Button>
              ))}
            </Text>
          )}
          {lines > LARGE_CHANGE && (
            <Text size="s" tone="neutral">
              {lines} changed lines. A review finds the most in about {LARGE_CHANGE} lines or fewer: mark each file that
              you viewed.
            </Text>
          )}
          {!!commits?.length && (
            <Disclosure summary={plural(commits.length, 'commit')}>
              <ul className="flex flex-col gap-1">
                {commits.map((c) => (
                  <li key={c.hash} className="flex items-baseline gap-2 text-caption">
                    <code className="shrink-0 font-mono text-muted">{c.hash}</code>
                    <span className="min-w-0 flex-1 truncate" title={c.subject}>
                      {c.subject}
                    </span>
                    <span className="shrink-0 text-muted tabular-nums">{plural(c.files, 'file')}</span>
                  </li>
                ))}
              </ul>
            </Disclosure>
          )}
        </div>
      )}
    </div>
  );
}
