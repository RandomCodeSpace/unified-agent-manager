// The one form of a request that waits, on the message field. The field has a place for each part (`ask` of Nodaic's
// Composer): the head says what it is, then comes what to decide, the text line, and the foot with no, the wider yes and
// yes at the place of Send. This file alone fills them; what a kind of request asks is in ../ask.

import type { ComposerAsk } from '@nodaic/chat';
import { CodeBlock, Menu, Row, RowList, ScrollArea, Separator, Text } from '@nodaic/ui';
import { Bot, CircleX, Cpu, Ellipsis, Gauge } from 'lucide-react';
import { useEffect, useId, useRef, type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from 'react';
import { cn } from '../../lib/cn';
import type { CommandOutput } from '../../lib/commandOutput';
import { isTitle, onePress, type RequestHead } from '../../lib/requests';
import { stripInlineMarkdown } from '../../lib/words';
import { submitForm } from '../ask/Choices';
import { FieldsBody } from '../ask/FieldsBody';
import { LinkBody, PlanBody, SecretBody } from '../ask/OtherBodies';
import { PermissionBody } from '../ask/PermissionBody';
import { AskedText, ChoiceBody, SeveralBody } from '../ask/QuestionBody';
import { Markdown, Note } from '../common';
import { ActionItems, type ActionItem } from '../ui/actions';
import { Button } from '../ui/button';
import { PAGE_TITLE } from '../../lib/workPages';
import { useActions } from '../Subagents';
import { Tip } from '../ui/tooltip';
import { hasSetup, hasUsage } from '../workColumn/hasSetup';
import { KeptDraftLine } from './KeptDraftLine';
import { AnswerButton, SendButton, type HeldMessage, type SendHandlers } from './SendButton';
import {
  buttonsOf,
  longScope,
  noteOf,
  onlyAnswers,
  readAsk,
  type Ask,
  type AnswerWith,
  type FormProps,
  type Place,
} from './openRequest';
import type { Asking, Requests } from './shared';
import type { KeptDraft } from './useKeptDraft';
import type { SendRules } from './useSendRules';

/** About how many pixels a text takes in the head: narrow, wide and full-width letters differ too much for one number. */
function widthOf(text: string): number {
  let width = 0;
  for (const letter of text) {
    if (/[\sijlItfr.,:;'!|()[\]-]/.test(letter)) width += 4.4;
    else if (/[A-Zmw@%&—–]/.test(letter)) width += 10.2;
    else width += letter > '\u2e7f' ? 15 : 7.3;
  }
  return width;
}

/**
 * The head has one line. Where that is too short for its title, the title stands in the body too: the width of the field
 * from which it fits, by its letters. On a phone the head of one of several requests has no title at all.
 */
function copyClass({ kind, title }: RequestHead, several: boolean): string | undefined {
  const needs = widthOf(kind + title) + 100 + (several ? 110 : 0);
  if (needs <= 328) return 'hidden';
  if (needs <= 480) return '@min-[30rem]/toolbar:hidden';
  if (needs <= 576) return '@min-[36rem]/toolbar:hidden';
  if (needs <= 672) return '@min-[42rem]/toolbar:hidden';
  if (needs <= 736) return '@min-[46rem]/toolbar:hidden';
  if (needs <= 800) return '@min-[50rem]/toolbar:hidden';
  if (needs <= 896) return '@min-[56rem]/toolbar:hidden';
  return undefined;
}

/** The box of the field that scrolls what to decide. */
const scrollBox = (part: HTMLElement | null) => part?.closest<HTMLElement>('.nd-composer-above') ?? null;

/** What to decide: the part between the head and the text line. */
function AskQuestion({
  requests,
  kept,
  onOutput,
  onConfirm,
  onAnswer,
  blocked,
  ...props
}: Readonly<
  FormProps & {
    requests: Requests;
    kept: KeptDraft;
    onOutput?: (output: CommandOutput) => void;
    /** Answers with what is picked, as the button does. */
    onConfirm: () => void;
    /** Answers with the choice that was pressed. */
    onAnswer: (choice: string) => void;
    /** Why no answer can go now; empty when it can. */
    blocked: string;
  }
>) {
  const { ask, task, picks, answer, busy } = props;
  const { asking, shape } = ask;
  const { interaction, permitted } = asking;
  const { session, locked } = task;
  const disabled = !!busy || locked || !permitted;
  const labelId = useId();
  const part = useRef<HTMLDivElement>(null);
  const others = requests.list.filter((one) => one.interaction.id !== interaction.id);
  const scope = longScope(ask);
  // A question for a text alone is all in the head, where that has the room.
  const question = asking.kind === 'question' && shape === 'choice' ? asking.questions[0] : undefined;
  const alone =
    !!question &&
    !question.choices?.length &&
    !question.header &&
    !interaction.detail &&
    !others.length &&
    ask.head.whole;

  // No key and no double click sends a form whose end nobody saw: it first goes on in the form.
  const goesOn = shape === 'several' || shape === 'fields';
  const sawEnd = useRef(false);
  /** The box, while there is more of the form below its lower edge. */
  const more = () => {
    const box = scrollBox(part.current);
    return box && box.scrollHeight - box.clientHeight - box.scrollTop > 8 ? box : null;
  };
  useEffect(() => {
    const form = goesOn && part.current?.closest('form');
    if (!form) return;
    const onScroll = () => {
      if (!more()) sawEnd.current = true;
    };
    // The scroll of a box does not come up to the parts around it.
    const how = { capture: true, passive: true };
    form.addEventListener('scroll', onScroll, how);
    return () => form.removeEventListener('scroll', onScroll, how);
  }, [goesOn]);
  function goOn(): boolean {
    const box = goesOn && !sawEnd.current && more();
    if (!box) return false;
    box.scrollBy({ top: box.clientHeight * 0.8 });
    return true;
  }
  /** Enter in a line of text answers. Nodaic leaves that to Ctrl+Enter. */
  function onKeyDownCapture(e: KeyboardEvent<HTMLElement>) {
    const { target } = e;
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.keyCode === 229 || !(target instanceof HTMLInputElement))
      return;
    if (!goOn()) {
      if (target.matches('[type=radio], [type=checkbox]')) return;
      submitForm(e);
    }
    e.preventDefault();
    e.stopPropagation();
  }
  const confirm = () => {
    if (!goOn()) onConfirm();
  };

  return (
    <div
      ref={part}
      data-request=""
      className={cn('flex flex-col gap-2', alone && copyClass(ask.head, false))}
      onKeyDownCapture={onKeyDownCapture}
    >
      <Title ask={ask} labelId={labelId} several={others.length > 0} />
      {body()}
      {scope && (
        <Text id={SCOPE_ID} size="s" tone="neutral" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
          {scope}
        </Text>
      )}
      {asking.kind === 'question' && !permitted && <Note>This agent does not take answers from here.</Note>}
      {others.length > 0 && (
        <>
          <Separator />
          <Others others={others} place={session} onOpen={requests.show} />
        </>
      )}
      <KeptDraftLine kept={kept} busy={busy} disabled={!!busy || locked} />
    </div>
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
            note={noteOf(props, false)}
            onChange={answer.setSecret}
            remember={answer.remember}
            onRemember={answer.setRemember}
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
        return <LinkBody url={interaction.elicitation?.url} doneLabel={interaction.options?.[0]?.label} />;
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
              disabled={disabled || !!blocked}
              sending={questions[0].choices?.find(answer.waitsFor)}
              onAnswer={onAnswer}
            />
          )
        );
    }
  }
}

