import { useEffect, useState } from 'react';
import { Switch } from '../ui/switch';

/** What the compaction costs, said beside the switch. Empty says nothing. */
const COST = 'Forgets older detail and delays this message.';

/**
 * Whether the time `at` has come. It turns true when it does, with no reload: a Thread's prompt cache can
 * expire while its composer is open.
 */
export function usePassed(at: string | undefined): boolean {
  const [passed, setPassed] = useState<string>();
  useEffect(() => {
    const wait = at ? Date.parse(at) - Date.now() : NaN;
    // A timer holds less than 2^31 ms; a time that far away, or none, never comes here.
    if (!(wait < 2 ** 31)) return;
    const timer = window.setTimeout(() => setPassed(at), Math.max(wait, 0));
    return () => window.clearTimeout(timer);
  }, [at]);
  return !!at && passed === at;
}

/**
 * The "Compact first" switch, a row under the message box (docs/guide/usage-and-budgets.md "Compact first"): on,
 * Send compacts the conversation and then sends the message. The composer shows it only once the Thread's
 * prompt cache has expired.
 */
export function CompactFirst({
  on,
  onChange,
  disabled,
}: Readonly<{ on: boolean; onChange: (on: boolean) => void; disabled: boolean }>) {
  return (
    <div className="flex items-center gap-2 px-3.5 pt-1 text-caption text-muted">
      <Switch
        aria-label="Compact first"
        aria-describedby="compact-first-note"
        checked={on}
        onCheckedChange={onChange}
        disabled={disabled}
      />
      <span className="shrink-0 text-body">Compact first</span>
      <span id="compact-first-note" className="min-w-0 truncate">
        Prompt cache expired. {COST}
      </span>
    </div>
  );
}
