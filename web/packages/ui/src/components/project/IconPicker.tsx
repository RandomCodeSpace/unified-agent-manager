import { ColorChoice, IconChoice, Popover, Separator, type ColorChoiceOption, type IconChoiceOption } from '@nodaic/ui';
import { ChevronDown } from 'lucide-react';
import { useRef, useState } from 'react';
import { describeError, type Badge, type BadgeColor, type Project } from '../../api';
import { useApi } from '../../ApiContext';
import type { Saved } from '../../lib/useSaved';
import { ProjectBadge } from '../common';
import { PROJECT_EMOJI, PROJECT_ICONS, projectIcon } from '../common/status';
import { Button } from '../ui/button';

/** The colors to pick for a Project's badge, each a color of data of the look. */
const COLORS: ColorChoiceOption<BadgeColor>[] = [
  { value: 'blue', label: 'Blue', series: 1 },
  { value: 'orange', label: 'Orange', series: 2 },
  { value: 'green', label: 'Green', series: 3 },
  { value: 'amber', label: 'Amber', series: 4 },
  { value: 'cyan', label: 'Cyan', series: 5 },
  { value: 'pink', label: 'Pink', series: 6 },
  { value: 'lime', label: 'Lime', series: 7 },
  { value: 'red', label: 'Red', series: 8 },
];
const ICONS: IconChoiceOption[] = [
  ...PROJECT_ICONS.map(([value, label, Glyph]) => ({ value, label, icon: <Glyph /> })),
  ...PROJECT_EMOJI.map(([value, label]) => ({ value, label, text: value })),
];
/** The badges of earlier versions that show as one of these. */
const COLOR_AS: Partial<Record<BadgeColor, BadgeColor>> = { teal: 'green', violet: 'blue' };

/** What the owner chooses of a badge, as it is saved. */
export type BadgeChoice = Required<Pick<Badge, 'icon' | 'color' | 'pinned'>>;
export const badgeChoice = ({ icon = '', color, pinned = false }: Badge): BadgeChoice => ({ icon, color, pinned });

/** The badge of a project as a button, which opens its icons and colors. Each choice is saved at once. */
export function IconPicker({
  project,
  choice,
}: Readonly<{
  project: Project;
  choice: Saved<BadgeChoice>;
}>) {
  const api = useApi();
  const button = useRef<HTMLButtonElement>(null);
  // Undo brings back the badge of the moment that this opened: the arrow keys go through many on their way.
  const [from, setFrom] = useState<BadgeChoice | null>(null);
  const [picking, setPicking] = useState(false);
  const badge = { ...project.badge, ...choice.value, icon: choice.value.icon || undefined };
  const image = badge.pinned ? undefined : badge.image;
  const [icon] = projectIcon(badge);
  const put = (next: Partial<BadgeChoice>, said?: string) =>
    choice.put({ value: { ...choice.value, ...next }, back: { value: from ?? choice.value }, said });
  /** The icon file of the folder first; without one, a model picks from the name of the project. */
  async function pick() {
    setPicking(true);
    try {
      const found = await api.suggestProjectIcon(project.id, { exclude: icon });
      put({ icon: found.icon, pinned: false }, found.local && !found.image ? 'Saved. Picked locally.' : undefined);
    } catch (e) {
      choice.refuse(describeError(e), () => void pick());
    } finally {
      setPicking(false);
    }
  }
  return (
    <>
      <Button
        ref={button}
        tone="neutral"
        aria-label="Icon and color"
        aria-haspopup="dialog"
        aria-expanded={!!from}
        className="-ml-2.5 shrink-0 gap-0.5"
        onClick={() => setFrom(from ? null : choice.value)}
      >
        <ProjectBadge badge={badge} size="l" />
        <ChevronDown aria-hidden="true" className="!size-3.5" />
      </Button>
      <Popover
        anchor={button}
        open={!!from}
        onOpenChange={(open) => !open && setFrom(null)}
        aria-label="Icon and color"
        align="start"
        className="w-83 max-w-[calc(100vw-1.5rem)]"
      >
        <IconChoice
          label="Icon"
          options={ICONS}
          value={image ? '' : icon}
          onValueChange={(value) => put({ icon: value, pinned: true })}
        />
        <Separator />
        <ColorChoice
          label="Color"
          options={COLORS}
          value={COLOR_AS[badge.color] ?? badge.color}
          onValueChange={(color) => put({ color })}
        />
        <Separator />
        <div className="-ml-2.5 flex flex-wrap items-center gap-1">
          <Button
            size="sm"
            tone="info"
            loading={picking}
            title="Looks for an icon file in the project folder first. Without one, AI picks from the name of the project alone."
            onClick={() => void pick()}
          >
            Pick one for me
          </Button>
          {!project.scratch && (
            <Button
              size="sm"
              tone="info"
              disabled={!badge.pinned}
              title={badge.image ? badge.image.path : 'UAM shows the icon file of the folder when there is one.'}
              onClick={() => put({ pinned: false })}
            >
              Use the project’s icon file
            </Button>
          )}
        </div>
      </Popover>
    </>
  );
}
