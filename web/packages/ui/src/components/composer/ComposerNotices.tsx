import { Lock, RotateCcw } from 'lucide-react';
import { modelName, taskName, type Meta, type SessionDetail, type Subagent, type Submission } from '../../api';
import { effortLabel } from '../../lib/composer';
import { Note } from '../common';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { sizeWords } from './shared';

export function ComposerNotices({
  session,
  meta,
  subagent,
  onThread,
  locked,
  live,
  answering,
  hasCmd,
  accountLabel,
  resendable,
  budgetWarning,
  atBudget,
  last,
  error,
  notice,
  commandBlocked,
  shapedCommand,
  commandsError,
  steerUnavailable,
  settingsSteerReason,
  steerBlocked,
  selectionChanged,
  onOpenUsage,
  onRetryCommands,
  onOpenAccount,
  onResend,
}: Readonly<{
  session: SessionDetail;
  meta: Meta | null;
  subagent?: Subagent;
  onThread?: () => void;
  locked: boolean;
  live: boolean;
  answering: boolean;
  hasCmd: boolean;
  /** The button to the account that would fix the failure; undefined without one. */
  accountLabel?: string;
  resendable: boolean;
  budgetWarning: string;
  atBudget: boolean;
  last: Submission | null | undefined;
  error: string | null;
  notice: string | null;
  commandBlocked: string;
  shapedCommand: boolean;
  commandsError: string | null;
  steerUnavailable: string;
  settingsSteerReason: string;
  steerBlocked: string;
  selectionChanged: boolean;
  onOpenUsage: () => void;
  onRetryCommands: () => void;
  onOpenAccount: () => void;
  onResend: () => void;
}>) {
  return (
    <>
      {subagent && (
        <p className="flex items-start gap-2 px-3.5 pt-3 pb-1 text-chat text-muted max-sm:text-chat-lg">
          <Lock aria-hidden="true" className="mt-1.5 size-3.5 shrink-0 text-faint" />
          <span className="min-w-0">
            Subagents take no messages.{' '}
            <button
              type="button"
              className="text-left text-body underline decoration-hairline-strong underline-offset-2 hover:text-ink"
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
          (shapedCommand && commandsError) ||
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
                  ? 'Budget reached: the Thread is wrapping up and writing its handoff.'
                  : 'Budget reached.'}{' '}
                Your draft is kept; raise or remove the budget to send it.{' '}
                <Button size="sm" variant="subtle" onClick={onOpenUsage}>
                  Change budget
                </Button>
              </Note>
            )}
            {commandBlocked && <Note role="status">{commandBlocked}</Note>}
            {shapedCommand && commandsError && (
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
                  <Button size="sm" variant="primary" className="animate-rise" onClick={onOpenAccount}>
                    {accountLabel}
                  </Button>
                )}
                {resendable && (
                  <Tip label="Puts the last prompt back here to edit or send again. Nothing is sent until you do.">
                    <Button size="sm" variant="secondary" className="animate-rise" onClick={onResend}>
                      <RotateCcw />
                      Resend last prompt
                    </Button>
                  </Tip>
                )}
              </div>
            )}
          </div>
        )}
    </>
  );
}
