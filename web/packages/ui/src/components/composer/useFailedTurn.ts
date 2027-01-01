import { useApi } from '../../ApiContext';
import { kindOf } from '../../lib/attachments';
import { failureWords } from '../../lib/failureWords';
import { lastPrompt } from '../../lib/history';
import { useApp } from '../common';
import { storedUpload, type ComposerTask } from './shared';
import type { ComposerAttachments } from './useComposerAttachments';
import type { MessageBoxState } from './useMessageBox';
import { useStableHandlers } from './stable';

/**
 * After a turn that failed, was stopped or was interrupted: the last prompt can come back into an empty composer, and
 * a failure the account explains has a way to the account.
 */
export function useFailedTurn({
  task: { session, locked },
  box: { text, files, textarea, placeCaret },
  attachments: { uploads, setUploads },
  editing,
  updateText,
}: {
  task: ComposerTask;
  box: MessageBoxState;
  attachments: ComposerAttachments;
  editing: boolean;
  updateText: (next: string, caret: number) => void;
}) {
  const api = useApi();
  const { settings, openAccount } = useApp();
  // Its text and its stored uploads (file references are not recorded on the item). Never sent by itself. Not while
  // UAM tries a failed turn again.
  const failed = !session.retry && ['failed', 'interrupted', 'cancelled'].includes(session.state);
  const lastSent =
    failed && !locked && !text.trim() && !files.length && !uploads.length ? lastPrompt(session.items) : null;
  // Offered only when there is something to put back: its text or an upload with a stored copy. A prompt of
  // only file references, or of uploads without an ID, offers nothing rather than an older prompt.
  const resendable = !editing && (lastSent?.text?.trim() || lastSent?.attachments?.some((a) => a.id)) ? lastSent : null;
  const failure =
    !locked && !editing ? failureWords(session, session.recent_items ?? session.items, settings.custom_models) : null;
  return {
    resendable: !!resendable,
    /** What the button to the account says; undefined without one. */
    accountLabel: failure?.recovery && openAccount ? (failure.recoveryLabel ?? 'Sign in again') : undefined,
    ...useStableHandlers({
      openAccount: () => openAccount?.(failure?.recovery === 'providers' ? 'providers' : session.provider || 'copilot'),
      resend: () => {
        if (!resendable) return;
        const t = resendable.text ?? '';
        placeCaret(t.length);
        updateText(t, t.length);
        setUploads(
          (resendable.attachments ?? []).flatMap((a) =>
            a.id
              ? [storedUpload(api, session.id, { id: a.id, name: a.name, size: a.size ?? 0, kind: kindOf(a.mime) })]
              : [],
          ),
        );
        textarea.current?.focus();
      },
    }),
  };
}

export type FailedTurn = ReturnType<typeof useFailedTurn>;
