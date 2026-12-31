// The room that the page has: whether it is a phone (the sidebar is a drawer), a narrow or a low window, or one where
// an opened sidebar lays over the content.
import { useMedia } from '../components/common/primitives';
import { PHONE } from './phone';

/** Below this the Changes sheet covers the column, and the sidebar starts collapsed to its rail. Phones use a drawer instead of the sidebar (PHONE). */
const NARROW = '(max-width: 959px)';
/** A window too low for the changed files above an open change, or for a long list above them (a 1280x600 laptop screen). */
export const LOW = '(height < 700px)';
/** Below this an opened sidebar lays over the rail and the content instead of taking a column. */
const SIDEBAR_OVER = '(max-width: 759px)';

export function usePageSize() {
  const narrow = useMedia(NARROW);
  const low = useMedia(LOW);
  const phone = useMedia(PHONE);
  const over = useMedia(SIDEBAR_OVER) && !phone;
  return { narrow, low, phone, over };
}

export type PageSize = ReturnType<typeof usePageSize>;
