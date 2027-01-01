// The menu of a group in the list of threads.
import { Menu } from '@nodaic/ui';
import { CheckCheck, Pencil, Pin, PinOff, Ungroup } from 'lucide-react';
import type { ReactElement } from 'react';
import { readOnly } from '../../api';
import { useStore } from '../../lib/page';
import { plural } from '../../lib/plural';
import { canSettle } from '../../lib/tasks';
import { useTaskActions, type TaskActions } from '../taskActions';
import { ActionItems, type ActionItem } from '../ui/actions';

export function GroupMenu({ id, trigger }: Readonly<{ id: string; trigger: ReactElement }>) {
  const a = useTaskActions();
  const store = useStore();
  return (
    <Menu defaultOpen trigger={trigger} side="bottom" align="end">
      {() => <Entries {...{ id, a, store }} />}
    </Menu>
  );
}

/** Read as the menu opens. */
function Entries({ id, a, store }: Readonly<{ id: string; a: TaskActions; store: ReturnType<typeof useStore> }>) {
  const members = store.now().sessions.filter((s) => s.thread_group?.id === id && !readOnly(s));
  const pinned = members.filter((s) => s.pinned);
  const ready = members.filter(canSettle);
  const items: ActionItem[] = [
    { key: 'edit', label: 'Edit group…', icon: <Pencil />, onSelect: () => a.editGroup?.({ id }) },
    pinned.length
      ? {
          key: 'pin',
          label: 'Unpin group',
          icon: <PinOff />,
          onSelect: () => pinned.forEach((s) => a.pin?.(s.id, false)),
        }
      : // One pinned member brings the whole group to the top.
        {
          key: 'pin',
          label: 'Pin group',
          icon: <Pin />,
          disabled: !members.length,
          onSelect: () => a.pin?.(members[0].id, true),
        },
  ];
  if (ready.length)
    items.push({
      key: 'settle',
      label: `Settle ${plural(ready.length, 'thread')}`,
      icon: <CheckCheck />,
      onSelect: () => ready.forEach((s) => a.settle(s.id)),
    });
  items.push({
    key: 'ungroup',
    label: 'Ungroup',
    icon: <Ungroup />,
    separator: true,
    onSelect: () => a.dropGroup?.(id),
  });
  return <ActionItems items={items} />;
}
