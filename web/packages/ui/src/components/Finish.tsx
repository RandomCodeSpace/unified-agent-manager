import { useApi } from '../ApiContext';
import { CheckCircle2, CircleDashed, CircleX, FileDiff, History, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  describeError,
  type Changes,
  type CheckKind,
  type EvidenceCheck,
  type Item,
  type SessionDetail,
  type TurnEvidence,
} from '../api';
import { cn } from '../lib/cn';
import { formatMs } from '../lib/transcript';
import type { CommandOutput } from './CommandOutput';
import { useBodyRead } from './Details';
import { Button } from './ui/button';
import { Chip } from './ui/chip';
import { LineCounts, Summary } from './common';

/**
 * "Since you left": one line under the Task header when the Task changed while the owner was
 * away (the service's turn evidence), with a way to the first thing they have not seen.
 */
export function SinceYouLeft({
  away,
  text,
  onJump,
  onDismiss,
}: Readonly<{ away: string; text: string; onJump: () => void; onDismiss: () => void }>) {
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-info-wash px-3 py-1.5 text-ui text-ink"
    >
      <History aria-hidden="true" className="size-4 shrink-0 text-info" />
      <p className="min-w-60 flex-1">
        <span className="font-medium">Since you left</span> ({away}): {text}.
      </p>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        <Button size="sm" variant="subtle" className="text-info pointer-coarse:min-h-11" onClick={onJump}>
          Jump to where you stopped
        </Button>
        <Button size="icon" variant="subtle" aria-label="Dismiss" className="text-muted" onClick={onDismiss}>
          <X />
        </Button>
      </span>
    </div>
  );
}

/** Plain words for a check row: what the agent ran. */
const CHECK_WORDS: Record<CheckKind, string> = {
  test: 'the tests',
  build: 'the build',
  lint: 'the linter',
  vet: 'go vet',
  typecheck: 'the type check',
};

/** "Ran the tests", "Ran the build and the tests". */
function checkText(kinds: readonly CheckKind[]): string {
  const words = kinds.map((k) => CHECK_WORDS[k]);
  return `Ran ${words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`}`;
}

/** A check's result line: exit status, counts, time, why it is unclear and the subagent that ran it. */
function checkDetail(c: EvidenceCheck): string {
  const by = c.agent_id ? (c.agent_name ? `by subagent ${c.agent_name}` : 'by a subagent') : '';
  return [
    c.exit !== undefined ? `exit ${c.exit}` : '',
    c.counts ?? '',
    c.took_ms !== undefined ? formatMs(c.took_ms) : '',
    c.note ?? '',
    by,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Identical checks (the same kinds and outcome) share one row, failing rows first; each keeps its runs in turn order. */
function checkRows(checks: readonly EvidenceCheck[]): EvidenceCheck[][] {
  const rows = new Map<string, EvidenceCheck[]>();
  for (const c of checks) {
    const key = `${c.outcome}:${c.kinds.join()}`;
    rows.set(key, [...(rows.get(key) ?? []), c]);
  }
  return [...rows.values()].sort((a, b) => Number(b[0].outcome === 'fail') - Number(a[0].outcome === 'fail'));
}

/** The finished turn's checks in two words for the work column ("Tests passed", "Checks failed"): the worst outcome, never a failing run shown as passed; null without checks. */
export function checksResult(
  evidence: Pick<TurnEvidence, 'checks'> | null,
): { outcome: EvidenceCheck['outcome']; words: string } | null {
  const checks = evidence?.checks ?? [];
  if (!checks.length) return null;
  const rank: EvidenceCheck['outcome'][] = ['fail', 'unclear', 'running', 'pass'];
  const outcome = rank.find((o) => checks.some((c) => c.outcome === o))!;
  const what = checks.every((c) => c.kinds.every((k) => k === 'test')) ? 'Tests' : 'Checks';
  const word = { pass: 'passed', fail: 'failed', unclear: 'result unknown', running: 'running' }[outcome];
  return { outcome, words: `${what}${outcome === 'unclear' ? ':' : ''} ${word}` };
}

/** What else a turn's evidence holds when it has no checks: a failed read, claims, or its files; null with none. */
export function evidenceResult({
  evidence,
  error,
}: ReturnType<typeof useTurnEvidence>): { outcome: EvidenceCheck['outcome']; words: string } | null {
  if (error) return { outcome: 'unclear', words: 'Evidence not loaded' };
  const open = evidence?.claims?.filter((c) => !c.verified).length ?? 0;
  if (open) return { outcome: 'unclear', words: open === 1 ? '1 claim not verified' : `${open} claims not verified` };
  const files = evidence?.files?.length ?? 0;
  return files ? { outcome: 'pass', words: files === 1 ? '1 file edited' : `${files} files edited` } : null;
}

const MARK = {
  pass: <CheckCircle2 aria-label="Passed" className="mt-0.5 size-4 shrink-0 text-success" />,
  fail: <CircleX aria-label="Failed" className="mt-0.5 size-4 shrink-0 text-error" />,
  unclear: <CircleDashed aria-label="Unclear" className="mt-0.5 size-4 shrink-0 text-warning" />,
  running: <CircleDashed aria-label="Running" className="mt-0.5 size-4 shrink-0 text-muted" />,
};

/** "<1 min", "42 min", "3 h", "2 days" since an ISO time. */
export function away(mark: string, now: number): string {
  const min = Math.floor((now - Date.parse(mark)) / 60000);
  if (!Number.isFinite(min) || min < 1) return '<1 min';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h`;
  return `${Math.floor(h / 24)} days`;
}

