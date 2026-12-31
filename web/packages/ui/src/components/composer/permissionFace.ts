import type { PermissionMode } from '../../api';
import { ASSISTED_RISKS, PERMISSION_LABEL, RISKS, UNKNOWN_RISK, type ComposerTask } from './shared';
import type { NextSettings } from './useNextSettings';

/** The tone of a permission that lets something through without asking; Safe has none. */
const PERMISSION_TONE: Partial<Record<PermissionMode | 'unknown', string>> = {
  unknown: 'text-warning',
  yolo: 'text-attention',
  assisted: 'text-body',
};

const capital = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);

/**
 * What the permission button says: a shield and the permission, then what changes how freely the agent works. The words
 * with a `tone` (Allow all, Autopilot, an unread mode; quieter, Assisted and what is allowed for this session) also stay
 * in a narrow row and beside a question, where Safe leaves its shield alone.
 */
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
  const words: { text: string; tone?: string; autopilot?: boolean }[] = [
    { text: permission, tone: PERMISSION_TONE[modeUnknown ? 'unknown' : mode] },
    // A stale reading says "was Autopilot" in its place.
    ...(autopilot && !execution ? [{ text: 'Autopilot', tone: 'text-attention', autopilot: true }] : []),
    ...(execution
      ? [{ text: execution, tone: stale ? 'text-warning' : undefined, autopilot: last === 'autopilot' }]
      : []),
    ...(allowed ? [{ text: `${allowed} allowed`, tone: 'text-body' }] : []),
  ];
  return {
    words,
    text: words.map((w) => w.text).join(' · '),
    permission,
    /** How many requests are allowed for this session. */
    allowed,
    /** Autopilot, or another mode that it works in; none while it waits for each message. */
    work:
      autopilot || execution
        ? { text: execution || 'Autopilot', stale, autopilot: autopilot || last === 'autopilot' }
        : undefined,
    executionChoice,
    risk: modeUnknown
      ? UNKNOWN_RISK
      : mode === 'assisted'
        ? ASSISTED_RISKS[autopilot ? 1 : 0]
        : RISKS[(mode === 'yolo' ? 2 : 0) + (autopilot ? 1 : 0)],
  };
}
