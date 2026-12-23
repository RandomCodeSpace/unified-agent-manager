import type { RefObject } from 'react';
import { describeError } from '../../api';
import { NO_DRAFT, draftSent } from '../../lib/drafts';
import { issueTurn, leadsWithSpecCommand, stepTurn } from '../../lib/spec';
import type { ComposerTask } from './shared';
import type { ComposerAttachments } from './useComposerAttachments';
import type { KeptDraft } from './useKeptDraft';
import type { MessageBoxState } from './useMessageBox';
import type { NextSettings } from './useNextSettings';
import type { ComposerRequest } from './useRequest';
import type { SpecTurn } from './useSpecTurn';
import type { TypedCommand } from './typedCommand';

/** The first Send of a new Thread's draft: it makes the Task with the settings chosen for it, and the message goes along. */
export function useSendFirst({
  task: { session, newTask },
  box: { storageKey, files },
  attachments: { uploads, held },
  settings: { selection, mode, autopilot, autopilotOffered },
  command: { draftCmd },
  spec: { spec, row, firstIssue, turnIssue },
  kept,
  request: { setBusy, setError, giveFocusBack },
  gone,
  clearBuffer,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  settings: NextSettings;
  command: TypedCommand;
  spec: SpecTurn;
  kept: KeptDraft;
  request: ComposerRequest;
  gone: RefObject<boolean>;
  clearBuffer: () => void;
}) {
  /**
   * The text stays here, with the reason, unless the Task was created; true once it was. `step`: the text is a spec
   * step's turn (a Run), which accepts the offer; a plain Send of an accepted draft runs its first step too, unless the
   * text is a step command already.
   */
  return async function sendFirst(typed: string, step = false) {
    if (!newTask) return false;
    // With issues ticked the spec row waits, and so do the draft's answer to it and its issue.
    const issues = !!newTask.issues;
    const choice = issues ? undefined : step ? 'accept' : spec?.choice;
    const startsStep = !step && choice === 'accept' && row?.kind === 'start' && !leadsWithSpecCommand(typed);
    const t = startsStep
      ? firstIssue
        ? issueTurn(row.command, firstIssue, typed)
        : stepTurn(row.command, typed)
      : typed;
    // The issue goes with the step it starts, or waits on the new Thread for Specify (Propose) after a setup's first step.
    const issue = issues ? null : (turnIssue(t) ?? (choice === 'accept' ? (spec?.issue ?? null) : null));
    const heldUploads = uploads.flatMap((u) => {
      const file = held.current.get(u.key);
      return u.status === 'done' && file ? [{ file, kind: u.kind }] : [];
    });
    giveFocusBack();
    setBusy('send');
    setError(null);
    const ended = draftSent(storageKey, kept.draftNow);
    try {
      const sent = await newTask.send({
        settings: {
          provider: session.provider,
          model: session.model,
          effort: selection.effort,
          context_size: selection.context_size,
          mode,
          agent: session.agent,
          output_style: session.output_style,
          skills: session.skills,
          ...(session.budget && {
            budget: { credits: session.budget.credits ?? 0, quota_percent: session.budget.quota_percent ?? 0 },
          }),
          // The setting turned off since the choice: the Thread starts Interactive rather than be refused.
          ...(autopilot && autopilotOffered && { autopilot: true }),
        },
        text: t,
        ...(!step && draftCmd?.name === 'plan' && { command: draftCmd }),
        // Not now hides the row, and still goes along: the Thread is not offered the tool again.
        ...(choice && spec?.state?.enabled && { spec: choice }),
        ...((step || startsStep) && { spec_step: true }),
        ...(issue && choice === 'accept' && { specIssue: { iid: issue.iid, url: issue.url } }),
        files,
        uploads: heldUploads,
      });
      if (!sent) {
        // The page names the issues that did not start; the instruction is a draft again for them.
        ended(gone.current, { why: 'some issues did not start' });
        return false;
      }
      // The Task exists and holds the message now (or its composer does); this draft is done.
      ended(gone.current, { left: NO_DRAFT });
      if (issues) clearBuffer();
      if (!gone.current) kept.clearLatest();
      if (issue) spec?.dropIssue();
      return true;
    } catch (e) {
      ended(gone.current, { why: describeError(e) });
      setError(describeError(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
}
