import { useApi } from '../ApiContext';
import { flushSync } from 'react-dom';
import { HistoryAnchor, historyRow, placeOf, showPlace, type Place } from './HistoryAnchor';
import { windowInteractions } from '../lib/transcript';
import { BodyNotice, useDetailAgent, useItemBody } from './Details';
import { ArrowLeft, Check, ChevronDown, Copy, CornerUpLeft, Square, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  describeError,
  modelName,
  readOnly,
  type Fusion,
  type FusionPhase,
  type Interaction,
  type Item,
  type Subagent,
  type SubagentStatus,
} from '../api';
import { fusionLevel, fusionStep, phaseCaption, phaseStatus, reviews } from '../lib/fusion';
import { useCopied } from '../lib/clipboard';
import { cn } from '../lib/cn';
import { historyPage } from '../lib/historyArchive';
import { formatCount } from '../lib/cost';
import { FLASH_MS } from './ui/collapse';
import {
  commandRunning,
  countSubagents,
  families,
  inFilter,
  indexGroups,
  matches,
  ms,
  subagentName,
  subagentNoun,
  type BackgroundCommand,
  type FollowUp,
  type IndexFilter,
} from '../lib/subagents';
import type { AgentTranscript } from '../state';
import { useFileHintItems } from './FileReferences';
import { Markdown, Note, Skeleton, Spinner, useApp } from './common';
import { AgentItems } from './Transcript';
import { LiveNowContext, agentNow } from './transcript/liveLine';
import { Button, rowClass } from './ui/button';
import { Input } from './ui/input';
import { PanelFoot, PanelHead, PanelSection } from './ui/panel';
import { AnchoredReader } from './ui/reader';
import { Tip } from './ui/tooltip';
import { ToolText } from './ui/uam';
import { Key } from './InlinePicker';
import {
  CommandRow,
  Counts,
  FollowUpRow,
  FusionPhaseRow,
  NO_COMMANDS,
  NOT_STOPPING,
  STATUS_LABEL,
  SubagentMark,
  SubagentRow,
  Took,
  clock,
  needsYou,
  rowSummary,
  sameText,
  useActions,
  useScope,
  type Seek,
  type SheetTo,
  type StopState,
  type TaskInfo,
} from './Subagents';

/** Distance from the bottom, in px, under which the view counts as "at the bottom". */
const BOTTOM_SLACK = 32;
const NO_ITEMS: Item[] = [];

/** The place each subagent's transcript was left at, by Thread and subagent, for the life of the page. One left where it opens has none. */
const places = new Map<string, Place>();

/** Whether the view is within reach (two screens, 200px to 1000px) of the window's `direction` edge. */
function nearEdge(el: HTMLElement, direction: 'older' | 'newer'): boolean {
  const rect = el.querySelector('[data-history-window]')?.getBoundingClientRect();
  const edge = el.getBoundingClientRect();
  let distance: number;
  if (direction === 'older') distance = rect ? edge.top - rect.top : el.scrollTop;
  else distance = rect ? rect.bottom - edge.bottom : el.scrollHeight - el.scrollTop - el.clientHeight;
  return distance < Math.min(1000, Math.max(200, el.clientHeight * 2));
}

/**
 * A Fusion phase's reader (DESIGN.md subagent sheet), beside the list like a subagent's: its state, the
 * phase and model, the route's level and how long, how many tokens and AI units it took; then a
 * reviewer's verdict, feedback and the defect it found, or that a working phase's thinking, messages and
 * steps are the conversation's; "Show in conversation" jumps to its turn (`turn`, the group's key).
 */
function FusionPhaseReader({
  fusion,
  phase: p,
  turn,
  row,
  sheet,
  open,
  onClose,
  onClosed,
  onBack,
}: Readonly<{
  fusion: Fusion;
  phase: FusionPhase;
  turn: string;
  row: HTMLElement;
  sheet: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  onBack: () => void;
}>) {
  const actions = useActions();
  const provider = useScope((d) => d.task.provider) ?? '';
  const { meta } = useApp();
  const heading = useRef<HTMLHeadingElement>(null);
  const leaving = useRef(false);
  if (!actions) return null;
  const status = phaseStatus(p);
  const step = fusionStep(p.kind);
  const name = p.model ? `${step} · ${modelName(meta, provider, p.model)}` : step;
  const units = p.nano_aiu ? `${(p.nano_aiu / 1e9).toFixed(2)} AI units` : '';
  const facts = [
    status ? STATUS_LABEL[status] : 'Planned',
    `${fusionLevel(fusion.level)} ${step.toLowerCase()}`,
    p.effort,
    p.tokens ? `${formatCount(p.tokens)} tokens` : '',
    units,
  ]
    .filter(Boolean)
    .join(' · ');
  let outcome: ReactNode;
  if (p.status === 'failed') outcome = <p className="text-ui text-error">{p.note || 'Failed.'}</p>;
  else if (!status) outcome = <Note>{phaseCaption(p)}.</Note>;
  else if (!reviews(p)) outcome = <Note>Its thinking, messages and steps are the conversation's.</Note>;
  else if (p.status === 'running') outcome = <p className="text-ui text-body">Reviewing the draft…</p>;
  else
    outcome = (
      <div className="flex flex-col gap-2 text-ui text-body">
        <p className="font-medium text-ink">{phaseCaption({ ...p, note: undefined })}</p>
        {p.note && <Markdown uam text={p.note} />}
        {p.defect && (
          <p>
            <span className="font-medium text-ink">Defect: </span>
            {p.defect}
          </p>
        )}
      </div>
    );
  const content = (close: ReactNode, lead?: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHead className={cn('gap-1 pt-2 pr-3 pb-2', lead ? 'pl-2' : 'pl-4')}>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          {lead}
          <span className="flex size-4 shrink-0 items-center justify-center">
            {status && <SubagentMark status={status} />}
          </span>
          <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title text-ink outline-hidden">
            {name}
          </h2>
          {close}
        </div>
        <p
          className={cn('flex items-center gap-1 text-caption tabular-nums text-muted', lead ? 'pl-[3.75rem]' : 'pl-6')}
        >
          {facts}
          {status && p.started_at && (
            <>
              <span aria-hidden="true">·</span>
              <Took subagent={{ status, started_at: p.started_at, ended_at: p.ended_at }} className="text-caption" />
            </>
          )}
        </p>
      </PanelHead>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-3 [overflow-wrap:anywhere]">
        {outcome}
        {fusion.hint && <p className="pt-3 text-caption text-muted">{fusion.hint}</p>}
      </div>
      {turn && (
        <div className="flex shrink-0 items-center gap-2 px-4 pb-3">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              leaving.current = true;
              actions.jumpToReply(turn);
            }}
          >
            Show in conversation
          </Button>
        </div>
      )}
    </div>
  );
  return (
    <ListReader
      label={name}
      row={row}
      sheet={sheet}
      open={open}
      heading={heading}
      leaving={leaving}
      onClose={onClose}
      onClosed={onClosed}
      onBack={onBack}
    >
      {content}
    </ListReader>
  );
}

