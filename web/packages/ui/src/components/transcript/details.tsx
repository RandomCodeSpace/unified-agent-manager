// What an entry or a step of the conversation opens. Nodaic asks for it only while the entry is open and near the reader.
import { useText } from '@nodaic/ui';
import { ChevronRight } from 'lucide-react';
import { createContext, use, useContext, type ReactNode } from 'react';
import type { Item, TurnReceipts, TurnTiming } from '../../api';
import { cn } from '../../lib/cn';
import { useItemText } from '../../lib/growing';
import { plural } from '../../lib/plural';
import { checkReceipt } from '../../lib/receipts';
import type { TurnView } from '../../lib/transcript/views';
import { openCall } from '../../lib/turnState';
import { asideTurnOf, type Entries } from '../../state/entries';
import type { EntrySource } from '../../state/entryNews';
import { AsideChip } from '../AskAside';
import { CodeBlock, Markdown, SessionContext } from '../common';
import { BodyNotice, useItemBody } from '../Details';
import { TurnStrip } from '../GitLabStrip';
import { NoRecord, Receipts } from '../Receipts';
import { useReferenceLedger } from '../References';
import { SubagentChip, useActions, useLocateItem } from '../Subagents';
import { TurnWaybill } from '../TurnWaybill';
import { Button } from '../ui/button';
import { Contained } from '../VisualBoundary';
import { ChildCard } from './childThread';
import { QuestionDetail } from './question';
import { NativeEdits, ToolDetails, ToolImages, toolProgress } from './tools';
import { TurnFacts } from './turnFacts';

/** What the open entries of one conversation read of it. */
export interface TalkFacts {
  source: Entries['source'];
  claims: ReadonlyMap<string, TurnReceipts>;
}
export const TalkContext = createContext<TalkFacts>({ source: () => undefined, claims: new Map() });

export function Detail({ id }: Readonly<{ id: string }>) {
  const source = use(TalkContext).source(id);
  return (
    source && (
      <Contained what="This part" of={source}>
        <DetailOf id={id} source={source} />
      </Contained>
    )
  );
}

function DetailOf({ id, source }: Readonly<{ id: string; source: EntrySource }>): ReactNode {
  switch (source.kind) {
    case 'thought':
    case 'call':
      return <ItemDetail source={source} />;
    case 'asked':
      return <QuestionDetail asked={source.asked} />;
    case 'words':
      if (!source.text) return null;
      if (source.code) return <CodeBlock title={source.code} code={source.text} />;
      if (source.plain) return <Exact text={source.text} />;
      return <Markdown text={source.text} />;
    case 'thread':
      return <ChildCard thread={source.thread} />;
    case 'agent':
      return <SubagentChip subagents={[source.agent]} calls={1} reply={source.agent.id} />;
    case 'part':
      return (
        <>
          {source.head && <DetailOf id={id} source={source.head} />}
          <TurnDetail id={id} view={source.view} timing={source.view.turn.timing} inner />
        </>
      );
    case 'turn': {
      const { block, views, ending } = source;
      const { away, timing } = block;
      const view = views.at(-1)!;
      if (views.length + away.length === 1)
        return <TurnDetail id={id} view={view} timing={timing} failure={ending?.detail} />;
      return (
        <Facts>
          {ending?.detail && <Exact text={ending.detail} />}
          {!block.runs && timing?.output_tokens ? <TurnWaybill timing={timing} /> : null}
          {away.length > 0 && <p>{`${plural(away.length, 'more turn')} not loaded yet.`}</p>}
        </Facts>
      );
    }
    default:
      return null;
  }
}

/** Words that are no Markdown. */
const Exact = ({ text }: Readonly<{ text: string }>) => <p className="break-words whitespace-pre-wrap">{text}</p>;
const Facts = ({ children }: Readonly<{ children: ReactNode }>) => (
  <div data-turn-details="" className="flex flex-col gap-2 text-caption text-muted empty:hidden">
    {children}
  </div>
);

/** A ghost Button in the details: its words start where the lines above and below it start. */
const LINE_BUTTON = { variant: 'ghost', size: 'xs', flush: true, className: 'min-w-0' } as const;

/**
 * What one turn left (DESIGN.md turn end): its time and tokens, its last check, the todos, its subagents, the items that its
 * reply cites, the GitLab items it touched, its side questions, and the claims that the record does not show.
 */
