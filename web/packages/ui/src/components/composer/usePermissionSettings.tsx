import { List, ListItem, Note, type ChoiceMenuSetting } from '@nodaic/ui';
import { Shield, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type PermissionMode } from '../../api';
import { formatCredits } from '../../lib/cost';
import { hintPath } from '../../lib/filePaths';
import { awaitsUser, type SessionGrant } from '../../lib/transcript';
import { clockTime } from '../common';
import { Button } from '../ui/button';
import { permissionFace } from './permissionFace';
import { MODE_TEXT, UNKNOWN_RISK, type ComposerTask } from './shared';
import type { ExecutionControl } from './useComposerPickers';
import type { NextSettings, SettingsChoices } from './useNextSettings';

const ICON = 'size-3.5';

export function permissionOptions(assisted: boolean, disabled = false) {
  return [
    { value: 'safe', label: 'Safe', icon: <Shield aria-hidden="true" className={ICON} /> },
    ...(assisted
      ? [
          {
            value: 'assisted',
            label: 'Assisted',
            icon: <ShieldCheck aria-hidden="true" className={ICON} />,
            disabled,
          },
        ]
      : []),
    {
      value: 'yolo',
      label: 'Allow all',
      icon: <ShieldAlert aria-hidden="true" className={ICON} />,
      tone: 'attention' as const,
    },
  ];
}

/**
 * The foot of the model menu: what the agent may do without a question, what is allowed for this session, and whether it
 * goes on between turns. The switch of Autopilot follows what the runtime reports; it never sends the draft.
 */
export function usePermissionSettings({
  task: { session },
  task,
  settings,
  choices,
  execution: { reason, error, retry },
  busy,
  grants,
  close,
}: Readonly<{
  task: ComposerTask;
  settings: NextSettings;
  choices: SettingsChoices;
  execution: ExecutionControl;
  busy: boolean;
  grants: SessionGrant[];
  /** Allow all with Autopilot asks first: the menu makes room for the question. */
  close: () => void;
}>): ChoiceMenuSetting[] {
  const { autopilot, autopilotOffered, shown, modeUnknown: unknown } = settings;
  const { assisted_permissions: assistedOffered, assisted_unavailable: assistedRefused } = session.capabilities;
  const { mode } = shown;
  const allowed = useGrants(session.id, [session.workdir, session.real_workdir], grants);
  // Opt-in where the provider supports it; a Task already in it keeps showing it. A runtime that refused it shows why.
  const assisted = assistedOffered || mode === 'assisted' || !!assistedRefused;
  const waiting = session.interactions.filter(
    (ix) => awaitsUser(ix) && ix.kind === 'permission' && ix.options?.some((o) => o.allow_once && !o.reject),
  );
  const { executionChoice } = permissionFace(task, settings, 0);
  return [
    {
      label: 'Permissions',
      // Without a mode that is known, none is chosen.
      value: unknown ? undefined : mode,
      onValueChange: (next: string) => {
        if (next === 'yolo' && autopilot) close();
        choices.onChooseMode(next as PermissionMode);
      },
      options: permissionOptions(assisted, !!assistedRefused && mode !== 'assisted'),
      note: unknown ? UNKNOWN_RISK.text : `${MODE_TEXT[mode]}.${assistedRefused ? ` ${assistedRefused}` : ''}`,
      // Allow all also answers the requests already waiting (the service claims each one it can allow once).
      warning: mode !== 'yolo' && !unknown && waiting.length > 0 && (
        <>
          {waiting.length === 1
            ? '1 request waits. Allow all allows it too: '
            : `${waiting.length} requests wait. Allow all allows them too: `}
          {waiting.slice(0, 3).map((ix, i) => (
            <span key={ix.id} className="font-mono text-caption [overflow-wrap:anywhere]">
              {i > 0 && ', '}
              {ix.detail?.split('\n').find((l) => l.trim()) ?? ix.title}
            </span>
          ))}
        </>
      ),
    },
    ...allowed,
    ...(executionChoice
      ? [
          {
            label: 'Autopilot',
            checked: autopilot,
            onCheckedChange: (on: boolean) => {
              if (on && mode === 'yolo') close();
              choices.onChooseExecution(on ? 'autopilot' : 'interactive');
            },
            detail: autopilotOffered ? 'keeps working between turns' : 'is off in Settings; you can only turn it off',
            disabled: !!reason || busy || (!autopilotOffered && !autopilot),
            // It stands in the detail's place, so the menu keeps its height while the commands load.
            reason: reason || undefined,
          } satisfies ChoiceMenuSetting,
          ...executionFacts(task, settings, mode),
          ...(error
            ? [
                {
                  text: 'The commands could not be read.',
                  actions: (
                    <Button variant="link" onClick={retry}>
                      Retry commands
                    </Button>
                  ),
                },
              ]
            : []),
        ]
      : []),
  ];
}

