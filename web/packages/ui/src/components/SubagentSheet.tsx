import { useApi } from '../ApiContext';
import { flushSync } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { modelName, type Fusion, type Subagent } from '../api';
import { cn } from '../lib/cn';
import { FLASH_MS } from './ui/collapse';
import { countSubagents, indexGroups, subagentNoun, type FollowUp, type IndexFilter } from '../lib/subagents';
import { Note, useApp } from './common';
import { Button, rowClass } from './ui/button';
import { Input } from './ui/input';
import { PanelFoot } from './ui/panel';
import { Key } from './InlinePicker';
import {
  CommandRow,
  Counts,
  FollowUpRow,
  FusionPhaseRow,
  NO_COMMANDS,
  SubagentRow,
  clock,
  rowSummary,
  useActions,
  useScope,
  type SheetTo,
} from './Subagents';
import { READER_ROOM, SubagentReader, FusionPhaseReader } from './subagents/readers';
import { type RowKind, NO_FUSIONS, fusionKey, phaseState, commandState, listRows } from './subagents/listRows';
import { FilterChips } from './subagents/chips';
import { OlderSubagents } from './subagents/older';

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
  const places = useScope((d) => d.replies.places);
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
  const [kind, setKind] = useState<RowKind>(to?.kind ?? 'all');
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
  if (!taskId || !subagents || !summaries || !places || !turns || !actions || !interactions) return null;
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
  const { all, kinds, mixed, counts, filter, shown } = listRows(pool, {
    query,
    kind,
    picked,
    whole: (g, at) => reply !== null || at === 0 || expanded.has(g.key),
    summary: (s) => rowSummary(summaries, s, interactions),
    model: (id) => modelName(meta, provider, id),
  });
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
        <FilterChips
          counts={counts}
          filter={filter}
          onFilter={setFilter}
          kinds={mixed ? kinds : null}
          kind={kind}
          onKind={setKind}
          from={reply === null ? undefined : from?.time ? clock(from.time) : 'this reply'}
          onWholeList={() => setReply(null)}
        />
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
                <div className="flex h-8 items-center gap-2 px-2 pointer-coarse:h-11">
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
                        place={places.get(s.id)}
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

/** A group's title in the list: the message quoted (its turn number stands before it). */
function indexTitle(key: string, text: string): string {
  if (!key) return 'Earlier in the conversation';
  if (key === 'start') return 'Before the first message';
  return text ? `“${text}”` : 'An earlier message';
}
