import { useApi } from '../ApiContext';
import { ChatTranslation, Composer as MessageComposer } from '@nodaic/chat';
import { memo, useMemo, useRef } from 'react';
import { LIVE, newRequestId, readOnly, type PromptMode, type QueuedPrompt } from '../api';
import { pruneFiles } from '../lib/composer';
import { withQuote } from '../lib/quote';
import { useApp } from './common';
import { type ToolsHandle } from './ComposerTools';
import { EditStrip } from './EditResend';
import { AnswerCard } from './composer/AnswerCard';
import { AsideCard, useAsideCard } from './composer/AsideCard';
import { AttachedFiles } from './composer/AttachedFiles';
import { CommandResultStrip } from './composer/CommandResultStrip';
import { ComposerNotices } from './composer/ComposerNotices';
import { ComposerQueue } from './composer/ComposerQueue';
import { ComposerToolbar } from './composer/ComposerToolbar';
import { uamMarks, useMessageField } from './composer/useMessageField';
import { RiskDialog, useRiskConfirm } from './composer/RiskDialog';
import {
  COMPOSER_FORM,
  LIMITS_TEXT,
  asksBrowser,
  asksComputer,
  asksOptions,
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
import { useLiveHead } from './composer/live';
import { HeldRequest } from './composer/HeldRequest';
import { useHeldRequest } from './composer/useHeldRequest';
import { useFill, useMessageBox, useQuote } from './composer/useMessageBox';
import { useNextSettings, useSettingsChoices } from './composer/useNextSettings';
import { usePicks } from './composer/usePicks';
import { useReopen } from './composer/useReopen';
import { useRequest } from './composer/useRequest';
import { useSend } from './composer/useSend';
import { useSendRules } from './composer/useSendRules';
import { useStop } from './composer/useStop';
import { useComposerTokens } from './composer/useTokens';
import { ChildWorkScope } from './composer/childWork';
import { useSpecKit } from './composer/useSpecKit';
import { BUILD_IT } from '../lib/specKit';
import { BuildRow, SpecKitRow } from './SpecKit';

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
  startControls,
  answering: asked = null,
  onCommandOutput,
  editing: editProp = null,
  subagent,
  onThread,
  project,
  onSent,
  fill,
  waiting = false,
  spec,
  liveDock,
  counts,
  onOpenSection,
}: Readonly<ComposerProps>) {
  const { meta } = useApp();
  const api = useApi();
  const live = LIVE.includes(session.state);
  // A subagent takes no messages: everything the Thread's composer changes is locked while one is shown.
  const locked = readOnly(session) || !!subagent;
  // An archived Thread's composer is one row (DESIGN.md Composer): no text field, no pickers. A settled one has the
  // text field too: what is sent from it reopens the Thread.
  const shut = locked && (!!subagent || session.stage !== 'settled');
  const head = useLiveHead({ dock: liveDock, session, subagent, counts, onOpenSection });
  const box = useMessageBox(session, newTask);
  const request = useRequest(box.textarea);
  const { answering, held, take } = useHeldRequest(asked, box.text);
  const task: ComposerTask = { session, newTask, answering, subagent, live, locked, shut, waiting };
  const budget = useBudget(session, !!newTask || !!subagent);
  const { text, files, setFiles, textarea } = box;
  const { busy } = request;
  const settings = useNextSettings(session, newTask, box.draft?.settings);
  const tools = useRef<ToolsHandle>(null);
  const results = useCommandResults({ session, onCommandOutput, onRename, request, tools });
  const risk = useRiskConfirm();
  const confirmRisk = (run: () => void) => risk.ask({ run });
  const asides = useAsideCard(session, live);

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
  const specKit = useSpecKit(task, { project, spec, kept: box.draft?.specKit });
  const edit = useEditPreview(session, answering || newTask || editProp?.sessionId !== session.id ? null : editProp);
  const { editing } = edit;
  /** What nearly every action of the composer works on. */
  const parts = { task, box, request, settings, attachments, pickers, results };
  const kept = useKeptDraft({ ...parts, picks, specKit: specKit.choice, editing });
  const answer = useAnswer({ ...parts, picks, kept, confirmRisk, clearBuffer });

  useFill(box, fill);

  function updateText(next: string, nextCaret: number) {
    box.put(next, nextCaret);
    pickers.onText(next, nextCaret);
    setFiles((f) => pruneFiles(next, f));
    // What the owner types answers the open question, in place of an option chosen before.
    if (answering && next !== text) picks.typing();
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
  const command = typedCommand(task, text, pickers.commands, !!editing);
  const { cmd } = command;
  const tokens = useComposerTokens({ task, box, picks, updateText });
  const rules = useSendRules({
    ...parts,
    command,
    edit,
    busy,
    selectionChanged: settings.selectionChanged,
    answerEmpty: answer.empty,
    atBudget: budget.reached,
    asidePending: asides.asides.pending,
    tokens: tokens.names,
  });
  const issues = newTask?.issues ?? 0;
  const refuseAtBudget = budget.refuse;
  const sendEdited = useSendEdited({ ...parts, edit, refuseAtBudget, clearBuffer });
  const send = useSend({
    ...parts,
    command,
    rules,
    kept,
    answer,
    specKit: specKit.choice,
    editing: !!editing,
    sendEdited,
    asides,
    refuseAtBudget,
    confirmRisk,
    clearBuffer,
    onSent,
  });
  const choices = useSettingsChoices({ ...parts, onSessionUpdate, confirmRisk });

  // One identity each, so the parts below that a keystroke does not change are not drawn again for one.
  const handlers = useStableHandlers({
    onSend: (m: PromptMode) => void send(m),
    onSendWithoutCompacting: () => void send('send', false, false),
    onSendAnyway: () => void send(rules.enter, false, true, true),
    onTakeTokensOut: tokens.takeOut,
    onSendPress: pickers.wakeCommands,
    onDecline: (how?: 'decline' | 'cancel') => void answer.decline(how),
    onChoice: (choice: string) => void answer.send(false, false, choice),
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

  const field = useMessageField({
    task,
    box,
    pickers,
    picks,
    rules,
    editing,
    busy,
    hasUploads: !!attachments.uploads.length,
    onPaste: attachments.onPaste,
    onSend: handlers.onSend,
  });
  const { gateNote, attach } = attachments;
  const taken = shut ? { onFiles: undefined } : { onFiles: attach.addFiles, filesOff: attach.reason || undefined };
  const specRow =
    specKit.offered && !(command.draftCmd ?? cmd) ? (
      <SpecKitRow choice={specKit.choice} onChoice={specKit.setChoice} missing={specKit.missing} />
    ) : (
      specKit.build &&
      !editing && (
        <BuildRow
          feature={specKit.build}
          onBuild={() => void request.action('build', () => api.prompt(session.id, BUILD_IT, newRequestId()))}
          onHide={specKit.hide}
        />
      )
    );
  const typed = !shut && !answer.secret && !asksBrowser(answering) && !asksComputer(answering);
  const dropWords = useMemo(() => ({ dropFiles: `Drop to attach · ${gateNote || LIMITS_TEXT}` }), [gateNote]);
  return (
    <ChatTranslation words={dropWords}>
      {asides.card && <AsideCard asides={asides} card={asides.card} form={box.form} textarea={textarea} />}
      {pickers.list}
      {risk.target && <RiskDialog confirm={risk} />}
      {onCommandOutput && (
        <p role="status" className="sr-only">
          {results.announced}
        </p>
      )}
      {busy && busy !== 'settings' && <output className="sr-only">Updating {busy}…</output>}
      <MessageComposer
        {...field}
        ref={box.form}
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
        // The line of buttons folds by the width of the composer: a phone's, or a conversation's beside a panel.
        className="@container/toolbar"
        raised
        live={head}
        value={subagent ? '' : text}
        onValueChange={(next) => updateText(next, textarea.current?.selectionStart ?? next.length)}
        marks={uamMarks}
        // A save is short: with `busy`, the field takes no letters and does not look off.
        busy={!!busy}
        disabled={!!busy || shut}
        // What cannot be sent now says why on its own button (SendButton).
        canSend
        reason={undefined}
        onSend={() => void send(rules.enter)}
        onClickCapture={request.onClickCapture}
        onKeyDownCapture={answer.guard}
        onKeyUpCapture={answer.guard}
        {...taken}
        hide={typed ? undefined : 'text'}
        inline={!!answering}
        // A question scrolls by itself, between its title and its actions; all else here scrolls as one.
        aboveScroll={!asksOptions(answering, !!answer.secret)}
        above={
          <>
            {specRow}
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
            {held && (
              <HeldRequest
                answering={held}
                onTake={() => {
                  take();
                  textarea.current?.focus();
                }}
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
                hasText={!!text.trim()}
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
              busy={!!busy}
              onTakeTokensOut={handlers.onTakeTokensOut}
              onSendAnyway={handlers.onSendAnyway}
              onThread={onThread}
              onOpenUsage={handlers.onOpenUsage}
              onRetryCommands={handlers.onRetryCommands}
            />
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
          </>
        }
        attachments={
          (attachments.uploads.length > 0 || files.length > 0) && (
            <AttachedFiles box={box} attachments={attachments} onText={updateText} />
          )
        }
        bar={
          <ComposerToolbar
            task={task}
            message={{
              hasText: answering ? !!picks.ownText : !!text.trim(),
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
            startControls={startControls}
          />
        }
      />
    </ChatTranslation>
  );
}
