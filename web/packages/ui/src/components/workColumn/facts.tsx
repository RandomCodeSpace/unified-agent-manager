// Small parts of the pages of the work column that show numbers: names with their values, a quiet line, and a fold.

import { Text } from '@nodaic/ui';
import { useState, type ReactNode } from 'react';
import { Fold } from './parts';

export interface Fact {
  label: string;
  /** Before the name, for example the color of its part in the bar above. */
  mark?: ReactNode;
  value: ReactNode;
  /** Beside the value, quiet. */
  more?: ReactNode;
  /** There is no value: the words are quiet. */
  none?: boolean;
}

/** Names at the left, their values below each other at the right. */
export function Facts({ rows }: Readonly<{ rows: readonly Fact[] }>) {
  return (
    <dl className="flex flex-col gap-1 text-ui">
      {rows.map(({ label, mark, value, more, none }) => (
        <div key={label} className="flex items-baseline gap-2">
          <dt className="flex min-w-0 flex-1 items-center gap-2">
            {mark}
            <span>{label}</span>
          </dt>
          {/* A long value goes to a second line; a name is never broken in a word. */}
          <dd className="flex max-w-[65%] shrink-0 items-baseline justify-end gap-2 text-right tabular-nums">
            {more && <span className="text-caption text-muted">{more}</span>}
            <span className={none ? 'text-muted' : 'font-medium text-ink'}>{value}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export const Quiet = ({ role, children }: Readonly<{ role?: 'status'; children: ReactNode }>) => (
  <Text as="p" size="xs" tone="neutral" role={role}>
    {children}
  </Text>
);

/** A fold that is closed at first. What it holds is drawn, and read, only while it is open. */
export function ItemFold({
  label,
  right,
  openAtStart = false,
  children,
}: Readonly<{ label: string; right?: ReactNode; openAtStart?: boolean; children: ReactNode }>) {
  const [open, setOpen] = useState(openAtStart);
  return (
    <div className="flex flex-col">
      <Fold label={label} right={right} open={open} onOpen={setOpen}>
        <div className="flex flex-col gap-2 pt-1 pb-2 pl-5">{children}</div>
      </Fold>
    </div>
  );
}
