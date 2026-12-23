import { memo, useRef, useState } from 'react';
import { LIVE, readOnly, type PromptMode, type QueuedPrompt } from '../api';
import { cn } from '../lib/cn';
import { pruneFiles } from '../lib/composer';
import { withQuote } from '../lib/quote';
import { DropOverlay } from './Attachments';
import { useApp } from './common';
import { type ToolsHandle } from './ComposerTools';
import { EditStrip } from './EditResend';
import { SpecTopRow } from './spec/SpecRow';
import { AnswerCard } from './composer/AnswerCard';
import { AsideCard, useAsideCard } from './composer/AsideCard';
import { AttachedFiles } from './composer/AttachedFiles';
import { CommandResultStrip } from './composer/CommandResultStrip';
import { ComposerNotices } from './composer/ComposerNotices';
import { ComposerQueue } from './composer/ComposerQueue';
import { ComposerToolbar } from './composer/ComposerToolbar';
import { MessageBox } from './composer/MessageBox';
import { RiskDialog, useRiskConfirm } from './composer/RiskDialog';
import {
  COMPOSER_FORM,
  LIMITS_TEXT,
  NO_CHOICES,
  sameComposerProps,
  type ComposerProps,
  type ComposerTask,
} from './composer/shared';
import { useStableHandlers } from './composer/stable';
import { typedCommand } from './composer/typedCommand';
import { useAnswer } from './composer/useAnswer';
import { useBudget } from './composer/useBudget';
import { useCommandResults } from './composer/useCommandResults';
import { useComposerAttachments } from './composer/useComposerAttachments';
import { useComposerPickers } from './composer/useComposerPickers';
import { useEditPreview, useSendEdited } from './composer/useEdit';
import { useFailedTurn } from './composer/useFailedTurn';
import { useKeptDraft } from './composer/useKeptDraft';
import { useFill, useMessageBox, useQuote } from './composer/useMessageBox';
import { useNextSettings, useSettingsChoices } from './composer/useNextSettings';
import { usePicks } from './composer/usePicks';
import { useReopen } from './composer/useReopen';
import { useRequest } from './composer/useRequest';
import { useSend } from './composer/useSend';
import { useSendRules } from './composer/useSendRules';
import { useSpecRun, useSpecTurn } from './composer/useSpecTurn';
import { useStop } from './composer/useStop';
import { ChildWorkScope } from './composer/childWork';

export {
  MODE_TEXT,
  contextReason,
  effortReason,
  sizeLabel,
  type Answering,
  type Fill,
  type FirstMessage,
  type NewTask,
} from './composer/shared';

const NO_QUEUE: QueuedPrompt[] = [];

export const Composer = memo(function Composer(props: ComposerProps) {
  return (
    <ChildWorkScope id={props.session.id}>
      <ComposerView {...props} />
    </ChildWorkScope>
  );
}, sameComposerProps);

