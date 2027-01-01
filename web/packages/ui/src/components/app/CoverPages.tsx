// Settings and the pages over the thread, in one piece of code that comes as soon as the page is idle (components/behindHome.ts).
import type { ComponentProps } from 'react';
import { ProjectPages } from './ProjectPages';
import { RoutinesOver } from './RoutinesOver';
import { SettingsOver } from './SettingsOver';

type Props = Readonly<
  ComponentProps<typeof SettingsOver> & ComponentProps<typeof RoutinesOver> & ComponentProps<typeof ProjectPages>
>;

export const CoverPages = ({ onPage, onLogout, onOpenTask, onClose, ...pages }: Props) => (
  <>
    <SettingsOver view={pages.view} onPage={onPage} onClose={onClose} onLogout={onLogout} />
    <RoutinesOver view={pages.view} leading={pages.leading} onOpenTask={onOpenTask} onClose={onClose} />
    <ProjectPages {...pages} />
  </>
);
