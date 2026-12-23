import type { PermissionMode } from '../../api';
import { effortLabel } from '../../lib/composer';
import { ringFraction, ringTone } from '../../lib/cost';
import { ASSISTED_RISKS, PERMISSION_LABEL, RISKS, UNKNOWN_RISK, type ComposerTask } from './shared';
import type { NextSettings } from './useNextSettings';

/** The tone of a permission that lets something through without asking; Safe has none. */
const PERMISSION_TONE: Partial<Record<PermissionMode | 'unknown', string>> = {
  unknown: 'text-warning',
  yolo: 'text-attention',
  assisted: 'text-body',
};
/** The context share from which the settings chip names it (lib/cost ringTone's `attention`). */
const CONTEXT_FULL = 0.8;

const capital = (m: string) => m.charAt(0).toUpperCase() + m.slice(1);

/**
 * What the settings chip says: the effort and the permission at rest; the words with a `tone` (Allow all, Autopilot, an
 * unread mode, a nearly full context; quieter, Assisted and what is allowed for this session) also stay on a phone and
 * beside a question, where the rest leave.
 */
export function settingsFace(
  { session, subagent }: ComposerTask,
  { mode, modeUnknown, autopilot, autopilotOffered }: NextSettings,
  /** The effort to name; null when the model has none to choose. */ effort: string | null,
  /** How many requests are allowed for this session. */ allowed: number,
) {
  const permission = modeUnknown ? 'Permissions unknown' : PERMISSION_LABEL[mode];
  const executionSupported = !!session.capabilities.execution_modes;
  // The execution choice shows only while Autopilot is offered; a Thread still in Autopilot keeps it, to leave.
  const executionChoice = executionSupported && (autopilotOffered || autopilot);
  const executionKnown = executionSupported && session.execution?.known === true && !!session.execution.mode;
  // A reading that is no longer current says so: the chip must not read as plain permissions beside it.
  // A mode unread only because this page lost its connection is still the service's: it is shown as it was read.
  const lastMode = session.execution?.mode ?? '';
  const stale = executionChoice && !!session.execution && !executionKnown;
  // Interactive goes without saying and Autopilot has its own word; another known mode (Plan) is named.
  const known = executionKnown ? session.execution!.mode! : '';
  const execution = stale
    ? lastMode
      ? `${session.execution!.disconnected ? '' : 'was '}${capital(lastMode)}`
      : 'Execution unknown'
    : known && known !== 'interactive' && known !== 'autopilot'
      ? capital(known)
      : '';
  const { context } = session;
  const contextFraction = !subagent && context && context.limit > 0 ? ringFraction(context) : 0;
  const contextPct = Math.round(contextFraction * 100);
  const words: { text: string; tone?: string }[] = [
    ...(effort === null ? [] : [{ text: effortLabel(effort) }]),
    { text: permission, tone: PERMISSION_TONE[modeUnknown ? 'unknown' : mode] },
    // A stale reading says "was Autopilot" in its place.
    ...(autopilot && !execution ? [{ text: 'Autopilot', tone: 'text-attention' }] : []),
    ...(execution ? [{ text: execution, tone: stale ? 'text-warning' : undefined }] : []),
    ...(allowed ? [{ text: `${allowed} allowed`, tone: 'text-body' }] : []),
    ...(contextFraction >= CONTEXT_FULL
      ? [
          {
            text: `Context ${contextPct}%`,
            tone: ringTone(contextFraction) === 'danger' ? 'text-error' : 'text-attention',
          },
        ]
      : []),
  ];
  return {
    words,
    text: words.map((w) => w.text).join(' · '),
    permission,
    executionChoice,
    execution,
    contextPct,
    risk: modeUnknown
      ? UNKNOWN_RISK
      : mode === 'assisted'
        ? ASSISTED_RISKS[autopilot ? 1 : 0]
        : RISKS[(mode === 'yolo' ? 2 : 0) + (autopilot ? 1 : 0)],
  };
}