/** What a wider yes allows, where that has no room in the foot: the button names it. */
const SCOPE_ID = 'composer-ask-scope';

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
  const reason = approval || stripInlineMarkdown(said) === head.title ? '' : said;
  if (shape === 'several')
    return (
      <>
        {title}
        {reason && <Said text={reason} />}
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
        {reason && <Said text={reason} />}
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
  return isTitle(reason + text) ? words : <Low>{words}</Low>;
}

/** The reason of the agent. */
const Said = ({ text }: Readonly<{ text: string }>) => {
  const words = <Markdown text={text} />;
  return isTitle(text) ? words : <Low>{words}</Low>;
};

/** A long text scrolls by itself, so that the options below it stay near. */
const Low = ({ children }: Readonly<{ children: ReactNode }>) => (
  <ScrollArea label="Full text" fade more className="max-h-[min(12rem,28dvh)]">
    {children}
  </ScrollArea>
);

/** The other requests that wait, one line each: a press opens that one in the same place. */
function Others({
  others,
  place,
  onOpen,
}: Readonly<{ others: readonly Asking[]; place: Place; onOpen: (id: string) => void }>) {
  return (
    <RowList label="Other requests">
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

type FootProps = FormProps & { message: HeldMessage; rules: SendRules; handlers: SendHandlers };

/** The open request in the places of the field. */
export function askOf(
  props: FootProps & {
    requests: Requests;
    kept: KeptDraft;
    onOutput?: (output: CommandOutput) => void;
    onConfirm: () => void;
    onAnswer: (choice: string) => void;
  },
): ComposerAsk {
  const { ask, message } = props;
  const { shape, asking } = ask;
  const { id } = asking.interaction;
  const buttons = asking.permitted ? buttonsOf(props) : null;
  const scoped = longScope(ask) ? SCOPE_ID : undefined;
  // New buttons for each request: the page lets no press on the one before count for the next one (lib/pressGuard).
  const draw = (button: AnswerWith) => (
    <AskButton key={`${id} ${button.key}`} {...props} button={button} describedBy={button.scope ? scoped : undefined} />
  );
  // The button of the form sends what is picked or typed; a request without an answer of its own has none.
  const sends =
    buttons &&
    !buttons.yes &&
    shape !== 'permission' &&
    shape !== 'browser' &&
    shape !== 'computer' &&
    // Its choices answer by themselves, and there is no text to send.
    (ask.field || !onePress(asking.interaction));
  return {
    id,
    question: <AskQuestion key={id} {...props} blocked={props.rules.blocked} />,
    field: ask.field,
    // Beside a permission the text is a message to the agent and not its answer, so also one from before goes at the first press.
    draft: sends ? undefined : 'known',
    note: noteOf(props, message.hasText) || undefined,
    no: buttons && inPlace(buttons.no.map(draw)),
    wider: buttons && inPlace(buttons.wider.map(draw)),
    yes: sends ? <AnswerButton key={id} {...props} /> : buttons?.yes && draw(buttons.yes),
  };
}

/** A place takes one button. More of them stand beside each other in it. */
const inPlace = (buttons: readonly ReactElement[]) =>
  buttons.length > 1 ? <span className="flex flex-wrap gap-2 [&>button]:grow">{buttons}</span> : buttons[0];

function AskButton({
  button,
  describedBy,
  answer,
  task,
  busy,
}: Readonly<FormProps & { button: AnswerWith; describedBy?: string }>) {
  return (
    <Tip label={button.tip} disabled={!button.tip}>
      <Button
        size="md"
        variant={button.primary ? 'primary' : 'secondary'}
        aria-describedby={describedBy}
        loading={answer.waitsFor(button.key)}
        disabled={!!busy || task.locked}
        onClick={button.press}
      >
        {button.words}
      </Button>
    </Tip>
  );
}

/** What else the owner can need while a request or an edit has the field, at the start of the foot. */
export function AskStart({
  ask,
  task,
  busy,
  message,
  rules,
  handlers,
  stopping,
  more,
  onModels,
  extra,
}: Readonly<
  Pick<FootProps, 'task' | 'busy' | 'message' | 'rules' | 'handlers'> & {
    /** The request; absent while a form of the owner's has the field. */
    ask?: Ask;
    stopping: boolean;
    /** The button of the menu. */
    more: RefObject<HTMLButtonElement | null>;
    /** Opens the model menu, whose foot has what the agent may do from now on; absent while its button is on the row. */
    onModels?: () => void;
    /** The risk and the full context stay in sight while the owner answers. */
    extra: ReactNode;
  }
>) {
  const { locked, session } = task;
  const pages = useActions();
  const permission = ask?.shape === 'permission';
  const answers = !!ask && onlyAnswers(ask);
  const items: ActionItem[] = [];
  if (pages && !answers && hasUsage(session))
    items.push({
      key: 'usage',
      label: PAGE_TITLE.usage,
      icon: <Gauge />,
      onSelect: () => pages.open({ kind: 'usage' }),
    });
  if (pages && !answers && hasSetup(session))
    items.push({ key: 'setup', label: PAGE_TITLE.setup, icon: <Bot />, onSelect: () => pages.open({ kind: 'setup' }) });
  if (onModels) items.push({ key: 'models', label: 'Model and permissions', icon: <Cpu />, onSelect: onModels });
  if (ask?.asking.interaction.elicitation && ask.asking.permitted)
    items.push({
      key: 'cancel',
      label: 'Cancel',
      detail: 'Dismiss this form without declining it',
      icon: <CircleX />,
      disabled: !!busy || locked,
      onSelect: () => handlers.onDecline('cancel'),
    });
  return (
    <>
      {items.length > 0 && (
        <Menu
          side="top"
          align="start"
          trigger={
            <Tip label="More actions">
              <Button
                ref={more}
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
        </Menu>
      )}
      {(busy === 'stop' || stopping) && (
        <output>
          <Text as="span" size="s" tone="neutral">
            Stopping…
          </Text>
        </output>
      )}
      {extra}
      {permission && !rules.empty && (
        <SendButton task={task} message={message} rules={rules} busy={busy} handlers={handlers} />
      )}
    </>
  );
}
