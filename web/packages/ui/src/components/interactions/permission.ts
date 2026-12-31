// What a permission card says and offers: the patch in its detail, the order of its buttons, and why an assisted Task still asks.
import { modelDisplayName, type Interaction, type Meta, type Option } from '../../api.ts';

/** A write request's detail is the path, a blank line and the CLI's git patch (CLI 1.0.113 starts it with a blank line of its own): those two parts, or null for any other detail. */
export function writePatch(detail?: string): { path: string; patch: string } | null {
  const cut = detail?.indexOf('\n\n') ?? -1;
  const patch = !detail || cut < 0 ? '' : detail.slice(cut + 2).replace(/^\n+/, '');
  if (!detail || !patch.startsWith('diff --git ')) return null;
  return { path: detail.slice(0, cut), patch };
}

// Managed requests omit the automatic approval flag. Only known one-time choices can be primary.
export function oneTimeOption(options: readonly Option[]): Option | undefined {
  return (
    options.find((o) => !o.reject && o.allow_once) ??
    options.find((o) => !o.reject && !o.hint && (o.id === 'approve_once' || o.id === 'once'))
  );
}

/** Keep the one-time choice last regardless of provider order. Risky requests have no primary action. */
export function permissionButtons(
  options: readonly Option[],
  risky: boolean,
): { option: Option; variant: 'primary' | 'warning' | 'secondary' }[] {
  const once = oneTimeOption(options);
  const ordered = [
    ...options.filter((o) => o.reject),
    ...options.filter((o) => !o.reject && o.hint && o !== once),
    ...options.filter((o) => !o.reject && !o.hint && o !== once),
    ...(once ? [once] : []),
  ];
  return ordered.map((option) => ({
    option,
    variant: option.reject
      ? 'secondary'
      : option.hint && option !== once
        ? 'warning'
        : option === once && !risky
          ? 'primary'
          : 'secondary',
  }));
}

/** Why an assisted Task still asks: the reviewer's outcome, in words. */
const REVIEW_TEXT: Record<string, string> = {
  approve: 'approved it',
  requireApproval: 'asks for your decision',
  excluded: 'did not review it',
  error: 'could not review it',
};
export function assistedNote(review: NonNullable<Interaction['assisted']>, meta: Meta | null): string {
  const outcome = REVIEW_TEXT[review.recommendation] ?? 'did not approve it';
  return `Assisted review${review.model ? ` (${modelDisplayName(meta, review.model)})` : ''} ${outcome}${review.reason ? `: ${review.reason}` : '.'}`;
}
