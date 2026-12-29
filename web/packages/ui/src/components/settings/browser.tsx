import { useState } from 'react';
import { saveMotion, type Motion } from '../../lib/motion';
import { disableNotifications, enableNotifications, loadNotifyMode, notifySupport } from '../../lib/notify';
import { saveLook } from '../../lib/look';
import { currentLook, saveTheme, type Look, type Theme } from '../../lib/theme';
import { Note } from '../common';
import { Row } from '../TaskDefaults';
import { Segmented } from '../ui/segmented';
import { Section, SwitchRow, SETTINGS_SEGMENTS, type AddSetting, type SearchSources } from './parts';

const motionLabels: Record<Motion, string> = {
  minimal: 'Minimal',
  off: 'Off',
  on: 'Always on',
  system: 'Match system',
};
// Four segments share a phone's width, so Match system reads System there; its name stays Match system.
const motionItems = Object.entries(motionLabels).map(([value, label]) => ({
  value,
  label:
    value === 'system' ? (
      <>
        <span aria-hidden="true" className="sm:hidden">
          System
        </span>
        <span className="max-sm:sr-only">{label}</span>
      </>
    ) : (
      label
    ),
}));

/** Notifications for this browser (lib/notify.ts): permission is asked only when the switch is turned on. */
function NotifyRow() {
  const [support] = useState(notifySupport);
  const [mode, setMode] = useState(loadNotifyMode);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function toggle(on: boolean) {
    setProblem(null);
    setBusy(true);
    try {
      if (!on) {
        await disableNotifications();
        setMode(null);
        return;
      }
      const result = await enableNotifications();
      if ('error' in result) setProblem(result.error);
      else setMode(result.mode);
    } finally {
      setBusy(false);
    }
  }
  let help =
    'When a thread asks you something, needs your permission, fails or finishes, unless you are looking at it.';
  if (support === 'home-screen')
    help =
      'On iPhone and iPad this works in the Home Screen app only: tap Share, then Add to Home Screen, open UAM from there and turn this on.';
  else if (support === 'none') help = 'This browser cannot show notifications.';
  else if (mode === 'push') help += ' They arrive even with UAM closed.';
  else if (mode === 'page') help += ' This browser shows them only while UAM is open in a tab.';
  return (
    <>
      <SwitchRow
        id="notify"
        label="Notify me when a thread needs me or finishes"
        help={help}
        helpVisible={support !== 'ok'}
        checked={mode !== null}
        disabled={busy || support !== 'ok'}
        onChange={(on) => void toggle(on)}
      />
      {problem && (
        <Note tone="error" role="alert">
          {problem}
        </Note>
      )}
    </>
  );
}

const lookLabels: Record<Look, string> = { paper: 'Paper', transit: 'Transit' };

export function searchBrowser(add: AddSetting, { theme, motion }: SearchSources) {
  add('browser', 'notify', 'Notify me when a thread needs me or finishes', 'notifications push alerts');
  add(
    'browser',
    'look',
    'Look',
    'appearance design font colours',
    lookLabels[currentLook()],
    Object.values(lookLabels),
  );
  add('browser', 'theme', 'Theme', 'appearance', { light: 'Light', dark: 'Dark', system: 'Match system' }[theme], [
    'Light',
    'Dark',
    'Match system',
  ]);
  add('browser', 'motion', 'Motion', 'animation reduced', motionLabels[motion], Object.values(motionLabels));
}

/** The look of the whole app. Its fonts and colours load on the first choice, so the page can change a moment later. */
function LookRow() {
  const [look, setLook] = useState(currentLook);
  const [failed, setFailed] = useState(false);
  return (
    <>
      <Row
        id="look"
        label="Look"
        help="Paper is warm and quiet. Transit has strong lines and signal colours, and is near black in Dark."
      >
        <Segmented
          aria-labelledby="look-label"
          aria-describedby="look-help"
          className={SETTINGS_SEGMENTS}
          value={look}
          onValueChange={(v) => {
            setLook(v as Look);
            setFailed(false);
            saveLook(v as Look).catch(() => {
              setLook(currentLook());
              setFailed(true);
            });
          }}
          items={(['paper', 'transit'] as const).map((value) => ({ value, label: lookLabels[value] }))}
        />
      </Row>
      {failed && (
        <Note tone="error" role="alert">
          The look did not load. Check the connection and choose it again.
        </Note>
      )}
    </>
  );
}

/** Appearance & notifications. The window keeps the theme and the motion, which its list and its search name too. */
export function BrowserPage({
  theme,
  setTheme,
  motion,
  setMotion,
}: Readonly<{
  theme: Theme;
  setTheme: (theme: Theme) => void;
  motion: Motion;
  setMotion: (motion: Motion) => void;
}>) {
  return (
    <Section id="browser" title="Appearance & notifications">
      <NotifyRow />
      <LookRow />
      <Row id="theme" label="Theme" help="Match system follows your OS's light or dark setting as it changes.">
        <Segmented
          aria-labelledby="theme-label"
          aria-describedby="theme-help"
          className={SETTINGS_SEGMENTS}
          value={theme}
          onValueChange={(v) => {
            setTheme(v as Theme);
            saveTheme(v as Theme);
          }}
          items={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
            { value: 'system', label: 'Match system' },
          ]}
        />
      </Row>
      <Row
        id="motion"
        label="Motion"
        help="Minimal animates only the live status, even with system motion reduced. It pauses under load. Match system follows your device. Always on enables all effects. Off disables animation."
      >
        <Segmented
          aria-labelledby="motion-label"
          aria-describedby="motion-help"
          className={SETTINGS_SEGMENTS}
          value={motion}
          onValueChange={(v) => {
            setMotion(v as Motion);
            saveMotion(v as Motion);
          }}
          items={motionItems}
        />
      </Row>
    </Section>
  );
}