function ComposerView({
  session,
  onRename,
  onSessionUpdate,
  newTask,
  answering = null,
  onCommandOutput,
  editing: editProp = null,
  subagent,
  onThread,
  project,
  onSent,
  fill,
  waiting = false,
}: Readonly<ComposerProps>) {
  const { meta } = useApp();
  const live = LIVE.includes(session.state);
  // A subagent takes no messages: everything the Thread's composer changes is locked while one is shown.
  const locked = readOnly(session) || !!subagent;
  // An archived Thread's composer is one row (DESIGN.md Composer): no text field, no pickers. A settled one has the
  // text field too: what is sent from it reopens the Thread.
  const shut = locked && (!!subagent || session.stage !== 'settled');
  const task: ComposerTask = { session, newTask, answering, subagent, live, locked, shut, waiting };
  const budget = useBudget(session, !!newTask || !!subagent);
  const box = useMessageBox(session, newTask);
  const { text, files, setFiles, textarea } = box;
  const request = useRequest(textarea);
  const { busy } = request;
  const settings = useNextSettings(session, newTask, box.draft?.settings);
  const tools = useRef<ToolsHandle>(null);
  const results = useCommandResults({ session, onCommandOutput, onRename, request, tools });
  const risk = useRiskConfirm();
  const confirmRisk = (run: () => void) => risk.ask({ run });
  const asides = useAsideCard(session, live);
  const [formEl, setFormEl] = useState<HTMLFormElement | null>(null);

  const attachments = useComposerAttachments({ task, box, settings, setNotice: request.setNotice });
  const pickers = useComposerPickers({ task, box, request, autopilotOffered: settings.autopilotOffered });

  /** What an accepted send leaves behind: nothing (a command's prefill aside). */
  function clearBuffer(prefill = '') {
    box.put(prefill);
    setFiles([]);
    attachments.setUploads([]);
    pickers.reopen();
  }

  const picks = usePicks({ task, box, busy });
  const edit = useEditPreview(session, answering || newTask || editProp?.sessionId !== session.id ? null : editProp);
  const { editing } = edit;
  /** What nearly every action of the composer works on. */
  const parts = { task, box, request, settings, attachments, pickers, results };
  const kept = useKeptDraft({ ...parts, picks, editing });
  const answer = useAnswer({ ...parts, picks, kept, confirmRisk, clearBuffer });

  useFill(box, fill);

  function updateText(next: string, nextCaret: number) {
    box.put(next, nextCaret);
    pickers.onText(next, nextCaret);
    setFiles((f) => pruneFiles(next, f));
    // Typing an answer replaces the open question's staged option(s): the answer is one or the other.
    if (answering && (answering.kind === 'plan' || picks.asked?.custom) && picks.staged.length && next.trim())
      picks.choose(NO_CHOICES);
    // Typing keeps the owner on the open question; choosing an option clears the text without that.
    if (next.trim() && next !== text) picks.stay();
  }

  useQuote(box, fill, !!busy, {
    quote: (quote) => {
      const next = withQuote(text, quote);
      box.placeCaret(next.length);
      updateText(next, next.length);
    },
    aside: kept.askAside,
  });

  const failed = useFailedTurn({ ...parts, editing: !!editing, updateText });
  const stop = useStop({ task, request, textarea });
  const reopen = useReopen(task, textarea);
  const spec = useSpecTurn(task, !!editing);
  const command = typedCommand(task, text, pickers.commands, !!editing);
  const { cmd } = command;
  const rules = useSendRules({
    ...parts,
    command,
    edit,
    busy,
    selectionChanged: settings.selectionChanged,
    answerEmpty: answer.empty,
    atBudget: budget.reached,
    asidePending: asides.asides.pending,
  });
  const issues = newTask?.issues ?? 0;
  const refuseAtBudget = budget.refuse;
  const sendEdited = useSendEdited({ ...parts, edit, refuseAtBudget, clearBuffer });
  const send = useSend({
    ...parts,
    command,
    rules,
    spec,
    kept,
    answer,
    editing: !!editing,
    sendEdited,
    asides,
    refuseAtBudget,
    confirmRisk,
    clearBuffer,
    onSent,
  });
  useSpecRun(
    spec,
    async (command) => (await send('send', false, command)) === true,
    !!answering || !!editing || rules.stepBlocked,
  );
  const choices = useSettingsChoices({ ...parts, onSessionUpdate, confirmRisk });

  // One identity each, so the parts below that a keystroke does not change are not drawn again for one.
  const handlers = useStableHandlers({
    onSend: (m: PromptMode) => void send(m),
    onSendWithoutCompacting: () => void send('send', false, undefined, false),
    onSendPress: pickers.wakeCommands,
    onDecline: (how?: 'decline' | 'cancel') => void answer.decline(how),
    onOpenUsage: () => {
      if (!tools.current?.open('usage')) request.setError('The usage control is unavailable now.');
    },
    onRetryCommands: () => {
      pickers.reloadCommands();
      pickers.reopen();
      textarea.current?.focus();
    },
    onPickOption: (name: string, choice: string) => {
      const next = `/${name} ${choice} `;
      updateText(next, next.length);
      box.placeCaret(next.length);
      results.dismiss();
      textarea.current?.focus();
    },
    onDismissResult: () => results.dismiss(),
    action: request.action,
  });

  return (
    <form
      ref={setFormEl}
      id={COMPOSER_FORM}
      // `data-draft` marks unsent work (text, picked files, uploads, a parked draft, ticked issues); an update waits while it is set anywhere on the page.
      data-draft={
        text.trim() ||
        issues ||
        files.length ||
        attachments.uploads.length ||
        kept.parked?.text.trim() ||
        kept.parked?.files.length ||
        kept.parked?.uploads.length ||
        picks.hasTyped ||
        answer.typedSecret
          ? ''
          : undefined
      }
      className={cn(
        // The composer keeps its normal surface and shadow while typing.
        'relative isolate flex flex-col rounded-lg bg-raised shadow-float',
        subagent && 'bg-surface',
      )}
      onSubmit={(e) => {
        e.preventDefault();
        void send(rules.enter);
      }}
      onKeyDownCapture={answer.guard}
      onKeyUpCapture={answer.guard}
      {...attachments.dragProps}
    >
      {attachments.dragging > 0 && (!answering || attachments.answerImages) && (
        <DropOverlay note={attachments.gateNote || LIMITS_TEXT} />
      )}
      {asides.card && <AsideCard asides={asides} card={asides.card} anchor={formEl} textarea={textarea} />}
      {pickers.list}
      {spec.spec && spec.row && (
        <SpecTopRow row={spec.row} control={spec.spec} answering={!!answering} disabled={!!busy || locked} />
      )}
      {editing && (
        <EditStrip
          workdir={session.workdir}
          editing={editing}
          preview={edit.preview}
          error={edit.error}
          mode={edit.mode}
          onMode={edit.setMode}
          disabled={!!busy}
          note={edit.note}
        />
      )}
      {answering && (
        <AnswerCard
          task={task}
          answering={answering}
          picks={picks}
          answer={answer}
          kept={kept}
          busy={busy}
          cannotSubmit={rules.cannotSubmit}
          onClearText={() => text && updateText('', 0)}
        />
      )}
      <ComposerNotices
        task={task}
        rules={rules}
        budgetWarning={budget.warning}
        atBudget={budget.reached}
        failed={failed}
        last={results.last}
        error={request.error}
        notice={request.notice}
        hasCmd={!!cmd}
        commandBlocked={command.blocked}
        commandsError={pickers.shapedCommand ? pickers.commandsError : null}
        selectionChanged={settings.selectionChanged}
        onThread={onThread}
        onOpenUsage={handlers.onOpenUsage}
        onRetryCommands={handlers.onRetryCommands}
      />
      {onCommandOutput && (
        <p role="status" className="sr-only">
          {results.announced}
        </p>
      )}
      {!subagent && (
        <CommandResultStrip
          result={results.commandResult}
          disabled={!!busy || locked}
          onPick={handlers.onPickOption}
          onDismiss={handlers.onDismissResult}
        />
      )}
      <ComposerQueue
        session={session}
        meta={meta}
        queue={session.queue ?? NO_QUEUE}
        subagent={!!subagent}
        busy={busy}
        locked={locked}
        action={handlers.action}
      />
      {risk.target && <RiskDialog confirm={risk} />}
      {(attachments.uploads.length > 0 || files.length > 0) && (
        <AttachedFiles box={box} attachments={attachments} onText={updateText} />
      )}

      {/* A question, a plan or a secret: its text field and its buttons share one row (the answer row). */}
      <div className={cn(answering && '@container/toolbar flex min-w-0 flex-wrap items-end gap-x-2 gap-y-1 pr-2 pb-2')}>
        {(!shut || subagent) && !answer.secret && (
          <MessageBox
            task={task}
            box={box}
            pickers={pickers}
            picks={picks}
            rules={rules}
            spec={spec}
            editing={editing}
            busy={busy}
            hasUploads={!!attachments.uploads.length}
            onText={updateText}
            onPaste={attachments.onPaste}
            onSend={handlers.onSend}
          />
        )}

        <ComposerToolbar
          task={task}
          message={{
            hasText: !!text.trim(),
            cmdName: cmd?.name ?? '',
            cmdArgs: !!cmd?.args,
            asideOK: pickers.asideOK,
            editing: !!editing,
            staged: picks.staged,
            unopened: picks.unopened,
          }}
          rules={rules}
          handlers={handlers}
          settings={settings}
          choices={choices}
          execution={pickers.execution}
          attach={attachments.attach}
          stop={stop}
          reopen={reopen}
          tools={tools}
          busy={busy}
          project={project}
        />
      </div>
      {busy && busy !== 'settings' && <output className="sr-only">Updating {busy}…</output>}
    </form>
  );
}
