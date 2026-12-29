import type { RefObject } from 'react';
import { describeError, type SpecKitChoice } from '../../api';
import { sendFiles } from '../../lib/draftFiles';
import { NO_DRAFT, draftSent } from '../../lib/drafts';
import type { ComposerTask } from './shared';
import type { ComposerAttachments } from './useComposerAttachments';
import type { KeptDraft } from './useKeptDraft';
import type { MessageBoxState } from './useMessageBox';
import type { NextSettings } from './useNextSettings';
import type { ComposerRequest } from './useRequest';
import type { TypedCommand } from './typedCommand';

/** The first Send of a new Thread's draft: it makes the Task with the settings chosen for it, and the message goes along. */
export function useSendFirst({
  task: { session, newTask },
  box: { storageKey, files },
  attachments: { uploads, held },
  settings: { selection, mode, autopilot, autopilotOffered },
  command: { draftCmd },
  kept,
  specKit,
  request: { setBusy, setError, giveFocusBack },
  gone,
  clearBuffer,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  settings: NextSettings;
  command: TypedCommand;
  kept: KeptDraft;
  specKit: SpecKitChoice | null;
  request: ComposerRequest;
  gone: RefObject<boolean>;
  clearBuffer: () => void;
}) {
  /** The text stays here, with the reason, unless the Task was created. */
  return async function sendFirst(text: string) {
    if (!newTask) return;
    const heldUploads = uploads.flatMap((u) => {
      const file = held.get(u.key);
      return u.status === 'done' && file ? [{ file, kind: u.kind }] : [];
    });
    giveFocusBack();
    setBusy('send');
    setError(null);
    const ended = draftSent(storageKey, kept.draftNow);
    const filesEnded = sendFiles(storageKey, { chips: uploads, held });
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
        text,
        ...(draftCmd?.name === 'plan' ? { command: draftCmd } : specKit && { specKit }),
        files,
        uploads: heldUploads,
      });
      if (!sent) {
        // The page names the issues that did not start; the instruction is a draft again for them.
        ended(gone.current, { why: 'some issues did not start' });
        filesEnded(gone.current);
        return;
      }
      // The Task exists and holds the message now (or its composer does); this draft is done.
      ended(gone.current, { left: NO_DRAFT });
      filesEnded(false);
      if (newTask.issues) clearBuffer();
      if (!gone.current) kept.clearLatest();
    } catch (e) {
      ended(gone.current, { why: describeError(e) });
      filesEnded(gone.current);
      setError(describeError(e));
    } finally {
      setBusy(null);
    }
  };
}
