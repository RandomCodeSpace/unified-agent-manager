import type { ReactNode } from 'react';
import { Note } from './common';

/** A model in a menu: its name, with the note ("hidden in Settings", "not offered now") in parentheses. */
export const choiceLabel = (name: string, note?: string): string => (note ? `${name} (${note.toLowerCase()})` : name);

/** A field of a form of a project or a routine, with its label above and its hint below. */
export function Field({
  id,
  label,
  hint,
  children,
}: Readonly<{
  id: string;
  label: string;
  hint?: string;
  /** Has no effect: a hint is always in sight. The dialogs of a project still give it. */
  hintVisible?: boolean;
  children: ReactNode;
}>) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-caption text-muted">
        {label}
      </label>
      {children}
      {hint && <Note id={`${id}-hint`}>{hint}</Note>}
    </div>
  );
}
