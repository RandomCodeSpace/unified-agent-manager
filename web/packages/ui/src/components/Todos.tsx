// The todo list the agents keep, read-only: the live list, opened from the status strip's todo
// button (see StatusLine); a turn's own rows sit with its activity (`TurnTodoCard`), live while
// it works, then as the turn left them. The whole list opens in a reader (`TodoReader`) beside its row: the count and
// the meter, then a section for each turn that added rows once the kept records are read, else for each stage. Dependencies are drawn as rails beside the rows (`Rails`). A
// row's title opens its detail. The owner changes the list by asking in the chat.

import { ArrowUpRight, Ban, Check, ChevronRight, Circle, CircleDot, RotateCw, type LucideIcon } from 'lucide-react';
import { DescriptionList, Row, RowLinks, SegmentMeter, type Description, Text } from '@nodaic/ui';
import { flushSync } from 'react-dom';
import { useRef, useState, type ReactNode } from 'react';
import { type Todo, type TodoCounts, type TodoHistory, type TodoStatus, type TurnTiming } from '../api';
import { cn } from '../lib/cn';
import {
  DONE_ROWS,
  METER_ROWS,
  changedTurns,
  firstLine,
  todoDetail,
  todoLinks,
  todoOrigins,
  todoWord,
  turnSections,
  turnTally,
  type RowDetail,
  type TodoLink,
  type TodoSection,
  type TurnOrigin,
  type TurnSection,
} from '../lib/todos';
import { clockTime } from './common';
import { SubagentTag, useActions, useScope } from './Subagents';
import { plural } from '../lib/plural';
import { Button } from './ui/button';
import { PanelSection } from './ui/panel';
import { AnchoredReader } from './ui/reader';

/** Each stage's colour, the same on every surface: its words, numbers and glyph and its meter segments (`METER_STATES`). */
const TONE: Record<TodoStatus, { text: string }> = {
  in_progress: { text: 'text-activity' },
  blocked: { text: 'text-warning' },
  pending: { text: 'text-muted' },
  done: { text: 'text-success' },
};

const GLYPH: Record<TodoStatus, LucideIcon> = { in_progress: CircleDot, blocked: Ban, pending: Circle, done: Check };

/** The tone of each stage's segment. */
const METER_STATES = [
  { value: 'in_progress', label: 'in progress', tone: 'info' },
  { value: 'blocked', label: 'blocked', tone: 'warning' },
  { value: 'pending', label: 'to do', tone: 'neutral' },
  { value: 'done', label: 'done', tone: 'success' },
] as const;

/** One short segment per row in its state's colour; the words beside it always say the same. */
export function TodoMeter({ statuses, className }: Readonly<{ statuses: readonly TodoStatus[]; className?: string }>) {
  return <SegmentMeter decorative data-todo-meter="" states={METER_STATES} items={statuses} className={className} />;
}

/** A stage's glyph in its colour, never a ring (the ring stays at the running step): `◉` in progress, `⊘` blocked, `○` to do, `✓` done. */
function TodoMark({ status, className = 'size-3.5' }: Readonly<{ status: TodoStatus; className?: string }>) {
  const Glyph = GLYPH[status];
  return (
    <Glyph
      aria-hidden="true"
      className={cn('shrink-0', TONE[status].text, className)}
      strokeWidth={status === 'done' ? 2.5 : undefined}
    />
  );
}

/** The subagent that first wrote a row: its identity dot, as on its row, and its name; a button that shows it once its name is known. */
function AgentTag({
  id,
  name,
  quiet = false,
}: Readonly<{
  id: string;
  name?: string;
  /** The dot alone on screen: the row's title already says the name. */ quiet?: boolean;
}>) {
  return (
    <span className="flex h-5 max-w-36 shrink-0 items-center text-caption text-muted pointer-coarse:h-7">
      <span className="sr-only">, by </span>
      {/* The tag's -mx-0.5 reaches 4px past the box; its cap must too, or its name is cut by them. */}
      <SubagentTag
        id={id}
        name={name || 'subagent'}
        still={!name}
        className="max-w-[calc(100%+--spacing(1))] self-stretch"
      >
        {quiet ? <span className="sr-only">{name}</span> : undefined}
      </SubagentTag>
    </span>
  );
}

