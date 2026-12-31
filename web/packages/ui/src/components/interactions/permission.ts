// The buttons of a permission in one row, and why an assisted Thread still asks for it.
import { modelDisplayName, type Interaction, type Meta, type Option } from '../../api.ts';
import { permissionButtons as placed } from '../../lib/requests.ts';

/** The buttons of the form on the message field, in their order and their weight, for a list that offers them (lib/ask.ts). */
export function permissionButtons(
  options: readonly Option[],
  risky: boolean,
): { option: Option; variant: 'primary' | 'warning' | 'secondary' }[] {
  const { no, wider, yes } = placed(options, risky);
  return [...no, ...wider, ...(yes ? [yes] : [])].map(({ option, scope, primary }) => ({
    option,
    variant: primary ? 'primary' : scope && !option.reject ? 'warning' : 'secondary',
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
