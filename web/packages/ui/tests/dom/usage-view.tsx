import { useState } from 'react';
import type { AccountUsage } from '../../src/api';
import { AppProvider, type AppContextValue, useApp, useUsage } from '../../src/components/common';
import { UsageButton, UsagePage } from '../../src/components/UsageButton';

/** Use the real idle loader, with the same split between the sidebar and the page as in the app. */
export function UsageView() {
  const app = useApp();
  const usage = useUsage();
  const [open, setOpen] = useState(false);
  return (
    <AppProvider
      value={{ ...app, openUsage: () => setOpen(true) } as AppContextValue}
      usage={usage ?? ({ quotas: [], stale: false } as AccountUsage)}
    >
      <UsageButton />
      {open && <UsagePage onClose={() => setOpen(false)} onAddPrices={() => setOpen(false)} />}
    </AppProvider>
  );
}