function TurnDetail({
  id,
  view,
  timing,
  failure,
  inner = false,
}: Readonly<{
  id: string;
  view: TurnView;
  timing?: TurnTiming;
  /** What the provider said of a turn that failed. */ failure?: string;
  /** One turn in the steps of its block, whose line has the time of the end. */ inner?: boolean;
}>) {
  const { turn, steps, working, gitlab } = view;
  const { entries, end, lastReply, spawned, key } = turn;
  const sessionId = useContext(SessionContext) ?? '';
  const claims = use(TalkContext).claims.get(end ? (lastReply?.id ?? '') : '');
  const locate = useLocateItem();
  const openPage = useActions()?.open;
  const ledger = useReferenceLedger(id, sessionId, end && !steps.agent ? lastReply?.id : undefined);
  const main = !working && !steps.agent;
  // The todo list the turn left, once it changed one: the work column shows its rows.
  const todo = main && timing?.todo?.total ? timing.todo : undefined;
  const check = main && end ? checkReceipt(entries.flatMap(({ item }) => item ?? [])) : null;
  // A failed test run a contradicted claim already stamps is said once, by the stamp, which opens it too.
  const stamped = check?.tone === 'error' && claims?.contradicted.some((stamp) => stamp.item_id === check.id);
  const asideTurn = asideTurnOf(view);
  return (
    <Facts>
      {failure && <Exact text={failure} />}
      <TurnFacts
        timing={working ? undefined : timing}
        at={working || inner ? undefined : (turn.timing?.ended_at ?? end?.at)}
        entries={entries}
        agent={!!steps.agent}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-1 empty:hidden">
        {check && !stamped && (
          <Button
            {...LINE_BUTTON}
            tone={check.tone === 'error' ? 'danger' : check.tone === 'muted' ? 'neutral' : check.tone}
            onClick={locate ? () => void locate(check.id) : undefined}
            aria-label={`${check.text}. Show the command`}
          >
            {check.text}
          </Button>
        )}
        {todo && openPage && (
          <Button
            {...LINE_BUTTON}
            tone="neutral"
            onClick={() => openPage({ kind: 'todos', turn: timing!.id })}
            aria-label={`Todos ${todo.done ?? 0} of ${todo.total} done in this turn. Show them`}
          >
            {`Todos ${todo.done ?? 0} of ${todo.total}`}
          </Button>
        )}
        {spawned.length > 0 && <SubagentChip subagents={spawned} calls={turn.calls ?? spawned.length} reply={key} />}
        {ledger.summary && (
          <Button
            {...LINE_BUTTON}
            data-turn-references=""
            aria-expanded={ledger.open}
            aria-controls={ledger.opened ? ledger.listId : undefined}
            title={ledger.summary}
            aria-label={`${ledger.summary.replaceAll(' · ', ', ')}. Show the references this reply cites`}
            tone="neutral"
            onClick={ledger.toggle}
          >
            <span className="min-w-0 truncate">{ledger.summary}</span>
            <ChevronRight
              aria-hidden="true"
              className={cn('size-3 shrink-0 text-faint', ledger.open && 'rotate-z-90')}
            />
          </Button>
        )}
        {end && gitlab && <TurnStrip items={gitlab} />}
        {asideTurn && <AsideChip task={sessionId} turn={asideTurn} />}
      </div>
      {ledger.list}
      {claims && <Receipts stamps={claims.contradicted} />}
      {claims && claims.unrecorded.length > 0 && <NoRecord stamps={claims.unrecorded} className="-mx-1.5" />}
    </Facts>
  );
}

/** The words of a thought. `own`: its body came apart from the item, so the page's texts do not have it. */
function ThoughtText({ item, own, streaming }: Readonly<{ item: Item; own: boolean; streaming: boolean }>) {
  const growing = useItemText(item);
  const { text } = useText(own ? (item.text ?? '') : growing);
  return <Markdown text={text} quiet streaming={streaming} />;
}

/** The body of a call or of a thought, which is read when the entry opens. */
function ItemDetail({ source }: Readonly<{ source: Extract<EntrySource, { kind: 'call' | 'thought' }> }>) {
  const { item } = source;
  const sessionId = useContext(SessionContext);
  const { item: full, body, attach, retry } = useItemBody(item, true);
  const running = source.kind === 'call' && source.live && openCall(item.tool?.status);
  return (
    <div ref={attach} className="flex flex-col gap-2">
      <BodyNotice body={body} retry={retry} />
      {source.kind === 'thought' ? (
        full && <ThoughtText item={full} own={!!body} streaming={source.streaming} />
      ) : (
        <>
          {running && toolProgress(item.tool)}
          {item.tool?.edit_event_id && <NativeEdits item={item} />}
          {(item.images?.length || item.images_note) && <ToolImages item={item} sessionId={sessionId} />}
          {full && <ToolDetails item={full} />}
        </>
      )}
    </div>
  );
}