/** The kinds of row the list holds; a chip shows only one kind, and pressed again all. */
type RowKind = 'all' | 'fusion' | 'subagents' | 'commands';
const KINDS: { key: Exclude<RowKind, 'all'>; label: string }[] = [
  { key: 'fusion', label: 'Fusion' },
  { key: 'subagents', label: 'Subagents' },
  { key: 'commands', label: 'Commands' },
];
const NO_FUSIONS: readonly Fusion[] = [];
/** A Fusion turn's key in the list: its route's ID, else when it routed. */
const fusionKey = (f: Fusion) => f.id ?? f.started_at ?? '';
/** A phase's and a command's state as the status filters and counts read a subagent's; a planned phase has none. */
const phaseState = (p: FusionPhase) => {
  const status = phaseStatus(p);
  return status ? [{ status }] : [];
};
const commandState = (c: BackgroundCommand) => ({
  status: commandRunning(c) ? ('running' as const) : (c.status as SubagentStatus),
});

const FILTERS: { key: IndexFilter; label: string; tone: string }[] = [
  { key: 'running', label: 'Running', tone: 'text-activity' },
  { key: 'failed', label: 'Failed', tone: 'text-error' },
  { key: 'done', label: 'Done', tone: 'text-body' },
  { key: 'stopped', label: 'Stopped', tone: 'text-muted' },
  { key: 'all', label: 'All', tone: 'text-body' },
];
/** An older message's group shows this many rows before "N more · Show all"; one with a row more shows them all. */
const GROUP_ROWS = 3;
/** A filter chip: a ghost `xs` Button in a capsule; pressed is the ghost's own `aria-pressed` fill. */
const CHIP = 'rounded-full px-2 font-normal tabular-nums pointer-coarse:min-h-11';

/**
 * The strip sheet's Subagents tab (DESIGN.md subagent sheet): the list, the index of the Thread's
 * subagents, in the one fixed box. `to` is where it opened. The list: search, status chips, and the
 * subagents grouped by the message that started their reply, newest first, each with its clock and
 * Jump; older messages show three rows, then "N more · Show all"; then the ones not placed and the
 * older ones from the record. Opened from a reply's chip it shows that reply's group alone, until
 * "From <time> ×" lifts the filter. It opens with focus on the first row. A row opens the subagent's
 * reader beside the sheet, or in the list's place where there is no room beside it (SubagentReader); its
 * "Open as conversation" shows it in the Conversation pane.
 */
