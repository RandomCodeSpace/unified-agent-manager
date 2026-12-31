// Alerts: notifications in this browser, and the same notices to one web address.
import { CheckboxGroup, SendIcon, SettingGroup, Text } from '@nodaic/ui';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type AlertFormat, type AlertKind, type Alerts, type AlertsChange } from '../../api';
import { disableNotifications, enableNotifications, loadNotifyMode, notifySupport } from '../../lib/notify';
import { Note, Skeleton } from '../common';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Segmented } from '../ui/segmented';
import { Fault, Page, RowAnswer, SettingRow, SwitchRow, type AddSetting } from './parts';
import { useRows } from './save';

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

export function searchAlerts(add: AddSetting) {
  add('alerts', 'notify', 'Notify me when a thread needs me or finishes', 'notifications push alerts browser');
  // What the address has is read only when the page opens.
  add('alerts', 'alerts-on', 'Send alerts to a web address', 'webhook url address', undefined, []);
  add(
    'alerts',
    'alerts-format',
    'Format',
    'alert webhook',
    undefined,
    FORMATS.map((f) => f.label),
  );
  add(
    'alerts',
    'alerts-kinds',
    'Send when',
    'alert notices',
    undefined,
    KINDS.map((k) => k.label),
  );
}

export function AlertsPage() {
  return (
    <Page>
      <SettingGroup title="This browser">
        <NotifyRow />
      </SettingGroup>
      <WebAddress />
    </Page>
  );
}

/** The browser asks for its permission only when the switch is turned on. */
function NotifyRow() {
  const [support] = useState(notifySupport);
  const [mode, setMode] = useState(loadNotifyMode);
  const { run, waits } = useRows();
  const toggle = (on: boolean) =>
    run(
      'notify',
      async () => {
        if (!on) {
          await disableNotifications();
          setMode(null);
          return;
        }
        const result = await enableNotifications();
        if ('error' in result) throw new Error(result.error);
        setMode(result.mode);
      },
      { doing: on ? 'Asking the browser' : 'Turning off', done: false },
    );
  let help = 'Not for the thread that you look at. They arrive even with UAM closed, where the browser can do that.';
  if (support === 'home-screen')
    help =
      'On iPhone and iPad this works in the Home Screen app only: tap Share, then Add to Home Screen, open UAM from there and turn this on.';
  else if (support === 'none') help = 'This browser cannot show notifications.';
  else if (mode === 'push') help = 'Not for the thread that you look at. They arrive even with UAM closed.';
  else if (mode === 'page')
    help = 'Not for the thread that you look at. This browser shows them only while UAM is open.';
  return (
    <SwitchRow
      id="notify"
      title="Notify me when a thread needs me or finishes"
      help={help}
      more="When a thread asks you something, needs your permission, fails or finishes."
      on={mode !== null}
      disabled={waits('notify') || support !== 'ok'}
      patch={(on) => void toggle(on)}
    />
  );
}

/** The address can hold a secret, so the service gives back its host only, and what is typed here is not kept. */
function WebAddress() {
  const api = useApi();
  const { run, waits } = useRows();
  const [alerts, setAlerts] = useState<Alerts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const read = useCallback(
    () =>
      api.alerts().then(
        (next) => {
          setAlerts(next);
          setError(null);
        },
        (e: unknown) => setError(describeError(e)),
      ),
    [api],
  );
  useEffect(() => {
    void read();
  }, [read]);
  if (!alerts)
    return error ? (
      <Fault
        tone="danger"
        role="alert"
        title="The alert settings could not be read"
        action={
          <Button size="sm" variant="secondary" onClick={() => void read()}>
            Try again
          </Button>
        }
      >
        {error}
      </Fault>
    ) : (
      <Skeleton label="Loading the alert settings…" rows={4} />
    );

  const change = (id: string, next: AlertsChange, back?: AlertsChange) => {
    setTest(null);
    const send = (patch: AlertsChange) => api.changeAlerts(patch).then(setAlerts);
    return run(id, () => send(next), { undo: back && (() => void run(id, () => send(back), { done: false })) });
  };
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
  return (
    <>
      <SettingGroup
        title="A web address"
        detail="An alert has the title of the thread, its state and its address. No text of the conversation."
      >
        <Address alerts={alerts} change={(url) => change('alerts-address', { url })} />
        <SettingRow id="alerts-format" title="Format">
          <Segmented
            value={alerts.format}
            onValueChange={(format) =>
              void change('alerts-format', { format: format as AlertFormat }, { format: alerts.format })
            }
            items={FORMATS}
          />
        </SettingRow>
        <SwitchRow
          id="alerts-on"
          title="Send alerts"
          help={
            alerts.host
              ? 'The title of a thread can repeat words of your first message.'
              : 'Off. Save an address first.'
          }
          on={alerts.on}
          disabled={waits('alerts-on') || (!alerts.on && !alerts.host)}
          patch={(on) => void change('alerts-on', { on }, { on: !on })}
        />
      </SettingGroup>
      <SettingGroup title="Send when" data-setting="alerts-kinds">
        <CheckboxGroup
          className="py-2"
          columns
          aria-label="Send when"
          options={KINDS}
          value={alerts.notices}
          onValueChange={(notices) => void change('alerts-kinds', { notices })}
        />
        <RowAnswer id="alerts-kinds" />
        <div className="flex flex-wrap items-center gap-3 py-2">
          <Button
            size="sm"
            variant="secondary"
            loading={testing}
            disabled={!alerts.host}
            onClick={() => void sendTest()}
          >
            <SendIcon />
            Send a test
          </Button>
          <div role="status" className="min-w-0">
            {test && (
              <Text size="s" tone={test.ok ? 'success' : 'danger'}>
                {test.text}
              </Text>
            )}
          </div>
        </div>
      </SettingGroup>
    </>
  );
}

function Address({ alerts, change }: Readonly<{ alerts: Alerts; change: (url: string) => Promise<boolean> }>) {
  const { waits } = useRows();
  /** The address that is typed; null while the saved one stands. */
  const [draft, setDraft] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const busy = waits('alerts-address');
  const typing = draft !== null || (!alerts.host && !alerts.error);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!busy && draft?.trim()) void change(draft).then((ok) => ok && setDraft(null));
  }
  return (
    <SettingRow
      id="alerts-address"
      title="Address"
      help={
        alerts.error ? (
          <Note tone="error">{alerts.error}</Note>
        ) : (
          'It must start with https://. After you save it, UAM shows only its host.'
        )
      }
      more="http:// works only for this server (localhost)."
      question={
        asked
          ? {
              title: 'The address will be lost, and alerts stop.',
              text: <p>UAM knows only its host here. To send alerts again, you must type it again.</p>,
              onCancel: () => setAsked(false),
              actions: (
                <Button
                  variant="destructive"
                  onClick={() => {
                    setAsked(false);
                    void change('');
                  }}
                >
                  Remove the address
                </Button>
              ),
            }
          : null
      }
    >
      {typing ? (
        <form className="flex min-w-0 items-center gap-2 max-sm:flex-wrap" onSubmit={submit}>
          <Input
            className="w-76 max-w-full min-w-0"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="https://ntfy.example.com/my-topic"
            readOnly={busy}
            value={draft ?? ''}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={busy || !draft?.trim()}>
            Save
          </Button>
          {(alerts.host || alerts.error) && (
            <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
              Cancel
            </Button>
          )}
        </form>
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 text-ui [overflow-wrap:anywhere]">{alerts.host}</span>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDraft('')}>
            Change
          </Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAsked(true)}>
            Remove…
          </Button>
        </div>
      )}
    </SettingRow>
  );
}
