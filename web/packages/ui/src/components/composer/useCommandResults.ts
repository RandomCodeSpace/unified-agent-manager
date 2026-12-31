import { useEffect, useState, type RefObject } from 'react';
import type { CommandResult, SessionDetail, Submission } from '../../api';
import { isPanelOutput, panelOutput, type CommandOutput } from '../../lib/commandOutput';
import type { ToolsHandle } from '../ComposerTools';
import { useApp } from '../common';
import type { ComposerRequest } from './useRequest';

/** The control a command stands for (`/model`, `/rename`…). */
type Action = Extract<CommandResult, { kind: 'action' }>['action'];

/**
 * How the last submission ended, and what a command left: its output here or in the side panel, or the control it
 * stands for, opened once the composer takes input again.
 */
export function useCommandResults({
  session,
  onCommandOutput,
  onRename,
  request: { busy, setError },
  tools,
}: {
  session: SessionDetail;
  onCommandOutput?: (output: CommandOutput) => void;
  onRename: () => void;
  request: ComposerRequest;
  tools: RefObject<ToolsHandle | null>;
}) {
  const { openUsage } = useApp();
  const [outcome, setOutcome] = useState<Submission | null>(null);
  const storageKey = `uam:command-result-dismissed:${session.id}`;
  const [dismissedIds, setDismissedIds] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string').slice(-64) : [];
    } catch {
      return [];
    }
  });
  const [commandAction, setCommandAction] = useState<Action | null>(null);
  /** Says where a command's output went: the panel does not take focus, so nothing else would. */
  const [announced, setAnnounced] = useState('');
  const last =
    outcome && (!session.last_submission || outcome.time >= session.last_submission.time)
      ? outcome
      : session.last_submission;
  // A longer output goes to the side panel when it arrives; the strip keeps confirmations and choices.
  const stripResult =
    last?.status === 'accepted' && !dismissedIds.includes(last.request_id) ? last.command_result : null;
  const commandResult = onCommandOutput && isPanelOutput(stripResult) ? null : stripResult;

  /** Takes the result of request `id` off the strip, the last one's unless told. */
  function dismiss(id = last?.request_id ?? null) {
    if (!id) return;
    const ids = [...dismissedIds.filter((previous) => previous !== id), id].slice(-64);
    setDismissedIds(ids);
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(ids));
    } catch {
      /* Dismissal still works when browser storage is unavailable. */
    }
  }

  /** What command `name` left: a control to open, or an output for the side panel. */
  function show(sub: Submission, name: string) {
    const result = sub.command_result;
    if (result?.kind === 'action') setCommandAction(result.action);
    if (onCommandOutput && isPanelOutput(result)) {
      onCommandOutput(panelOutput(sub.request_id, name, result));
      setAnnounced(`Output of /${name} is in the side panel.`);
    }
  }

  // Open the same controls used by the toolbar after submission unlocks them.
  useEffect(() => {
    if (busy || !commandAction) return;
    const targetAction = commandAction;
    const timer = window.setTimeout(() => {
      setCommandAction(null);
      if (targetAction === 'rename') {
        onRename();
        return;
      }
      if (targetAction === 'usage') {
        openUsage?.();
        return;
      }
      if (targetAction === 'context') {
        if (!tools.current?.open('context')) setError('The context control is unavailable now.');
        return;
      }
      const target = document.getElementById(
        { model: 'composer-model', permissions: 'composer-permissions' }[targetAction],
      );
      if (!target || target.getAttribute('aria-disabled') === 'true' || target.hasAttribute('disabled')) {
        setError(`The ${targetAction} control is unavailable now.`);
        return;
      }
      target.click();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [busy, commandAction, onRename, openUsage, setError, tools]);

  return { setOutcome, last, commandResult, announced, dismiss, show };
}

export type CommandResults = ReturnType<typeof useCommandResults>;
