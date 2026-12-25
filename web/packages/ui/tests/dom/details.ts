import { fireEvent } from '@testing-library/react';

/** Opens the details under each line of the conversation in `root`: what UAM and other agents did stands only there. */
export function openDetails(root: ParentNode = document.body) {
  for (const line of root.querySelectorAll('[data-turn-steps][aria-expanded="false"]')) fireEvent.click(line);
}
