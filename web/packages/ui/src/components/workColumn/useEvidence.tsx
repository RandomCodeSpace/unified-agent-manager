// The finished turn's checks and claims at the head of Changes: open when the Checks row of the work column led there,
// else folded over the files.

import { useMemo, useState } from 'react';
import type { Item } from '../../api';
import { FinishEvidence, type useTurnEvidence } from '../Finish';
import type { TaskPanels } from '../task/TaskSidePanels';
import type { WorkActions } from './links';

/** `filesShown`: Changes has files to list. Also gives what the rows of the column open. */
export function useEvidence(
  turnEvidence: ReturnType<typeof useTurnEvidence>,
  liveItems: Item[],
  panels: TaskPanels,
  filesShown: boolean,
) {
  const { openChangesAt, toggleArtifacts } = panels;
  // The Checks row opens Changes at the evidence; every other way opens it at the files, the evidence folded.
  const [evidenceAsked, setEvidenceAsked] = useState(false);
  if (evidenceAsked && !panels.anyMounted) setEvidenceAsked(false);
  const evidenceOpen = evidenceAsked || !filesShown;
  // Held while it has nothing to show, whatever the turn streams.
  const evidence = useMemo(
    () =>
      (turnEvidence.evidence || turnEvidence.error) && (
        <FinishEvidence
          evidence={turnEvidence.evidence}
          error={turnEvidence.error}
          open={evidenceOpen}
          items={liveItems}
          onShowOutput={panels.showOutput}
        />
      ),
    [turnEvidence.evidence, turnEvidence.error, evidenceOpen, liveItems, panels.showOutput],
  );
  const workActions = useMemo<WorkActions>(
    () => ({
      openChanges: openChangesAt,
      openEvidence: () => {
        openChangesAt();
        setEvidenceAsked(true);
      },
      toggleArtifacts,
    }),
    [openChangesAt, toggleArtifacts],
  );
  return { evidence, workActions };
}
