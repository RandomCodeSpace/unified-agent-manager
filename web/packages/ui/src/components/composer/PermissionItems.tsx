import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type PermissionMode, type SessionDetail } from '../../api';
import { cn } from '../../lib/cn';
import { hintPath } from '../../lib/fileReferences';
import { awaitsUser, type SessionGrant } from '../../lib/transcript';
import { clockTime } from '../common';
import { Menu } from '../ui/menu';
import { UNKNOWN_RISK, type Choice } from './shared';
import type { NextSettings } from './useNextSettings';

/** Each permission in one line; the guide says the rest (docs/guide/approvals-and-safety.md). */
const MODE_LINE = {
  safe: 'Asks before risky actions',
  assisted: 'A small model approves; the rest ask you',
  yolo: 'Approves by itself, within spending limits',
} as const;

/** The permission menu's choices, and under them what is allowed for this session. */
export function PermissionItems({
  session,
  settings: { mode, modeUnknown },
  grants,
  busy,
  onChooseMode,
}: Readonly<{
  session: SessionDetail;
  settings: NextSettings;
  grants: SessionGrant[];
  busy: boolean;
  onChooseMode: (next: PermissionMode) => void;
}>) {
  const { assisted_permissions: assistedOffered, assisted_unavailable: assistedRefused } = session.capabilities;
  const choices: Choice[] = [
    { value: 'safe', label: 'Safe', description: MODE_LINE.safe },
    // Opt-in where the provider supports it; a Task already in it keeps showing it. A runtime that refused it shows why, disabled.
    ...(assistedOffered || mode === 'assisted' || assistedRefused
      ? [
          {
            value: 'assisted',
            label: 'Assisted',
            description: assistedRefused ?? MODE_LINE.assisted,
            disabled: !!assistedRefused && mode !== 'assisted',
          },
        ]
      : []),
    {
      value: 'yolo',
      label: 'Allow all',
      description: (
        <>
          {MODE_LINE.yolo}
          {mode !== 'yolo' && !modeUnknown && <AlsoAllowed session={session} />}
        </>
      ),
    },
  ];
  return (
    <>
      <Menu.RadioGroup value={modeUnknown ? '' : mode} onValueChange={(v) => onChooseMode(v as PermissionMode)}>
        <Menu.Label>Permissions</Menu.Label>
        {choices.map((c) => (
          <Menu.RadioItem
            key={c.value}
            value={c.value}
            description={c.description}
            disabled={busy || c.disabled}
            className={cn(c.value === 'yolo' && mode === 'yolo' && 'text-attention')}
            closeOnClick
          >
            {c.label}
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
      {modeUnknown && <p className="max-w-72 px-2 py-1 text-caption text-warning">{UNKNOWN_RISK.text}</p>}
      {grants.length > 0 && (
        <SessionGrantItems sessionId={session.id} folders={[session.workdir, session.real_workdir]} grants={grants} />
      )}
    </>
  );
}

/** Allow all also answers the requests already waiting (the service claims each one it can allow once): the item names them. */
function AlsoAllowed({ session }: Readonly<{ session: SessionDetail }>) {
  const waiting = session.interactions.filter(
    (ix) => awaitsUser(ix) && ix.kind === 'permission' && ix.options?.some((o) => o.allow_once && !o.reject),
  );
  if (!waiting.length) return null;
  return (
    <>
      <span className="mt-1 flex items-start gap-1 text-warning">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
        Also allows {waiting.length === 1 ? '1 waiting request' : `${waiting.length} waiting requests`}
      </span>
      {waiting.slice(0, 3).map((ix) => (
        <span key={ix.id} className="block truncate pl-4 font-mono text-code-sm text-body">
          {ix.detail?.split('\n').find((l) => l.trim()) ?? ix.title}
        </span>
      ))}
    </>
  );
}

/**
 * The "Allow for this session" grants, under the permissions they bypass: each with the request that gave it and
 * when. Copilot clears its session grants only all at once, so Revoke on one clears them all, and says so.
 */
function SessionGrantItems({
  sessionId,
  folders,
  grants,
}: Readonly<{ sessionId: string; folders: (string | undefined)[]; grants: SessionGrant[] }>) {
  const api = useApi();
  // A path in the Thread's folder reads relative to it, as on the request's card; anything else, a command line with
  // arguments included, reads as written.
  const request = (line: string) =>
    (/^\/\S*$/.test(line) && folders.map((root) => root && hintPath(line, root)).find(Boolean)) || line;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function clear() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.clearSessionGrants(sessionId);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Menu.Group aria-label="Allowed for this session">
      <div className="flex items-center justify-between gap-2 pr-1">
        <Menu.Label>Allowed for this session</Menu.Label>
        <Menu.Item
          closeOnClick={false}
          disabled={busy}
          className="w-auto text-caption text-accent"
          onClick={() => void clear()}
        >
          Clear all
        </Menu.Item>
      </div>
      {grants.map((g) => (
        <Menu.Item
          key={g.id}
          closeOnClick={false}
          disabled={busy}
          aria-label={`Revoke ${g.what}. Copilot clears every session grant at once.`}
          className="items-start"
          onClick={() => void clear()}
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span>{g.what}</span>
            <span className="truncate text-caption text-muted">
              Since {g.first ? `${request(g.first)}, ` : ''}
              {clockTime(g.time)}
            </span>
          </span>
          <span className="shrink-0 rounded-sm bg-fill px-1.5 text-caption text-body">Revoke</span>
        </Menu.Item>
      ))}
      <p className="max-w-72 px-2 pb-1 text-caption text-muted">
        {grants.length > 1
          ? 'Revoke clears every grant: Copilot cannot drop one alone.'
          : 'Until the Copilot session ends.'}
      </p>
      {error && (
        <p role="alert" className="max-w-72 px-2 pb-1 text-caption text-error">
          {error}
        </p>
      )}
    </Menu.Group>
  );
}
