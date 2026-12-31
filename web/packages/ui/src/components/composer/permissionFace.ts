import { ASSISTED_RISKS, PERMISSION_LABEL, RISKS, UNKNOWN_RISK, type ComposerTask } from './shared';
import type { NextSettings } from './useNextSettings';

const capital = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);

/** What the button of the model menu says of the permission, and of what changes how freely the agent works. */
export function permissionFace(
  { session }: ComposerTask,
  { mode, modeUnknown, autopilot, autopilotOffered }: NextSettings,
  /** How many requests are allowed for this session. */ allowed: number,
) {
  const permission = modeUnknown ? 'Permissions unknown' : PERMISSION_LABEL[mode];
  const executionSupported = !!session.capabilities.execution_modes;
  // Autopilot shows only while it is offered; a Thread still in it keeps it, to leave.
  const executionChoice = executionSupported && (autopilotOffered || autopilot);
  const executionKnown = executionSupported && session.execution?.known === true && !!session.execution.mode;
  // A reading that is no longer current says so: the button must not read as plain permissions beside it.
  // A mode unread only because this page lost its connection is still the service's: it is shown as it was read.
  const last = session.execution?.mode ?? '';
  const stale = executionChoice && !!session.execution && !executionKnown;
  // Interactive goes without saying, read now or before, and Autopilot has its own word; another mode (Plan) is named.
  const execution =
    last === 'interactive'
      ? ''
      : stale
        ? last
          ? `${session.execution!.disconnected ? '' : 'was '}${capital(last)}`
          : 'Execution unknown'
        : executionKnown && last !== 'autopilot'
          ? capital(last)
          : '';
  /** Autopilot, or another mode that it works in; none while it waits for each message. */
  const work =
    autopilot || execution
      ? { text: execution || 'Autopilot', stale, autopilot: autopilot || last === 'autopilot' }
      : undefined;
  return {
    permission,
    /** How many requests are allowed for this session. */
    allowed,
    work,
    /** It works with less than a question for each step, or that is not known: the button stays in sight beside a request. */
    risky: modeUnknown || mode !== 'safe' || allowed > 0 || !!work?.autopilot || !!work?.stale,
    executionChoice,
    risk: modeUnknown
      ? UNKNOWN_RISK
      : mode === 'assisted'
        ? ASSISTED_RISKS[autopilot ? 1 : 0]
        : RISKS[(mode === 'yolo' ? 2 : 0) + (autopilot ? 1 : 0)],
  };
}
