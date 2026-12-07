import { ArrowUpRight } from 'lucide-react';
import { modelDisplayName, providerLabel, type MindMapRunRecord, type MindMapStatus } from '../../api';
import { cn } from '../../lib/cn';
import { Note, WorkingMark, useApp } from '../common';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { HelpTip } from '../ui/tooltip';
import { fmtDate } from './graph';

const RUN_STATUS: Readonly<
  Record<MindMapRunRecord['status'], { label: string; tone: 'success' | 'warning' | 'accent' }>
> = {
  complete: { label: 'Complete', tone: 'success' },
  partial: { label: 'Stopped at budget', tone: 'warning' },
  open: { label: 'In progress', tone: 'accent' },
};

const TONE_CLASS = {
  success: 'text-success',
  warning: 'text-warning',
  accent: 'text-accent',
} as const;

export function RunsView({
  status,
  runs,
  onOpenTask,
}: Readonly<{
  status: MindMapStatus | null;
  runs: MindMapRunRecord[];
  onOpenTask: (threadId: string) => void;
}>) {
  const { meta } = useApp();
  const pending = status?.pending_prompts ?? 0;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-4 md:p-6">
      <div className="grid gap-6 lg:grid-cols-[minmax(18rem,24rem)_minmax(0,1fr)]">
        <section className="flex flex-col gap-3 self-start rounded-lg bg-raised p-5 shadow-raised">
          <div className="flex items-center gap-1.5">
            <h2 className="text-title text-ink">Runs</h2>
            <HelpTip label="Runs">
              Prompt indexing and secret masking run locally. Starting a run creates a thread in UAM on the provider and
              model you choose.
            </HelpTip>
          </div>

          <div className="flex flex-col gap-1">
            <p className="text-display-sm text-ink tabular-nums">
              {pending} pending prompt{pending === 1 ? '' : 's'}
            </p>
            {status?.decision_model && (
              <p className="text-caption text-muted">
                Decision model: <span className="text-ink">{modelDisplayName(meta, status.decision_model)}</span>
              </p>
            )}
          </div>

          {status?.run && (
            <div className="flex items-center justify-between gap-2 rounded-sm bg-sunken px-3 py-2">
              <span className="flex items-center gap-2 text-caption text-ink">
                <WorkingMark />
                Run #{status.run.id} in progress
              </span>
              {status.run.thread_id && (
                <Button variant="link" onClick={() => onOpenTask(status.run!.thread_id)}>
                  Open thread
                  <ArrowUpRight />
                </Button>
              )}
            </div>
          )}

          {status && !status.available && (
            <Note tone="warn">{status.reason || 'Mind map runs are currently unavailable.'}</Note>
          )}
        </section>

        <section aria-label="Run history" className="flex min-w-0 flex-col gap-3">
          <h2 className="text-eyebrow uppercase text-muted">History</h2>
          {runs.length > 0 ? (
            <div className="flex flex-col gap-2">
              {runs.map((r) => {
                const st = RUN_STATUS[r.status] ?? { label: r.status, tone: 'accent' as const };
                const extractionModel = r.model ? modelDisplayName(meta, r.model) : '—';
                const matchingModel = r.match_model ? modelDisplayName(meta, r.match_model) : '—';
                return (
                  <article key={r.id} className="flex flex-col gap-2 rounded-lg bg-raised p-4 shadow-raised">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-ui font-semibold text-ink">{fmtDate(r.date) || r.date}</span>
                      <Chip fill="outline" className={cn(TONE_CLASS[st.tone])}>
                        {st.label}
                      </Chip>
                      <span className="text-caption text-muted">{providerLabel(meta, r.provider)}</span>
                      <span className="flex-1" />
                      {r.thread_id && (
                        <Button variant="link" onClick={() => onOpenTask(r.thread_id)}>
                          Open thread
                          <ArrowUpRight />
                        </Button>
                      )}
                    </div>

                    <dl className="grid gap-x-4 gap-y-1 text-caption sm:grid-cols-2">
                      <div className="flex min-w-0 gap-1.5">
                        <dt className="shrink-0 text-muted">Extraction &amp; explanations:</dt>
                        <dd className="min-w-0 truncate font-medium text-ink">{extractionModel}</dd>
                      </div>
                      <div className="flex min-w-0 gap-1.5">
                        <dt className="shrink-0 text-muted">Matching:</dt>
                        <dd className="min-w-0 truncate font-medium text-ink">{matchingModel}</dd>
                      </div>
                    </dl>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption tabular-nums text-muted">
                      <span>{r.prompts} prompts</span>
                      <span>{r.calls} calls</span>
                      {r.match_calls > 0 && <span>{r.match_calls} match calls</span>}
                      <span>{r.cards} cards</span>
                      <span>{r.auto_applied} auto-applied</span>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg bg-raised p-5 shadow-raised">
              <p className="text-ui text-muted">No runs yet.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