export function SubagentSheetBody({
  to,
  error,
  phone,
}: Readonly<{ to: SheetTo | null; error?: string; phone: boolean }>) {
  const actions = useActions();
  const input = useRef<HTMLInputElement>(null);
  const taskId = useScope((d) => d.task.id);
  const subagents = useScope((d) => d.subagents);
  const before = useScope((d) => d.subagentsBefore);
  const outline = useScope((d) => d.outline);
  const messages = useScope((d) => d.messages);
  const summaries = useScope((d) => d.summaries);
  const tones = useScope((d) => d.replies.tones);
  const turns = useScope((d) => d.replies.turns);
  const follow = useScope((d) => d.follow);
  const interactions = useScope((d) => d.task.interactions);
  const confirming = useScope((d) => d.confirming);
  const provider = useScope((d) => d.task.provider) ?? '';
  const background = useScope((d) => d.background) ?? NO_COMMANDS;
  const live = useScope((d) => d.fusion);
  const api = useApi();
  const { meta } = useApp();
  // Fusion's recorded turns, read again when the live one ends: it is recorded then.
  const [recorded, setRecorded] = useState<readonly Fusion[]>(NO_FUSIONS);
  const liveId = live?.id;
  useEffect(() => {
    if (!taskId) return;
    const stop = new AbortController();
    api.fusionTurns(taskId, stop.signal).then(
      (r) => setRecorded(r.turns),
      () => {},
    );
    return () => stop.abort();
  }, [api, taskId, liveId]);
  const fusions = useMemo(
    () => [...recorded.filter((f) => f.id !== liveId), ...(live ? [live] : [])],
    [recorded, live, liveId],
  );
  const [query, setQuery] = useState('');
  // Null until a chip is pressed: Running while any runs, else All.
  const [picked, setFilter] = useState<IndexFilter | null>(null);
  const [kind, setKind] = useState<RowKind>('all');
  const [reply, setReply] = useState(to?.reply ?? null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const list = useRef<HTMLDivElement>(null);
  // The row whose reader is open (`row` takes the focus back) and the sheet it opens beside, null when
  // the room left of the sheet is too narrow (or on a phone): then it reads in the list's place. Kept through its exit, then dropped.
  // A Fusion phase's reader names its turn by the route's ID (or start) and its place in the plan.
  const [peek, setPeek] = useState<{
    id: string;
    phase?: { fusion: string; at: number; turn: string };
    row: HTMLElement;
    sheet: HTMLElement | null;
    open: boolean;
  } | null>(null);
  const beside = useCallback(
    (row: HTMLElement) => {
      const sheet = phone ? null : row.closest<HTMLElement>('[data-popup]');
      return sheet && sheet.getBoundingClientRect().left >= READER_ROOM ? sheet : null;
    },
    [phone],
  );
  const openPeek = useCallback(
    (s: Subagent, row: HTMLElement) => setPeek({ id: s.id, row, sheet: beside(row), open: true }),
    [beside],
  );
  const groups = useMemo(
    () =>
      outline && messages && subagents
        ? indexGroups(outline, messages, subagents, follow, { commands: background, fusions })
        : [],
    [outline, messages, subagents, follow, background, fusions],
  );
  if (!taskId || !subagents || !summaries || !tones || !turns || !actions || !interactions) return null;
  const peeked = peek && !peek.phase ? subagents.find((s) => s.id === peek.id) : undefined;
  const peekedFusion = peek?.phase && fusions.find((f) => fusionKey(f) === peek.phase!.fusion);
  const peekedPhase = peekedFusion?.phases[peek!.phase!.at];
  const inline = !!(peek && (peeked || peekedPhase) && !peek.sheet);
  // Back from the reader in the list's place: the list returns and its row takes the focus.
  const back = () => {
    const row = peek?.row;
    flushSync(() => setPeek(null));
    row?.focus();
  };
  const pool = reply === null ? groups : groups.filter((g) => g.key === reply);
  const all = pool.flatMap((g) => g.subagents);
  const hit = (s: Subagent) => !query || matches(s, rowSummary(summaries, s, interactions), query);
  const q = query.trim().toLowerCase();
  const says = (...parts: (string | undefined)[]) => !q || parts.join(' ').toLowerCase().includes(q);
  // The chips and the groups count what the search finds.
  const found = new Set(all.filter(hit));
  const foundPhases = new Set(
    pool
      .flatMap((g) => g.fusions.flatMap((f) => f.phases))
      .filter((p) =>
        says(fusionStep(p.kind), p.model && modelName(meta, provider, p.model), p.effort, phaseCaption(p)),
      ),
  );
  const foundCommands = new Set(pool.flatMap((g) => g.commands).filter((x) => says(x.command, x.description)));
  const kinds: Record<RowKind, number> = {
    all: found.size + foundPhases.size + foundCommands.size,
    fusion: foundPhases.size,
    subagents: found.size,
    commands: foundCommands.size,
  };
  // Kind chips only where the list holds more than one kind.
  const mixed = [kinds.fusion, kinds.subagents, kinds.commands].filter(Boolean).length > 1;
  const showsKind = (k: RowKind) => kind === 'all' || kind === k;
  const c = countSubagents([
    ...(showsKind('subagents') ? found : []),
    ...(showsKind('fusion') ? [...foundPhases].flatMap(phaseState) : []),
    ...(showsKind('commands') ? [...foundCommands].map(commandState) : []),
  ]);
  const planned = showsKind('fusion') ? [...foundPhases].filter((p) => !phaseStatus(p)).length : 0;
  const counts: Record<IndexFilter, number> = {
    all: c.total + planned,
    running: c.running,
    failed: c.failed,
    done: c.done,
    stopped: c.stopped,
  };
  const filter = picked ?? (counts.running ? 'running' : 'all');
  const shown = pool
    .flatMap((g) => {
      const matched = showsKind('subagents') ? g.subagents.filter((s) => inFilter(s, filter) && found.has(s)) : [];
      // Each under the one that spawned it, running first, as in the conversation.
      const rows = families(matched).flatMap((f) => f.rows);
      const refs = showsKind('subagents') ? g.refs.filter((f) => inFilter(f.subagent, filter) && hit(f.subagent)) : [];
      const phases = showsKind('fusion')
        ? g.fusions.flatMap((f) =>
            f.phases.flatMap((p, at) =>
              foundPhases.has(p) && (filter === 'all' || phaseState(p).some((x) => inFilter(x, filter)))
                ? [{ fusion: f, phase: p, at }]
                : [],
            ),
          )
        : [];
      const cmds = showsKind('commands')
        ? g.commands.filter((x) => foundCommands.has(x) && inFilter(commandState(x), filter))
        : [];
      return rows.length || refs.length || phases.length || cmds.length
        ? [{ ...g, matched, rows, refs, phases, cmds }]
        : [];
    })
    // Caps defer: the newest message shown (after the search and filters) shows all its rows, older ones three until "Show all".
    .map((g, at) => ({
      ...g,
      cap:
        reply !== null || at === 0 || g.rows.length <= GROUP_ROWS + 1 || expanded.has(g.key)
          ? g.rows.length
          : GROUP_ROWS,
    }));
  const from = reply === null ? undefined : groups.find((g) => g.key === reply);
  // A reference row shows the subagent's own row in its first reply's group, lifting what hides it there, and flashes it.
  const showOriginal = (f: FollowUp) => {
    const home = groups.find((g) => g.subagents.includes(f.subagent));
    if (!home) return;
    flushSync(() => {
      if (reply !== null && reply !== home.key) setReply(null);
      setExpanded((e) => new Set([...e, home.key]));
    });
    const view = list.current;
    const row = view?.querySelector<HTMLElement>(`[data-subagent-row="${CSS.escape(f.subagent.id)}"]`);
    if (!view || !row) return;
    view.scrollTo({
      top: view.scrollTop + row.getBoundingClientRect().top - view.getBoundingClientRect().top - view.clientHeight / 4,
    });
    row.classList.add('animate-flash');
    window.setTimeout(() => row.classList.remove('animate-flash'), FLASH_MS);
    row.querySelector<HTMLElement>('[data-subagent-toggle]')?.focus({ preventScroll: true });
  };
  // ArrowDown from the search box enters the rows; the arrows move between them, ArrowUp from the first goes back.
  const rowButtons = () => [...(list.current?.querySelectorAll<HTMLElement>('[data-index-row]') ?? [])];
  const onArrow = (e: ReactKeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const rows = rowButtons();
    const at = rows.indexOf(e.target as HTMLElement);
    if (e.target === input.current) {
      if (e.key !== 'ArrowDown' || !rows.length) return;
      rows[0].focus();
    } else if (at < 0) return;
    else if (e.key === 'ArrowDown') rows[Math.min(at + 1, rows.length - 1)].focus();
    else if (at === 0) input.current?.focus();
    else rows[at - 1].focus();
    e.preventDefault();
  };
  return (
    <>
      <div hidden={inline} className="flex min-h-0 flex-1 animate-fade-in flex-col gap-1.5 px-3 pt-0.5">
        {error && (
          <Note tone="warn" role="alert">
            {error}
          </Note>
        )}
        <Input
          ref={input}
          size="md"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onArrow}
          aria-label="Search agents and commands"
          placeholder={
            mixed || !all.length
              ? `Search ${kinds.all} ${kinds.all === 1 ? 'item' : 'items'}`
              : `Search ${subagentNoun(all.length)}`
          }
        />
        <div role="group" aria-label="Show by status" className="flex flex-wrap items-center gap-1">
          {FILTERS.filter((f) => f.key === 'all' || f.key === filter || counts[f.key]).map((f) => (
            <Button
              key={f.key}
              variant="ghost"
              size="xs"
              aria-pressed={filter === f.key}
              className={cn(CHIP, filter !== f.key && (counts[f.key] ? f.tone : 'text-muted'))}
              onClick={() => setFilter(f.key)}
            >
              {f.label} {counts[f.key]}
            </Button>
          ))}
          {mixed && (
            <span role="group" aria-label="Show by kind" className="contents">
              <span aria-hidden="true" className="mx-1 h-3.5 w-px bg-hairline" />
              {KINDS.filter((k) => kinds[k.key]).map((k) => (
                <Button
                  key={k.key}
                  variant="ghost"
                  size="xs"
                  aria-pressed={kind === k.key}
                  className={CHIP}
                  onClick={() => setKind(kind === k.key ? 'all' : k.key)}
                >
                  {k.label} {kinds[k.key]}
                </Button>
              ))}
            </span>
          )}
          {reply !== null && (
            <>
              <span className="flex-1" />
              <Button
                variant="secondary"
                size="xs"
                title="Show every message's subagents"
                className={cn(CHIP, 'gap-1 text-body [&_svg]:size-3')}
                onClick={() => setReply(null)}
              >
                From {from?.time ? clock(from.time) : 'this reply'}
                <X aria-hidden="true" className="text-muted" />
                <span className="sr-only">, show every message's subagents</span>
              </Button>
            </>
          )}
        </div>
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- Arrow keys move between the row buttons inside. */}
        <div
          ref={list}
          onKeyDown={onArrow}
          className="-mx-1.5 min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-1.5 pb-2"
        >
          {shown.map((g) => {
            const title = indexTitle(g.key, g.text);
            return (
              <section key={g.key} aria-label={title} className="flex flex-col py-0.5">
                <div className="flex h-8 items-center gap-2 px-2">
                  {turns.has(g.key) && (
                    <span className="shrink-0 text-eyebrow whitespace-nowrap text-muted uppercase">
                      Turn {turns.get(g.key)}
                    </span>
                  )}
                  <span className="min-w-0 truncate text-ui text-ink" title={g.text || undefined}>
                    {title}
                  </span>
                  {g.time && <span className="shrink-0 text-meta tabular-nums text-muted">{clock(g.time)}</span>}
                  <span className="flex-1" />
                  {/* "48 · 2 failed · 15 running": what still needs a look, so the message keeps the room. */}
                  {g.matched.length + g.phases.length + g.cmds.length > 0 && (
                    <span className="shrink-0 text-meta whitespace-nowrap tabular-nums text-muted">
                      <Counts
                        c={{
                          ...countSubagents([
                            ...g.matched,
                            ...g.phases.flatMap((x) => phaseState(x.phase)),
                            ...g.cmds.map(commandState),
                          ]),
                          done: 0,
                          stopped: 0,
                        }}
                        lead={`${g.matched.length + g.phases.length + g.cmds.length}`}
                      />
                    </span>
                  )}
                  {g.key && (
                    <Button
                      variant="link"
                      aria-label={`Jump to the subagents of ${title}`}
                      onClick={() => actions.jumpToReply(g.key)}
                    >
                      Jump
                    </Button>
                  )}
                </div>
                <ul className="flex flex-col">
                  {g.phases.map(({ fusion: f, phase: p, at }) => {
                    const key = fusionKey(f);
                    const open = peek?.open === true && peek.phase?.fusion === key && peek.phase.at === at;
                    return (
                      <li key={`phase-${key}-${at}`}>
                        <FusionPhaseRow
                          phase={p}
                          open={open}
                          onOpen={(row) =>
                            setPeek({
                              id: '',
                              phase: { fusion: key, at, turn: g.key },
                              row,
                              sheet: beside(row),
                              open: true,
                            })
                          }
                        />
                      </li>
                    );
                  })}
                  {g.refs.map((f) => (
                    <li key={`ref-${f.subagent.id}`}>
                      <FollowUpRow f={f} onShow={showOriginal} />
                    </li>
                  ))}
                  {g.rows.slice(0, g.cap).map(({ subagent: s, depth }) => (
                    <li key={s.id}>
                      <SubagentRow
                        subagent={s}
                        tone={tones.get(s.id)}
                        depth={depth}
                        onOpen={openPeek}
                        open={peek?.open === true && peek.id === s.id}
                      />
                    </li>
                  ))}
                  {g.cmds.map((x) => (
                    <li key={`command-${x.id}`}>
                      <CommandRow command={x} />
                    </li>
                  ))}
                  {g.cap < g.rows.length && (
                    <li>
                      <button
                        type="button"
                        className={cn(
                          rowClass,
                          'h-7 gap-1.5 py-0 pr-0 pl-8 text-caption text-muted pointer-coarse:min-h-11',
                        )}
                        onClick={() => setExpanded((e) => new Set([...e, g.key]))}
                      >
                        <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
                        {g.rows.length - g.cap} more · <span className="text-link">Show all {g.rows.length}</span>
                      </button>
                    </li>
                  )}
                </ul>
              </section>
            );
          })}
          {!shown.length && (
            <p className="px-2 py-2 text-caption text-muted">
              {query ? `Nothing matches “${query}”.` : 'Nothing in this state.'}
            </p>
          )}
          {/* Older pages join no reply here, so a reply's list would drop them: only the whole list reads them. */}
          {before && reply === null && (
            <OlderSubagents key={`${taskId}:${before}`} sessionId={taskId} before={before} />
          )}
        </div>
      </div>
      {peek && peeked && (
        <SubagentReader
          subagent={peeked}
          row={peek.row}
          sheet={peek.sheet}
          open={peek.open}
          onClose={() => !confirming && setPeek((p) => p && { ...p, open: false })}
          onClosed={() => setPeek(null)}
          onBack={back}
        />
      )}
      {peek && peekedFusion && peekedPhase && (
        <FusionPhaseReader
          fusion={peekedFusion}
          phase={peekedPhase}
          turn={peek.phase!.turn}
          row={peek.row}
          sheet={peek.sheet}
          open={peek.open}
          onClose={() => !confirming && setPeek((p) => p && { ...p, open: false })}
          onClosed={() => setPeek(null)}
          onBack={back}
        />
      )}
      {!phone && !inline && (
        <PanelFoot>
          <span className="flex items-center gap-1.5">
            <Key>Esc</Key>close
          </span>
          <span className="flex items-center gap-1.5">
            <Key>↑</Key>
            <Key>↓</Key>move
          </span>
          <span className="flex items-center gap-1.5">
            <Key>↵</Key>open
          </span>
          {shown.some((g) => g.matched.some((s) => s.label)) && (
            <span className="ml-auto">Names from each prompt, Utility model</span>
          )}
        </PanelFoot>
      )}
    </>
  );
}

