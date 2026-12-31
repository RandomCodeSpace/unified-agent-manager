// Why an assisted Thread still asks for a permission.
import { modelDisplayName, type Interaction, type Meta } from '../../api';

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
