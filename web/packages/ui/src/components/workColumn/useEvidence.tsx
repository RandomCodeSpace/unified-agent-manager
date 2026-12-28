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
  // Each press draws it anew, so that it opens again after a reader folded it.
  const [evidenceAsked, setEvidenceAsked] = useState(0);
  if (evidenceAsked && !panels.panels.tabs.some((t) => t.kind === 'changes')) setEvidenceAsked(0);
  const evidenceOpen = evidenceAsked > 0 || !filesShown;
  // Held while it has nothing to show, whatever the turn streams.
  const evidence = useMemo(
    () =>
      (turnEvidence.evidence || turnEvidence.error) && (
        <FinishEvidence
          key={evidenceAsked}
          evidence={turnEvidence.evidence}
          error={turnEvidence.error}
          open={evidenceOpen}
          items={liveItems}
          onShowOutput={panels.showOutput}
        />
      ),
    [turnEvidence.evidence, turnEvidence.error, evidenceAsked, evidenceOpen, liveItems, panels.showOutput],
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
      toggleArtifacts,
    }),
    [openChangesAt, toggleArtifacts],
  );
  return { evidence, workActions };
}
