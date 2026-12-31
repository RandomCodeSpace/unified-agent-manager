// The one form of a request that waits, on the message field: the head says what it is, then comes what to decide, then the
// text line, then the foot with no, the wider yes and yes at the place of Send. This file alone puts it together; what a
// kind of request asks is in ../ask.

import { CodeBlock, Menu, MenuSubmenu, Row, RowList, ScrollArea, Separator, Text } from '@nodaic/ui';
import { CircleX, Ellipsis, Paperclip, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { isTitle, type RequestHead } from '../../lib/requests';
import { stripInlineMarkdown } from '../../lib/words';
import { FieldsBody } from '../ask/FieldsBody';
import { LinkBody, PlanBody, SecretBody } from '../ask/OtherBodies';
import { PermissionBody } from '../ask/PermissionBody';
import { AskedText, ChoiceBody, SeveralBody } from '../ask/QuestionBody';
import type { CommandOutput } from '../CommandOutput';
import type { ToolsTrigger } from '../ComposerTools';
import { Markdown, Note } from '../common';
import { ActionItems, type ActionItem } from '../ui/actions';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { AttachButton, FileInput } from './AttachButton';
import { KeptDraftLine } from './KeptDraftLine';
import { AnswerButton, SendButton, type HeldMessage, type SendHandlers } from './SendButton';
import { StopButton } from './StopButton';
import {
  NOTE_MAX,
  buttonsOf,
  noteOf,
  readAsk,
  scopeAlone,
  scopeOf,
  type Ask,
  type AnswerWith,
  type FormProps,
  type Place,
} from './openRequest';
import type { Asking, Requests } from './shared';
import type { AttachControl } from './useComposerAttachments';
import type { KeptDraft } from './useKeptDraft';
import type { SendRules } from './useSendRules';
import type { ComposerStop } from './useStop';

/**
 * The head has one line. Where that is too short for its title, the title stands in the body too: the width of the field
 * from which it fits, by its letters. On a phone the head of one of several requests has no title at all.
 */
function copyClass({ kind, title }: RequestHead, several: boolean): string | undefined {
  const needs = (kind.length + title.length) * 6.7 + 90 + (several ? 110 : 0);
  if (needs <= 328) return 'hidden';
  if (needs <= 480) return '@min-[30rem]/toolbar:hidden';
  if (needs <= 672) return '@min-[42rem]/toolbar:hidden';
  if (needs <= 896) return '@min-[56rem]/toolbar:hidden';
  return undefined;
}

/**
 * The form takes at most 45% of the window, but shows some of the question also in a low one, and leaves some of the
 * conversation where bars above the pane take room too.
 */
const HEIGHT = '[--ask-height:min(max(var(--ask-min),45dvh-var(--ask-rest)),max(3.5rem,100cqh-var(--ask-rest)-5rem))]';

/** What to decide. Only this scrolls. */
export function AskQuestion({
  requests,
  kept,
  onOutput,
  onConfirm,
  ...props
}: Readonly<
  FormProps & {
    requests: Requests;
    kept: KeptDraft;
    onOutput?: (output: CommandOutput) => void;
    /** Answers with what is picked, as the button does. */
    onConfirm: () => void;
  }
>) {
  const { ask, task, picks, answer, busy } = props;
  const { asking, shape } = ask;
  const { interaction, permitted } = asking;
  const { session, locked } = task;
  const disabled = !!busy || locked || !permitted;
  const labelId = useId();
  const area = useRef<HTMLElement>(null);
  const others = requests.list.filter((one) => one.interaction.id !== interaction.id);
  const scope = scopeOf(ask);
  // A question for a text alone is all in the head, where that has the room.
  const question = asking.kind === 'question' && shape === 'choice' ? asking.questions[0] : undefined;
  const alone =
    !!question &&
    !question.choices?.length &&
    !question.header &&
    !interaction.detail &&
    !others.length &&
    ask.head.whole
      ? copyClass(ask.head, false)
      : undefined;

  // No key and no double click sends a form whose end nobody saw, with a choice there that the agent recommends: it first
  // goes on in the form.
  const sawEnd = useRef(false);
  const below = () => {
    const { scrollHeight = 0, clientHeight = 0, scrollTop = 0 } = area.current ?? {};
    return scrollHeight - clientHeight - scrollTop > 8;
  };
  function goOn(): boolean {
    if ((shape !== 'several' && shape !== 'fields') || sawEnd.current || !below()) return false;
    area.current?.scrollBy({ top: area.current.clientHeight * 0.8 });
    return true;
  }
  function onKeyDownCapture(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement) || !goOn()) return;
    e.preventDefault();
    e.stopPropagation();
  }
  const confirm = () => {
    if (!goOn()) onConfirm();
  };

  return (
    <>
      <div
        data-request=""
        className={cn(
          'flex max-h-(--ask-height) min-h-0 flex-col',
          HEIGHT,
          // What stands around it: the head, the text line and the foot, which on a phone has a line for the wider yes or the note.
          ask.field
            ? cn(
                '[--ask-rest:7.875rem]',
                scope ? '@max-[30rem]/toolbar:[--ask-rest:14.25rem]' : '@max-[30rem]/toolbar:[--ask-rest:11.25rem]',
              )
            : '-mb-1.5 [--ask-rest:5.75rem] @max-[30rem]/toolbar:[--ask-rest:9rem]',
          // Two lines of the others and some of the question, also in a low window.
          others.length
            ? '[--ask-min:10rem] @max-[30rem]/toolbar:[--ask-min:13rem]'
            : '[--ask-min:5rem] @max-[30rem]/toolbar:[--ask-min:7rem]',
          alone,
        )}
      >
        <ScrollArea
          ref={area}
          label="Question"
          fade
          more
          className="flex max-h-none min-h-0 flex-col gap-2 overflow-x-hidden [&>*]:shrink-0"
          onKeyDownCapture={onKeyDownCapture}
          onScroll={() => {
            if (!below()) sawEnd.current = true;
          }}
        >
          <Title ask={ask} labelId={labelId} several={others.length > 0} />
          {body()}
          {scope.length > NOTE_MAX && (
            <Text id={NOTE_ID} size="s" tone="neutral" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
              {scope}
            </Text>
          )}
          {asking.kind === 'question' && !permitted && <Note>This agent does not take answers from here.</Note>}
        </ScrollArea>
        {others.length > 0 && <Separator className="shrink-0" />}
        {others.length > 0 && <Others others={others} place={session} onOpen={requests.show} />}
      </div>
      <KeptDraftLine kept={kept} busy={busy} disabled={!!busy || locked} />
      {ask.field && <Separator className={cn('-mt-1 shrink-0', alone)} />}
    </>
  );

  function body(): ReactNode {
    if (asking.kind === 'permission')
      return <PermissionBody asking={asking} facts={ask.facts!} session={session} onOutput={onOutput} />;
    if (asking.kind === 'plan')
      return (
        <PlanBody
          plan={asking.plan}
          sessionId={session.id}
          planVersion={session.plan_version}
          chosen={picks.staged}
          disabled={disabled}
          labelId={labelId}
          onChoose={(next) => picks.choose(0, next)}
        />
      );
    const { questions } = asking;
    switch (shape) {
      case 'secret':
        return (
          <SecretBody
            interaction={interaction}
            secret={interaction.secret!}
            value={answer.typedSecret}
            disabled={disabled}
            noteId={NOTE_ID}
            onChange={answer.setSecret}
          />
        );
      case 'browser':
        return <Text>{questions[0]?.text}</Text>;
      case 'computer':
        // The whole command is here: a break only at a space, as it would misstate what runs.
        return (
          <CodeBlock translate="no" variant="quiet" copy="none" wrap label="Command" code={interaction.detail ?? ''} />
        );
      case 'link':
        return <LinkBody url={interaction.elicitation?.url} />;
      case 'fields':
        return (
          <FieldsBody
            id={interaction.id}
            questions={questions}
            picks={picks}
            tried={answer.tried}
            disabled={disabled}
            onConfirm={confirm}
          />
        );
      case 'several':
        return (
          <SeveralBody
            id={interaction.id}
            questions={questions}
            picks={picks}
            labelId={labelId}
            disabled={disabled}
            onConfirm={confirm}
          />
        );
      default:
        return (
          questions[0] && (
            <ChoiceBody
              interaction={interaction}
              question={questions[0]}
              picks={picks}
              labelId={labelId}
              disabled={disabled}
              onConfirm={confirm}
            />
          )
        );
    }
  }
}

