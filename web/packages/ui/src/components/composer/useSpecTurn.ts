import { useContext, useEffect, useLayoutEffect } from 'react';
import { issueStart, issueStep, specCommand, specRow } from '../../lib/spec';
import { SpecContext } from '../spec/useSpec';
import type { ComposerTask } from './shared';
import { useStableHandlers } from './stable';

/** The spec tool's row on top (Spec Kit, OpenSpec) and the step it offers next. */
export function useSpecTurn({ newTask, subagent, locked }: ComposerTask, editing: boolean) {
  const spec = useContext(SpecContext);
  // Not for a subagent's view, a past prompt's edit or a read-only Thread. Not while issues are ticked either: each
  // Thread starts from its issue, not from a step.
  const row =
    spec && !subagent && !editing && !locked && !newTask?.issues
      ? specRow(spec.state, { draft: !!newTask, choice: spec.choice, setup: spec.setup })
      : null;
  // From issue: the first step's issue, which its Run (or Send) sends with the typed text as the owner's notes.
  const firstStep = issueStep(row);
  const firstIssue = firstStep && spec?.issue ? spec.issue : null;
  return {
    spec,
    row,
    firstStep,
    firstIssue,
    /** The issue a step turn `t` starts from, to record on the Thread once it went. */
    turnIssue: (t: string) =>
      spec?.issue && issueStart(specCommand(t)?.rest ?? '')?.iid === spec.issue.iid ? spec.issue : null,
  };
}

export type SpecTurn = ReturnType<typeof useSpecTurn>;

/** A spec step's Run, from the row or the Feature panel: the step command and the typed text go as the turn. */
export function useSpecRun(
  { spec }: SpecTurn,
  /** Sends step `command`; true once it went. */ run: (command: string) => Promise<boolean>,
  /** A question or an edit waiting, a turn, an upload or a card first: the row's and the panel's Run and Skip wait. */
  blocked: boolean,
) {
  const { onRun } = useStableHandlers({ onRun: run });
  const registerRun = spec?.onRun;
  useLayoutEffect(() => {
    if (!registerRun) return;
    registerRun(onRun);
    return () => registerRun(null);
  }, [registerRun, onRun]);
  const blockRun = spec?.blockRun;
  useEffect(() => {
    if (!blockRun) return;
    blockRun(blocked);
    return () => blockRun(false);
  }, [blockRun, blocked]);
}