const NO_CALL: Item = { id: '', kind: 'tool', time: '' };
/** The room a reader needs left of the sheet: its 440px, its 10px offset and the 12px collision padding. */
const READER_ROOM = 440 + 22;

/**
 * A subagent's quick read (DESIGN.md subagent sheet): its state, type, model, time and tokens, then what it
 * is doing or waits on, its result or its error, whole. "Open as conversation" shows its transcript
 * in the Conversation pane; Stop while it runs. With `sheet` it is an anchored reader left of the
 * sheet, level with its row, over the sheet's own dim; Esc, the close button or a press outside close
 * it. Without, it takes the list's place in the sheet behind a Back control (`onBack`), which Esc also
 * presses. Either way the focus goes to its heading and back to the row.
 */
function SubagentReader({
  subagent: s,
  row,
  sheet,
  open,
  onClose,
  onClosed,
  onBack,
}: Readonly<{
  subagent: Subagent;
  row: HTMLElement;
  sheet: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  onClosed: () => void;
  onBack: () => void;
}>) {
  const actions = useActions();
  const task = useScope((d) => d.task);
  const { meta } = useApp();
  const caption = useScope((d) => rowSummary(d.summaries, s, d.task.interactions)) ?? '';
  const call = useScope((d) => d.summaries.calls.get(s.parent_tool_call_id ?? ''));
  const stopping = useScope((d) => d.stops[s.id]) ?? NOT_STOPPING;
  const heading = useRef<HTMLHeadingElement>(null);
  // Opening the conversation hands the focus to its transcript, not back to the row.
  const leaving = useRef(false);
  const finished = s.status === 'completed' || s.status === 'idle';
  // A background launch's call only acknowledges the launch, so its body is not read.
  const reads = open && finished && !s.background && !!call;
  const { item, body, attach, retry } = useItemBody(call ?? NO_CALL, reads);
  if (!actions || !task) return null;
  const name = subagentName(s);
  const result = (reads && item?.tool?.output) || s.result_summary || (finished ? caption : '');
  let outcome: ReactNode;
  if (s.status === 'failed') outcome = <p className="text-ui text-error">{s.error || 'Failed.'}</p>;
  else if (s.status === 'cancelled') outcome = <Note>{s.error || 'Stopped before it finished.'}</Note>;
  else if (s.status === 'running')
    outcome = (
      <p className={cn('text-ui', needsYou(caption) ? 'text-warning' : 'text-body')}>
        <ToolText text={caption || 'Working…'} running={caption.startsWith('Running ')} />
      </p>
    );
  else if (result)
    outcome = (
      <div className="text-ui text-body">
        <Markdown uam text={result} />
      </div>
    );
  else outcome = <Note>No result recorded.</Note>;
  const facts = [
    needsYou(caption) ? caption.split(':')[0] : STATUS_LABEL[s.status],
    s.type,
    s.model ? modelName(meta, task.provider, s.model) : '',
    s.tokens ? `${formatCount(s.tokens)} tokens` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const content = (close: ReactNode, lead?: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHead className={cn('gap-1 pt-2 pr-3 pb-2', lead ? 'pl-2' : 'pl-4')}>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          {lead}
          <span className="flex size-4 shrink-0 items-center justify-center">
            <SubagentMark status={s.status} />
          </span>
          <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate text-title text-ink outline-hidden">
            {name}
          </h2>
          {close}
        </div>
        <p
          className={cn('flex items-center gap-1 text-caption tabular-nums text-muted', lead ? 'pl-[3.75rem]' : 'pl-6')}
        >
          {facts}
          {s.started_at && (
            <>
              <span aria-hidden="true">·</span>
              <Took subagent={s} className="text-caption" />
            </>
          )}
        </p>
      </PanelHead>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-3 [overflow-wrap:anywhere]">
        {outcome}
        {reads && body && (
          <div ref={attach}>
            <BodyNotice body={body} retry={retry} />
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-hairline px-4 py-3">
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            leaving.current = true;
            actions.show(s.id);
          }}
        >
          Open as conversation
        </Button>
        <span className="flex-1" />
        <StopSubagent session={task} subagent={s} stopping={stopping} onStop={() => actions.stop(s)} />
      </div>
    </div>
  );
  return (
    <ListReader
      label={name}
      row={row}
      sheet={sheet}
      open={open}
      heading={heading}
      leaving={leaving}
      onClose={onClose}
      onClosed={onClosed}
      onBack={onBack}
    >
      {content}
    </ListReader>
  );
}

/** The least height a list row's reader keeps beside the sheet, in px. */
const READER_MIN = 320;

/**
 * Where a row of the sheet's list reads (SubagentReader, FusionPhaseReader): beside the sheet, level with
 * the row and flush with the sheet's left edge, never over the list; with no `sheet` (no room beside it, or
 * a phone) in the list's place, with a way back to the list that Esc presses from anywhere inside.
 */
function ListReader({
  label,
  row,
  sheet,
  open,
  heading,
  leaving,
  onClose,
  onClosed,
  onBack,
  children,
}: Readonly<{
  label: string;
  row: HTMLElement;
  sheet: HTMLElement | null;
  open: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  /** Set when a press leaves for the conversation: the focus goes there, not back to the row. */
  leaving: RefObject<boolean>;
  onClose: () => void;
  onClosed: () => void;
  onBack: () => void;
  children: (close: ReactNode, lead?: ReactNode) => ReactNode;
}>) {
  const id = useId();
  useLayoutEffect(() => {
    if (!sheet) heading.current?.focus();
  }, [sheet, heading]);
  if (!sheet) {
    const backButton = (
      <Button size="icon-sm" aria-label="Back to the list" className="shrink-0 text-muted" onClick={onBack}>
        <ArrowLeft />
      </Button>
    );
    return (
      // In the sheet, Esc goes back to the list rather than closing the sheet.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Esc presses Back from anywhere inside.
      <section
        aria-label={label}
        className="flex min-h-0 flex-1 animate-fade-in flex-col"
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          e.preventDefault();
          onBack();
        }}
      >
        {children(null, backButton)}
      </section>
    );
  }
  // Level with the row, ending where the sheet ends (rising when the row is near its foot), so it never hangs over the composer.
  const anchor = {
    getBoundingClientRect: () => {
      const edge = sheet.getBoundingClientRect();
      const top = Math.min(row.getBoundingClientRect().top, edge.bottom - READER_MIN);
      return DOMRect.fromRect({ x: edge.left, y: top, width: edge.width, height: edge.bottom - top });
    },
  };
  return (
    <AnchoredReader
      id={id}
      open={open}
      sheet={false}
      anchor={anchor}
      side="left"
      label={label}
      className="max-h-(--anchor-height) w-[440px]"
      backdrop={false}
      initialFocus={heading}
      finalFocus={() => (leaving.current || !row.isConnected ? false : row)}
      onClose={onClose}
      onClosed={onClosed}
    >
      {(close) => children(close)}
    </AnchoredReader>
  );
}

