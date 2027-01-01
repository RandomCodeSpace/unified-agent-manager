import type { AccountUsage } from '../../src/api';
import { AppProvider, type AppContextValue, useApp, useUsage } from '../../src/components/common';
import { UsageButton } from '../../src/components/UsageButton';
import { UsageWindow } from '../../src/components/UsageWindow';

/** The button and its window, with the real idle loader between them as in the app; `without` the window, which comes later. */
export function UsageView({ without = false }: Readonly<{ without?: boolean }>) {
  const app = useApp();
  const usage = useUsage();
  return (
    <AppProvider value={{ ...app } as AppContextValue} usage={usage ?? ({ quotas: [], stale: false } as AccountUsage)}>
      <UsageButton />
      {!without && <UsageWindow onAddPrices={() => {}} />}
    </AppProvider>
  );
}
