import { Lock, RotateCcw, X } from 'lucide-react';
import { type ReactNode } from 'react';
import {
  modelName,
  taskName,
  type CommandResult,
  type Item,
  type Meta,
  type SessionDetail,
  type Subagent,
  type Submission,
} from '../../api';
import { effortLabel } from '../../lib/composer';
import { Markdown, Note } from '../common';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { sizeWords } from './shared';

export function ComposerNotices({
  session,
  meta,
  subagent,
  onThread,
  locked,
  busy,
  live,
  answering,
  hasCmd,
  accountFix,
  failureRecoveryLabel,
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
  onCommandOutput,
  announced,
  commandResult,
  onDismissResult,
  onPickCommandOption,
}: Readonly<{
  session: SessionDetail;
  meta: Meta | null;
  subagent?: Subagent;
  onThread?: () => void;
  locked: boolean;
  busy: string | null;
  live: boolean;
  answering: boolean;
  hasCmd: boolean;
  accountFix: boolean;
  failureRecoveryLabel?: string;
  resendable: Item | null;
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
  onCommandOutput: boolean;
  announced: string;
  commandResult: CommandResult | null | undefined;
  onDismissResult: () => void;
  onPickCommandOption: (command: string, choiceName: string) => void;
}>) {
  // A command's result under the composer: choices to pick from, Markdown, or plain text.
  let resultBody: ReactNode = null;
  if (commandResult?.kind === 'select') {
    resultBody = (
      <>
        <p className="text-caption text-muted">{commandResult.title}</p>
        <div className="max-h-40 overflow-y-auto overflow-x-hidden">
          {commandResult.options.map((choice) => (
            <Button
              key={choice.name}
              size="sm"
              variant="subtle"
              disabled={!!busy || locked}
              className="h-auto min-h-8 w-full justify-start whitespace-normal text-left pointer-coarse:min-h-11"
              onClick={() => onPickCommandOption(commandResult.command, choice.name)}
            >
              <span>{choice.name}</span>
              <span className="text-caption text-muted">{choice.description}</span>
            </Button>
          ))}
        </div>
      </>
    );
  } else if (commandResult?.kind === 'text' && commandResult.markdown) {
    resultBody = <Markdown text={commandResult.text} />;
  } else if (commandResult && commandResult.kind !== 'action') {
    resultBody = (
      <p className="whitespace-pre-wrap" role="status">
        {commandResult.text || 'Command completed.'}
      </p>
    );
  }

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
        (accountFix ||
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
            {(accountFix || resendable) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {accountFix && (
                  <Button size="sm" variant="primary" className="animate-rise" onClick={onOpenAccount}>
                    {failureRecoveryLabel ?? 'Sign in again'}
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
      {onCommandOutput && (
        <p role="status" className="sr-only">
          {announced}
        </p>
      )}
      {!subagent && commandResult && commandResult.kind !== 'action' && (
        <div className="px-3.5 py-2 text-ui text-body">
          <div className="flex items-center gap-2 pb-1">
            <span className="text-caption text-muted">Command result</span>
            <span className="flex-1" />
            <Button size="icon-sm" variant="subtle" aria-label="Dismiss command result" onClick={onDismissResult}>
              <X />
            </Button>
          </div>
          {resultBody}
        </div>
      )}
    </>
  );
}
