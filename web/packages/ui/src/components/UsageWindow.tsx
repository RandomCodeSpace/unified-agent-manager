import { useState } from 'react';
import { closeUsage, useUsageOpen } from '../lib/usageWindow';
import { useLateCode } from '../lib/useLateCode';
import { useCodeLost } from './common/primitives';
import { loadUsage } from './UsageButton';

/** Usage at its button. Its code comes with the idle preload of the gauge, else with the first press. */
export function UsageWindow({ onAddPrices }: Readonly<{ onAddPrices: () => void }>) {
  const open = useUsageOpen();
  // It stays in the page until it is out of view.
  const [drawn, setDrawn] = useState(false);
  if (open && !drawn) setDrawn(true);
  const lost = useCodeLost();
  const code = useLateCode(drawn && loadUsage, () => {
    closeUsage();
    setDrawn(false);
    lost();
  });
  return drawn && code ? <code.UsagePanel onClosed={() => setDrawn(false)} onAddPrices={onAddPrices} /> : null;
}