/** A group's title in the list: the message quoted (its turn number stands before it). */
function indexTitle(key: string, text: string): string {
  if (!key) return 'Earlier in the conversation';
  if (key === 'start') return 'Before the first message';
  return text ? `“${text}”` : 'An earlier message';
}

/** Subagents only Copilot's record still lists: read a page at a time, only when asked, and merged into the groups above. */
function OlderSubagents({ sessionId, before }: Readonly<{ sessionId: string; before: string }>) {
  const api = useApi();
  const { dispatch } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function load() {
    setBusy(true);
    setError(null);
    try {
      const page = await api.olderSubagents(sessionId, before);
      dispatch({ type: 'subagents_older', sessionId, before, page });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col items-start gap-1 px-2 pt-1">
      <Button size="sm" loading={busy} onClick={() => void load()}>
        Show older subagents
      </Button>
      {error && (
        <Note tone="error" role="alert">
          Could not load older subagents: {error}
        </Note>
      )}
    </div>
  );
}

/**
 * One subagent's transcript as a conversation, in the Conversation pane (DESIGN.md subagent view):
 * what it was asked (by whom, when), its work, then its Result (or Error) as returned to its
 * spawner; a running one follows its end. A scroller filling the pane that keeps its scrolling to
 * itself. Mounting loads it from the subagent route, after which live frames tagged with this
 * agent_id keep it current (frames during the fetch are buffered and replayed, see state.ts).
 * Reloads on every fresh snapshot to close any gap.
 */
export function AgentTranscriptView({
  sessionId,
  provider,
  workdir,
  subagent,
  interactions,
  transcript: legacyTranscript,
  snapshotSeq,
  result: legacyResult,
  parent,
  name,
  spawner,
  seek,
}: Readonly<{
  sessionId: string;
  provider: string;
  workdir: string;
  subagent: Subagent;
  /** The Task's requests; this subagent's are those with its agent_id. */
  interactions: Interaction[];
  transcript: AgentTranscript | undefined;
  snapshotSeq: number;
  /** The `task` tool's output on the parent item, which is the subagent's result. */
  result?: string;
  parent?: Item;
  name: string;
  /** Who spawned it: the Thread's name or a subagent's, for "asked by" and "returned to". */
  spawner: string;
  /** A run picked in its Tools: show the first item at or after its start, paging to it if need be. */
  seek?: Seek | null;
}>) {
  // Always on screen: it mounts with the view and leaves with it.
  const open = true;
  const api = useApi();
  const { dispatch } = useApp();
  const scroller = useRef<HTMLDivElement>(null);
  const live = subagent.status === 'running';
  // The place to come back to, until the view is there.
  const placeKey = `${sessionId} ${subagent.id}`;
  const [returning, setReturning] = useState(() => places.get(placeKey));
  // A running one follows its output; a finished one opens at the top of what is held.
  const atBottom = useRef(live && !returning);
  const [attempt, setAttempt] = useState(0);
  const detail = useDetailAgent(subagent.id, open);
  const transcript = detail.compact ? detail.agent : legacyTranscript;
  const finished = subagent.status === 'completed' || subagent.status === 'idle';
  // One another subagent spawned has its call in that subagent's transcript.
  const parentItem: Item = parent ?? {
    id: subagent.parent_tool_call_id ?? '',
    agent_id: subagent.parent_agent_id,
    kind: 'tool',
    time: '',
    compact: { has_text: false, has_reasoning: false },
  };
  // A background launch's call only acknowledges the launch, so its body is not read.
  const readsParent = open && !!subagent.parent_tool_call_id && finished && !subagent.background;
  const {
    item: parentFullItem,
    body: parentBody,
    attach: parentAttach,
    retry: parentRetry,
  } = useItemBody(parentItem, readsParent);
  const pageRead = useRef<{ token: number; controller: AbortController } | null>(null);
  const pageToken = useRef(0);
  const retryAfter = useRef(0);
  const [windowReset, setWindowReset] = useState(0);
  useEffect(
    () => () => {
      pageRead.current?.controller.abort();
      pageRead.current = null;
    },
    [sessionId, subagent.id, open, detail.agent?.seq],
  );

  useEffect(() => {
    if (detail.compact || !open) return;
    let cancelled = false;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 10000);
    dispatch({ type: 'agent_loading', sessionId, agentId: subagent.id });
    api
      .subagent(sessionId, subagent.id, controller.signal)
      .then((d) => !cancelled && dispatch({ type: 'agent_loaded', sessionId, agentId: subagent.id, ...d }))
      .catch(
        (e: unknown) =>
          !cancelled && dispatch({ type: 'agent_failed', sessionId, agentId: subagent.id, error: describeError(e) }),
      );
    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
      dispatch({ type: 'agent_unloaded', sessionId, agentId: subagent.id });
    };
  }, [sessionId, subagent.id, snapshotSeq, attempt, dispatch, detail.compact, open, api]);

  // Follow new output only while the reader is at the bottom.
  const items: Item[] = transcript?.items ?? NO_ITEMS;
  // The result: the `task` call's output; for a background launch, its own last message (once the window reaches its end).
  let result = detail.compact ? parentFullItem?.tool?.output : legacyResult;
  if (subagent.background)
    result =
      finished && !detail.agent?.after
        ? [...items].reverse().find((item) => item.kind === 'assistant' && item.text?.trim())?.text
        : undefined;
  // Read as a conversation: what it was asked (its first message, once the window reaches the start),
  // its work, then the result. Its last message is the result when it says the same (always, for a
  // background launch), so it is drawn once, under Result.
  const atStart = !detail.agent?.before;
  const prompt = atStart && items[0]?.kind === 'user' ? items[0] : undefined;
  const last =
    finished && !detail.agent?.after
      ? [...items].reverse().find((item) => item.kind === 'assistant' && item.text?.trim())
      : undefined;
  const lastIsResult = !!last && !!result && (subagent.background || sameText(result, last.text ?? ''));
  const work = useMemo(() => items.filter((item) => !(lastIsResult && item === last)), [items, lastIsResult, last]);
  useFileHintItems(subagent.id, items, open);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (atBottom.current && !detail.agent?.after) el.scrollTop = el.scrollHeight;
  }, [items, detail.agent?.after]);

  function loadOlder(direction: 'older' | 'newer' = 'older') {
    const agent = detail.agent,
      store = detail.store;
    const before = direction === 'older' ? agent?.before : agent?.after;
    if (
      Date.now() < retryAfter.current ||
      !detail.compact ||
      !open ||
      !agent ||
      !before ||
      agent.loading ||
      agent.page ||
      pageRead.current ||
      !store
    )
      return;
    const controller = new AbortController(),
      token = ++pageToken.current;
    pageRead.current = { token, controller };
    store.action({ type: 'page_start', agentId: subagent.id, before, token, direction });
    const timer = window.setTimeout(() => {
      if (pageRead.current?.token !== token) return;
      retryAfter.current = Date.now() + 1000;
      store.action({
        type: 'page_failed',
        agentId: subagent.id,
        token,
        error: 'Loading earlier messages timed out. Scroll up to retry.',
      });
      controller.abort();
    }, 10000);
    void historyPage(sessionId, subagent.id, before, direction, store.value.epoch, () =>
      api.subagentHistory(sessionId, subagent.id, before, controller.signal, direction),
    )
      .then((page) => {
        if (controller.signal.aborted || pageRead.current?.token !== token || store.value.agent?.page?.token !== token)
          return;
        atBottom.current = false;
        store.action({ type: 'page_done', agentId: subagent.id, before, token, page });
      })
      .catch((error) => {
        if (pageRead.current?.token === token && !controller.signal.aborted) {
          retryAfter.current = Date.now() + 1000;
          store.action({ type: 'page_failed', agentId: subagent.id, token, error: describeError(error) });
        }
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (pageRead.current?.token === token) pageRead.current = null;
      });
  }
  // When the reader last moved the transcript themselves (wheel, touch, keys), and whether a finger is down.
  const userAt = useRef(0);
  const touching = useRef(false);
  const loadOnDemand = useEffectEvent(loadOlder);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !open) return;
    let touchY = 0;
    const key = (event: globalThis.KeyboardEvent) => {
      userAt.current = performance.now();
      if (['Home', 'PageUp', 'ArrowUp'].includes(event.key) && nearEdge(el, 'older')) loadOnDemand();
      if (['End', 'PageDown', 'ArrowDown'].includes(event.key) && nearEdge(el, 'newer')) loadOnDemand('newer');
    };
    const start = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? 0;
      touching.current = true;
      userAt.current = performance.now();
    };
    const end = (event: TouchEvent) => {
      touching.current = event.touches.length > 0;
    };
    const move = (event: TouchEvent) => {
      userAt.current = performance.now();
      const y = event.touches[0]?.clientY ?? touchY;
      if (y > touchY && nearEdge(el, 'older')) loadOnDemand();
      if (y < touchY && nearEdge(el, 'newer')) loadOnDemand('newer');
      touchY = y;
    };
    el.addEventListener('keydown', key);
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    return () => {
      el.removeEventListener('keydown', key);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
    };
  }, [open]);
  const scrollTop = useRef(0);
  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = !detail.agent?.after && el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK;
    if (el.scrollTop < scrollTop.current && nearEdge(el, 'older')) loadOlder();
    else if (el.scrollTop > scrollTop.current && nearEdge(el, 'newer')) loadOlder('newer');
    scrollTop.current = el.scrollTop;
  }

  // Seeking a run: page towards its start until the first item at or after it is here, then show
  // it; the first run is the transcript's start, a running run with nothing recorded yet its end.
  // The reader scrolling or touching meanwhile takes over: nothing is written under them.
  const [sought, setSought] = useState(seek?.n);
  const [seeking, setSeeking] = useState<Seek | null>(null);
  const [lost, setLost] = useState(false);
  if (seek && seek.n !== sought) {
    setSought(seek.n);
    setSeeking(seek);
    setLost(false);
  }
  const seekStart = useRef(0);
  useEffect(() => {
    if (seeking) seekStart.current = performance.now();
  }, [seeking]);
  const seekNow = useEffectEvent(() => {
    const el = scroller.current;
    const run = seeking;
    if (!run || !el || !transcript || transcript.loading || detail.agent?.page) return;
    // A failed read says so itself; the run is not called gone for it.
    if (transcript.error || detail.agent?.pageError || touching.current || userAt.current > seekStart.current)
      return setSeeking(null);
    const more = detail.compact && open;
    const before = more && detail.agent?.before,
      after = more && detail.agent?.after;
    if (run.first) {
      if (before) return loadOlder();
      setSeeking(null);
      atBottom.current = false;
      el.scrollTop = 0;
      return;
    }
    // Compared as instants: an item's and a run's times may differ in zone or fraction.
    const start = ms(run.time);
    const at = items.findIndex((item) => ms(item.time) >= start);
    if ((at === 0 || (at < 0 && !items.length)) && before) return loadOlder();
    if (at < 0 && after) return loadOlder('newer');
    setSeeking(null);
    if (at < 0 && run.running) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    const id = items[at]?.id;
    const row = id
      ? (el.querySelector<HTMLElement>(`[data-history-anchor="${CSS.escape(id)}"], #${CSS.escape(`item-${id}`)}`) ??
        [...el.querySelectorAll<HTMLElement>('[data-history-items]')].find((node) =>
          (JSON.parse(node.dataset.historyItems ?? '[]') as string[]).includes(id),
        ))
      : undefined;
    if (!row) return setLost(true);
    atBottom.current = false;
    el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - 12;
  });
  useEffect(() => {
    if (seeking === null) return;
    const frame = requestAnimationFrame(seekNow);
    return () => cancelAnimationFrame(frame);
  }, [seeking, items, transcript?.loading, transcript?.error, detail.agent?.page, detail.agent?.pageError]);

  // Back where the reader left it: at once when the row is held, else once the pages up to it are read (`read`). A
  // place that is gone, a failed read or the reader scrolling meanwhile lets it go.
  const returnToPlace = useEffectEvent((read: boolean) => {
    const el = scroller.current;
    if (!returning || !el || !transcript || transcript.loading || detail.agent?.page) return;
    const row = userAt.current ? null : historyRow(el, returning.id);
    const failed = !!transcript.error || !!detail.agent?.pageError;
    if (!row && !failed && !userAt.current && detail.compact && detail.agent?.before) {
      if (read) loadOlder();
      return;
    }
    setReturning(undefined);
    if (row) showPlace(el, el.querySelector<HTMLElement>('[data-history-window]') ?? row, row, returning.offset);
    else if (live && !userAt.current) {
      atBottom.current = true;
      el.scrollTop = el.scrollHeight;
    }
  });
  useLayoutEffect(() => {
    if (!returning) return;
    returnToPlace(false);
    const frame = requestAnimationFrame(() => returnToPlace(true));
    return () => cancelAnimationFrame(frame);
  }, [returning, items, transcript?.loading, transcript?.error, detail.agent?.page, detail.agent?.pageError]);
  const keepPlace = useEffectEvent((el: HTMLElement | null) => {
    const home = !el || (live ? atBottom.current : el.scrollTop < 1);
    const place = returning ?? (home ? undefined : placeOf(el));
    if (place) places.set(placeKey, place);
    else places.delete(placeKey);
  });
  useLayoutEffect(() => {
    const el = scroller.current;
    return () => keepPlace(el);
  }, []);

  // Its live line names the step in the words its row in Agents shows.
  const step = agentNow(useScope((d) => rowSummary(d.summaries, subagent, d.task.interactions)) ?? '');
  const visibleInteractions = detail.compact
    ? windowInteractions(items, interactions, 0, !!detail.agent?.before, !!detail.agent?.after)
    : interactions;
  function latest() {
    pageRead.current?.controller.abort();
    pageRead.current = null;
    flushSync(() => {
      detail.store?.action({ type: 'latest', agentId: subagent.id });
      setWindowReset((value) => value + 1);
    });
    atBottom.current = true;
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }

  // The transcript: a skeleton until it is here, the failure with Retry, or the rows.
  let body: ReactNode;
  if ((!transcript || transcript.loading) && items.length === 0) {
    body = <Skeleton label="Loading the transcript…" rows={5} />;
  } else if (transcript?.error) {
    body = (
      <Note tone="error" role="alert" className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">Could not load the transcript: {transcript.error}</span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            if (detail.compact) detail.retry?.();
            else setAttempt((n) => n + 1);
          }}
        >
          Retry
        </Button>
      </Note>
    );
  } else {
    body = (
      <>
        <HistoryAnchor
          scroller={scroller}
          firstItem={items[0]?.id ?? ''}
          lastItem={items.at(-1)?.id}
          itemIds={detail.compact ? items.map((item) => item.id) : undefined}
          knownIds={detail.agent?.index?.map((item) => item.id)}
          resetKey={`${detail.store?.value.epoch}:${windowReset}`}
          className={cn('flex flex-col gap-4', returning && 'invisible')}
        >
          <LiveNowContext value={step}>
            <AgentItems
              sessionId={sessionId}
              provider={provider}
              workdir={workdir}
              agentId={subagent.id}
              items={work}
              identityItems={detail.agent?.index}
              historyItemSeq={detail.agent?.itemSeq}
              interactions={visibleInteractions}
              live={live && !detail.agent?.after}
            />
          </LiveNowContext>
        </HistoryAnchor>
        {items.length === 0 && <Note>Nothing recorded yet.</Note>}
      </>
    );
  }

  // Result: what went back, or how it ended without one; a failure's error is said here once, under Error.
  let outcome: ReactNode = null;
  if (subagent.status === 'failed') outcome = <p className="text-ui text-error">{subagent.error || 'Failed.'}</p>;
  else if (subagent.status === 'cancelled') outcome = <Note>{subagent.error || 'Stopped before it finished.'}</Note>;
  else if (result)
    outcome = (
      <div className="text-ui text-body">
        <Markdown uam text={result} />
      </div>
    );
  // The notice belongs to a body on its way: a call never read (a background launch, a run not finished) has none.
  const parentNotice = detail.compact && readsParent && parentBody && (
    <div ref={parentAttach}>
      <BodyNotice body={parentBody} retry={parentRetry} />
    </div>
  );
  const ended = clock(subagent.ended_at);

  return (
    // Sideways it never scrolls: wide content scrolls in its own box; a touch hit area at the edge must not widen it.
    // Its foot clears the dock's 40px overlap and the switcher floating above it.
    <div
      className="flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pt-4 pb-28 [overflow-wrap:anywhere] sm:px-4 md:px-6 pointer-coarse:pb-32"
      ref={scroller}
      onScroll={onScroll}
      role="region"
      aria-label={`Transcript of ${name}`}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- The transcript scroll region accepts keyboard paging at both boundaries.
      tabIndex={0}
      aria-busy={(!transcript || transcript.loading) && items.length === 0 ? true : undefined}
      onWheelCapture={(event) => {
        if (event.ctrlKey) return;
        userAt.current = performance.now();
        if (event.deltaY < 0 && nearEdge(event.currentTarget, 'older')) loadOlder();
        if (event.deltaY > 0 && nearEdge(event.currentTarget, 'newer')) loadOlder('newer');
      }}
    >
      {detail.agent?.page && (
        <Note role="status">
          <Spinner /> Loading {detail.agent.page.direction === 'newer' ? 'newer' : 'earlier'} messages…
        </Note>
      )}
      {detail.agent?.after && (
        <Button className="sticky top-0 z-10 self-center" size="sm" variant="secondary" onClick={latest}>
          Jump to latest
        </Button>
      )}
      {detail.agent?.pageError && <Note tone="error">{detail.agent.pageError}</Note>}
      {lost && <Note role="status">That run is not in the retained transcript.</Note>}
      {prompt && (
        <p className="-mb-4 self-end text-caption text-muted">
          Asked by {spawner}
          {clock(prompt.time) && ` · ${clock(prompt.time)}`}
        </p>
      )}
      {body}
      {(outcome || parentNotice) && (
        <PanelSection
          label={subagent.status === 'failed' ? 'Error' : 'Result'}
          icon={<CornerUpLeft aria-hidden="true" className="size-3.5 text-muted" />}
          meta={
            subagent.status === 'cancelled'
              ? ended
              : [`${subagent.status === 'failed' ? 'to' : 'returned to'} ${spawner}`, ended].filter(Boolean).join(' · ')
          }
          action={result && <CopyText text={result} label="Copy result" />}
          className="rounded-md bg-tint-well px-4 pt-2 pb-3"
        >
          {outcome}
          {parentNotice}
        </PanelSection>
      )}
    </div>
  );
}

