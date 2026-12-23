import { Check, CircleX, Download, RefreshCw, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type Health, type HealthCheck } from '../../api';
import { saveBlob } from '../../lib/assist';
import { cn } from '../../lib/cn';
import { Note, Skeleton, dateTime, timeAgo } from '../common';
import { SETTINGS_PAGES, type SettingsPage } from '../SettingsNav';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Section } from './parts';

const STATES: Record<HealthCheck['state'], { label: string; icon: LucideIcon; tone: string }> = {
  ok: { label: 'OK', icon: Check, tone: 'text-success' },
  look: { label: 'Look at this', icon: TriangleAlert, tone: 'text-warning' },
  broken: { label: 'Broken', icon: CircleX, tone: 'text-error' },
};

function CheckRow({ check, onOpenPage }: Readonly<{ check: HealthCheck; onOpenPage: (id: SettingsPage) => void }>) {
  const { label, icon: Icon, tone } = STATES[check.state];
  const page = SETTINGS_PAGES.find((p) => p.id === check.page);
  return (
    <li className="flex items-start gap-3 py-2.5">
      <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', tone)} />
      <div className="flex min-w-0 flex-1 flex-wrap items-start gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-1 basis-56 flex-col gap-0.5">
          <p className="text-ui text-body [overflow-wrap:anywhere]">
            <span className="font-medium text-ink">{check.name}</span> <span className="sr-only">{label}</span>{' '}
            <span>{check.text}</span>
            {check.detail && (
              <>
                {' '}
                <span className="text-muted">{check.detail}</span>
              </>
            )}
          </p>
          {check.fix && <Note>{check.fix}</Note>}
        </div>
        {page && (
          <Button size="sm" variant="secondary" className="-my-1" onClick={() => onOpenPage(page.id)}>
            {`Open ${page.label}`}
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * Settings → Server → Health: what the server finds about itself, with the next step for what is not OK. The checks
 * run when the page opens and on Check again only. Download a report shows the report's text, then saves that file.
 */
export function HealthSettings({ onOpenPage }: Readonly<{ onOpenPage: (id: SettingsPage) => void }>) {
  const api = useApi();
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState(0);
  const [running, setRunning] = useState(true);
  const [report, setReport] = useState<{ blob: Blob; name: string; text: string } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    let current = true;
    api
      .health()
      .then(
        (next) => {
          if (!current) return;
          setHealth(next);
          setError(null);
        },
        (e: unknown) => current && setError(`Could not run the checks: ${describeError(e)}`),
      )
      .finally(() => current && setRunning(false));
    return () => {
      current = false;
    };
  }, [api, runs]);

  async function openReport() {
    setReading(true);
    setError(null);
    try {
      const file = await api.healthReport();
      setReport({ ...file, text: await file.blob.text() });
      setReportOpen(true);
    } catch (e) {
      setError(`Could not make the report: ${describeError(e)}`);
    } finally {
      setReading(false);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {health ? (
        <ul aria-label="Checks" aria-busy={running} className="flex flex-col divide-y divide-hairline">
          {health.checks.map((check, i) => (
            <CheckRow key={`${i}-${check.name}`} check={check} onOpenPage={onOpenPage} />
          ))}
        </ul>
      ) : (
        running && <Skeleton label="Running the checks…" rows={6} />
      )}
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          loading={running}
          onClick={() => {
            setRunning(true);
            setRuns((n) => n + 1);
          }}
        >
          <RefreshCw aria-hidden="true" />
          Check again
        </Button>
        <Button variant="secondary" loading={reading} disabled={!health} onClick={() => void openReport()}>
          <Download aria-hidden="true" />
          Download a report
        </Button>
        {health && (
          <span className="text-caption text-muted">
            Checked{' '}
            <time dateTime={health.checked_at} title={dateTime(health.checked_at)}>
              {timeAgo(health.checked_at)}
            </time>
          </span>
        )}
      </div>
      <Dialog
        open={reportOpen}
        onOpenChange={setReportOpen}
        onClosed={() => setReport(null)}
        title="Report"
        description="This is the whole file, as it is saved."
        className="sm:max-w-3xl"
        footer={
          <Button
            variant="primary"
            onClick={() => {
              if (report) saveBlob(report.blob, report.name);
              setReportOpen(false);
            }}
          >
            <Download aria-hidden="true" />
            Download
          </Button>
        }
      >
        <section aria-label="Report text" className="overflow-x-auto rounded-md bg-tint-well p-3">
          <pre className="font-mono text-meta text-body">{report?.text}</pre>
        </section>
      </Dialog>
    </div>
  );
}

export function HealthPage({ searching, open }: Readonly<{ searching: boolean; open: (id: SettingsPage) => void }>) {
  return (
    <Section id="health" title="Health">
      {/* Finding a setting mounts every page that matches, at each key: that must not run the checks. */}
      {searching ? <Note>Open Health to run the checks.</Note> : <HealthSettings onOpenPage={open} />}
    </Section>
  );
}
