import { useApi } from '../ApiContext';
import { useActions } from './Subagents';
import { ChatTranslation, Composer as MessageComposer } from '@nodaic/chat';
import { memo, useMemo } from 'react';
import { LIVE, newRequestId, readOnly, type PromptMode, type QueuedPrompt } from '../api';
import { cn } from '../lib/cn';
import { askedAside } from '../lib/aside';
import { pruneFiles } from '../lib/composer';
import { after, withQuote } from '../lib/quote';
import { useVisit } from '../lib/visit';
import { useAsides } from './AskAside';
import { useApp } from './common';
import { askOf } from './composer/AskForm';
import { AttachedFiles } from './composer/AttachedFiles';
import { CommandResultStrip } from './composer/CommandResultStrip';
import { ComposerNotices } from './composer/ComposerNotices';
import { ComposerQueue } from './composer/ComposerQueue';
import { ComposerToolbar } from './composer/ComposerToolbar';
import { marksOf, useMessageField } from './composer/useMessageField';
import { useAsk, useAskHead, useFolded } from './composer/openRequest';
import { RiskDialog, useRiskConfirm } from './composer/RiskDialog';
import {
  COMPOSER_FORM,
  LIMITS_TEXT,
  sameComposerProps,
  type ComposerProps,
  type ComposerTask,
  type Requests,
} from './composer/shared';
import { useStableHandlers } from './composer/stable';
import { typedCommand } from './composer/typedCommand';
import { useAnswer } from './composer/useAnswer';
import { useBudget } from './composer/useBudget';
import { useCommandResults } from './composer/useCommandResults';
import { useComposerAttachments } from './composer/useComposerAttachments';
import { useComposerPickers } from './composer/useComposerPickers';
import { asideAsk, editWords, LeftAside, ownAsk, useOwn, useOwnHead } from './composer/own';
import { useSendEdited } from './composer/useEdit';
import { useFailedTurn } from './composer/useFailedTurn';
import { useKeptDraft } from './composer/useKeptDraft';
import { useLiveHead } from './composer/live';
import { HeldRequest } from './composer/HeldRequest';
import { useHeldRequest } from './composer/useHeldRequest';
import { useFill, useMessageBox, useQuote } from './composer/useMessageBox';
import { useNextSettings, useSettingsChoices } from './composer/useNextSettings';
import { usePicks } from './composer/usePicks';
import { useReopen } from './composer/useReopen';
import { focusField, useRequest } from './composer/useRequest';
import { useSend } from './composer/useSend';
import { AnswerButton } from './composer/SendButton';
import { NO_CANCEL, stopLabel } from './composer/StopButton';
import { useSendRules } from './composer/useSendRules';
import { useStop } from './composer/useStop';
import { useComposerTokens } from './composer/useTokens';
import { ChildWorkScope } from './composer/childWork';
import { useSpecKit } from './composer/useSpecKit';
import { BUILD_IT } from '../lib/specKit';
import { RewindDone } from './Rewind';
import { BuildRow, SpecKitRow } from './SpecKit';

export {
  contextReason,
  effortReason,
  type Asking,
  type Fill,
  type FirstMessage,
  type NewTask,
  type Requests,
} from './composer/shared';

const NO_QUEUE: QueuedPrompt[] = [];
const NO_REQUESTS: Requests = { list: [], open: null, show: () => {} };

export const Composer = memo(function Composer(props: ComposerProps) {
  // The field starts anew with each visit of its thread: what is in it then comes from what the page kept (useKeptDraft).
  const visit = useVisit();
  return (
    <ChildWorkScope id={props.session.id}>
      <ComposerView key={visit} {...props} />
    </ChildWorkScope>
  );
}, sameComposerProps);

