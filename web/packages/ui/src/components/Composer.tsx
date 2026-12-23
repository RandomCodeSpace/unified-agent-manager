import { memo, useRef, useState, type KeyboardEvent } from 'react';
import { LIVE, readOnly, type PromptMode } from '../api';
import { answerPlaceholder } from '../lib/answer';
import { cn } from '../lib/cn';
import { enterInPicker, pruneFiles, removeToken, triggerAt } from '../lib/composer';
import { historyEntries, historyKey } from '../lib/history';
import { specPlaceholder, stepWord } from '../lib/spec';
import { SUGGESTION_ID, SuggestionGhost, useSuggestion } from './Assist';
import { DropOverlay, FileRefChip, UploadChip } from './Attachments';
import { ComposerSecret } from './ComposerSecret';
import { type ToolsHandle } from './ComposerTools';
import { EditStrip } from './EditResend';
import { InlinePicker } from './InlinePicker';
import { ComposerPlan, ComposerQuestion } from './Interactions';
import { useApp } from './common';
import { SpecTopRow } from './spec/SpecRow';
import { ComposerNotices } from './composer/ComposerNotices';
import { ComposerQueue } from './composer/ComposerQueue';
import { ComposerToolbar } from './composer/ComposerToolbar';
import { RiskDialog, useRiskConfirm } from './composer/RiskDialog';
import { UamMentions } from './composer/UamMentions';
import {
  CARD_FIRST,
  COMPOSER_FORM,
  LIMITS_TEXT,
  LIST_ID,
  NO_CHOICES,
  sameComposerProps,
  type ComposerProps,
  type ComposerTask,
} from './composer/shared';
import { useCommandResults } from './composer/useCommandResults';
import { useComposerAttachments } from './composer/useComposerAttachments';
import { useComposerPickers } from './composer/useComposerPickers';
import { useFill, useMessageBox } from './composer/useMessageBox';
import { useNextSettings, useSettingsChoices } from './composer/useNextSettings';
import { useRequest } from './composer/useRequest';
import { useStableHandlers } from './composer/stable';
import { Button } from './ui/button';

