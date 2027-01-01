import type { RowSection } from '@nodaic/ui';
import { rowsIn } from '../sidebar/items';

/**
 * Says which result the arrow keys chose, as the focus stays in the field. The rows are buttons in a list, so they cannot
 * be the options of the field (`aria-activedescendant`).
 */
export function ChosenResult({ id, sections }: Readonly<{ id: string | undefined; sections: readonly RowSection[] }>) {
  const rows = id ? sections.flatMap((section) => rowsIn(section.rows)) : [];
  const at = rows.findIndex((row) => row.id === id);
  return <output className="sr-only">{rows[at] && `${rows[at].title}, ${at + 1} of ${rows.length}`}</output>;
}
