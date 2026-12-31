// The finished turn's checks and claims in Changes: open when the Checks row of the work column led there, else a button
// that says how they went.

import { useMemo, useState } from 'react';
import type { Item } from '../../api';
import { FinishEvidence, type useTurnEvidence } from '../Finish';
import type { ThreadPanelControl } from '../task/useThreadPanel';
import type { WorkActions } from './links';

/** Also gives what the rows of the column open. */
export function useEvidence(
  turnEvidence: ReturnType<typeof useTurnEvidence>,
  liveItems: Item[],
  { panel, openChangesAt, openFiles, openOutput }: ThreadPanelControl,
) {
  // The Checks row opens Changes at the evidence; every other way opens it at the files, the evidence folded.
  // Each press draws it anew, so that it opens again after a reader folded it.
  const [evidenceAsked, setEvidenceAsked] = useState(0);
  if (evidenceAsked && !panel.drawn.includes('changes')) setEvidenceAsked(0);
  const { evidence: read, error } = turnEvidence;
  // Held while it has nothing to show, whatever the turn streams.
  const evidence = useMemo(
    () =>
      read || error
        ? (inFoot: boolean) => (
            <FinishEvidence
              key={evidenceAsked}
              evidence={read}
              error={error}
              asked={evidenceAsked > 0}
              inFoot={inFoot}
              items={liveItems}
              onShowOutput={openOutput}
            />
          )
        : undefined,
    [read, error, evidenceAsked, liveItems, openOutput],
  );
  const workActions = useMemo<WorkActions>(
    () => ({
      openChanges: (path) => {
        openChangesAt(path);
        setEvidenceAsked(0);
      },
      openEvidence: () => {
        openChangesAt();
        setEvidenceAsked((n) => n + 1);
      },
      openPages: openFiles,
    }),
    [openChangesAt, openFiles],
  );
  return { evidence, workActions };
}