/** The one place that says what a wider yes allows, who sees a value, or how much is answered: what it is about names it. */
const NOTE_ID = 'composer-ask-note';

/** The words of the head that it cannot show whole, what a server or the agent says about its form, and the question itself. */
function Title({ ask, labelId, several }: Readonly<{ ask: Ask; labelId: string; several: boolean }>) {
  const { asking, shape, head } = ask;
  const { interaction } = asking;
  const copy = copyClass(head, several);
  const title = (
    <Text id={labelId} strong="medium" className={cn('text-ink [overflow-wrap:anywhere]', copy)}>
      {head.title}
    </Text>
  );
  if (shape === 'permission') return several ? title : null;
  const said = interaction.detail?.trim() ?? '';
  if (shape === 'fields' || shape === 'link') {
    if (said === head.title) return title;
    return said && <Text className="whitespace-pre-wrap [overflow-wrap:anywhere]">{interaction.detail}</Text>;
  }
  // PlanBody has a summary that is no title.
  if (shape === 'plan' && !isTitle(asking.kind === 'plan' ? (asking.plan.summary ?? '') : '')) return null;
  if (shape !== 'choice' && shape !== 'several') return title;
  const question = asking.kind === 'question' ? asking.questions[0] : undefined;
  const text = question?.text ?? '';
  // The command behind an approval of UAM is no reason; its body has it.
  const approval = interaction.id.startsWith('uam-approval-');
  const reason = approval ? '' : said;
  if (shape === 'several')
    return (
      <>
        {title}
        {reason && stripInlineMarkdown(reason) !== head.title && <Markdown uam text={reason} />}
      </>
    );
  const header = question?.header && question.header !== text && question.header !== head.title && (
    <Text size="s" tone="neutral">
      {question.header}
    </Text>
  );
  if (head.whole)
    return (
      <>
        {header}
        {reason && <Markdown uam text={reason} />}
        {title}
      </>
    );
  const words = (
    <div id={labelId} className="flex flex-col gap-1">
      {header}
      {/* Branch names, paths and the reason of an approval are data, never Markdown. */}
      {approval ? (
        <Text className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text}</Text>
      ) : (
        <AskedText text={reason ? `${reason} ${text}` : text} />
      )}
    </div>
  );
  if (isTitle(reason + text)) return words;
  // Where the window is low, a long text gives way to the options below it.
  return (
    <ScrollArea label="Full text" fade more className="max-h-none min-h-10 !shrink">
      {words}
    </ScrollArea>
  );
}