/** The finished turn's evidence also drives the header's review dot. */
export function useTurnEvidence(session: SessionDetail, changes: Changes | null, finished: boolean) {
  const api = useApi();
  const turnEnd = session.turn_timings?.at(-1)?.ended_at;
  const key = `${session.id}:${session.updated_at}:${turnEnd}`;
  const [result, setResult] = useState<{ key: string; evidence: TurnEvidence | null; error: string } | null>(null);
  // The evidence names the files Changes lists, so a Changes refresh listing other files (an edit, a commit) reads it
  // again. The first list was read alongside the evidence: it changes nothing, nor does a refresh that lists the same.
  const listed = useMemo(() => changes && JSON.stringify(changes.files), [changes]);
  const [tree, setTree] = useState({ listed, version: 0 });
  if (listed !== null && listed !== tree.listed)
    setTree({ listed, version: tree.listed === null ? tree.version : tree.version + 1 });
  useEffect(() => {
    if (!finished) return;
    const controller = new AbortController();
    api
      .evidence(session.id, undefined, controller.signal)
      .then((evidence) => {
        if (!controller.signal.aborted) setResult({ key, evidence, error: '' });
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setResult({ key, evidence: null, error: describeError(e) });
      });
    return () => controller.abort();
  }, [session.id, session.history, key, tree.version, finished, api]);
  const evidence = finished && result?.key === key ? result.evidence : null;
  const error = finished && result?.key === key ? result.error : '';
  return { evidence, error };
}

