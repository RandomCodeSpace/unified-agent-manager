import { Check, Equal } from 'lucide-react';
import { Fragment, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type MindMapRule, type MindMapRulesResponse } from '../../api';
import { cn } from '../../lib/cn';
import { Note } from '../common';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Dialog } from '../ui/dialog';
import { HelpTip, Tip } from '../ui/tooltip';
import { promptCountLabel, type NormalizedGraph } from './graph';

const SECTION_HEADING = '## Learned from how I think (managed by UAM)';

export function RulesView({
  data,
  normalized,
  onRefreshRules,
  onToast,
}: Readonly<{
  data: MindMapRulesResponse;
  normalized: NormalizedGraph;
  onRefreshRules: () => Promise<boolean>;
  onToast: (msg: string, onAction?: () => void, actionLabel?: string) => void;
}>) {
  const api = useApi();
  const all = data.rules;
  const targets =
    data.targets.length > 0
      ? data.targets
      : [...new Set(all.flatMap((r) => r.targets))].map((name) => ({ name, path: name }));

  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [selectedTarget, setSelectedTarget] = useState<string>(() => targets[0]?.name ?? '');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');

  const isTicked = (conceptId: string) => !excluded.has(conceptId);
  const activeTarget = targets.find((t) => t.name === selectedTarget) ?? targets[0];
  const checkedProposed = all.filter((r) => r.status === 'proposed' && isTicked(r.concept_id));
  const n = checkedProposed.length;
  const ruleWord = `rule${n === 1 ? '' : 's'}`;
  const affectedTargets = targets.filter((t) => checkedProposed.some((r) => r.targets.includes(t.name)));

  const toggle = (conceptId: string, checked: boolean) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (checked) next.delete(conceptId);
      else next.add(conceptId);
      return next;
    });
  };

  async function writeRules() {
    const ids = checkedProposed.map((r) => r.concept_id);
    if (!ids.length || busy) return;
    setBusy(true);
    try {
      const { written } = await api.writeMindMapRules(ids);
      await onRefreshRules();
      const msg = written.length > 0 ? `Written: ${written.join(', ')}` : 'No files were written.';
      setResult(msg);
      onToast(msg);
    } catch (err) {
      const msg = `Write failed: ${describeError(err)}`;
      setResult(msg);
      onToast(msg, () => setConfirmOpen(true), 'Retry');
    } finally {
      setBusy(false);
    }
  }

  const renderRow = (r: MindMapRule) => {
    const concept = normalized.byId[r.concept_id];
    const theme = concept ? normalized.themeById[concept.theme] : undefined;
    const label = concept?.label ?? r.concept_id;
    return (
      <div key={r.concept_id} className="flex items-start gap-3 rounded-md bg-raised p-3.5 shadow-raised">
        <div className="pt-0.5">
          {r.status === 'proposed' ? (
            <Checkbox
              aria-label={`Include the rule for ${label}`}
              checked={isTicked(r.concept_id)}
              onCheckedChange={(checked) => toggle(r.concept_id, checked)}
            />
          ) : (
            <Tip label={r.status === 'written' ? 'Written' : 'Already covered'}>
              <span className="inline-flex size-4 items-center justify-center text-muted">
                {r.status === 'written' ? (
                  <Check aria-hidden="true" className="size-4 text-success" />
                ) : (
                  <Equal aria-hidden="true" className="size-4 text-muted" />
                )}
              </span>
            </Tip>
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5 text-caption text-muted">
            {theme && (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: theme.color }}
              />
            )}
            <span className="font-medium text-ink [overflow-wrap:anywhere]">{label}</span>
            {concept && <span>· {promptCountLabel(concept.evidence_count)}</span>}
          </div>
          <p className="text-ui text-body [overflow-wrap:anywhere]">{r.text}</p>
          {r.covered_by && (
            <p className="text-caption text-muted [overflow-wrap:anywhere]">Already covered: “{r.covered_by}”</p>
          )}
          {r.targets.length > 0 && (
            <div className="mt-0.5 flex flex-wrap gap-1.5">
              {r.targets.map((t) => (
                <span key={t} className="rounded-xs bg-sunken px-1.5 py-0.5 font-mono text-meta text-muted">
                  {t}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderGroup = (title: string, status: MindMapRule['status']) => {
    const group = all.filter((r) => r.status === status);
    if (!group.length) return null;
    return (
      <section className="flex flex-col gap-2">
        <h3 className="text-eyebrow uppercase text-muted">
          {title} · {group.length}
        </h3>
        {group.map(renderRow)}
      </section>
    );
  };

  const inTarget = (status: MindMapRule['status']) =>
    activeTarget ? all.filter((r) => r.status === status && r.targets.includes(activeTarget.name)) : [];
  const writtenInTarget = inTarget('written');
  const addsInTarget = inTarget('proposed').filter((r) => isTicked(r.concept_id));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-4 md:p-6">
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(20rem,1fr)]">
        <section className="flex min-w-0 flex-col gap-4">
          <div className="flex items-center gap-1.5">
            <h2 className="text-title text-ink">Agent rules</h2>
            <HelpTip label="Agent rules">
              Concepts you promoted become instructions every agent reads. Nothing is written until you confirm.
            </HelpTip>
          </div>
          {renderGroup('Proposed', 'proposed')}
          {renderGroup('Written', 'written')}
          {renderGroup('Already covered by your existing rules', 'covered')}
          {all.length === 0 && (
            <div className="rounded-lg bg-raised p-5 shadow-raised">
              <p className="text-ui text-muted">No rules yet.</p>
            </div>
          )}
        </section>

        <section
          aria-label="Preview of the change"
          className="flex min-w-0 flex-col gap-3 self-start rounded-lg bg-raised p-4 shadow-raised"
        >
          {targets.length > 0 && (
            <div role="group" aria-label="Target files" className="flex flex-wrap gap-1.5">
              {targets.map((t) => {
                const active = activeTarget?.name === t.name;
                return (
                  <button
                    key={t.name}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedTarget(t.name)}
                    className={cn(
                      'inline-flex h-8 items-center rounded-sm px-2.5 font-mono text-caption transition-colors pointer-coarse:min-h-11',
                      active
                        ? 'bg-fill-strong font-medium text-ink'
                        : 'bg-tint-well text-muted hover:bg-fill-hover hover:text-ink',
                    )}
                  >
                    {t.name}
                  </button>
                );
              })}
            </div>
          )}

          {activeTarget && (
            <p className="font-mono text-code-sm text-muted [overflow-wrap:anywhere]">{activeTarget.path}</p>
          )}

          {result && <Note role="status">{result}</Note>}

          <pre className="overflow-x-auto rounded-md bg-code-bg p-3 font-mono text-code-sm leading-relaxed text-body shadow-well">
            <span className="block text-muted">{'  …your existing instructions stay untouched…'}</span>
            <span className="block text-muted">{`  ${SECTION_HEADING}`}</span>
            {writtenInTarget.map((r) => (
              <span key={r.concept_id} className="block text-muted">
                {`  - ${r.text}`}
              </span>
            ))}
            {addsInTarget.length > 0 ? (
              addsInTarget.map((r) => (
                <span key={r.concept_id} className="block bg-diff-add-bg text-diff-add-text">
                  {`+ - ${r.text}`}
                </span>
              ))
            ) : (
              <span className="block text-muted">{'  (no new rules for this file)'}</span>
            )}
          </pre>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-caption text-muted">
              {activeTarget ? `${addsInTarget.length} new for ${activeTarget.name}` : `${n} selected`}
            </span>
            <Button variant="primary" loading={busy} disabled={n === 0} onClick={() => setConfirmOpen(true)}>
              Write {n} {ruleWord} to agent files
            </Button>
          </div>
        </section>
      </div>

      <Dialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`Write ${n} ${ruleWord} to your agent files?`}
        description="These files will be updated. A backup is taken first."
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() => {
                setConfirmOpen(false);
                void writeRules();
              }}
            >
              Write {n} {ruleWord}
            </Button>
          </>
        }
      >
        <ul aria-label="Files to write" className="flex flex-col gap-1.5">
          {(affectedTargets.length > 0 ? affectedTargets : targets).map((t) => (
            <Fragment key={t.name}>
              <li className="rounded-sm bg-sunken px-3 py-2 font-mono text-code-sm text-ink [overflow-wrap:anywhere]">
                {t.path}
              </li>
            </Fragment>
          ))}
        </ul>
      </Dialog>
    </div>
  );
}
