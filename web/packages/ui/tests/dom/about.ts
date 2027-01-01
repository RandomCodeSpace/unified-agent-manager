import { screen, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/** Presses the info mark "About <label>" and gives the text that it shows. */
export async function about(user: UserEvent, label: string, inside?: HTMLElement) {
  const mark = (inside ? within(inside) : screen).getByRole('button', { name: `About ${label}` });
  await user.click(mark);
  const text = screen.getByRole('tooltip').textContent;
  await user.click(mark);
  return text;
}
