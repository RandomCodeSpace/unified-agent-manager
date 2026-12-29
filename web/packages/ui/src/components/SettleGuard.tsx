import { ArrowUpFromLine, FileDiff, FilePen } from 'lucide-react';
import type { UnsavedTarget } from '../lib/useUnsavedGuard';
import { Blocks } from './ui/blocks';
import { Button } from './ui/button';
import { AlertDialog } from './ui/dialog';

const VERB = { settle: 'Settle', archive: 'Archive' } as const;
const BACK = { settle: 'Reopen', archive: 'Unarchive' } as const;
const WHERE = {
  settle: 'Settling moves this thread out of Active (Reopen brings it back)',
  archive: 'Archiving moves this thread to Settings → Archived (Unarchive brings it back)',
} as const;

/**
 * The compact anchored confirmation (settle mock C): the counts as pills with their glyphs and
 * words, the first files and how many more, Open Changes, Cancel and "Settle anyway". It hangs
 * under the sidebar row that asked, or the control that asked, or is centred on a phone.
 */
export function SettleGuard({
  target,
  open,
  onOpenChange,
  onClosed,
  busy,
  onConfirm,
}: Readonly<{
  target: UnsavedTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed: () => void;
  busy: boolean;
  onConfirm: () => void;
}>) {
  if (!target) return null;
  const { kind, pending: p, ships, paths, openChanges, anchor } = target;
  const more = (p?.uncommitted ?? 0) - paths.length;
  // One popover: a request refused while it asks plainly fills this one in place, never a second.
  return (
    <AlertDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      anchor={anchor}
      title={`${VERB[kind]} ${p ? 'with unsaved work' : 'this thread'}?`}
      description={`${WHERE[kind]}${p ? '; this work is not saved anywhere else' : ''}.${
        ships ? ` This ends its Ship. ${BACK[kind]} does not start it again.` : ''
      }`}
      confirmLabel={`${VERB[kind]} ${p ? 'anyway' : 'thread'}`}
      danger={!!p}
      busy={busy}
      onConfirm={onConfirm}
      aside={
        openChanges &&
        p &&
        p.uncommitted > 0 && (
          <Button size="sm" variant="ghost" className="mr-auto -ml-1.5" tone="neutral" onClick={openChanges}>
            <FileDiff />
            Open Changes
          </Button>
        )
      }
    >
      {/* Counts are blocks (DESIGN.md): neutral cells, the tone on the glyph and the word; nothing here is a filled tag. */}
      {p && (
        <Blocks
          className="mt-1.5"
          items={[
            ...(p.uncommitted > 0
              ? [
                  {
                    key: 'uncommitted',
                    tone: 'warning' as const,
                    Icon: FilePen,
                    label: `${p.uncommitted} not committed`,
                    title: `${p.uncommitted} ${p.uncommitted === 1 ? 'file' : 'files'} not committed`,
                  },
                ]
              : []),
            ...(p.unpushed > 0
              ? [
                  {
                    key: 'unpushed',
                    tone: 'warning' as const,
                    Icon: ArrowUpFromLine,
                    label: `${p.unpushed} not pushed`,
                    title: `${p.unpushed} ${p.unpushed === 1 ? 'commit' : 'commits'} not pushed`,
                  },
                ]
              : []),
          ]}
        />
      )}
      {paths.length > 0 && (
        <ul aria-label="Not committed" className="mt-1 flex flex-col">
          {paths.map((path) => {
            const slash = path.lastIndexOf('/');
            return (
              <li key={path} className="flex h-6 min-w-0 items-center text-caption" title={path}>
                <span className="min-w-0 truncate">
                  <span className="text-muted">{path.slice(0, slash + 1)}</span>
                  <span className="text-body">{path.slice(slash + 1)}</span>
                </span>
              </li>
            );
          })}
          {more > 0 && <li className="h-6 text-caption text-muted">and {more} more</li>}
        </ul>
      )}
    </AlertDialog>
  );
}
