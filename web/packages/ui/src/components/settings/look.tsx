// Appearance: kept in this browser, and shown at the press.
import { SettingGroup } from '@nodaic/ui';
import { useState } from 'react';
import { saveLook } from '../../lib/look';
import { saveMotion, type Motion } from '../../lib/motion';
import { currentLook, saveTheme, type Look, type Theme } from '../../lib/theme';
import { Segmented } from '../ui/segmented';
import { Page, SettingRow, type AddSetting, type SearchSources } from './parts';
import { useRows } from './save';

const looks: Record<Look, string> = { paper: 'Paper', transit: 'Transit' };
const themes: Record<Theme, string> = { light: 'Light', dark: 'Dark', system: 'Match system' };
const motions: Record<Motion, string> = { system: 'Match system', on: 'On', off: 'Off' };
const items = (labels: Record<string, string>) => Object.entries(labels).map(([value, label]) => ({ value, label }));

export function searchLook(add: AddSetting, { theme, motion }: SearchSources) {
  add('look', 'look', 'Look', 'appearance design font colours', looks[currentLook()], Object.values(looks));
  add('look', 'theme', 'Theme', 'appearance', themes[theme], Object.values(themes));
  add('look', 'motion', 'Motion', 'animation reduced', motions[motion], Object.values(motions));
}

/** Settings keeps the theme and the motion, which its list and its search name too. */
export function LookPage({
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
  const [look, setLook] = useState(currentLook);
  const { run } = useRows();
  // Its fonts and colours load on the first choice, so the page can change a moment later.
  const choose = (next: Look) =>
    run(
      'look',
      () => {
        setLook(next);
        return saveLook(next).catch(() => {
          setLook(currentLook());
          throw new Error('The look did not load.');
        });
      },
      { doing: 'Loading', done: false },
    );
  return (
    <Page>
      <SettingGroup title="This browser">
        <SettingRow id="look" title="Look" help="Paper is warm and quiet. Transit has strong lines and signal colours.">
          <Segmented value={look} onValueChange={(v) => void choose(v as Look)} items={items(looks)} />
        </SettingRow>
        <SettingRow id="theme" title="Theme">
          <Segmented
            value={theme}
            onValueChange={(v) => {
              setTheme(v as Theme);
              saveTheme(v as Theme);
            }}
            items={items(themes)}
          />
        </SettingRow>
        <SettingRow
          id="motion"
          title="Motion"
          help="Only the point of the work that runs moves. Off holds it still."
          more="It moves three steps a second. Match system follows the setting of your device."
        >
          <Segmented
            // Clear of the area around "More" that a finger presses.
            className="pointer-coarse:mt-1.5"
            value={motion}
            onValueChange={(v) => {
              setMotion(v as Motion);
              saveMotion(v as Motion);
            }}
            items={items(motions)}
          />
        </SettingRow>
      </SettingGroup>
    </Page>
  );
}