const sameWords = (a: string, b?: string) => !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** One row: its stage's glyph, its title ("now" after the row the work is at, then how many times it was reopened), the blocked reason under it, the ledger's stamp under that, and the subagent that first wrote it. `waits` names the rows it waits on, for those who cannot see the rails. With `onToggle` the title is a button that opens the row's detail (`children`) under it. */
function TodoRow({
  todo,
  name,
  now = false,
  quietName = false,
  stamp,
  waits,
  open = false,
  onToggle,
  children,
}: Readonly<{
  todo: Todo;
  name?: string;
  now?: boolean;
  /** A name that repeats the title shows as the dot alone. */ quietName?: boolean;
  stamp?: ReactNode;
  waits?: string;
  open?: boolean;
  onToggle?: () => void;
  children?: ReactNode;
}>) {
  const words = (
    <>
      <span
        className={cn(
          'text-ui break-words',
          todo.status === 'done' ? 'text-muted' : todo.status === 'in_progress' ? 'font-medium text-ink' : 'text-body',
        )}
      >
        {todo.title}
        {now && <span className="ml-1.5 text-caption font-normal text-activity">now</span>}
        {!!todo.reopened && (
          <span className="ml-1.5 inline-flex items-center gap-0.5 align-[-1px] text-caption font-normal tabular-nums text-activity">
            <RotateCw aria-hidden="true" className="size-3" />
            <span aria-hidden="true">{todo.reopened}</span>
            <span className="sr-only">, reopened {todo.reopened === 1 ? 'once' : `${todo.reopened} times`}</span>
          </span>
        )}
      </span>
      {todo.status === 'blocked' && todo.note && (
        <span className="text-caption break-words text-warning">{todo.note}</span>
      )}
      {stamp && <span className="text-caption tabular-nums text-muted">{stamp}</span>}
    </>
  );
  return (
    <li data-row={todo.id} className="py-1">
      <div className="flex min-h-5 items-start gap-2 pointer-coarse:min-h-7">
        <span className="flex h-5 w-4 shrink-0 items-center justify-center pointer-coarse:h-7">
          <TodoMark status={todo.status} />
        </span>
        {onToggle ? (
          <Row
            size="tiny"
            wrap="all"
            foldPlace="none"
            highlighted={open}
            expanded={open}
            onExpandedChange={onToggle}
            className="-mx-1.5 -my-1 min-w-0 flex-1 pointer-coarse:-my-2"
          >
            <span className="flex flex-col pointer-coarse:py-2">{words}</span>
          </Row>
        ) : (
          <span className="flex min-w-0 flex-1 flex-col pointer-coarse:py-1">{words}</span>
        )}
        {todo.agent_id && <AgentTag id={todo.agent_id} name={name} quiet={quietName && sameWords(todo.title, name)} />}
        <span className="sr-only">
          , {todoWord(todo.status)}
          {waits && `, waits on ${waits}`}
        </span>
      </div>
      {open && children}
    </li>
  );
}

/** A dependency in a row's detail: its glyph and title, a button that opens that row's detail. */
function DetailLink({ todo, onRow }: Readonly<{ todo: Todo; onRow: (id: string) => void }>) {
  return (
    <li>
      <Row
        size="tiny"
        className="-mx-1.5"
        onClick={() => onRow(todo.id)}
        mark={<TodoMark status={todo.status} className="size-3" />}
      >
        <span className="block break-words whitespace-normal">{todo.title}</span>
        <span className="sr-only">, {todoWord(todo.status)}</span>
      </Row>
    </li>
  );
}

/** A row's detail, but for where its links lead. */
interface DetailParts {
  todo: Todo;
  detail: RowDetail;
  turn?: number;
  onTurn?: () => void;
  name?: string;
}

/**
 * A row's detail under it: its description (a blocked row's already stands under its title), the rows it
 * waits on and those waiting on it, each opening its own row, its history from the turn records,
 * and the way to the turn that added it and to the subagent that wrote it.
 */