/** What the switch cannot say: a mode that is neither on nor off or not known, and the objective of Autopilot. */
function executionFacts(
  { session: { execution } }: ComposerTask,
  { autopilot }: NextSettings,
  mode: PermissionMode,
): ChoiceMenuSetting[] {
  const { objective, mode: now } = execution ?? {};
  const current = execution?.known === true;
  const other = now && now !== 'interactive' && now !== 'autopilot' ? now : '';
  const facts: ChoiceMenuSetting[] = [];
  if (autopilot && mode !== 'yolo')
    facts.push({ text: 'Autopilot works best with Allow all: it waits for you at each request.' });
  if (other) facts.push({ text: `${current ? 'Mode now' : 'Last reported'}: ${other}` });
  if (!current && !now) facts.push({ text: 'Execution status unavailable.' });
  if (objective)
    facts.push({
      text: (
        <span className="block space-y-1">
          <span className="block">
            {current ? 'Objective: ' : 'Last reported objective: '}
            {objective.status}
          </span>
          <span className="block text-ink [overflow-wrap:anywhere]">{objective.objective}</span>
          <span className="block">
            {objective.turn_count} {objective.turn_count === 1 ? 'turn' : 'turns'} reported
            {objective.credits_used !== undefined ? ` · ${formatCredits(objective.credits_used)} credits used` : ''}
            {objective.credit_limit !== undefined ? ` · ${formatCredits(objective.credit_limit)} credit limit` : ''}
          </span>
          {objective.pause_reason && <span className="block">{objective.pause_reason}</span>}
          {objective.completion_summary && (
            <span className="block whitespace-pre-wrap">{objective.completion_summary}</span>
          )}
        </span>
      ),
    });
  return facts;
}

/**
 * The session grants, under the permissions they bypass: how many, and with Show each with the request that gave it and
 * when. Copilot clears its session grants only all at once, so there is one Revoke for all of them.
 */
function useGrants(
  sessionId: string,
  folders: readonly (string | undefined)[],
  grants: readonly SessionGrant[],
): ChoiceMenuSetting[] {
  const api = useApi();
  const [shows, setShows] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!grants.length) return [];
  // A path in the Thread's folder reads relative to it, as on the request itself; anything else, a command line with
  // arguments included, reads as written.
  const request = (line: string) =>
    (/^\/\S*$/.test(line) && folders.map((root) => root && hintPath(line, root)).find(Boolean)) || line;
  async function revoke() {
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
  const several = grants.length > 1;
  return [
    {
      text: `${grants.length} ${several ? 'requests' : 'request'} allowed in this session`,
      actions: (
        <>
          <Button variant="link" aria-expanded={shows} onClick={() => setShows(!shows)}>
            {shows ? 'Hide' : 'Show'}
          </Button>
          <Button variant="link" loading={busy} onClick={() => void revoke()}>
            {several ? 'Revoke all' : 'Revoke'}
          </Button>
        </>
      ),
    },
    ...(shows
      ? [
          {
            text: (
              <>
                <List compact aria-label="Allowed in this session">
                  {grants.map((g) => (
                    <ListItem key={g.id} title={g.what}>
                      <span className="block truncate">
                        Since {g.first ? `${request(g.first)}, ` : ''}
                        {clockTime(g.time)}
                      </span>
                    </ListItem>
                  ))}
                </List>
                {several ? 'Copilot cannot drop one alone.' : 'Until the Copilot session ends.'}
              </>
            ),
          },
        ]
      : []),
    ...(error
      ? [
          {
            text: (
              <Note tone="danger" role="alert">
                {error}
              </Note>
            ),
          },
        ]
      : []),
  ];
}
