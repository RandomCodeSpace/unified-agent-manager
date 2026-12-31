import { CutText, Menu, MenuRadioGroup, Text, type MenuRadioOption } from '@nodaic/ui';
import { ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../ui/button';

/** Some of the things that a tab can show. */
export interface NameGroup {
  label: string;
  options: readonly MenuRadioOption[];
}

/** What a tab of the panel shows, by its name; the menu has the others that are open in it. */
export function NameMenu({
  name,
  detail,
  title,
  mark,
  what,
  value,
  groups,
  onShow,
}: Readonly<{
  name: string;
  /** A few quiet words after the name, for example the folder of a file. */
  detail?: string;
  /** All of the name, when it is longer. */
  title?: string;
  mark?: ReactNode;
  /** What the menu is for, for a screen reader: "another file". */
  what: string;
  value: string;
  groups: readonly NameGroup[];
  onShow: (value: string) => void;
}>) {
  const words = (
    <>
      {mark}
      <Text as="span" strong className="flex min-w-0">
        <CutText className="min-w-0">{name}</CutText>
      </Text>
      {detail && (
        <Text as="span" size="s" tone="neutral" className="min-w-0 truncate">
          {detail}
        </Text>
      )}
    </>
  );
  const shown = groups.filter(({ options }) => options.length);
  // With nothing else to show the name is only a name.
  if (shown.reduce((n, { options }) => n + options.length, 0) < 2)
    return (
      <h2 className="flex min-w-0 items-center gap-1.5 px-2.5 text-ui" title={title}>
        {words}
      </h2>
    );
  return (
    <h2 className="flex min-w-0">
      <Menu
        trigger={
          <Button size="sm" className="min-w-0" title={title}>
            {words}
            <span className="sr-only">, choose {what}</span>
            <ChevronDown aria-hidden="true" />
          </Button>
        }
      >
        {() =>
          shown.map(({ label, options }) => (
            <MenuRadioGroup
              key={label}
              closeOnChoice
              label={label}
              value={value}
              onValueChange={onShow}
              options={options}
            />
          ))
        }
      </Menu>
    </h2>
  );
}