/** The other requests that wait, one line each: a press opens that one in the same place. */
function Others({
  others,
  place,
  onOpen,
}: Readonly<{ others: readonly Asking[]; place: Place; onOpen: (id: string) => void }>) {
  return (
    <RowList label="Other requests" className="max-h-24 shrink-0 overflow-y-auto py-1">
      {others.map((one) => {
        const { interaction } = one;
        const { head, facts } = readAsk(one, place);
        const what = facts && (facts.shell?.command ?? facts.write?.path ?? facts.text);
        return (
          <li key={interaction.id}>
            <Row size="small" end="waits" expanded={false} onExpandedChange={() => onOpen(interaction.id)}>
              {facts ? head.title : `${head.kind}: ${head.title}`}
              {what && (
                <code translate="no" className="ms-3 font-mono text-caption text-muted">
                  {what.trim().split('\n')[0]}
                </code>
              )}
            </Row>
          </li>
        );
      })}
    </RowList>
  );
}

/**
 * On a phone, a permission with a wider yes has its tools at the end of the text line, which leaves them that room. With
 * one more of them than ⋯, Stop and Send they have a line of their own.
 */
const TOOLS_ON_TEXT_LINE = cn(
  '@max-[30rem]/toolbar:order-first @max-[30rem]/toolbar:col-span-full',
  '@max-[30rem]/toolbar:has-[[data-ask-extra]:empty]:relative @max-[30rem]/toolbar:has-[[data-ask-extra]:empty]:-mt-11.5',
  '@max-[30rem]/toolbar:has-[[data-ask-extra]:empty]:justify-self-end',
);

/** The room of the text line for them. */
export function askFieldClass(ask: Ask | null, hasText: boolean): string | undefined {
  if (ask?.shape !== 'permission' || !ask.field || !scopeOf(ask)) return undefined;
  return hasText
    ? '@max-[30rem]/toolbar:has-[[data-ask-extra]:empty]:[&_.nd-composer-sheet]:pe-38'
    : '@max-[30rem]/toolbar:has-[[data-ask-extra]:empty]:[&_.nd-composer-sheet]:pe-26';
}

/**
 * The foot: tools, a quiet note, no, then with room between them the wider yes and yes. A phone has the wider yes on a line
 * of its own with what it allows, and below it no and yes.
 */