function ComposerView({
  session,
  onRename,
  onSessionUpdate,
  newTask,
  startControls,
  requests = NO_REQUESTS,
  onCommandOutput,
  own: started = null,
  subagent,
  onThread,
  project,
  onSent,
  fill,
  waiting = false,
  spec,
  liveDock,
  onOpenSection,
  oneLine = false,
}: Readonly<ComposerProps>) {
  const { meta } = useApp();
  const api = useApi();
  const live = LIVE.includes(session.state);
  // A subagent takes no messages: everything the Thread's composer changes is locked while one is shown.
  const locked = readOnly(session) || !!subagent;
  // An archived Thread's composer is one row (DESIGN.md Composer): no text field, no pickers. A settled one has the
  // text field too: what is sent from it reopens the Thread.
  const shut = locked && (!!subagent || session.stage !== 'settled');
  const box = useMessageBox(session, newTask);
  const request = useRequest(box.form);
  const { asking, held, take } = useHeldRequest(requests.open, box.text, !!request.busy?.startsWith('answer'));
  // A permission leaves the field to the message, which can guide the turn.
  const answering = asking?.kind === 'permission' ? null : asking;
  const ask = useAsk(asking, session);
  const waits = requests.list.map((one) => one.interaction.id);
  const task: ComposerTask = { session, newTask, asking, answering, subagent, live, locked, shut, waiting };
  const budget = useBudget(session, !!newTask || !!subagent);
  const { text, files, setFiles, textarea } = box;
  const { busy } = request;
  const settings = useNextSettings(session, newTask, box.draft?.settings);
  const pages = useActions();
  const results = useCommandResults({ session, onCommandOutput, onRename, request });
  const risk = useRiskConfirm();
  const confirmRisk = (run: () => void) => risk.ask({ run });
  const asides = useAsides(session, live);

  const attachments = useComposerAttachments({ task, box, settings, setNotice: request.setNotice });
  const pickers = useComposerPickers({ task, box, request, autopilotOffered: settings.autopilotOffered });

  /** What an accepted send leaves behind: nothing (a command's prefill aside). */
  function clearBuffer(prefill = '') {
    box.put(prefill);
    setFiles([]);
    attachments.setUploads([]);
    pickers.reopen();
  }

  // A request of the agent takes the field first; what the owner started comes back after it.
  const form = useOwn({
    session,
    own: ask || newTask || started?.sessionId !== session.id ? null : started,
    box,
    request,
    onSessionUpdate,
  });
  const { own, read: rewind } = form;
  const editing = own?.kind === 'edit' ? own : null;
  const liveHead = useLiveHead({ dock: liveDock, session, subagent, onOpenSection });
  const aside = !ask && !own && pickers.asideOK && askedAside(text) !== undefined;
  const fold = useFolded(own || aside ? null : ask);
  const head = useOwnHead(own ?? (aside ? 'aside' : null), useAskHead(ask, requests, liveHead, fold));
  const picks = usePicks({ task, waits, box });
  const specKit = useSpecKit(task, { project, spec, kept: box.draft?.specKit });
  /** What nearly every action of the composer works on. */
  const parts = { task, box, request, settings, attachments, pickers, results };
  const kept = useKeptDraft({ ...parts, picks, waits, specKit: specKit.choice, editing });
  const answer = useAnswer({ ...parts, picks, kept, confirmRisk, clearBuffer });

  useFill(box, fill);

  function updateText(next: string, nextCaret: number) {
    box.put(next, nextCaret);
    pickers.onText(next, nextCaret);
    setFiles((f) => pruneFiles(next, f));
    // What the owner types answers the open question, in place of an option chosen before.
    if (answering && next !== text) picks.typing();
  }

  const extend = (next: string) => {
    box.placeCaret(next.length);
    updateText(next, next.length);
  };
  useQuote(box, fill, !!busy, {
    quote: (quote) => extend(withQuote(text, quote)),
    text: (more) => extend(after(text, more)),
    aside: kept.askAside,
  });

  const failed = useFailedTurn({ ...parts, editing: !!own, updateText });
  const stop = useStop({ task, request, textarea });
  const reopen = useReopen(task, textarea);
  const command = typedCommand(task, text, pickers.commands, !!editing);
  const { cmd } = command;
  const tokens = useComposerTokens({ task, box, picks, updateText });
  const rules = useSendRules({
    ...parts,
    command,
    editing,
    rewind,
    busy,
    selectionChanged: settings.selectionChanged,
    answerEmpty: answer.empty,
    atBudget: budget.reached,
    asidePending: asides.pending,
    tokens: tokens.names,
  });
  const issues = newTask?.issues ?? 0;
  const refuseAtBudget = budget.refuse;
  const sendEdited = useSendEdited({ ...parts, editing, rewind, refuseAtBudget, clearBuffer });
  const send = useSend({
    ...parts,
    command,
    rules,
    kept,
    answer,
    specKit: specKit.choice,
    editing: !!editing,
    sendEdited,
    onAside: (question: string) => {
      asides.ask(question);
      // The way back leads to the field: the button that asked goes away with the question.
      pages?.open({ kind: 'asides' }, textarea.current);
    },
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
    onOpenUsage: () => pages?.open({ kind: 'usage' }),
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
    rules,
    editing,
    busy,
    hasUploads: !!attachments.uploads.length,
    onPaste: attachments.onPaste,
    onSend: handlers.onSend,
  });
  const { gateNote, attach } = attachments;
  // Attach stands where a file can go with the text of the field, or could after the answer. Elsewhere a drop says why not.
  const noFiles = shut ? 'No file goes to this thread.' : 'No file goes with this answer.';
  const taken =
    shut || (ask && !ask.field) || (own && !editing)
      ? { filesOff: noFiles }
      : {
          onFiles: attach.addFiles,
          filesOff: attach.reason || undefined,
          accept: attach.answerImages?.mime_types.join(','),
        };
  const specRow =
    specKit.offered && !(command.draftCmd ?? cmd) ? (
      <SpecKitRow choice={specKit.choice} onChoice={specKit.setChoice} missing={specKit.missing} />
    ) : (
      specKit.build &&
      !own &&
      !aside && (
        <BuildRow
          feature={specKit.build}
          onBuild={() => void request.action('build', () => api.prompt(session.id, BUILD_IT, newRequestId()))}
          onHide={specKit.hide}
        />
      )
    );
  const words = useMemo(
    () => ({ dropFiles: `Drop to attach · ${gateNote || LIMITS_TEXT}`, addFiles: 'Attach files' }),
    [gateNote],
  );
  const above = (
    <>
      {/* The conversation says it while it holds the thread for it (RewindHold). */}
      {form.rewind.receipt && !(form.rewind.receipt.state === 'uncertain' && session.rewind) && (
        <RewindDone receipt={form.rewind.receipt} onClose={form.rewind.dismiss} />
      )}
      {kept.left && !own && !aside && !ask && <LeftAside kept={kept} />}
      {specRow}
      {held && (
        <HeldRequest
          asking={held}
          more={requests.list.length - 1}
          onTake={() => {
            take();
            requestAnimationFrame(() => focusField(box.form.current));
          }}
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
  );
  const message = {
    hasText: !!text.trim(),
    cmdName: cmd?.name ?? '',
    cmdArgs: !!cmd?.args,
    editing: editing ? editWords(rewind) : '',
    ownText: !!picks.ownText,
    staged: picks.staged,
  };
  const row = (
    <ComposerToolbar
      ask={ask ?? undefined}
      asks={!!(ask || editing || aside)}
      task={task}
      message={message}
      rules={rules}
      handlers={handlers}
      settings={settings}
      choices={choices}
      execution={pickers.execution}
      attach={attachments.attach}
      stop={stop}
      reopen={reopen}
      busy={busy}
      project={project}
      startControls={startControls}
      oneLine={oneLine}
    />
  );
  // A request has the places of the field. One without a field for a message has them too: a subagent, and an archived Thread.
  const submit = <AnswerButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />;
  const running = stop.shown && !locked;
  const foot = ask
    ? {
        above,
        ask: askOf({
          ask,
          requests,
          task,
          picks,
          answer,
          kept,
          message,
          rules,
          handlers,
          busy,
          onOutput: onCommandOutput,
          onConfirm: () => void answer.send(rules.cannotSubmit),
          onAnswer: (choice) => void answer.choose(choice),
        }),
        start: row,
        running,
        onStop: stop.stop,
      }
    : own
      ? {
          above,
          ask: ownAsk({
            form: { ...form, own },
            workdir: session.workdir,
            busy,
            draftWaits: kept.hasParkedDraft,
            send: submit,
          }),
          start: editing && row,
          running,
          onStop: stop.stop,
        }
      : aside
        ? {
            above,
            ask: asideAsk({ kept, files: !!(files.length || attachments.uploads.length), busy, send: submit }),
            start: row,
            running,
            onStop: stop.stop,
          }
        : { above, bar: row };
  // A view that takes no message has only the line of buttons.
  const fields = shut
    ? { label: field.label, textArea: field.textArea, field: false as const, above, bar: row }
    : { ...field, ...foot, inline: oneLine, marks: (words: string) => marksOf(words, box.tags) };
  return (
    <ChatTranslation words={words}>
      {pickers.list}
      {risk.target && <RiskDialog confirm={risk} />}
      {onCommandOutput && (
        <p role="status" className="sr-only">
          {results.announced}
        </p>
      )}
      {busy && busy !== 'settings' && (
        <output className="sr-only">{busy.startsWith('answer') ? 'Answering…' : `Updating ${busy}…`}</output>
      )}
      <MessageComposer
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
          picks.changed ||
          answer.typedSecret
            ? ''
            : undefined
        }
        // The line of buttons folds by the width of the composer: a phone's, or a conversation's beside a panel.
        className={cn(
          '@container/toolbar focus:outline-none',
          // In a narrow field a long yes goes to a line of its own, in an edit always: beside it are Attach and "More actions".
          own && '[&>.nd-composer-foot]:gap-y-2',
          // Its words get longer once the preview is read: Cancel must not stand where yes comes then.
          own && own.kind !== 'branch' && '[&_.nd-composer-yes]:min-w-54',
          editing && '[&_.nd-composer-yes]:@max-[26rem]/toolbar:basis-full',
          // Some questions in one request stay lower than one request: they scroll, and the conversation keeps its room.
          ask?.shape === 'several' && '[--nd-ask-share:.35]',
          // Out of sight only, so that what is picked and typed stays.
          fold.folded && 'folded-ask',
          // A press that was on its way as the request came answers nothing (useArrivalGuard).
          '[&[data-arrived]_:is(.nd-composer-answers,[data-request]_:is(label,[data-choice]))]:pointer-events-none',
        )}
        raised={!oneLine}
        stop={{
          label: stopLabel(stop, settings.autopilot),
          busy: busy === 'stop' || stop.stopping,
          reason: session.capabilities.cancel ? undefined : NO_CANCEL,
        }}
        live={head}
        value={subagent ? '' : text}
        onValueChange={(next) => updateText(next, textarea.current?.selectionStart ?? next.length)}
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
        {...((ask || own || aside) && {
          // Its name and its focus, for a form that has no field; the service checks each answer, with words of its own.
          'aria-label': `${head?.state}: ${head?.text}`,
          tabIndex: -1,
          noValidate: true,
        })}
        onKeyDown={(e) => {
          // Not from a menu of the form, which is elsewhere on the page.
          const leave = own?.cancel ?? (aside && kept.leaveAside);
          if (!leave || busy || e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing) return;
          if (!e.currentTarget.contains(e.target as Node)) return;
          e.preventDefault();
          leave();
        }}
        attachments={
          (!own || editing) &&
          (attachments.uploads.length > 0 || files.length > 0) && (
            <AttachedFiles box={box} attachments={attachments} onText={updateText} />
          )
        }
        {...fields}
      />
    </ChatTranslation>
  );
}
