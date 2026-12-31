import { Disclosure, Heading, List, ListItem, Note as Callout, Popover, Tag } from '@nodaic/ui';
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
import { arrive } from '../lib/arrive';
import { cn } from '../lib/cn';
import { formatMs } from '../lib/transcript';
import { same } from '../state/same';
import type { CommandOutput } from '../lib/commandOutput';
import { useBodyRead } from './Details';
import { Button } from './ui/button';
import { LineCounts } from './common';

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
    <Callout role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <History aria-hidden="true" className="size-4 shrink-0 text-ink" />
      <p className="min-w-60 flex-1 text-ui">
        <span className="font-medium">Since you left</span> ({away}): {text}.
      </p>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        <Button size="sm" variant="subtle" tone="info" onClick={onJump}>
          Jump to where you stopped
        </Button>
        <Button size="icon" variant="subtle" aria-label="Dismiss" tone="neutral" onClick={onDismiss}>
          <X />
        </Button>
      </span>
    </Callout>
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
  pass: <CheckCircle2 aria-label="Passed" className="size-4 shrink-0 text-success" />,
  fail: <CircleX aria-label="Failed" className="size-4 shrink-0 text-error" />,
  unclear: <CircleDashed aria-label="Unclear" className="size-4 shrink-0 text-warning" />,
  running: <CircleDashed aria-label="Running" className="size-4 shrink-0 text-muted" />,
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
        arrive(() => controller.signal.aborted || setResult((was) => same(was, { key, evidence, error: '' })));
      })
      .catch((e: unknown) => {
        arrive(() => controller.signal.aborted || setResult({ key, evidence: null, error: describeError(e) }));
      });
    return () => controller.abort();
  }, [session.id, session.history, key, tree.version, finished, api]);
  const evidence = finished && result?.key === key ? result.evidence : null;
  const error = finished && result?.key === key ? result.error : '';
  return { evidence, error };
}

/**
 * Checks, claims and edited files of the finished turn, inside Changes: over the files as a button at the foot
 * (`inFoot`), which says the result and opens the rest above it, and in place of the files where there are none. Output
 * opens the existing output panel.
 */
export function FinishEvidence({
  evidence,
  error: loadError,
  asked,
  inFoot,
  items,
  onShowOutput,
}: Readonly<{
  evidence: TurnEvidence | null;
  error: string;
  /** Asked for by name (the Checks row). */
  asked: boolean;
  inFoot: boolean;
  items: readonly Item[];
  onShowOutput: (output: CommandOutput) => void;
}>) {
  const read = useBodyRead();
  const [outputError, setOutputError] = useState('');
  const [shown, setShown] = useState(false);
  // After the press that asked for it, which would close it again.
  useEffect(() => {
    if (!asked) return;
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [asked]);
  const checks = evidence?.checks ?? [];
  const claims = evidence?.claims ?? [];
  const files = evidence?.files ?? [];
  const unverified = claims.filter((c) => !c.verified).length;
  const error = loadError || outputError;
  if (!error && checks.length + claims.length + files.length === 0) return null;

  const result = checksResult(evidence) ?? evidenceResult({ evidence, error: loadError });
  function show(c: EvidenceCheck) {
    const showOutput = (body: Item) => {
      setShown(false);
      onShowOutput({
        id: c.item_id,
        name: c.command,
        title: c.command,
        text: body.tool?.output ?? '',
        markdown: false,
      });
    };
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
  const all = (
    <div className="flex flex-col gap-3">
      {unverified > 0 && (
        <Tag tone="warning" className="self-start">
          {unverified} {unverified === 1 ? 'claim' : 'claims'} not verified
        </Tag>
      )}
      {(checks.length > 0 || claims.length > 0) && (
        <List>
          {checkRows(checks).map((runs) => {
            const c = runs[0];
            const run = (r: EvidenceCheck) => (
              <p className="text-caption text-muted">
                <code className="font-mono text-caption text-body">{r.command}</code>
                {checkDetail(r) && <span> · {checkDetail(r)}</span>}
              </p>
            );
            const output = (r: EvidenceCheck) =>
              r.has_output ? (
                <Button size="sm" variant="subtle" tone="info" onClick={() => show(r)}>
                  Show output
                </Button>
              ) : undefined;
            return runs.length === 1 ? (
              <ListItem key={c.item_id} mark={MARK[c.outcome]} title={checkText(c.kinds)} actions={output(c)}>
                {run(c)}
              </ListItem>
            ) : (
              <ListItem
                key={c.item_id}
                mark={MARK[c.outcome]}
                title={
                  <Disclosure summary={`${checkText(c.kinds)} ×${runs.length}`}>
                    <ul className="flex flex-col gap-1.5">
                      {runs.map((r) => (
                        <li key={r.item_id} className="flex items-start gap-3">
                          <div className="min-w-0 flex-1">{run(r)}</div>
                          {output(r)}
                        </li>
                      ))}
                    </ul>
                  </Disclosure>
                }
              />
            );
          })}
          {checks.length === 0 && (
            <ListItem
              mark={<CircleDashed aria-hidden="true" className="size-4 shrink-0 text-faint" />}
              title={<span className="text-muted">No tests, builds or linters ran in this turn.</span>}
            />
          )}
          {claims.map((c, i) => (
            <ListItem
              key={`claim-${i}`}
              mark={
                c.verified ? (
                  <CheckCircle2 aria-label="Verified" className="size-4 shrink-0 text-success" />
                ) : (
                  <CircleDashed aria-label="Not verified" className="size-4 shrink-0 text-warning" />
                )
              }
              title={`“${c.text}”`}
            >
              <p className={cn('break-words', c.verified ? 'text-muted' : 'text-warning')}>
                {c.verified ? `Backed by ${c.detail}` : c.detail}
              </p>
            </ListItem>
          ))}
        </List>
      )}
      {error && (
        <p role="alert" className="text-caption text-error">
          {error}
        </p>
      )}
      {files.length > 0 && (
        <div className="flex flex-col gap-1">
          <Heading level={3} size="caption">
            Changed in this turn
          </Heading>
          <List compact className="max-h-60 overflow-y-auto overflow-x-hidden overscroll-contain">
            {files.map((f) => (
              <ListItem
                key={f.path}
                mark={<FileDiff aria-hidden="true" className="size-3.5 shrink-0 text-faint" />}
                title={<span className="block truncate font-mono text-caption">{f.path}</span>}
                actions={
                  f.additions !== undefined ? (
                    <span className="font-mono text-meta">
                      <LineCounts additions={f.additions} deletions={f.deletions ?? 0} />
                    </span>
                  ) : undefined
                }
              />
            ))}
          </List>
        </div>
      )}
    </div>
  );
  if (!inFoot)
    return (
      <section
        aria-label="Evidence"
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-3 py-2"
      >
        {all}
      </section>
    );
  return (
    <Popover
      side="top"
      align="start"
      className="w-[30rem]"
      title="Evidence of the last turn"
      open={shown}
      onOpenChange={setShown}
      trigger={
        <Button variant="subtle" tone="neutral">
          {result && MARK[result.outcome]}
          {result?.words ?? 'Evidence'}
        </Button>
      }
    >
      {all}
    </Popover>
  );
}