export function AskFoot({
  message,
  rules,
  handlers,
  attach,
  stop,
  autopilot,
  tools,
  permissions,
  extra,
  ...props
}: Readonly<
  FormProps & {
    message: HeldMessage;
    rules: SendRules;
    handlers: SendHandlers;
    attach: AttachControl;
    stop: ComposerStop;
    autopilot: boolean;
    tools: ToolsTrigger;
    /** What the agent may do from now on, for the menu: it can be changed while a permission waits. */
    permissions: ReactNode;
    /** The risk and the full context stay in sight while the owner answers. */
    extra: ReactNode;
  }
>) {
  const { ask, task, busy } = props;
  const { asking, shape } = ask;
  const { interaction, permitted } = asking;
  const { session, locked } = task;
  const off = !!busy || locked;
  const none = { no: [], wider: [], yes: null };
  const { no, wider, yes } = permitted ? buttonsOf(props) : none;
  const note = noteOf(props, message.hasText);
  const permission = shape === 'permission';
  // The button of the form sends what is picked or typed; a request without an answer of its own has none.
  const sends = permitted && !yes && !permission && shape !== 'browser' && shape !== 'computer';

  const items: ActionItem[] = [];
  if (tools.tools.length)
    items.push({ key: 'tools', label: 'Tools', icon: <SlidersHorizontal />, onSelect: () => tools.open() });
  if (permission && !locked)
    items.push({
      key: 'attach',
      label: 'Attach files',
      icon: <Paperclip />,
      disabled: !!attach.reason,
      reason: attach.reason,
      onSelect: () => attach.fileInput.current?.click(),
    });
  if (interaction.elicitation && permitted)
    items.push({
      key: 'cancel',
      label: 'Cancel',
      detail: 'Dismiss this form without declining it',
      icon: <CircleX />,
      disabled: off,
      onSelect: () => handlers.onDecline('cancel'),
    });

  const draw = (button: AnswerWith, className?: string) => (
    <Tip key={button.key} label={button.tip} disabled={!button.tip}>
      <Button
        size="md"
        variant={button.primary ? 'primary' : 'secondary'}
        aria-describedby={button.scope ? NOTE_ID : undefined}
        loading={props.answer.waitsFor(button.key)}
        disabled={off}
        className={className}
        onClick={button.press}
      >
        {button.scope ? (
          <span className="flex min-w-0 flex-col">
            <span>{button.words}</span>
            <span
              aria-hidden="true"
              className="text-caption font-normal whitespace-pre-wrap text-muted [overflow-wrap:anywhere] @min-[30rem]/toolbar:hidden"
            >
              {scopeAlone(button.scope)}
            </span>
          </span>
        ) : (
          button.words
        )}
      </Button>
    </Tip>
  );

  return (
    // New buttons for each request: the page lets no press on the one before count for the next one (lib/pressGuard).
    <div
      key={interaction.id}
      className={cn(
        'flex min-w-0 items-center gap-x-2 @max-[30rem]/toolbar:flex-wrap',
        wider.length > 0 &&
          '@max-[30rem]/toolbar:grid @max-[30rem]/toolbar:grid-cols-[1fr_2fr] @max-[30rem]/toolbar:gap-y-2',
      )}
    >
      <span
        className={cn(
          'flex shrink-0 items-center gap-1',
          wider.length > 0 ? TOOLS_ON_TEXT_LINE : '@max-[30rem]/toolbar:me-auto',
        )}
      >
        {(items.length > 0 || permission) && (
          <Menu
            side="top"
            align="start"
            trigger={
              <Tip label="More actions">
                <Button
                  ref={tools.anchor}
                  size="icon-md"
                  variant="subtle"
                  aria-label="More actions"
                  tone="neutral"
                  disabled={locked}
                >
                  <Ellipsis />
                </Button>
              </Tip>
            }
          >
            <ActionItems items={items} />
            {permission && (
              <MenuSubmenu label="Permissions" icon={<ShieldCheck />}>
                {permissions}
              </MenuSubmenu>
            )}
          </Menu>
        )}
        {permission ? <FileInput attach={attach} /> : !locked && <AttachButton task={task} attach={attach} />}
        <StopButton session={session} stop={stop} autopilot={autopilot} busy={busy} locked={locked} beside />
        {(busy === 'stop' || stop.stopping) && <output className="text-caption text-muted">Stopping…</output>}
        <span data-ask-extra="" className="contents">
          {extra}
        </span>
        {permission && !rules.empty && (
          <SendButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />
        )}
      </span>
      {/* Always there, so what it says later is news for a screen reader. */}
      <Text
        id={note ? NOTE_ID : undefined}
        size="s"
        tone="neutral"
        aria-live="polite"
        // A rule keeps each of its spaces.
        className={cn(
          'min-w-0 flex-1 px-1 whitespace-pre-wrap [overflow-wrap:anywhere]',
          wider.length > 0
            ? '@max-[30rem]/toolbar:hidden'
            : '@max-[30rem]/toolbar:order-first @max-[30rem]/toolbar:basis-full @max-[30rem]/toolbar:px-2 @max-[30rem]/toolbar:not-empty:pb-1',
        )}
      >
        {note}
      </Text>
      {no.map((button) => draw(button))}
      {/* 24 px between no and yes, so that a slip of the pointer is not the other answer. */}
      <span className="flex min-w-0 shrink-0 items-center gap-2 not-first:ms-4 empty:hidden @max-[30rem]/toolbar:contents">
        {wider.map((button) =>
          draw(
            button,
            '@max-[30rem]/toolbar:order-first @max-[30rem]/toolbar:col-span-full @max-[30rem]/toolbar:h-auto',
          ),
        )}
        {yes && draw(yes)}
        {sends && <AnswerButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />}
      </span>
    </div>
  );
}