import { useAnswer } from './composer/useAnswer';
import { useBudget } from './composer/useBudget';
import { useEditPreview, useSendEdited } from './composer/useEdit';
import { useKeptDraft } from './composer/useKeptDraft';
import { usePicks } from './composer/usePicks';
import { AsideCard, useAsideCard } from './composer/AsideCard';
import { useFailedTurn } from './composer/useFailedTurn';
import { useReopen } from './composer/useReopen';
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
  const { text, setText, caret, setCaret, files, setFiles, browsing, setBrowsing, textarea } = box;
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
    pickers.setDismissed(null);
  }

  const picks = usePicks({ task, box, busy });
  const edit = useEditPreview(session, answering || newTask || editProp?.sessionId !== session.id ? null : editProp);
  const { editing } = edit;
  const kept = useKeptDraft({ task, box, attachments, picks, editing, settings, pickers, results, request });
  const answer = useAnswer({ task, picks, kept, box, attachments, settings, request, confirmRisk, clearBuffer });
  const { asked } = picks;
  const { secret } = answer;

  useFill(box, fill);

  function updateText(next: string, nextCaret: number) {
    box.put(next, nextCaret);
    pickers.setHighlight(0);
    setFiles((f) => pruneFiles(next, f));
    if (!triggerAt(next, nextCaret)) pickers.setDismissed(null);
    // Typing an answer replaces the open question's staged option(s): the answer is one or the other.
    if (answering && (answering.kind === 'plan' || asked?.custom) && picks.staged.length && next.trim())
      picks.choose(NO_CHOICES);
    // Typing keeps the owner on the open question; choosing an option clears the text without that.
    if (next.trim() && next !== text) picks.stay();
  }

  /** Takes an `@` file out of the message, its token in the text too. */
  function removeFile(path: string) {
    const next = removeToken(text, path);
    setFiles((f) => f.filter((x) => x !== path));
    updateText(next, Math.min(caret, next.length));
  }

  const failed = useFailedTurn({ task, box, attachments, editing: !!editing, updateText });
  const stop = useStop({ task, request, textarea });
  const reopen = useReopen(task, textarea);
  const spec = useSpecTurn(task, !!editing);
  const rules = useSendRules({
    task,
    box,
    attachments,
    pickers,
    edit,
    busy,
    selectionChanged,
    answerEmpty: answer.empty,
    atBudget: budget.reached,
    asidePending: asides.asides.pending,
  });
  const { cmd, cardWaits, blocked, settingUp, empty, cannotSubmit, stepBlocked, enter, modified } = rules;
  const { firstStep, firstIssue } = spec;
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

  // The reply the owner would likely send next, as ghost text in the empty composer (Assist.tsx).
  const suggestion = useSuggestion(session, !!newTask || !!answering || locked || !!busy || text !== '');
  /** Puts the suggestion in the composer, the caret at its end; nothing is sent. */
  function takeSuggestion() {
    updateText(suggestion, suggestion.length);
    box.placeCaret(suggestion.length);
    textarea.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    pickers.wakeCommands();
    if (e.nativeEvent.isComposing) return;
    if (
      suggestion &&
      (e.key === 'ArrowRight' || e.key === 'End') &&
      !e.shiftKey &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      e.preventDefault();
      takeSuggestion();
      return;
    }
    if (pickers.trigger) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        pickers.setDismissed(pickers.triggerKey);
        return;
      }
      if (pickers.items.length > 0) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          pickers.setHighlight(
            e.key === 'ArrowDown'
              ? (pickers.hi + 1) % pickers.items.length
              : (pickers.hi - 1 + pickers.items.length) % pickers.items.length,
          );
          return;
        }
        if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
          e.preventDefault();
          pickers.pick(pickers.items[pickers.hi]);
          return;
        }
      }
      // An empty list (no match, a reason, still loading): Enter closes it rather than sending a half-typed token.
      if (e.key === 'Enter' && !e.shiftKey && enterInPicker(pickers.items.length, !!pickers.argument) === 'close') {
        e.preventDefault();
        pickers.setDismissed(pickers.triggerKey);
        return;
      }
    }
    // Terminal-style history: Up from the first line recalls earlier prompts, Down from the last
    // line comes back, Escape restores the draft. Only the text changes; chips and uploads stay.
    if (!e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const step = historyKey(browsing, historyEntries(session.items, session.queue ?? []), text, caret, e.key);
      if (step) {
        e.preventDefault();
        setBrowsing(step.browsing);
        box.placeCaret(step.text.length);
        setText(step.text);
        setCaret(step.text.length);
        return;
      }
    }
    if (e.key === 'Escape' && editing && !busy) {
      e.preventDefault();
      editing.onDone();
      return;
    }
    // Esc in an empty new-Thread draft goes back Home; typed text, a held file or a ticked issue keeps it open.
    if (e.key === 'Escape' && newTask?.onLeave && !issues && !text.trim() && !attachments.uploads.length) {
      e.preventDefault();
      newTask.onLeave();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (picks.enter(e.repeat)) return;
      void send(e.ctrlKey || e.metaKey ? modified : enter);
    }
  }

  /** The textarea's placeholder: what Enter does while a turn runs, else the invitation. */
  function describePlaceholder(): string {
    if (locked) return '';
    if (answering?.kind === 'plan') return 'Type feedback to revise this plan…';
    // A question with options and a free answer: the options are above, the text field is the other way.
    if (answering)
      return asked!.custom && asked!.choices?.length ? 'Or type your own answer…' : answerPlaceholder(asked!, false);
    if (editing) return 'Edit your prompt';
    if (cardWaits) return `${CARD_FIRST}…`;
    if (issues) return `Instruction for ${issues === 1 ? 'the' : 'each'} issue (optional)`;
    if (firstStep && !live && spec.spec?.issues) {
      const thing = firstStep.tool === 'speckit' ? 'feature' : 'change';
      return firstIssue
        ? `Add notes for ${stepWord(firstStep.tool, firstStep.step)} (optional)`
        : `Describe the ${thing}, or start from a GitLab issue`;
    }
    const step = specPlaceholder(spec.row, !!newTask);
    if (step && !live) return step;
    return live && !settingUp ? 'Guide this turn…' : 'Message…';
  }

  // In the answer row the text's line sits level with Decline and Answer.
  const pad = answering ? 'min-h-0 pt-2 pb-1 pointer-coarse:min-h-11' : 'pt-3 pb-2';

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
      {pickers.trigger && (
        <InlinePicker
          id={LIST_ID}
          title={pickers.pickerTitle}
          items={pickers.items}
          highlighted={pickers.hi}
          loading={pickers.trigger.kind !== '@' ? pickers.commandsLoading : pickers.filesLoading}
          empty={pickers.pickerEmpty}
          note={pickers.pickerNote}
          onHighlight={pickers.setHighlight}
          onPick={pickers.pick}
          popupRef={pickers.popup}
        />
      )}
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
      {secret && answering && (
        <ComposerSecret
          key={answering.interaction.id}
          interaction={answering.interaction}
          secret={secret}
          value={answer.typedSecret}
          disabled={!!busy || locked}
          onChange={answer.setSecret}
        />
      )}
      {answering?.kind === 'question' && !secret && (
        // Answer mode (DESIGN.md Composer): the question is the composer's extension, above what answers it.
        // Choosing an option replaces a typed answer, as typing replaces the option.
        <ComposerQuestion
          interaction={answering.interaction}
          questions={answering.questions}
          tab={picks.tab}
          picks={picks.formPicks}
          seen={picks.seen}
          chosen={picks.staged}
          disabled={!!busy || locked}
          onChoose={(choices) => {
            picks.choose(choices);
            if (choices.length && asked?.custom && text) updateText('', 0);
          }}
          onTab={picks.openTab}
          onPicked={picks.picked}
          onConfirm={() => {
            if (!picks.confirm()) void answer.send(cannotSubmit);
          }}
          onEnter={picks.enter}
        />
      )}
      {answering?.kind === 'question' &&
        kept.parked &&
        !kept.parked.id.startsWith('edit:') &&
        (kept.parked.text.trim() || kept.parked.files.length > 0 || kept.parked.uploads.length > 0) && (
          // The draft typed before the question came is kept for after it; it can wait in the queue instead.
          <div className="flex min-w-0 items-center gap-2 px-3.5 pt-1.5 text-caption text-muted">
            <span className="min-w-0 truncate" title={kept.parked.text}>
              Draft kept{kept.parked.text.trim() ? `: ${kept.parked.text.trim().split('\n')[0]}` : ''}
            </span>
            <Button
              size="xs"
              variant="secondary"
              className="shrink-0"
              loading={busy === 'queue'}
              disabled={!!busy || locked}
              onClick={() => void kept.queueParked()}
            >
              Queue it
            </Button>
          </div>
        )}
      {answering?.kind === 'plan' && (
        <ComposerPlan
          plan={answering.plan}
          sessionId={session.id}
          planVersion={session.plan_version}
          chosen={picks.staged}
          disabled={!!busy || locked}
          onChoose={(choices) => {
            picks.choose(choices);
            if (choices.length && text) updateText('', 0);
          }}
        />
      )}
      <ComposerNotices
        session={session}
        meta={meta}
        subagent={subagent}
        onThread={onThread}
        locked={locked}
        busy={busy}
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
        commandBlocked={rules.commandBlocked}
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
          pickers.setDismissed(null);
          textarea.current?.focus();
        }}
        onOpenAccount={failed.openAccount}
        onResend={failed.resend}
        onCommandOutput={!!onCommandOutput}
        announced={results.announced}
        commandResult={results.commandResult}
        onDismissResult={() => results.dismiss()}
        onPickCommandOption={(command, choiceName) => {
          const next = `/${command} ${choiceName} `;
          updateText(next, next.length);
          box.placeCaret(next.length);
          results.dismiss();
          textarea.current?.focus();
        }}
      />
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
      {(attachments.uploads.length > 0 || files.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-3">
          {attachments.uploads.map((u) => (
            <UploadChip
              key={u.key}
              item={u}
              onRemove={() => attachments.removeUpload(u.key)}
              onKeepText={u.text === undefined ? undefined : () => attachments.keepAsText(u, updateText)}
            />
          ))}
          {files.map((f) => (
            <FileRefChip key={f} path={f} onRemove={() => removeFile(f)} />
          ))}
        </div>
      )}

      {/* A question, a plan or a secret: its text field and its buttons share one row (the answer row). */}
      <div className={cn(answering && 'flex min-w-0 flex-wrap items-end gap-x-2 gap-y-1 pr-2 pb-2')}>
        {!settledRow && !secret && (
          <>
            <label className="sr-only" htmlFor="composer-text">
              {answering ? 'Your answer' : 'Message'}
            </label>
            <div className={cn('relative', answering && 'min-w-[min(100%,12rem)] flex-1')}>
              <UamMentions
                textarea={textarea}
                text={subagent ? '' : text}
                enabled={!busy && !locked}
                className={cn('px-3.5 text-chat text-ink max-sm:text-chat-lg', pad)}
              />
              <textarea
                ref={textarea}
                id="composer-text"
                rows={2}
                value={subagent ? '' : text}
                placeholder={suggestion ? '' : describePlaceholder()}
                aria-describedby={suggestion ? SUGGESTION_ID : undefined}
                onChange={(e) => updateText(e.target.value, e.target.selectionStart ?? e.target.value.length)}
                onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
                onKeyDown={onKeyDown}
                onFocus={pickers.wakeCommands}
                onBlur={(e) => {
                  if (pickers.popup.current?.contains(e.relatedTarget as Node | null)) return;
                  if (pickers.triggerKey) pickers.setDismissed(pickers.triggerKey);
                }}
                onPaste={attachments.onPaste}
                disabled={!!busy || locked}
                {...pickers.combo}
                className={cn(
                  'relative max-h-[40dvh] min-h-11 in-data-keyboard:max-h-[calc(var(--app-height)*0.3)] w-full resize-none bg-transparent px-3.5 text-chat text-ink caret-ink outline-hidden [field-sizing:content] disabled:text-muted data-uam-marks:text-transparent forced-colors:data-uam-marks:text-[CanvasText] max-sm:text-chat-lg',
                  pad,
                  locked && 'min-h-0 h-2 pt-0',
                )}
              />
              {suggestion && <SuggestionGhost text={suggestion} onUse={takeSuggestion} />}
            </div>
          </>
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
