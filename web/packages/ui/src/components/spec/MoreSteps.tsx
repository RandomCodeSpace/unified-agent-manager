import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Bug, ChevronDown, ChevronRight, CircleDot, GitBranch, Lightbulb, Puzzle } from 'lucide-react';
import type { ReactNode } from 'react';
import type { SpecCommandSet, SpecFeature, SpecHook } from '../../api';
import { cn } from '../../lib/cn';
import { commandWord, extensionStepsOn, setName } from '../../lib/spec';
import { hookLabel } from '../../lib/specHooks';
import { useSettings } from '../common';
import { useTaskActions } from '../taskActions';
import { Button } from '../ui/button';
import { Menu, type ActionItem } from '../ui/menu';
import type { SpecControl } from './useSpec';
import { itemClass, menuClass } from '../ui/floating';

/** A set with more commands than this folds into one line that opens a submenu. */
const FOLD_OVER = 3;

const skillCode = (skill: string) => <span className="font-mono text-code-sm text-muted">{skill}</span>;

function setIcon(set: SpecCommandSet): ReactNode {
  if (set.id === 'bug') return <Bug />;
  if (set.id === 'github') return <CircleDot />;
  if (set.new_thread) return <Lightbulb />;
  return <Puzzle />;
}

/** The hooks offered at the boundary, under "Suggested after Plan" (and "Suggested before Tasks"), each one Run away. */
function offeredGroups(feature: SpecFeature, offered: SpecHook[]): { title: string; hooks: SpecHook[] }[] {
  const groups: { title: string; hooks: SpecHook[] }[] = [];
  for (const h of offered) {
    const step = feature.steps.find((s) => s.id === h.step)?.label ?? h.step;
    const title = `Suggested ${h.when} ${step}`;
    const group = groups.find((g) => g.title === title);
    if (group) group.hooks.push(h);
    else groups.push({ title, hooks: [h] });
  }
  return groups;
}

/**
 * More steps (owner pick C): everything Spec Kit extensions add next to the next-step button, with Settings → SDD's
 * "Show extension hooks and commands" on. Its count is the optional hooks offered at the current step boundary; the
 * menu lists them first, then each installed command set. A hook or a command of the Thread's runs as its turn, as
 * the step buttons do; a set that is a workflow of its own opens a new Thread's draft in the Project with its command.
 * `open` and `onOpenChange` control the composer row's menu, which a hook in the timeline opens.
 */
export function MoreSteps({
  feature,
  control,
  off,
  open,
  onOpenChange,
}: Readonly<{
  feature: SpecFeature;
  control: SpecControl;
  off: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}>) {
  const settings = useSettings();
  const { continueFrom } = useTaskActions();
  const offered = feature.offered ?? [];
  const sets = control.state?.command_sets ?? [];
  if (!extensionStepsOn(settings) || (!offered.length && !sets.length)) return null;
  const item = (key: string, label: string, run: () => void, more: Partial<ActionItem> = {}): ActionItem => ({
    key,
    label,
    onSelect: run,
    ...more,
  });
  const commandItems = (set: SpecCommandSet): ActionItem[] =>
    set.commands.flatMap((c) =>
      set.new_thread && !continueFrom
        ? []
        : [
            item(
              c.skill,
              commandWord(c.command),
              () =>
                set.new_thread ? continueFrom?.(control.projectId, `/${c.skill}`, true) : control.run(`/${c.skill}`),
              { icon: setIcon(set), end: skillCode(c.skill), disabled: !set.new_thread && off },
            ),
          ],
    );
  return (
    <Menu.Root modal={false} open={open} onOpenChange={onOpenChange && ((o) => onOpenChange(o))}>
      <Menu.Trigger
        render={
          <Button
            size="sm"
            variant="secondary"
            aria-label={offered.length ? `More steps, ${offered.length} suggested` : 'More steps'}
          />
        }
      >
        More steps
        {offered.length > 0 && (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-attention-wash px-1 text-meta font-semibold text-attention tabular-nums">
            {offered.length}
          </span>
        )}
        <ChevronDown />
      </Menu.Trigger>
      <Menu.Content align="end" side="top" className="w-max max-w-[min(26rem,calc(100vw-16px))]">
        {offeredGroups(feature, offered).map((g, i) => (
          <Menu.Group key={g.title}>
            {i > 0 && <Menu.Separator />}
            <Menu.Label>{g.title}</Menu.Label>
            <Menu.Actions
              items={g.hooks.map((h) =>
                item(h.skill, hookLabel(h.command), () => void control.runHook(h), {
                  icon: h.extension === 'git' ? <GitBranch /> : <Puzzle />,
                  detail: h.prompt && !/^Execute speckit[.\w-]*\?$/.test(h.prompt) ? h.prompt : undefined,
                  end: skillCode(h.skill),
                  disabled: off,
                }),
              )}
            />
          </Menu.Group>
        ))}
        {sets.map((set, i) => {
          const items = commandItems(set);
          if (!items.length) return null;
          return (
            <Menu.Group key={set.id}>
              {(i > 0 || offered.length > 0) && <Menu.Separator />}
              <Menu.Label>{setName(set.name)}</Menu.Label>
              {items.length > FOLD_OVER ? <FoldedSet set={set} items={items} /> : <Menu.Actions items={items} />}
            </Menu.Group>
          );
        })}
      </Menu.Content>
    </Menu.Root>
  );
}

/** A long set as one line, "Intake, Research, Define, Shape, Decide  5 ›", that opens its commands. */
function FoldedSet({ set, items }: Readonly<{ set: SpecCommandSet; items: ActionItem[] }>) {
  return (
    <BaseMenu.SubmenuRoot>
      <BaseMenu.SubmenuTrigger className={cn(itemClass, 'data-popup-open:bg-fill')}>
        {setIcon(set)}
        <span className="min-w-0 flex-1 truncate">{items.map((i) => i.label).join(', ')}</span>
        <span className="text-caption text-muted tabular-nums">{items.length}</span>
        <ChevronRight />
      </BaseMenu.SubmenuTrigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner side="right" align="start" sideOffset={4} collisionPadding={8} className="z-50">
          <BaseMenu.Popup className={cn(menuClass, 'w-max max-w-[min(22rem,calc(100vw-16px))]')}>
            <Menu.Actions items={items} />
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.SubmenuRoot>
  );
}
