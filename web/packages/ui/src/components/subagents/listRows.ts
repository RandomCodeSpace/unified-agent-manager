import type { Fusion, FusionPhase, Subagent, SubagentStatus } from '../../api';
import { fusionStep, phaseCaption, phaseStatus } from '../../lib/fusion';
import {
  commandRunning,
  countSubagents,
  families,
  inFilter,
  matches,
  type BackgroundCommand,
  type IndexFilter,
  type IndexGroup,
} from '../../lib/subagents';

/** The kinds of row the list holds; a chip shows only one kind, and pressed again all. */
export type RowKind = 'all' | 'fusion' | 'subagents' | 'commands';
export const NO_FUSIONS: readonly Fusion[] = [];
/** A Fusion turn's key in the list: its route's ID, else when it routed. */
export const fusionKey = (f: Fusion) => f.id ?? f.started_at ?? '';
/** A phase's and a command's state as the status filters and counts read a subagent's; a planned phase has none. */
export const phaseState = (p: FusionPhase) => {
  const status = phaseStatus(p);
  return status ? [{ status }] : [];
};
export const commandState = (c: BackgroundCommand) => ({
  status: commandRunning(c) ? ('running' as const) : (c.status as SubagentStatus),
});
/** An older message's group shows this many rows before "N more · Show all"; one with a row more shows them all. */
const GROUP_ROWS = 3;

/** The rows of the list's groups that the search and the chips leave, and how many of each kind and status the search finds. */
export function listRows(
  pool: readonly IndexGroup[],
  {
    query,
    kind,
    picked,
    whole,
    summary,
    model,
  }: Readonly<{
    query: string;
    kind: RowKind;
    /** The pressed status chip; null until one is pressed: Running while any runs, else All. */
    picked: IndexFilter | null;
    /** Whether a group shows all its rows, however many. */
    whole: (group: IndexGroup, at: number) => boolean;
    summary: (subagent: Subagent) => string;
    model: (id: string) => string;
  }>,
) {
  const all = pool.flatMap((g) => g.subagents);
  const hit = (s: Subagent) => !query || matches(s, summary(s), query);
  const q = query.trim().toLowerCase();
  const says = (...parts: (string | undefined)[]) => !q || parts.join(' ').toLowerCase().includes(q);
  // The chips and the groups count what the search finds.
  const found = new Set(all.filter(hit));
  const foundPhases = new Set(
    pool
      .flatMap((g) => g.fusions.flatMap((f) => f.phases))
      .filter((p) => says(fusionStep(p.kind), p.model && model(p.model), p.effort, phaseCaption(p))),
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
  // A kind that the search finds none of has no chip to lift it: then the others show.
  const only = mixed && kind !== 'all' && kinds[kind] > 0 ? kind : null;
  const showsKind = (k: RowKind) => !only || only === k;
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
      cap: whole(g, at) || g.rows.length <= GROUP_ROWS + 1 ? g.rows.length : GROUP_ROWS,
    }));
  return { all, kinds, mixed, counts, filter, shown };
}
