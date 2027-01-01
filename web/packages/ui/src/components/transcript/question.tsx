// A question that the agent asked, in full.
import { Code, DescriptionList, List, ListItem, Separator, Text } from '@nodaic/ui';
import { Check, Circle } from 'lucide-react';
import type { AskedQuestion } from '../../lib/transcript';
import { settledAnswer } from '../../lib/transcript/asked';
import { Markdown } from '../common';

/** Short agent text (a choice, a question on one line) with its `inline code` drawn as the question's Markdown draws it, the rest as written. */
export function CodeText({ text }: Readonly<{ text: string }>) {
  const parts = text.split(/`([^`\n]+)`/);
  if (parts.length === 1) return text;
  return <span>{parts.map((part, i) => (i % 2 ? <Code key={i}>{part}</Code> : part))}</span>;
}

/** Every question in full with its choices (a check on the chosen ones), then what it got once settled. */
export function QuestionDetail({ asked }: Readonly<{ asked: AskedQuestion }>) {
  const settled = asked.outcome === 'pending' ? null : settledAnswer(asked);
  return (
    <>
      {asked.questions.length === 0 && <Text>The agent asked a question.</Text>}
      {asked.questions.map((q, k) => (
        <div key={k} className="flex flex-col gap-1">
          {q.header && <Text caption>{q.header}</Text>}
          <Markdown text={q.text} />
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
