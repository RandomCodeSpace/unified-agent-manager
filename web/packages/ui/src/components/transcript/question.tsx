import { Step } from '@nodaic/chat';
import { Card, Code, ContextMenu, DescriptionList, List, ListItem, Separator, Tag, Text } from '@nodaic/ui';
import { Check, Circle, Copy, MessageCircleQuestion } from 'lucide-react';
import { memo } from 'react';
import { useCopied } from '../../lib/clipboard';
import { cn } from '../../lib/cn';
import { subagentName } from '../../lib/subagents';
import type { AskedQuestion } from '../../lib/transcript';
import { Markdown } from '../common';
import { useDisclosure } from '../Details';
import { SubagentTag, useScope } from '../Subagents';
import type { ActionItem } from '../ui/actions';
import { ActionItems } from '../ui/actions';
import { sameData } from '../../lib/sameProps';

/**
 * A question the agent asked, from its interaction (any provider) or Copilot's `ask_user`
 * call (input and output, so it reads the same after a reload and a restart). While it
 * waits (the action card below the transcript takes the answer) it shows the text and
 * choices in full. Once settled it is one quiet line, the question in muted text and what it
 * got in ink ("Declined", "Not answered" in their tone), that opens onto the full question,
 * every choice with the chosen ones marked and the whole answer.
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
    return (
      <ContextMenu
        trigger={
          <section
            id={`item-${id}`}
            aria-label="Question"
            className={cn('min-w-0 max-w-full', pending && 'w-fit', className)}
          >
            {pending ? (
              <Card
                title="Question"
                mark={<MessageCircleQuestion aria-hidden="true" />}
                aside={<Tag tone="attention">Waiting for your answer</Tag>}
              >
                <QuestionDetail asked={asked} />
              </Card>
            ) : (
              <SettledQuestion id={id} asked={asked} agentId={agentId} />
            )}
          </section>
        }
      >
        <ActionItems items={items} />
      </ContextMenu>
    );
  },
  (a, b) => a.id === b.id && a.agentId === b.agentId && a.className === b.className && sameData(a.asked, b.asked),
);

/** Short agent text (a choice, a question on one line) with its `inline code` drawn as the question's Markdown draws it, the rest as written. */
export function CodeText({ text }: Readonly<{ text: string }>) {
  const parts = text.split(/`([^`\n]+)`/);
  if (parts.length === 1) return text;
  return <span>{parts.map((part, i) => (i % 2 ? <Code key={i}>{part}</Code> : part))}</span>;
}

/** What a settled question got, in plain words: a marker ("You chose", "You wrote") and the answer, or the outcome alone. */
function settledAnswer(asked: AskedQuestion): { marker?: string; answer: string; failed?: boolean } {
  const answer = asked.answer ?? '';
  switch (asked.outcome) {
    case 'declined':
      return { answer: asked.error ? `Declined: ${asked.error}` : 'Declined' };
    case 'cancelled':
      return { answer: asked.form ? 'Dismissed' : 'Cancelled' };
    case 'failed':
      return { answer: asked.error ? `Failed: ${asked.error}` : 'Failed', failed: true };
    case 'answered':
      break;
    default:
      return { answer: 'Not answered' };
  }
  if (asked.link) return { answer: 'Done' };
  if (!answer) return { answer: 'Answered' };
  if (asked.questions.length > 1 || asked.form) return { marker: 'You answered', answer };
  // Picked: the answer is chosen labels and nothing else; anything more was typed.
  const choices = asked.questions[0]?.choices ?? [];
  const picked =
    asked.chosen.length > 0 &&
    (asked.chosen.includes(answer) || answer.split(/;\s*|,\s*/).every((p) => choices.includes(p.trim())));
  return picked ? { marker: 'You chose', answer: asked.chosen.join(', ') } : { marker: 'You wrote', answer };
}

/** The most characters of a settled question or answer its line and its button's name have: more than fits the widest line. */
const LINE_MAX = 240;
/** `text` cut to `max` characters, an ellipsis marking the cut. */
const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

/**
 * A settled question as one line (DESIGN.md question block): the question and what it got, each cut with the whole text
 * in its tooltip. It opens the full question; the disclosure outlives re-renders and history pages.
 */
function SettledQuestion({ id, asked, agentId }: Readonly<{ id: string; asked: AskedQuestion; agentId?: string }>) {
  const [open, setOpen] = useDisclosure(`question:${id}`);
  const agent = useScope((d) => d.subagents.find((s) => s.id === agentId));
  const asker = agentId ? (agent ? subagentName(agent) : 'A subagent') : '';
  const many = asked.questions.length > 1;
  // One line of plain words: strong text shows as strong in the full question alone.
  const flat = (s: string) =>
    s
      .replaceAll(/\*\*|__(?=\S)|(?<=\S)__/g, '')
      .replaceAll(/\s+/g, ' ')
      .trim();
  const question =
    (many ? asked.questions.map((q) => flat(q.text)).join(' · ') : flat(asked.questions[0]?.text ?? '')) ||
    'The agent asked a question.';
  const { marker, answer, failed } = settledAnswer(asked);
  const lead = many ? `${asked.questions.length} questions` : '';
  const short = clip(question, LINE_MAX);
  const said = clip(answer, LINE_MAX);
  return (
    <Step
      icon={<MessageCircleQuestion aria-hidden="true" />}
      // Open, the answer and what became of the question stand in the details.
      state={failed && !open ? 'failed' : 'done'}
      stateLabel={open ? 'Settled' : (marker ?? 'Result')}
      title={
        <>
          {agentId && (
            <>
              <SubagentTag id={agentId} name={asker} still /> asked{' '}
            </>
          )}
          {open ? (
            lead || 'Question'
          ) : (
            <span className="text-muted" title={question}>
              {lead && `${lead} · `}
              <CodeText text={short} />
            </span>
          )}
        </>
      }
      result={
        open ? null : (
          <span className={cn('truncate', !failed && 'text-ink')} title={answer}>
            {marker === 'You chose' ? <CodeText text={said} /> : said}
          </span>
        )
      }
      strongResult={!failed}
      tone={failed ? 'danger' : undefined}
      open={open}
      onOpenChange={setOpen}
      detail={() => <QuestionDetail asked={asked} />}
    />
  );
}

/** Every question in full with its choices (a check on the chosen ones), then what it got once settled. */
function QuestionDetail({ asked }: Readonly<{ asked: AskedQuestion }>) {
  const settled = asked.outcome === 'pending' ? null : settledAnswer(asked);
  return (
    <>
      {asked.questions.length === 0 && <Text>The agent asked a question.</Text>}
      {asked.questions.map((q, k) => (
        <div key={k} className="flex flex-col gap-1">
          {q.header && <Text caption>{q.header}</Text>}
          <Markdown uam text={q.text} />
          {q.choices.length > 0 && (
            <List compact>
              {q.choices.map((c) => {
                const chosen = asked.chosen.includes(c);
                return (
                  <ListItem
                    key={c}
                    // Directly in the mark: inside other text the icon keeps its own size of 24 px.
                    mark={
                      chosen ? (
                        <Check aria-hidden="true" className="size-3.5 text-success" />
                      ) : (
                        <Circle aria-hidden="true" className="size-2 text-muted" />
                      )
                    }
                    title={
                      <Text as="span" tone={chosen ? undefined : 'neutral'} strong={chosen}>
                        <CodeText text={c} />
                        {chosen && <span className="sr-only"> (chosen)</span>}
                      </Text>
                    }
                  />
                );
              })}
            </List>
          )}
        </div>
      ))}
      {settled && (
        <div className="py-1.5">
          <Separator />
        </div>
      )}
      {settled?.marker && (
        <DescriptionList
          compact
          items={[
            {
              key: 'answer',
              label: settled.marker,
              value: <span className="text-ui whitespace-pre-wrap text-ink">{settled.answer}</span>,
            },
          ]}
        />
      )}
      {settled && !settled.marker && (
        <Text size="s" tone={settled.failed ? 'danger' : 'neutral'}>
          {settled.answer}
        </Text>
      )}
    </>
  );
}
