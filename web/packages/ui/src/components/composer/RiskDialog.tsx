import { ConfirmDialog } from '@nodaic/ui';
import { useConfirm } from '../ui/confirm';

/** Asks before Allow all with Autopilot, the riskiest pair, whichever way leads into it. */
export const useRiskConfirm = () => useConfirm<{ run: () => void }>();

export function RiskDialog({ confirm }: Readonly<{ confirm: ReturnType<typeof useRiskConfirm> }>) {
  return (
    <ConfirmDialog
      {...confirm.props}
      title="Switch to Allow all with Autopilot?"
      description="The agent will approve eligible permission requests and continue across turns. Spending limits and required confirmations still apply."
      confirmLabel="Switch"
      variant="danger"
      onConfirm={() => {
        const run = confirm.target?.run;
        confirm.close();
        run?.();
      }}
    />
  );
}
