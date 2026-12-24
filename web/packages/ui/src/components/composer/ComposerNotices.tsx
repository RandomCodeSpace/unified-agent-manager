import { Lock, RotateCcw } from 'lucide-react';
import { modelName, taskName, type Submission } from '../../api';
import { effortLabel } from '../../lib/composer';
import { Note, useApp } from '../common';
import { cn } from '../../lib/cn';
import { Button, coarseHit } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { sizeWords, type ComposerTask } from './shared';
import { TokenNote } from './TokenNote';
import { memo } from 'react';
import { type FailedTurn } from './useFailedTurn';
import { type SendRules } from './useSendRules';
import { sameFacts, sameProps } from '../../lib/sameProps';

interface NoticesProps {
  task: ComposerTask;
  rules: SendRules;
  /** The next prompt may cost more than the budget has left. */
  budgetWarning: string;
  atBudget: boolean;
  failed: FailedTurn;
  last: Submission | null | undefined;
  error: string | null;
  notice: string | null;
  /** The text starts with a command of the Task. */
  hasCmd: boolean;
  /** Why the typed command cannot run now. */
  commandBlocked: string;
  /** The typed command waits for a list that did not load. */
  commandsError: string | null;
  /** The next message's settings are not the ones the turn runs on. */
  selectionChanged: boolean;
  /** A request of the composer runs. */
  busy: boolean;
  onTakeTokensOut: () => void;
  onSendAnyway: () => void;
  onThread?: () => void;
  onOpenUsage: () => void;
  onRetryCommands: () => void;
}

/** What the owner should know before the next message, above the text box. Memoized: a keystroke changes none of it. */
export const ComposerNotices = memo(ComposerNoticesView, (a, b) =>
  sameProps<NoticesProps>(a, b, { task: sameFacts, rules: sameFacts, failed: sameFacts }),
);

function ComposerNoticesView({
  task: { session, subagent, live, locked, answering },
  rules: { steerUnavailable, settingsSteerReason, steerBlocked, tokens, notReady },
  budgetWarning,
  atBudget,
  failed: { accountLabel, resendable, openAccount, resend },
  last,
  error,
  notice,
  hasCmd,
  commandBlocked,
  commandsError,
  selectionChanged,
  busy,
  onTakeTokensOut,
  onSendAnyway,
  onThread,
  onOpenUsage,
  onRetryCommands,
}: Readonly<NoticesProps>) {
  const { meta } = useApp();
  return (
    <>
      {subagent && (
        <p className="flex items-start gap-2 px-3.5 pt-3 pb-1 text-chat text-muted max-sm:text-chat-lg pointer-coarse:pb-2.5">
          <Lock aria-hidden="true" className="mt-1.5 size-3.5 shrink-0 text-faint" />
          <span className="min-w-0">
            Subagents take no messages.{' '}
            <button
              type="button"
              className={cn(
                "relative text-left text-body underline decoration-hairline-strong underline-offset-2 after:absolute after:inset-0 after:content-[''] hover:text-ink",
                coarseHit,
              )}
              onClick={onThread}
            >
              Write to {taskName(session) || 'the thread'} ↖
            </button>
          </span>
        </p>
      )}
      {!subagent &&
        (accountLabel ||
          resendable ||
          (!locked && (budgetWarning || atBudget)) ||
          last?.status === 'uncertain' ||
          last?.status === 'rejected' ||
          error ||
          notice ||
          commandBlocked ||
          commandsError ||
          (live && steerBlocked && !answering) ||
          selectionChanged) && (
          <div className="flex flex-col gap-1 px-3.5 pt-2 pb-1">
            {last?.status === 'uncertain' && (
              <Note tone="warn" role="alert">
                Your last submission may have changed the provider state. Check the conversation and settings before
                retrying; it will not be resent automatically.
                {last.error && <span className="block break-words">{last.error}</span>}
              </Note>
            )}
            {last?.status === 'rejected' && (
              <Note tone="error" role="alert">
                Last submission rejected{last.error ? `: ${last.error}` : '.'}
              </Note>
            )}
            {error && (
              <Note tone="error" role="alert">
                {error}
              </Note>
            )}
            {notice && (
              <Note tone="warn" role="alert">
                {notice}
              </Note>
            )}
            {budgetWarning && !locked && (
              <Note tone="warn" role="status">
                {budgetWarning}
              </Note>
            )}
            {atBudget && !locked && (
              <Note tone="warn" role="status">
                {session.budget?.wrapping_up
                  ? 'Budget reached: the thread is wrapping up and writing its handoff.'
                  : 'Budget reached.'}{' '}
                Your draft is kept; raise or remove the budget to send it.{' '}
                <Button size="sm" variant="subtle" onClick={onOpenUsage}>
                  Change budget
                </Button>
              </Note>
            )}
            {commandBlocked && <Note role="status">{commandBlocked}</Note>}
            {commandsError && (
              <Note tone="error" role="alert">
                {commandsError}{' '}
                <Button size="sm" variant="subtle" onClick={onRetryCommands}>
                  Retry commands
                </Button>
              </Note>
            )}
            {live && steerUnavailable && !hasCmd && !answering && (
              <Note>{steerUnavailable}. Enter sends your message after this turn.</Note>
            )}
            {selectionChanged && (
              <Note>
                Current model: {modelName(meta, session.provider, session.model)} · {effortLabel(session.effort ?? '')}{' '}
                effort · {sizeWords(session.context_size || 'default')}. Draft settings apply when its next turn starts.
              </Note>
            )}
            {settingsSteerReason && !hasCmd && !answering && <Note>{settingsSteerReason}</Note>}
            {(accountLabel || resendable) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {accountLabel && (
                  <Button size="sm" variant="primary" className="animate-rise" onClick={openAccount}>
                    {accountLabel}
                  </Button>
                )}
                {resendable && (
                  <Tip label="Puts the last prompt back here to edit or send again. Nothing is sent until you do.">
                    <Button size="sm" variant="secondary" className="animate-rise" onClick={resend}>
                      <RotateCcw />
                      Resend last prompt
                    </Button>
                  </Tip>
                )}
              </div>
            )}
          </div>
        )}
      {tokens && (
        <div className="px-2 pt-2">
          <TokenNote
            names={tokens}
            text={answering ? 'answer' : 'message'}
            warning="The agent and the model can read it, and it stays in the history. Enter does not send it."
            send="Send anyway"
            busy={busy}
            cannotSend={notReady}
            onTakeOut={onTakeTokensOut}
            onSend={onSendAnyway}
          />
        </div>
      )}
    </>
  );
}
