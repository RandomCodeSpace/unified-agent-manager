import { memo, useRef, useState } from 'react';
import { LIVE, readOnly, type PromptMode } from '../api';
import { cn } from '../lib/cn';
import { pruneFiles } from '../lib/composer';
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
import { useFill, useMessageBox } from './composer/useMessageBox';
import { useNextSettings, useSettingsChoices } from './composer/useNextSettings';
import { usePicks } from './composer/usePicks';
import { useReopen } from './composer/useReopen';
import { useRequest } from './composer/useRequest';
import { useSend } from './composer/useSend';
import { useSendRules } from './composer/useSendRules';
import { useSpecRun, useSpecTurn } from './composer/useSpecTurn';
import { useStop } from './composer/useStop';

export {
  MODE_TEXT,
  contextReason,
  effortReason,
  sizeLabel,
  type Answering,
  type FirstMessage,
  type NewTask,
} from './composer/shared';

export const Composer = memo(ComposerView, sameComposerProps);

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
  const { meta, settings: appSettings } = useApp();
  const live = LIVE.includes(session.state);
  // A subagent takes no messages: everything the Thread's composer changes is locked while one is shown.
  const locked = readOnly(session) || !!subagent;
  // A settled or archived Thread's composer is one row (DESIGN.md Composer): no text field, no pickers.
  const settledRow = readOnly(session) && !subagent;
  const task: ComposerTask = { session, newTask, answering, subagent, live, locked, waiting };
  const budget = useBudget(session, !!newTask || !!subagent);
  const box = useMessageBox(session, newTask);
  const { text, files, setFiles, textarea } = box;
  const request = useRequest(textarea);
  const { busy, error, setError, notice, setNotice, action } = request;
  const settings = useNextSettings(session, newTask, box.draft?.settings);
  const { selection, selectionChanged, mode, autopilot, autopilotOffered } = settings;
  const tools = useRef<ToolsHandle>(null);
  const results = useCommandResults({ session, onCommandOutput, onRename, request, tools });
  const risk = useRiskConfirm();
  const confirmRisk = (run: () => void) => risk.ask({ run });
  const asides = useAsideCard(session, live);
  const [formEl, setFormEl] = useState<HTMLFormElement | null>(null);

  const attachments = useComposerAttachments({ task, box, settings, setNotice });
  const { answerImages } = attachments;
  const pickers = useComposerPickers({ task, box, request, autopilotOffered });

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
  const kept = useKeptDraft({ task, box, attachments, picks, editing, settings, pickers, results, request });
  const answer = useAnswer({ task, picks, kept, box, attachments, settings, request, confirmRisk, clearBuffer });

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

  const failed = useFailedTurn({ task, box, attachments, editing: !!editing, updateText });
  const stop = useStop({ task, request, textarea });
  const reopen = useReopen(task, textarea);
  const spec = useSpecTurn(task, !!editing);
  const command = typedCommand(task, text, pickers.commands, !!editing);
  const { cmd } = command;
  const rules = useSendRules({
    task,
    box,
    attachments,
    pickers,
    command,
    edit,
    busy,
    selectionChanged,
    answerEmpty: answer.empty,
    atBudget: budget.reached,
    asidePending: asides.asides.pending,
  });
  const { blocked, empty, cannotSubmit, stepBlocked, enter, modified } = rules;
  const issues = newTask?.issues ?? 0;
  const refuseAtBudget = budget.refuse;
  const sendEdited = useSendEdited({
    task,
    edit,
    box,
    attachments,
    settings,
    request,
    results,
    refuseAtBudget,
    clearBuffer,
  });
  const send = useSend({
    task,
    box,
    attachments,
    settings,
    pickers,
    command,
    rules,
    spec,
    kept,
    answer,
    editing: !!editing,
    sendEdited,
    asides,
    results,
    request,
    refuseAtBudget,
    confirmRisk,
    clearBuffer,
    onSent,
  });
  useSpecRun(
    spec,
    async (command) => (await send('send', false, command)) === true,
    !!answering || !!editing || stepBlocked,
  );
  const choices = useSettingsChoices({
    task,
    onSessionUpdate,
    settings,
    pickers,
    results,
    request,
    confirmRisk,
  });

  const toolbarHandlers = useStableHandlers({
    onReopen: reopen.reopen,
    onAddFiles: attachments.addFiles,
    onRetryCommands: pickers.reloadCommands,
    onStop: stop.stop,
    onDecline: (how?: 'decline' | 'cancel') => void answer.decline(how),
    onSend: (m: PromptMode) => void send(m),
    onSendWithoutCompacting: () => void send('send', false, undefined, false),
    onSendPress: pickers.wakeCommands,
  });

  return (
    <form
      ref={setFormEl}
      id={COMPOSER_FORM}
      // `data-draft` marks unsent work (text, picked files, uploads, a parked draft, ticked issues); an update waits while it is set.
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
        void send(enter);
      }}
      onKeyDownCapture={answer.guard}
      onKeyUpCapture={answer.guard}
      {...attachments.dragProps}
    >
      {attachments.dragging > 0 && (!answering || answerImages) && (
        <DropOverlay note={attachments.gateNote || LIMITS_TEXT} />
      )}
      <AsideCard asides={asides} anchor={formEl} textarea={textarea} />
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
          cannotSubmit={cannotSubmit}
          onClearText={() => text && updateText('', 0)}
        />
      )}
      <ComposerNotices
        session={session}
        meta={meta}
        subagent={subagent}
        onThread={onThread}
        locked={locked}
        live={live}
        answering={!!answering}
        hasCmd={!!cmd}
        accountLabel={failed.accountLabel}
        resendable={failed.resendable}
        budgetWarning={budget.warning}
        atBudget={budget.reached}
        last={results.last}
        error={error}
        notice={notice}
        commandBlocked={command.blocked}
        shapedCommand={pickers.shapedCommand}
        commandsError={pickers.commandsError}
        steerUnavailable={rules.steerUnavailable}
        settingsSteerReason={rules.settingsSteerReason}
        steerBlocked={rules.steerBlocked}
        selectionChanged={selectionChanged}
        onOpenUsage={() => {
          if (!tools.current?.open('usage')) setError('The usage control is unavailable now.');
        }}
        onRetryCommands={() => {
          pickers.reloadCommands();
          pickers.reopen();
          textarea.current?.focus();
        }}
        onOpenAccount={failed.openAccount}
        onResend={failed.resend}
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
          onPick={(name, choice) => {
            const next = `/${name} ${choice} `;
            updateText(next, next.length);
            box.placeCaret(next.length);
            results.dismiss();
            textarea.current?.focus();
          }}
          onDismiss={() => results.dismiss()}
        />
      )}
      <ComposerQueue
        session={session}
        meta={meta}
        queue={session.queue ?? []}
        subagent={!!subagent}
        busy={busy}
        locked={locked}
        action={action}
      />
      <RiskDialog confirm={risk} />
      <AttachedFiles box={box} attachments={attachments} onText={updateText} />

      {/* A question, a plan or a secret: its text field and its buttons share one row (the answer row). */}
      <div className={cn(answering && 'flex min-w-0 flex-wrap items-end gap-x-2 gap-y-1 pr-2 pb-2')}>
        {!settledRow && !answer.secret && (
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
            onSend={(m) => void send(m)}
          />
        )}

        {/* One control row (DESIGN.md Composer): Attach, the model chip and the settings chip at left; the branch, Stop and
          Send at right. A settled or archived Thread has this row alone, 44px: its state and Reopen first. While a
          question, a plan or a secret waits, the row holds only its buttons, beside the answer's text field. */}
        <ComposerToolbar
          session={session}
          meta={meta}
          appSettings={appSettings}
          project={project}
          newTask={newTask}
          subagent={subagent}
          answering={answering}
          unopened={picks.unopened}
          editing={!!editing}
          hasText={!!text.trim()}
          staged={picks.staged}
          cmdName={cmd?.name ?? ''}
          cmdArgs={!!cmd?.args}
          asideOK={pickers.asideOK}
          locked={locked}
          settledRow={settledRow}
          live={live}
          busy={busy}
          stopping={stop.stopping}
          stopShown={stop.shown}
          backgroundOnly={stop.backgroundOnly}
          reopenBusy={reopen.busy}
          onReopen={toolbarHandlers.onReopen}
          fileInput={attachments.fileInput}
          answerImages={answerImages}
          attachReason={attachments.attachReason}
          gateNote={attachments.gateNote}
          onAddFiles={toolbarHandlers.onAddFiles}
          catalogPending={settings.catalogPending}
          catalog={settings.catalog}
          models={settings.models}
          selectedModel={settings.selectedModel}
          selection={selection}
          hiddenModel={settings.hiddenModel}
          modelLabel={settings.modelLabel}
          routed={settings.routed}
          tools={tools}
          onSettings={choices.onSettings}
          onChooseAgent={choices.onChooseAgent}
          onChooseStyle={choices.onChooseStyle}
          onChooseSkills={choices.onChooseSkills}
          onChooseBudget={choices.onChooseBudget}
          mode={mode}
          modeUnknown={settings.modeUnknown}
          autopilot={autopilot}
          autopilotOffered={autopilotOffered}
          executionReason={pickers.executionReason}
          commandsError={pickers.commandsError}
          onRetryCommands={toolbarHandlers.onRetryCommands}
          onExecutionOpenChange={pickers.setExecutionOpen}
          onChooseMode={choices.onChooseMode}
          onChooseExecution={choices.onChooseExecution}
          stopButton={stop.button}
          onStop={toolbarHandlers.onStop}
          onDecline={toolbarHandlers.onDecline}
          twoChoices={rules.twoChoices}
          enter={enter}
          modified={modified}
          primary={rules.primary}
          other={rules.other}
          blocked={blocked}
          empty={empty}
          cannotSubmit={cannotSubmit}
          sendOff={rules.sendOff}
          settingsSteerReason={rules.settingsSteerReason}
          steerBlocked={rules.steerBlocked}
          onSend={toolbarHandlers.onSend}
          compactOffered={rules.compactOffered}
          onSendWithoutCompacting={toolbarHandlers.onSendWithoutCompacting}
          onSendPress={toolbarHandlers.onSendPress}
        />
      </div>
      {busy && busy !== 'settings' && <output className="sr-only">Updating {busy}…</output>}
    </form>
  );
}
