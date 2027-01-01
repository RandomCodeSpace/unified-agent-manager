import type { AccountUsage } from '../../src/api';
import { AppProvider, type AppContextValue, useApp, useUsage } from '../../src/components/common';
import { UsageButton, UsageWindow } from '../../src/components/UsageButton';

/** The button and its window, with the real idle loader between them as in the app. */
export function UsageView() {
  const app = useApp();
  const usage = useUsage();
  return (
    <AppProvider value={{ ...app } as AppContextValue} usage={usage ?? ({ quotas: [], stale: false } as AccountUsage)}>
      <UsageButton />
      <UsageWindow onAddPrices={() => {}} />
    </AppProvider>
  );
}
