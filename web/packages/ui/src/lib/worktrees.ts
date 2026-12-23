import type { CleanResult, DiskInfo } from '../api';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const KB = 1024;

/** 64 GB, 1.9 GB, 412 MB, 0 MB. */
export function sizeText(bytes: number): string {
  if (bytes >= 10 * GB) return `${Math.round(bytes / GB)} GB`;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  return `${Math.round(bytes / MB)} MB`;
}

/** The free share of the disk in whole percent, rounded down so 9.9% reads as under the 10% line. */
export function percentFree(disk: DiskInfo): number {
  return disk.total_bytes ? Math.floor((disk.free_bytes / disk.total_bytes) * 100) : 0;
}

/** The low-space sentence for tips and screen readers, or '' while there is room. */
export function diskLowText(disk: DiskInfo | undefined): string {
  return disk?.low ? `Disk space low: ${sizeText(disk.free_bytes)} free (${percentFree(disk)}%)` : '';
}

/** A worktree's size: >= 1 MB as sizeText, KB or < 1 KB for a tiny one, and 0 B for 0. */
export function worktreeSizeText(bytes: number): string {
  if (bytes >= MB - 512) return sizeText(Math.max(bytes, MB));
  if (bytes <= 0) return '0 B';
  if (bytes < KB) return '< 1 KB';
  return `${Math.round(bytes / KB)} KB`;
}

/** 1 branch, 3 branches. */
export function counted(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** What "Clean up merged" did: Removed 6 worktrees and 9 branches. 3 stay. Now deleting 9 branches on origin. */
export function cleanedText({ worktrees, branches, stay, remote }: CleanResult): string {
  const removed = [
    worktrees && counted(worktrees, 'worktree'),
    branches && counted(branches, 'branch', 'branches'),
  ].filter(Boolean);
  const done = removed.length ? `Removed ${removed.join(' and ')}.` : 'Nothing merged to remove.';
  return [
    done,
    stay && `${stay} ${stay === 1 ? 'stays' : 'stay'}.`,
    remote && `Now deleting ${counted(remote, 'branch', 'branches')} on origin.`,
  ]
    .filter(Boolean)
    .join(' ');
}
