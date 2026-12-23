import { useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SpecOrgChoices, type SpecToolStatus, type SpecsRepoChoice } from '../../api';
import { FIRST_STEP, firstStepText, issueTurn, stepTurn } from '../../lib/spec';
import { useApp } from '../common';
import type { OrgError } from './OrgFiles';
import { sameSpecsRepo } from './SpecsRepo';
import type { SpecControl } from './useSpec';

/**
 * The setup of a spec tool from the row: what its dialog holds while it is open, and what Set up runs. The choices are
 * this setup's alone until then.
 */
export function useSetup(control: SpecControl) {
  // `org`: this Project's changes to the org files' defaults; `orgError`: the file that stopped the last try; `first`:
  // the text sent with the first step, from Settings until edited for this setup.
  const [dialog, setDialog] = useState<{
    tool: SpecToolStatus;
    mode: 'init' | 'add_copilot';
    org: SpecOrgChoices;
    orgError?: OrgError;
    first: string;
    /** The owner's notes for a first step that starts from a GitLab issue. */
    notes: string;
    /** Where this setup sends the specs, when the owner changed it here: saved just before the setup runs. */
    specs?: SpecsRepoChoice | null;
    specsError?: string;
  } | null>(null);
  const { settings } = useApp();
  const api = useApi();
  // The Project's specs repo as the service has it: the repo and this Project's folder there.
  const savedSpecs: SpecsRepoChoice | null = control.state?.specs_repo
    ? {
        dir: control.state.specs_repo.repo,
        folder: control.state.specs_repo.dir.slice(control.state.specs_repo.dir.lastIndexOf('/') + 1),
      }
    : null;
  const [dialogOpen, setOpen] = useState(false);
  // A setup an org file stopped opens the dialog again, maybe before its closing finished: that must not unmount it.
  const openNow = useRef(false);
  const setDialogOpen = (open: boolean) => {
    openNow.current = open;
    setOpen(open);
  };
  const firstDefault = (tool: SpecToolStatus) => tool.setup && firstStepText(settings, tool.tool, tool.setup.kind);
  const openSetup = (tool: SpecToolStatus, mode: 'init' | 'add_copilot') => {
    setDialog({ tool, mode, org: {}, first: firstDefault(tool) ?? '', notes: '' });
    setDialogOpen(true);
  };
  const confirmSetup = async () => {
    if (!dialog) return;
    const { tool, mode, org, first: text, notes, specs } = dialog;
    const issue = mode === 'init' ? control.issue : null;
    if (specs !== undefined && !sameSpecsRepo(specs, savedSpecs)) {
      try {
        await api.setSpecsRepo(control.projectId, specs);
      } catch (e) {
        setDialog({ ...dialog, specsError: describeError(e) });
        return;
      }
    }
    setDialogOpen(false);
    const ok = await control.runSetup(tool.tool, mode, Object.keys(org).length ? org : undefined);
    if (typeof ok === 'object') {
      // Nothing was written: the dialog comes back with the file's reason and this Project's choices.
      setDialog({ ...dialog, orgError: ok });
      setDialogOpen(true);
      return;
    }
    if (!ok) return;
    if (mode === 'add_copilot') {
      await control.check();
      return;
    }
    // Set up and start: an open Thread finds the tool again and reloads its skills, takes the tool, and its first
    // step goes as the turn.
    if (!control.draft) await control.check();
    await control.answer('accept');
    const first = tool.setup?.first_step;
    // An issue goes with Specify (Propose). A setup that starts with Constitution (Explore) runs that step as set up,
    // and the issue waits on the Thread for Specify (Propose); a draft's goes with its first message.
    if (issue && first === FIRST_STEP[tool.tool]) control.run(issueTurn(`/${tool.tool}-${first}`, issue, notes));
    else {
      if (issue) await control.keepIssue();
      if (first) control.run(stepTurn(`/${tool.tool}-${first}`, text));
    }
  };
  return {
    /** Opens the dialog for `tool`, on the texts of Settings. */
    open: openSetup,
    /** What SetupDialog draws; null while there is none. */
    dialog: dialog && {
      tool: dialog.tool,
      mode: dialog.mode,
      project: control.projectName,
      open: dialogOpen,
      onOpenChange: setDialogOpen,
      onClosed: () => !openNow.current && setDialog(null),
      onConfirm: () => void confirmSetup(),
      org: dialog.org,
      onOrg: (org: SpecOrgChoices) => {
        // A new choice for the file that stopped the last try makes its reason stale.
        const failed = dialog.orgError?.kind;
        const stale = failed && JSON.stringify(org[failed]) !== JSON.stringify(dialog.org[failed]);
        setDialog({ ...dialog, org, ...(stale && { orgError: undefined }) });
      },
      orgError: dialog.orgError,
      firstText: dialog.first,
      firstDefault: firstDefault(dialog.tool),
      onFirstText: (first: string) => setDialog({ ...dialog, first }),
      notes: dialog.notes,
      onNotes: (notes: string) => setDialog({ ...dialog, notes }),
      specsOn: !!settings.sdd_specs_repo,
      savedSpecs,
      specs: dialog.specs,
      specsError: dialog.specsError,
      onSpecs: (specs: SpecsRepoChoice | null) => setDialog({ ...dialog, specs, specsError: undefined }),
    },
  };
}
