// What the browser knows to be broken without a check (Settings → Server → Health), from the catalogs it holds.
import type { ProviderInfo } from '../api';

/** Why no Copilot model can run for want of a sign-in, '' when nothing is wrong. */
export function accountProblem(providers: readonly ProviderInfo[] | undefined): string {
  if (providers?.some((p) => p.sign_in_rejected)) return 'GitHub rejects the sign-in';
  return providers?.some((p) => p.signed_out) ? 'Signed out' : '';
}

/** A newer CLI is only offered on its page; an update is asked for once the installed CLI is too old to start. */
export function cliProblem(providers: readonly ProviderInfo[] | undefined): string {
  return providers?.some((p) => p.cli_too_old) ? 'Copilot CLI update required' : '';
}
