import { useState } from 'react';
import type { ViewState } from '../../lib/useViewState';
import { SettingsWindow, type SettingsWindowProps } from './SettingsWindow';

/** A window over the page that is open: the thread behind it goes on. On a phone it fills the screen. */
export function SettingsOver({
  view: { page },
  ...props
}: Readonly<{ view: ViewState } & Omit<SettingsWindowProps, 'open' | 'at'>>) {
  const open = page?.kind === 'settings';
  // It keeps its page while it goes out of view, and what is typed in it after that.
  const [at, setAt] = useState(open ? page.at : null);
  if (open && at !== page.at) setAt(page.at);
  return at && <SettingsWindow open={open} at={at} {...props} />;
}