function TodoDetail({
  todo,
  detail,
  turn,
  onTurn,
  name,
  onRow,
}: Readonly<DetailParts & { onRow: (id: string) => void }>) {
  const show = useActions()?.show;
  const note = todo.status !== 'blocked' && todo.note;
  const links = (todos: readonly Todo[]) => (
    <ul>
      {todos.map((t) => (
        <DetailLink key={t.id} todo={t} onRow={onRow} />
      ))}
    </ul>
  );
  const facts: Description[] = [];
  if (detail.waits.length) facts.push({ key: 'waits', label: 'Waits on', value: links(detail.waits) });
  if (detail.unblocks.length) facts.push({ key: 'unblocks', label: 'Unblocks', value: links(detail.unblocks) });
  if (detail.history.length)
    facts.push({
      key: 'history',
      label: 'History',
      value: (
        <span className="text-caption tabular-nums text-muted">
          {detail.history.map((s, i) => (
            <span key={i}>
              {i > 0 && ' · '}
              <span className="text-body">{s.word}</span>
              {s.at && ` ${clockTime(s.at)}`}
            </span>
          ))}
        </span>
      ),
    });
  return (
    <div className="mt-1 mb-1.5 ml-6 flex flex-col gap-1.5">
      {note && <p className="text-caption break-words text-body">{note}</p>}
      {facts.length > 0 && <DescriptionList compact items={facts} />}
      {(onTurn || (todo.agent_id && name && show)) && (
        <div className="flex flex-wrap gap-x-3 text-caption">
          {onTurn && (
            <Button variant="link" tone="info" quiet onClick={onTurn}>
              {turn ? `Go to turn ${turn}` : 'Go to turn'}
              <ArrowUpRight aria-hidden="true" className="inline" />
            </Button>
          )}
          {todo.agent_id && name && show && (
            <Button variant="link" tone="info" quiet onClick={() => show(todo.agent_id!)}>
              {`Open ${name}`}
              <ChevronRight aria-hidden="true" className="inline" />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** A dependency's colour: a loop in the accent, a blocked row's wait in the warning tone, any other link quiet. */
const LINK_TONE = { loop: 'info', wait: 'warning', link: 'neutral' } as const;

/** The dependencies among `todos` as lines beside their rows, across whatever stands between them (the section heads). */
function Rails({
  todos,
  links,
  children,
}: Readonly<{ todos: readonly Todo[]; links: readonly TodoLink[]; children: ReactNode }>) {
  return (
    <RowLinks
      rings={false}
      rows={todos.map((t) => t.id)}
      links={links.map(({ from, to, kind }) => ({ from, to, tone: LINK_TONE[kind] }))}
    >
      {children}
    </RowLinks>
  );
}

/** Where a reader opens, and its name. */
export interface ReaderPlace {
  id: string;
  open: boolean;
  anchor: HTMLElement | null;
  title: string;
  onClose: () => void;
  onClosed: () => void;
}

/** What a reader shows: the rows the meter draws, the counts, the facts line, the sections, the rows in the list's own order the rails need when some wait on others (`rows`), the row the work is at (`now`, the live list), the foot's words and each row's subagent name. The history has words of its own for the count (`right`), and stamps each row. With the Thread's kept records (`history`) and its `timings`, the rows group by the turn that added them. */
export interface ReaderParts {
  todos: readonly Todo[];
  counts: TodoCounts;
  facts: string[];
  sections: TodoSection[];
  rows?: readonly Todo[];
  now?: string;
  foot: string;
  name: (todo: Todo) => string | undefined;
  right?: string;
  stamp?: (todo: Todo) => ReactNode;
  history?: TodoHistory | null;
  timings?: readonly TurnTiming[];
  /** The kept records are still being read: the list waits for them, so it opens grouped once instead of by stage first. */ pending?: boolean;
  /** The row whose detail is open as the reader opens (the work column's row that opened it). */ open?: string;
}

/** One stage's section; Done shows its newest `DONE_ROWS` rows until "Show all". */
function StageSection({ section, row }: Readonly<{ section: TodoSection; row: (todo: Todo) => ReactNode }>) {
  const [all, setAll] = useState(false);
  const capped = section.status === 'done' && section.todos.length > DONE_ROWS;
  const rows = capped && !all ? section.todos.slice(0, DONE_ROWS) : section.todos;
  return (
    <PanelSection
      label={section.label}
      icon={
        <span className="flex w-4 shrink-0 justify-center">
          <TodoMark status={section.status} className="size-3" />
        </span>
      }
      meta={<span className={cn('tabular-nums', TONE[section.status].text)}>{section.todos.length}</span>}
    >
      <ul>{rows.map(row)}</ul>
      {capped && (
        <Button
          size="sm"
          variant="subtle"
          className="w-full justify-start"
          tone="neutral"
          onClick={() => setAll((a) => !a)}
        >
          {all ? 'Show fewer' : `Show all ${section.todos.length}`}
        </Button>
      )}
    </PanelSection>
  );
}

/** A turn section's name: "Turn 3 · 3:30 PM", from its timing's start (else its record's end). */
function turnLabel(s: TurnSection): string {
  const at = s.timing?.started_at ?? s.record?.ended_at;
  return [s.turn ? `Turn ${s.turn}` : 'Latest turn', at ? clockTime(at) : ''].filter(Boolean).join(' · ');
}

/**
 * One turn's section: "Turn 3 · 3:30 PM" with its tally at the end, the first line of the prompt
 * that started it and "Go to turn", then the rows it added. A turn whose rows are all done folds to
 * one line that opens it.
 */
function TurnSectionView({
  section,
  prompt,
  onTurn,
  unfolded,
  onFold,
  row,
}: Readonly<{
  section: TurnSection;
  prompt?: string;
  onTurn?: () => void;
  unfolded: boolean;
  onFold: () => void;
  row: (todo: Todo) => ReactNode;
}>) {
  const label = turnLabel(section);
  const tally = turnTally(section);
  const quote = prompt && <span className="min-w-0 truncate text-body">{`“${prompt}”`}</span>;
  if (section.folded) {
    return (
      <section aria-label={label} className="flex min-w-0 flex-col gap-1.5">
        <Row size="tiny" className="-mx-1.5" expanded={unfolded} onExpandedChange={onFold}>
          <span className="flex min-w-0 items-center gap-2 text-caption text-muted">
            <Text as="span" size="xs" tone="neutral" strong className="shrink-0">
              {label}
            </Text>{' '}
            <span className="shrink-0 tabular-nums">{tally}</span> {!unfolded && quote}
          </span>
        </Row>
        {unfolded && (
          <>
            {(quote || onTurn) && <TurnPrompt quote={quote} onTurn={onTurn} />}
            <ul>{section.todos.map(row)}</ul>
          </>
        )}
      </section>
    );
  }
  return (
    <PanelSection label={label} action={<span className="shrink-0 text-caption tabular-nums text-muted">{tally}</span>}>
      {(quote || onTurn) && <TurnPrompt quote={quote} onTurn={onTurn} />}
      <ul>{section.todos.map(row)}</ul>
    </PanelSection>
  );
}

function TurnPrompt({ quote, onTurn }: Readonly<{ quote: ReactNode; onTurn?: () => void }>) {
  return (
    <p className="-mt-1 flex min-w-0 items-center gap-3 text-caption">
      {quote}
      <span className="flex-1" />
      {onTurn && (
        <Button variant="link" tone="info" quiet className="shrink-0" onClick={onTurn}>
          Go to turn
          <ArrowUpRight aria-hidden="true" className="inline" />
        </Button>
      )}
    </p>
  );
}

/**
 * The list in its reader: the count, the facts and the meter, then the sections, each row
 * with the subagent that wrote it. With the kept records the sections are the turns that added the
 * rows, newest first, and any dependencies among the rows shown run in one gutter across them.
 * Without them the sections are the stages; when open rows wait on others, the open rows show as
 * one list on rails (by stage, newest first) and Done stays its own section below. A row's title
 * opens its detail under it, one row at a time.
 */
export function TodoReader({ parts, title, onClose, ...reader }: Readonly<{ parts: ReaderParts } & ReaderPlace>) {
  const { done = 0, total = 0 } = parts.counts;
  const actions = useActions();
  const messages = useScope((d) => d.messages);
  const body = useRef<HTMLDivElement>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  const [openRow, setOpenRow] = useState<string | null>(parts.open ?? null);
  const origin = parts.history ? todoOrigins(parts.history, parts.timings ?? []) : null;
  const turns = origin
    ? turnSections(
        parts.sections.flatMap((s) => s.todos),
        origin,
      )
    : null;
  const open = parts.sections.filter((s) => s.status !== 'done');
  const openRows = open.flatMap((s) => s.todos);
  // The turn holding the row the reader opened on shows unfolded.
  const [pinned, setPinned] = useState(!!parts.open);
  const opens = (s: TurnSection) =>
    unfolded.has(s.key) || (pinned && !!parts.open && s.todos.some((t) => t.id === parts.open));
  const shownTurns = turns?.filter((s) => !s.folded || opens(s));
  // Rails link open rows only, as the stages do: a wait on a done row is met.
  const railRows = shownTurns?.flatMap((s) => s.todos.filter((t) => t.status !== 'done')) ?? openRows;
  const rails = parts.rows ? todoLinks(railRows) : null;
  // The turns that changed the list, as the strip counts them; not the sections drawn, which group the rows on screen.
  const changed = changedTurns(parts.timings).length;
  const facts = [
    ...parts.facts,
    turns && !parts.right && changed ? plural(changed, 'turn') : '',
    rails?.loops ? (rails.loops === 1 ? '1 loop' : `${rails.loops} loops`) : '',
  ].filter(Boolean);
  const all = parts.rows ?? parts.todos;
  const titles = new Map(rails ? railRows.map((t) => [t.id, t.title]) : []);
  const goTo = (o: TurnOrigin) => {
    const user = o.timing?.user_item_id;
    return user && actions
      ? () => {
          onClose();
          actions.jumpToReply(user);
        }
      : undefined;
  };
  const openTo = (id: string) => {
    const key = origin?.(id).key;
    // The row may sit in a folded turn: it renders before it takes the focus.
    flushSync(() => {
      if (key !== undefined) setUnfolded((u) => (u.has(key) ? u : new Set(u).add(key)));
      setOpenRow(id);
    });
    body.current?.querySelector<HTMLElement>(`li[data-row="${CSS.escape(id)}"] button[aria-expanded]`)?.focus();
  };
  /** A row's detail, but for where its links lead (`onRow`). */
  const detailOf = (todo: Todo): DetailParts => {
    const o = origin?.(todo.id);
    return {
      todo,
      detail: todoDetail(todo, all, parts.history),
      turn: o?.turn,
      onTurn: o && goTo(o),
      name: todo.agent_id ? parts.name(todo) : undefined,
    };
  };
  const row = (todo: Todo) => {
    const name = todo.agent_id ? parts.name(todo) : undefined;
    return (
      <TodoRow
        key={todo.id}
        todo={todo}
        now={todo.id === parts.now && todo.status === 'in_progress'}
        name={name}
        quietName
        stamp={parts.stamp?.(todo)}
        waits={
          titles.has(todo.id)
            ? todo.depends_on
                ?.map((id) => titles.get(id))
                .filter(Boolean)
                .join(', ')
            : undefined
        }
        open={openRow === todo.id}
        onToggle={() => setOpenRow((r) => (r === todo.id ? null : todo.id))}
      >
        <TodoDetail {...detailOf(todo)} onRow={openTo} />
      </TodoRow>
    );
  };
  const prompt = (s: TurnSection) =>
    firstLine(messages?.find((m) => m.id === s.timing?.user_item_id)?.text) ?? firstLine(s.record?.prompt);
  const turnList = turns?.map((s) => (
    <TurnSectionView
      key={s.key}
      section={s}
      prompt={prompt(s)}
      onTurn={goTo(s)}
      unfolded={opens(s)}
      onFold={() => {
        const was = opens(s);
        setPinned(false);
        setUnfolded((u) => {
          const next = new Set(u);
          if (was) next.delete(s.key);
          else next.add(s.key);
          return next;
        });
      }}
      row={row}
    />
  ));
  return (
    <AnchoredReader
      {...reader}
      title={title}
      aside={
        parts.right ?? (
          <>
            {total <= METER_ROWS && parts.todos.length === total && (
              <TodoMeter statuses={parts.todos.map((t) => t.status)} />
            )}
            <span className="shrink-0 tabular-nums">
              <span className="text-body">{done} done</span> of {total}
            </span>
          </>
        )
      }
      description={facts.length > 0 ? facts.join(' · ') : undefined}
      hints={[{ keys: 'Esc', label: 'close' }]}
      actions={<p className="self-center text-caption text-muted max-sm:mr-auto">{parts.foot}</p>}
      className="sm:w-[440px]"
      onClose={onClose}
    >
      <div ref={body} className="flex flex-col gap-3">
        {parts.pending ? null : turnList ? (
          rails ? (
            <Rails todos={railRows} links={rails.links}>
              <div className="flex flex-col gap-3">{turnList}</div>
            </Rails>
          ) : (
            turnList
          )
        ) : (
          <>
            {rails && (
              <Rails todos={openRows} links={rails.links}>
                <ul>{openRows.map(row)}</ul>
              </Rails>
            )}
            {(rails ? parts.sections.filter((s) => s.status === 'done') : parts.sections).map((section) => (
              <StageSection key={section.status} section={section} row={row} />
            ))}
          </>
        )}
      </div>
    </AnchoredReader>
  );
}
