import { ConfirmDialog, type OpenDetails } from '@nodaic/ui';
import { ArrowUpFromLine, FilePen } from 'lucide-react';
import type { UnsavedTarget } from '../lib/useUnsavedGuard';
import { Blocks } from './ui/blocks';

const VERB = { settle: 'Settle', archive: 'Archive' } as const;
const BACK = { settle: 'Reopen', archive: 'Unarchive' } as const;
const WHERE = {
  settle: 'Settling moves this thread out of Active (Reopen brings it back)',
  archive: 'Archiving moves this thread to Settings → Archived threads (Unarchive brings it back)',
} as const;

/**
 * The anchored confirmation (settle mock C): the counts as pills with their glyphs and
 * words, the first files and how many more, Open Changes, Cancel and "Settle anyway". It hangs
 * under the sidebar row that asked, or the control that asked, or is centred on a phone.
 */
export function SettleGuard({
  target,
  open,
  onOpenChange,
  onClosed,
  onConfirm,
}: Readonly<{
  target: UnsavedTarget | null;
  open: boolean;
  onOpenChange: (open: boolean, details: OpenDetails) => void;
  onClosed: () => void;
  /** Resolves once the Thread is put away, or once a refusal filled `target`. */
  onConfirm: () => unknown;
}>) {
  if (!target) return null;
  const { kind, pending: p, ships, paths, openChanges, anchor } = target;
  const more = (p?.uncommitted ?? 0) - paths.length;
  const incomplete = !!target.uncommitted?.incomplete;
  const least = incomplete ? 'at least ' : '';
  const count = `${incomplete ? 'At least ' : ''}${p?.uncommitted}`;
  // One question: a request refused while it asks plainly fills this one in place, never a second.
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={onClosed}
      anchor={anchor}
      // Room for the three answers in one line beside the row.
      className={openChanges ? 'min-[40rem]:w-96' : undefined}
      title={`${VERB[kind]} ${p ? 'with unsaved work' : 'this thread'}?`}
      description={`${incomplete ? `UAM could not read ${p?.uncommitted ? 'all that' : 'what'} is not committed here. ` : ''}${WHERE[kind]}${p ? '; this work is not saved anywhere else' : ''}.${
        ships ? ` This ends its Ship. ${BACK[kind]} does not start it again.` : ''
      }`}
      confirmLabel={`${VERB[kind]} ${p ? 'anyway' : 'thread'}`}
      variant={p ? 'danger' : 'primary'}
      onConfirm={onConfirm}
      extraAction={openChanges && p && p.uncommitted > 0 ? { label: 'Open Changes', onClick: openChanges } : undefined}
    >
      {/* Counts are blocks (DESIGN.md): neutral cells, the tone on the glyph and the word; nothing here is a filled tag. */}
      {p && (
        <Blocks
          items={[
            ...(p.uncommitted > 0
              ? [
                  {
                    key: 'uncommitted',
                    tone: 'warning' as const,
                    Icon: FilePen,
                    label: `${count} not committed`,
                    title: `${count} ${p.uncommitted === 1 ? 'file' : 'files'} not committed`,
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
        <ul aria-label="Not committed" className="flex flex-col">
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
          {more > 0 && <li className="h-6 text-caption text-muted">and {least + more} more</li>}
        </ul>
      )}
    </ConfirmDialog>
  );
}
