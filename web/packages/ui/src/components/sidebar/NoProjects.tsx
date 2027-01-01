import { InfoTip } from '@nodaic/ui';
import { FolderPlus } from 'lucide-react';
import { Button } from '../ui/button';

/** The sidebar before the first project: only beside Settings or Routines, because else Home shows. */
export const NoProjects = ({ onAddProject }: Readonly<{ onAddProject: () => void }>) => (
  <div className="flex flex-col items-start gap-3 px-4 pt-6">
    <p className="flex items-center gap-1 text-ui text-muted">
      No projects yet.
      <InfoTip label="projects">A project is a folder on this host.</InfoTip>
    </p>
    <Button variant="secondary" size="sm" onClick={onAddProject}>
      <FolderPlus />
      Add project
    </Button>
  </div>
);
