import { List, ListItem, MenuContent, MenuRadioGroup, MenuSeparator, Note } from '@nodaic/ui';
import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type PermissionMode, type SessionDetail } from '../../api';
import { awaitsUser, type SessionGrant } from '../../lib/transcript';
import { clockTime } from '../common';
import { Button } from '../ui/button';
import { MODE_TEXT, UNKNOWN_RISK, type Choice } from './shared';
import type { NextSettings } from './useNextSettings';
import { hintPath } from '../../lib/filePaths';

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
    { value: 'safe', label: 'Safe', description: MODE_TEXT.safe },
    // Opt-in where the provider supports it; a Task already in it keeps showing it. A runtime that refused it shows why, disabled.
    ...(assistedOffered || mode === 'assisted' || assistedRefused
      ? [
          {
            value: 'assisted',
            label: 'Assisted',
            description: assistedRefused ?? MODE_TEXT.assisted,
            disabled: !!assistedRefused && mode !== 'assisted',
          },
        ]
      : []),
    {
      value: 'yolo',
      label: 'Allow all',
      description: (
        <>
          {MODE_TEXT.yolo}
          {mode !== 'yolo' && !modeUnknown && <AlsoAllowed session={session} />}
        </>
      ),
    },
  ];
  return (
    <>
      <MenuRadioGroup
        label="Permissions"
        closeOnChoice
        // No choice of these: `undefined` would leave the last one of the menu's own.
        value={modeUnknown ? ('' as PermissionMode) : mode}
        onValueChange={onChooseMode}
        options={choices.map((c) => ({
          value: c.value as PermissionMode,
          label: c.value === 'yolo' && mode === 'yolo' ? <span className="text-attention">{c.label}</span> : c.label,
          detail: c.description,
          disabled: busy || c.disabled,
        }))}
      />
      {modeUnknown && (
        <Note tone="warning" className="mx-2 my-1">
          {UNKNOWN_RISK.text}
        </Note>
      )}
      {grants.length > 0 && (
        <SessionGrants sessionId={session.id} folders={[session.workdir, session.real_workdir]} grants={grants} />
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
        <span key={ix.id} className="block truncate pl-4 font-mono text-caption text-body">
          {ix.detail?.split('\n').find((l) => l.trim()) ?? ix.title}
        </span>
      ))}
    </>
  );
}

/**
 * The session grants, under the permissions they bypass: each with the request that gave it and when. Copilot clears
 * its session grants only all at once, so there is one Revoke for all of them.
 */
function SessionGrants({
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
    <>
      <MenuSeparator />
      <MenuContent label="Allowed for this session">
        <div className="flex flex-col gap-2">
          <List compact>
            {grants.map((g) => (
              <ListItem key={g.id} title={g.what}>
                <span className="block truncate">
                  Since {g.first ? `${request(g.first)}, ` : ''}
                  {clockTime(g.time)}
                </span>
              </ListItem>
            ))}
          </List>
          <div className="flex items-center justify-between gap-2 text-caption text-muted">
            <span>{grants.length > 1 ? 'Copilot cannot drop one alone.' : 'Until the Copilot session ends.'}</span>
            <Button size="xs" variant="secondary" loading={busy} onClick={() => void clear()}>
              {grants.length > 1 ? 'Revoke all' : 'Revoke'}
            </Button>
          </div>
          {error && (
            <Note tone="danger" role="alert">
              {error}
            </Note>
          )}
        </div>
      </MenuContent>
    </>
  );
}
