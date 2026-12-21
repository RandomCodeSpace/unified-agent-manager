import { Check, ChevronRight, Copy, MessageCircleQuestion } from 'lucide-react';
import { memo, useId, useState } from 'react';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { subagentName } from '../../lib/subagents';
import type { AskedQuestion } from '../../lib/transcript';
import { Markdown } from '../common';
import { useDisclosure } from '../Details';
import { SubagentTag, useScope } from '../Subagents';
import { rowClass } from '../ui/button';
import { Collapse } from '../ui/collapse';
import { ContextMenu, useLazyContextMenu, type ActionItem } from '../ui/menu';

/**
 * A question the agent asked, from its interaction (any provider) or Copilot's `ask_user`
 * call (input and output, so it reads the same after a reload and a restart). While it
 * waits (the action card below the transcript takes the answer) it shows the text and
 * choices in full. Once settled it is one compact card of at most two lines, the question
 * and what it got ("You chose", "You wrote", "Declined", "Not answered"), that opens onto
 * the full question, every choice with the chosen ones marked and the whole answer.
 */
// `asked` is rebuilt on every transcript render; equal content means nothing to redraw.
export const QuestionBlock = memo(
  function QuestionBlock({
    id,
    asked,
    agentId,
    className,
  }: {
    id: string;
    asked: AskedQuestion;
    /** The subagent that asked, when one did: the block names it. */
    agentId?: string;
    className?: string;
  }) {
    const [, copy] = useCopied();
    const text = asked.questions.map((q) => q.text).join('\n') || 'The agent asked a question.';
    const items: ActionItem[] = [
      { key: 'q', label: 'Copy question', icon: <Copy />, onSelect: () => copy(text) },
      {
        key: 'a',
        label: 'Copy answer',
        icon: <Copy />,
        disabled: !asked.answer,
        onSelect: () => copy(asked.answer ?? ''),
      },
    ];
    const pending = asked.outcome === 'pending';
    const context = useLazyContextMenu();
    return (
      <section
        id={`item-${id}`}
        aria-label="Question"
        className={cn(
          'w-fit min-w-0 max-w-full rounded-md text-ui shadow-raised [overflow-wrap:anywhere]',
          pending ? 'flex flex-col gap-1.5 bg-raised px-3.5 py-3' : 'bg-tint-well',
          className,
        )}
        {...context.shell}
      >
        {pending ? (
          <>
            <div className="flex items-center gap-1.5 text-caption text-muted">
              <MessageCircleQuestion aria-hidden="true" className="size-3.5 text-faint" />
              <span>Question</span>
              <span aria-hidden="true">·</span>
              <span className="text-attention">Waiting for your answer</span>
            </div>
            <QuestionDetail asked={asked} />
          </>
        ) : (
          <SettledQuestion id={id} asked={asked} agentId={agentId} />
        )}
        {context.menu(<ContextMenu.Actions items={items} />)}
      </section>
    );
  },
  (a, b) =>
    a.id === b.id &&
    a.agentId === b.agentId &&
    a.className === b.className &&
    JSON.stringify(a.asked) === JSON.stringify(b.asked),
);

