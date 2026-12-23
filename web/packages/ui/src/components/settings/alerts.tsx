import { Check, Send, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type AlertFormat, type AlertKind, type Alerts, type AlertsChange } from '../../api';
import { cn } from '../../lib/cn';
import { Note, Skeleton } from '../common';
import { Row } from '../TaskDefaults';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { Switch } from '../ui/switch';
import { SETTINGS_SEGMENTS, Section, type AddSetting } from './parts';

const FORMATS: { value: AlertFormat; label: string }[] = [
  { value: 'json', label: 'Plain JSON' },
  { value: 'text', label: 'Slack/Teams text' },
  { value: 'ntfy', label: 'ntfy' },
];

const KINDS: { value: AlertKind; label: string }[] = [
  { value: 'question', label: 'A thread needs an answer' },
  { value: 'permission', label: 'A thread needs a permission' },
  { value: 'failed', label: 'A thread failed' },
  { value: 'finished', label: 'A thread finished' },
  { value: 'ship', label: 'The Ship of a thread is stuck' },
  { value: 'disk', label: 'A disk is nearly full' },
];

/**
 * Settings → Server → Alerts to a web address: the notices UAM also sends to one web address. The address can hold a secret, so the
 * server gives back its host only; it is typed again to change it.
 */
export function AlertsSettings() {
  const api = useApi();
  const id = useId();
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The address being typed; null while the saved one stands. */
  const [draft, setDraft] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    let current = true;
    api.alerts().then(
      (next) => {
        if (!current) return;
        setAlerts(next);
        setError(null);
      },
      (e: unknown) => current && setError(`Could not read the alert settings: ${describeError(e)}`),
    );
    return () => {
      current = false;
    };
  }, [api, loads]);

  async function save(change: AlertsChange) {
    setSaving(true);
    setError(null);
    setTest(null);
    try {
      setAlerts(await api.changeAlerts(change));
      return true;
    } catch (e) {
      setError(`Could not save: ${describeError(e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function saveAddress(e: FormEvent) {
    e.preventDefault();
    if (draft?.trim() && (await save({ url: draft }))) setDraft(null);
  }

  async function sendTest() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testAlerts());
    } catch (e) {
      setTest({ ok: false, text: describeError(e) });
    } finally {
      setTesting(false);
    }
  }

  if (!alerts) {
    if (!error) return <Skeleton label="Loading the alert settings…" rows={4} />;
    return (
      <div className="flex flex-col items-start gap-2">
        <Note tone="error" role="alert">
          {error}
        </Note>
        <Button variant="secondary" onClick={() => setLoads((n) => n + 1)}>
          Try again
        </Button>
      </div>
    );
  }

  const typing = draft !== null || !alerts.host;
  const TestIcon = test?.ok ? Check : TriangleAlert;
  return (
    <div className="flex flex-col gap-4">
      <Row
        id="alerts-on"
        label="Send alerts to a web address"
        helpVisible
        help="An alert has the thread's title, its state and its address. It has no text from the conversation, no file names and no prompt. The title can repeat words of your first message."
      >
        <Switch
          aria-label="Send alerts to a web address"
          aria-describedby="alerts-on-help"
          checked={alerts.on}
          disabled={saving || (!alerts.on && !alerts.host)}
          onCheckedChange={(on) => void save({ on })}
        />
      </Row>
      <form className="flex min-w-0 flex-col gap-1.5" onSubmit={(e) => void saveAddress(e)}>
        <label htmlFor={typing ? `${id}-url` : undefined} className="text-ui font-medium text-ink">
          Address
        </label>
        {typing ? (
          <>
            <div className="flex max-w-xl flex-wrap items-center gap-2">
              <Input
                id={`${id}-url`}
                className="flex-1 basis-56"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://ntfy.example.com/my-topic"
                aria-describedby={`${id}-url-note`}
                disabled={saving}
                value={draft ?? ''}
                onChange={(e) => setDraft(e.target.value)}
              />
              <Button type="submit" size="lg" variant="primary" loading={saving} disabled={!draft?.trim()}>
                Save
              </Button>
              {alerts.host && (
                <Button size="lg" disabled={saving} onClick={() => setDraft(null)}>
                  Cancel
                </Button>
              )}
              {alerts.error && (
                <Button size="lg" disabled={saving} onClick={() => void save({ url: '' })}>
                  Remove
                </Button>
              )}
            </div>
            <Note id={`${id}-url-note`}>
              It must start with https://. http:// works only for this server (localhost). After you save it, UAM shows
              only its host.
            </Note>
          </>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 text-ui text-body [overflow-wrap:anywhere]">{alerts.host}</span>
            <Button variant="secondary" disabled={saving} onClick={() => setDraft('')}>
              Change
            </Button>
            <Button disabled={saving} onClick={() => void save({ url: '' })}>
              Remove
            </Button>
          </div>
        )}
        {alerts.error && <Note tone="error">{alerts.error}</Note>}
      </form>
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-format`} className="text-ui font-medium text-ink">
          Format
        </span>
        <Segmented
          aria-labelledby={`${id}-format`}
          className={SETTINGS_SEGMENTS}
          disabled={saving}
          value={alerts.format}
          onValueChange={(format) => void save({ format: format as AlertFormat })}
          items={FORMATS}
        />
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-ui font-medium text-ink">Send when</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          {KINDS.map(({ value, label }) => (
            <label key={value} className="flex min-h-6 items-center gap-2 text-ui text-body pointer-coarse:min-h-11">
              <Checkbox
                checked={alerts.notices.includes(value)}
                disabled={saving}
                onCheckedChange={(on) =>
                  void save({ notices: on ? [...alerts.notices, value] : alerts.notices.filter((k) => k !== value) })
                }
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button variant="secondary" loading={testing} disabled={!alerts.host || saving} onClick={() => void sendTest()}>
          <Send aria-hidden="true" />
          Send a test
        </Button>
        <p role="status" className="min-w-0 text-ui text-body empty:hidden">
          {test && (
            <span className="flex items-start gap-2">
              <TestIcon
                aria-hidden="true"
                className={cn('mt-0.5 size-4 shrink-0', test.ok ? 'text-success' : 'text-warning')}
              />
              {test.text}
            </span>
          )}
        </p>
      </div>
    </div>
  );
}

export function searchAlerts(add: AddSetting) {
  // One hit for the page's one form: what it holds is read only when the page opens.
  add('alerts', 'alerts-on', 'Send alerts to a web address', 'webhook url format send when', undefined, [
    ...KINDS.map((k) => k.label),
    ...FORMATS.map((f) => f.label),
  ]);
}

export function AlertsPage() {
  return (
    <Section id="alerts" title="Alerts to a web address">
      <AlertsSettings />
    </Section>
  );
}