/** Checks, claims and edited files inside Changes. Output opens the existing output panel. */
export function FinishEvidence({
  evidence,
  error: loadError,
  open,
  items,
  onShowOutput,
}: Readonly<{
  evidence: TurnEvidence | null;
  error: string;
  /** Asked for by name (the Checks row), or there is no file list under it; else one line over the files. */
  open: boolean;
  items: readonly Item[];
  onShowOutput: (output: CommandOutput) => void;
}>) {
  const read = useBodyRead();
  const [outputError, setOutputError] = useState('');
  const checks = evidence?.checks ?? [];
  const claims = evidence?.claims ?? [];
  const files = evidence?.files ?? [];
  const unverified = claims.filter((c) => !c.verified).length;
  const error = loadError || outputError;
  if (!error && checks.length + claims.length + files.length === 0) return null;

  const words = checksResult(evidence)?.words;
  function show(c: EvidenceCheck) {
    const showOutput = (body: Item) =>
      onShowOutput({
        id: c.item_id,
        name: c.command,
        title: c.command,
        text: body.tool?.output ?? '',
        markdown: false,
      });
    const held = items.find(
      (item) => item.id === c.item_id && (item.agent_id ?? '') === (c.agent_id ?? '') && !item.compact && !item.clipped,
    );
    if (held || !read) return held && showOutput(held);
    read({
      id: c.item_id,
      agent_id: c.agent_id,
      kind: 'tool',
      time: '',
      compact: { has_reasoning: false, has_text: false },
    })
      .then(showOutput)
      .catch((e: unknown) => setOutputError(describeError(e)));
  }
  return (
    <section
      aria-label="Finished — check the evidence"
      className="mb-2 max-h-[35%] min-h-10 shrink overflow-y-auto overflow-x-hidden overscroll-contain border-b border-hairline px-3 py-2"
    >
      <details open={open}>
        <Summary className="text-ui font-medium text-ink">
          Evidence
          {words && <span className="ml-2 font-normal text-muted">{words}</span>}
        </Summary>
        <div className="flex flex-col gap-3 pt-2">
          {unverified > 0 && (
            <Chip className="self-start bg-warning-wash text-warning">
              {unverified} {unverified === 1 ? 'claim' : 'claims'} not verified
            </Chip>
          )}
          {(checks.length > 0 || claims.length > 0) && (
            <ul className="flex flex-col divide-y divide-hairline">
              {checkRows(checks).map((runs) => {
                const c = runs[0];
                const run = (r: EvidenceCheck) => (
                  <p className="text-caption text-muted">
                    <code className="font-mono text-code-sm break-all text-body">{r.command}</code>
                    {checkDetail(r) && <span> · {checkDetail(r)}</span>}
                  </p>
                );
                const output = (r: EvidenceCheck) =>
                  r.has_output && (
                    <Button size="sm" variant="subtle" className="text-link" onClick={() => show(r)}>
                      Show output
                    </Button>
                  );
                return (
                  <li key={c.item_id} className="flex items-start gap-3 py-2.5">
                    {MARK[c.outcome]}
                    {runs.length === 1 ? (
                      <>
                        <div className="min-w-0 flex-1">
                          <p className="text-ui text-ink">{checkText(c.kinds)}</p>
                          {run(c)}
                        </div>
                        {output(c)}
                      </>
                    ) : (
                      <details className="min-w-0 flex-1">
                        <Summary className="text-ui text-ink">{`${checkText(c.kinds)} ×${runs.length}`}</Summary>
                        <ul className="flex flex-col gap-1.5 pt-1.5">
                          {runs.map((r) => (
                            <li key={r.item_id} className="flex items-start gap-3">
                              <div className="min-w-0 flex-1">{run(r)}</div>
                              {output(r)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                );
              })}
              {checks.length === 0 && (
                <li className="flex items-start gap-3 py-2.5">
                  <CircleDashed aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-faint" />
                  <p className="text-ui text-muted">No tests, builds or linters ran in this turn.</p>
                </li>
              )}
              {claims.map((c, i) => (
                <li key={`claim-${i}`} className="flex items-start gap-3 py-2.5">
                  {c.verified ? (
                    <CheckCircle2 aria-label="Verified" className="mt-0.5 size-4 shrink-0 text-success" />
                  ) : (
                    <CircleDashed aria-label="Not verified" className="mt-0.5 size-4 shrink-0 text-warning" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-ui text-ink">“{c.text}”</p>
                    <p className={cn('text-caption break-words', c.verified ? 'text-muted' : 'text-warning')}>
                      {c.verified ? `Backed by ${c.detail}` : c.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {error && (
            <p role="alert" className="text-caption text-error">
              {error}
            </p>
          )}
          {files.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-eyebrow text-muted uppercase">Changed in this turn</h3>
              <ul className="flex max-h-60 flex-col overflow-y-auto overflow-x-hidden overscroll-contain">
                {files.map((f) => {
                  const row = (
                    <>
                      <FileDiff aria-hidden="true" className="size-3.5 shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate font-mono text-code-sm text-ink">{f.path}</span>
                      {f.additions !== undefined && (
                        <span className="shrink-0 font-mono text-meta">
                          <LineCounts additions={f.additions} deletions={f.deletions ?? 0} />
                        </span>
                      )}
                    </>
                  );
                  return (
                    <li key={f.path}>
                      <div className="flex min-h-8 items-center gap-3 px-2">{row}</div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      </details>
    </section>
  );
}