/** Short agent text (a choice, a question on one line) with its `inline code` drawn as the question's Markdown draws it, the rest as written. */
export function CodeText({ text }: Readonly<{ text: string }>) {
  const parts = text.split(/`([^`\n]+)`/);
  if (parts.length === 1) return text;
  return <span className="md">{parts.map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part))}</span>;
}

/** What a settled question got, in plain words: a marker ("You chose", "You wrote") and the answer, or the outcome alone. */
function settledAnswer(asked: AskedQuestion): { marker?: string; answer: string; tone: string } {
  const answer = asked.answer ?? '';
  switch (asked.outcome) {
    case 'declined':
      return { answer: asked.error ? `Declined: ${asked.error}` : 'Declined', tone: 'text-muted' };
    case 'cancelled':
      return { answer: asked.form ? 'Dismissed' : 'Cancelled', tone: 'text-muted' };
    case 'failed':
      return { answer: asked.error ? `Failed: ${asked.error}` : 'Failed', tone: 'text-error' };
    case 'answered':
      break;
    default:
      return { answer: 'Not answered', tone: 'text-muted' };
  }
  if (asked.link) return { answer: 'Done', tone: 'text-muted' };
  if (!answer) return { answer: 'Answered', tone: 'text-muted' };
  if (asked.questions.length > 1 || asked.form) return { marker: 'You answered', answer, tone: 'text-ink' };
  // Picked: the answer is chosen labels and nothing else; anything more was typed.
  const choices = asked.questions[0]?.choices ?? [];
  const picked =
    asked.chosen.length > 0 &&
    (asked.chosen.includes(answer) || answer.split(/;\s*|,\s*/).every((p) => choices.includes(p.trim())));
  return picked
    ? { marker: 'You chose', answer: asked.chosen.join(', '), tone: 'text-ink' }
    : { marker: 'You wrote', answer, tone: 'text-ink' };
}

/**
 * A settled question as one compact card (DESIGN.md question block): the question on the
 * first line and the answer on the second, side by side where the card is wide, each
 * truncated with the whole text in its tooltip and in the button's accessible name. The
 * button opens the full question below; the disclosure outlives re-renders and history pages.
 */
/** The most characters a settled question's button name has. */
const NAME_MAX = 80;
/** `text` cut to `max` characters, an ellipsis marking the cut. */
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

function SettledQuestion({ id, asked, agentId }: Readonly<{ id: string; asked: AskedQuestion; agentId?: string }>) {
  const [open, setOpen] = useDisclosure(`question:${id}`);
  const agent = useScope((d) => d.subagents.find((s) => s.id === agentId));
  const asker = agentId ? (agent ? subagentName(agent) : 'A subagent') : '';
  const [opened, setOpened] = useState(open);
  const bodyId = useId();
  const many = asked.questions.length > 1;
  const flat = (s: string) => s.replaceAll(/\s+/g, ' ').trim();
  const question =
    (many ? asked.questions.map((q) => flat(q.text)).join(' · ') : flat(asked.questions[0]?.text ?? '')) ||
    'The agent asked a question.';
  const { marker, answer, tone } = settledAnswer(asked);
  const lead = many ? `${asked.questions.length} questions` : '';
  // The name stays short (at most NAME_MAX): the whole question and answer are in the body it opens.
  const said = clip(`${marker ? `${marker}: ` : ''}${answer}`, NAME_MAX / 2);
  const head = `${asker ? `${asker} asked` : lead || 'Question'}: `;
  const short = clip(question, NAME_MAX - head.length - said.length - 2);
  const name = `${head}${short}${/[.?!:…]$/.test(short) ? '' : '.'} ${said}`;
  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={opened ? bodyId : undefined}
        aria-label={name}
        className={cn(rowClass, 'px-3 py-1.5 text-[length:inherit] text-[color:inherit] pointer-coarse:min-h-11')}
        onClick={() => {
          setOpened(true);
          setOpen((o) => !o);
        }}
      >
        <MessageCircleQuestion aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
        {agentId && (
          <span className="flex shrink-0 items-baseline gap-1 text-caption text-muted">
            <SubagentTag id={agentId} name={asker} still />
            asked
          </span>
        )}
        {open ? (
          <span className="min-w-0 flex-1 text-caption text-muted">{lead || 'Question'}</span>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col @2xl:flex-row @2xl:items-baseline @2xl:gap-3">
            <span className="min-w-0 truncate text-ink" title={question}>
              {lead && <span className="mr-1.5 text-muted">{lead}</span>}
              <CodeText text={question} />
            </span>
            <span className="flex min-w-0 items-baseline gap-1.5 @2xl:max-w-[50cqi] @2xl:shrink-0">
              {marker && <span className="shrink-0 text-caption text-muted">{marker}</span>}
              <span className={cn('min-w-0 truncate', tone)} title={answer}>
                {marker === 'You chose' ? <CodeText text={answer} /> : answer}
              </span>
            </span>
          </span>
        )}
        <ChevronRight
          aria-hidden="true"
          className={cn('size-3 shrink-0 text-faint transition-transform duration-120 ease-app', open && 'rotate-z-90')}
        />
      </button>
      {opened && (
        <Collapse open={open} appear className={open ? undefined : '[contain:inline-size]'}>
          <div id={bodyId} className="flex flex-col gap-1.5 pt-0.5 pr-3.5 pb-3 pl-[2.125rem]">
            <QuestionDetail asked={asked} />
          </div>
        </Collapse>
      )}
    </>
  );
}

/** Every question in full with its choices (a check on the chosen ones), then what it got once settled. */
function QuestionDetail({ asked }: Readonly<{ asked: AskedQuestion }>) {
  const settled = asked.outcome === 'pending' ? null : settledAnswer(asked);
  return (
    <>
      {asked.questions.length === 0 && <p className="text-body">The agent asked a question.</p>}
      {asked.questions.map((q, k) => (
        <div key={k} className="flex flex-col gap-1">
          {q.header && <span className="text-caption text-muted">{q.header}</span>}
          <Markdown uam text={q.text} className="text-body" />
          {q.choices.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {q.choices.map((c) => {
                const chosen = asked.chosen.includes(c);
                return (
                  <li key={c} className={cn('flex items-start gap-2', chosen ? 'text-ink' : 'text-muted')}>
                    <span className="mt-[3px] flex size-3.5 shrink-0 items-center justify-center">
                      {chosen ? (
                        <Check aria-hidden="true" className="size-3.5 text-success" strokeWidth={2.5} />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="size-2 rounded-full border-[1.5px] border-current opacity-60"
                        />
                      )}
                    </span>
                    <span className={cn(chosen && 'font-medium')}>
                      <CodeText text={c} />
                    </span>
                    {chosen && <span className="sr-only">(chosen)</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ))}
      {settled && <div className="fade-rule mt-0.5" aria-hidden="true" />}
      {settled?.marker && (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-caption text-muted">{settled.marker}</span>
          <span className="min-w-0 whitespace-pre-wrap break-words text-ink">{settled.answer}</span>
        </div>
      )}
      {settled && !settled.marker && <p className={cn('text-caption', settled.tone)}>{settled.answer}</p>}
    </>
  );
}
