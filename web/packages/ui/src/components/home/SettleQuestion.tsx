// The question before Settle or Archive takes away work that is saved nowhere else, in the row of its thread on Home.
// Beside a thread the same question is a window (components/SettleGuard.tsx).
import { Text } from '@nodaic/ui';
import { useState } from 'react';
import { plural } from '../../lib/plural';
import type { UnsavedTarget } from '../../lib/useUnsavedGuard';
import { SETTLE_WORDS } from '../../lib/useUnsavedGuard';
import { Button } from '../ui/button';

/** What is not saved, as the first line: "4 files are not committed and 1 commit is not pushed." */
function unsavedWords({ pending, uncommitted }: UnsavedTarget): string {
  const files = uncommitted?.total || pending?.uncommitted || 0;
  const commits = pending?.unpushed ?? 0;
  const words = [
    files > 0 &&
      `${uncommitted?.incomplete ? 'at least ' : ''}${plural(files, 'file')} ${files === 1 ? 'is' : 'are'} not committed`,
    commits > 0 && `${plural(commits, 'commit')} ${commits === 1 ? 'is' : 'are'} not pushed`,
  ].filter(Boolean);
  if (!words.length && uncommitted?.incomplete) return 'UAM could not read what is not committed here.';
  const text = words.join(' and ');
  return text && `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** Two parts: the row puts the words under its words, and the answers under its buttons. */
export function SettleQuestion({
  target,
  onKeep,
  onConfirm,
}: Readonly<{
  target: UnsavedTarget;
  onKeep: () => void;
  /** Resolves once the thread is put away, or once a refusal filled `target`. */
  onConfirm: () => unknown;
}>) {
  const { kind, paths, ships, openChanges } = target;
  const { verb, back } = SETTLE_WORDS[kind];
  const [busy, setBusy] = useState(false);
  const unsaved = unsavedWords(target);
  const more = (target.uncommitted?.total || target.pending?.uncommitted || 0) - paths.length;
  const changes = openChanges && unsaved && (
    <Button
      variant="link"
      size="sm"
      onClick={() => {
        onKeep();
        openChanges();
      }}
    >
      Open Changes
    </Button>
  );
  return (
    <>
      <div>
        <Text>
          <strong className="font-medium text-ink">{unsaved || `${verb} this thread?`}</strong>
          {unsaved && ' This work is saved nowhere else.'}
          {ships && ` This ends its Ship. ${back} does not start it again.`}
        </Text>
        {paths.length > 0 && (
          <ul aria-label="Not committed" className="text-caption text-muted">
            {paths.map((path, i) => {
              const cut = path.lastIndexOf('/') + 1;
              return (
                <li key={path} className="[overflow-wrap:anywhere]">
                  {path.slice(0, cut)}
                  <span className="text-ink">{path.slice(cut)}</span>
                  {i === paths.length - 1 && (
                    <>
                      {more > 0 && `, and ${more} more`} {changes}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {!paths.length && changes}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={onKeep}>
          Keep it
        </Button>
        <Button
          size="sm"
          variant="secondary"
          loading={busy}
          onClick={() => {
            setBusy(true);
            void Promise.resolve(onConfirm()).finally(() => setBusy(false));
          }}
        >
          {verb} {unsaved ? 'anyway' : 'thread'}
        </Button>
      </div>
    </>
  );
}
