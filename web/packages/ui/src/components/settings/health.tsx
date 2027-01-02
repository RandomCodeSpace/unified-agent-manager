import { CheckIcon, CodeBlock, DownloadIcon, List, ListItem, RefreshIcon, SettingGroup, Text, Code } from '@nodaic/ui';
import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type Health, type HealthCheck } from '../../api';
import { saveBlob } from '../../lib/assist';
import { Skeleton, dateTime, timeAgo, useApp } from '../common';
import { SETTINGS_PAGES, settingsPage } from '../SettingsNav';
import { Button } from '../ui/button';
import { Fault, ListGroup, Page, PageLists } from './parts';
import { UamService } from './uam-service';

type Open = (page: string, setting?: string) => void;

/** The part of a page that a check is about. */
const PART: Record<string, string> = { gitlab: 'gitlab', copilot: 'account-copilot' };

/** A check that found something: what is the case, what to do, and the page that does it. */
function Finding({ check, open }: Readonly<{ check: HealthCheck; open: Open }>) {
  const page = check.page ? settingsPage(check.page) : undefined;
  return (
    <Fault
      tone={check.state === 'broken' ? 'danger' : 'warning'}
      title={check.name}
      action={
        page &&
        page !== 'health' && (
          <Button size="sm" variant="secondary" onClick={() => open(page, PART[check.page!])}>
            {`Open ${SETTINGS_PAGES.find((p) => p.id === page)!.label}`}
          </Button>
        )
      }
    >
      <p>
        <span className="sr-only">{check.state === 'broken' ? 'Broken.' : 'Look at this.'} </span>
        {check.text} {check.detail && <Code plain>{check.detail}</Code>}
      </p>
      {check.fix && <p>{check.fix}</p>}
    </Fault>
  );
}

/**
 * What is broken, then what needs a look, then UAM itself, then the checks that passed. The checks run when the page
 * opens and at Check again; `last` is the run before, which shows until the new one is there.
 */
export function HealthPage({
  last: health,
  onHealth,
  open,
}: Readonly<{ last: Health | null; onHealth: (health: Health) => void; open: Open }>) {
  const api = useApi();
  const { meta } = useApp();
  const [error, setError] = useState<{ title: string; text: string } | null>(null);
  const [runs, setRuns] = useState(0);
  const [running, setRunning] = useState(true);
  /** The report as it would be saved: it is read before it goes away from here. */
  const [report, setReport] = useState<{ blob: Blob; name: string; text: string } | null>(null);
  const [reading, setReading] = useState(false);

  useEffect(() => {
    let current = true;
    api
      .health()
      .then(
        (next) => {
          onHealth(next);
          if (current) setError(null);
        },
        (e: unknown) => current && setError({ title: 'The checks did not answer', text: describeError(e) }),
      )
      .finally(() => current && setRunning(false));
    return () => {
      current = false;
    };
  }, [api, runs, onHealth]);

  async function openReport() {
    setReading(true);
    setError(null);
    try {
      const file = await api.healthReport();
      setReport({ ...file, text: await file.blob.text() });
    } catch (e) {
      setError({ title: 'Could not make the report', text: describeError(e) });
    } finally {
      setReading(false);
    }
  }

  const checks = health?.checks ?? [];
  // UAM has a row of its own, with its version and Restart.
  const own = (c: HealthCheck) => !!meta?.service && c.name === 'UAM' && (c.state === 'ok' || c.page === 'uam');
  const of = (state: HealthCheck['state']) => checks.filter((c) => c.state === state && !own(c));
  const passed = of('ok');
  return (
    <Page
      tools={
        <>
          {health && (
            <Text as="span" size="s" tone="neutral">
              Checked{' '}
              <time dateTime={health.checked_at} title={dateTime(health.checked_at)}>
                {timeAgo(health.checked_at)}
              </time>
            </Text>
          )}
          <Button
            size="sm"
            variant="secondary"
            loading={running}
            onClick={() => {
              setRunning(true);
              setRuns((n) => n + 1);
            }}
          >
            <RefreshIcon />
            Check again
          </Button>
          <Button size="sm" variant="secondary" loading={reading} disabled={!health} onClick={() => void openReport()}>
            <DownloadIcon />
            Download a report
          </Button>
        </>
      }
    >
      {report && (
        <SettingGroup
          title="Report"
          info="This is the whole file, as it is saved."
          aside={
            <>
              <Button size="sm" onClick={() => setReport(null)}>
                Close
              </Button>
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  saveBlob(report.blob, report.name);
                  setReport(null);
                }}
              >
                <DownloadIcon />
                Download
              </Button>
            </>
          }
        >
          <CodeBlock code={report.text} label="Report text" height="large" wrap="anywhere" />
        </SettingGroup>
      )}
      {error && (
        <Fault tone="danger" role="alert" title={error.title}>
          {error.text}
        </Fault>
      )}
      <div className="flex flex-col gap-2 pt-1 empty:hidden" aria-busy={running}>
        {[...of('broken'), ...of('look')].map((check) => (
          <Finding key={check.name + check.text} check={check} open={open} />
        ))}
      </div>
      {meta?.service && <UamService />}
      {!health && running && <Skeleton label="Running the checks…" rows={6} />}
      {passed.length > 0 && (
        <PageLists
          label="Checks"
          lists={[
            {
              id: 'passed',
              title: 'Checks that passed',
              content: (
                <ListGroup title={`${passed.length} ${meta?.service ? 'more ' : ''}checks passed`}>
                  <List compact="tight" lines aria-label="Checks that passed">
                    {passed.map((check) => (
                      <ListItem
                        key={check.name + check.text}
                        mark={
                          <Text as="span" tone="success">
                            <CheckIcon />
                          </Text>
                        }
                        title={
                          <span className="grid gap-x-3 @min-[40rem]/nd-settings:grid-cols-[13.5rem_minmax(0,1fr)]">
                            <span className="font-medium">{check.name}</span>
                            <Text as="span" size="s" tone="neutral">
                              {check.text} {check.detail && <Code plain>{check.detail}</Code>}
                            </Text>
                          </span>
                        }
                      />
                    ))}
                  </List>
                </ListGroup>
              ),
            },
          ]}
        />
      )}
    </Page>
  );
}
