import type { McpServerStatus } from '../api';

/** "1 failed, 1 needs you"; undefined while no server needs a look. */
export function serversText(servers: readonly Pick<McpServerStatus, 'status' | 'needs_reconnect'>[] | null = []) {
  const n = (is: (s: Pick<McpServerStatus, 'status' | 'needs_reconnect'>) => boolean) =>
    servers?.filter(is).length ?? 0;
  const failed = n((s) => s.status === 'failed');
  const needs = n((s) => s.status === 'needs-auth' || !!s.needs_reconnect);
  const words = [failed && `${failed} failed`, needs && `${needs} ${needs === 1 ? 'needs' : 'need'} you`];
  return words.filter(Boolean).join(', ') || undefined;
}