/** An icon button that copies `text`, saying so in its tip once done. */
function CopyText({ text, label }: Readonly<{ text: string; label: string }>) {
  const [copied, copy] = useCopied();
  return (
    <Tip label={copied ? 'Copied' : label}>
      <Button size="icon-sm" aria-label={label} className="text-muted" onClick={() => copy(text)}>
        {copied ? <Check className="animate-glyph-in" /> : <Copy />}
      </Button>
    </Tip>
  );
}

/** Cancellation requests never invent a terminal status; the provider's SSE owns it. */
export function StopSubagent({
  session,
  subagent,
  stopping,
  onStop,
}: Readonly<{ session: TaskInfo; subagent: Subagent; stopping: StopState; onStop: () => void }>) {
  const { busy, requested, error } = stopping;
  if (subagent.status !== 'running') return null;
  return (
    <Tip label={error ?? (requested ? 'Stop requested' : 'Stop this subagent')}>
      <Button
        size="sm"
        variant="secondary"
        aria-label={`Stop subagent ${subagentName(subagent)}`}
        loading={busy}
        disabled={requested || readOnly(session)}
        onClick={onStop}
      >
        <Square className="!size-3" fill="currentColor" />
        {requested ? 'Requested' : 'Stop'}
      </Button>
    </Tip>
  );
}
