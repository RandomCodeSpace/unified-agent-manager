// Edit project, as a page beside the thread list: each change is saved at once, with Undo in the line under its control.
import { Field, Separator } from '@nodaic/ui';
import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  DEFAULT_BRANCH_PREFIX,
  describeError,
  offers,
  type BranchLinkDetection,
  type Project,
  type SessionSummary,
} from '../../api';
import { useApi } from '../../ApiContext';
import { useSaved } from '../../lib/useSaved';
import { Note, ProjectBadge, useApp } from '../common';
import { styleItems } from '../OutputStyles';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import { badgeChoice, IconPicker } from './IconPicker';
import { canImport, PreviousSessions } from './PreviousSessions';
import { ProjectFolders } from './ProjectFolders';
import { ProjectFrame } from './ProjectFrame';
import { ProjectRoutines } from './ProjectRoutines';
import { ProjectSkills } from './ProjectSkills';
import { RemoveProject } from './RemoveProject';

type Patch = Parameters<ReturnType<typeof useApi>['updateProject']>[1];
const trim = (text: string) => text.trim();

/** Where a detected branch link came from: the GitLab project's own web address, or the origin remote. */
const detectedFrom = ({ source, gitlab_url }: BranchLinkDetection) =>
  source === 'gitlab' && gitlab_url ? `Read from GitLab: ${gitlab_url}.` : 'Built from the origin remote.';

export function EditProject({
  project,
  threads,
  leading,
  onUpdated,
  onRemoved,
  onClose,
  onRoutines,
  onShowThreads,
  onNotice,
  onTyped,
}: Readonly<{
  project: Project;
  /** All of the project, the archived ones too. */
  threads: readonly SessionSummary[];
  leading: ReactNode;
  onUpdated: (project: Project) => void;
  onRemoved: () => void;
  onClose: () => void;
  onRoutines: () => void;
  onShowThreads: () => void;
  onNotice: (notice: string) => void;
  /** Something is written that is not saved. */
  onTyped: (typed: boolean) => void;
}>) {
  const api = useApi();
  const { meta, settings } = useApp();
  const { id, scratch } = project;
  const save = async (patch: Patch) => onUpdated(await api.updateProject(id, patch));
  const lost = (what: string) => (reason: string) =>
    onNotice(`${what} of ${project.name} is not saved: ${reason}. What you wrote is still in Edit project.`);
  const written = useRef(new Set<string>());
  const typed = (what: string) => (open: boolean) => {
    if (open) written.current.add(what);
    else written.current.delete(what);
    onTyped(written.current.size > 0);
  };
  const name = useSaved({
    saved: project.name,
    save: (next) => save({ name: next }),
    clean: trim,
    wrong: (next) => !next && 'a project needs a name',
    onLost: lost('The name'),
    onOpen: typed('name'),
  });
  const badge = useSaved({
    saved: badgeChoice(project.badge),
    save: (next) => save({ badge: next }),
    onLost: lost('The icon'),
    onOpen: typed('badge'),
  });
  const link = useSaved({
    saved: project.branch_link ?? '',
    save: (next) => save({ branch_link: next }),
    clean: trim,
    onLost: lost('The branch link'),
    onOpen: typed('link'),
  });
  const prefix = useSaved({
    saved: project.branch_prefix ?? '',
    save: (next) => save({ branch_prefix: next }),
    clean: trim,
    onLost: lost('The branch prefix'),
    onOpen: typed('prefix'),
  });
  const style = useSaved({
    saved: project.output_style ?? '',
    save: (next) => save({ output_style: next }),
    onLost: lost('The output style'),
    onOpen: typed('style'),
  });
  const skills = useSaved({
    saved: project.skills,
    save: (next) => save({ skills: next ?? null }),
    onLost: lost('The choice of skills'),
    onOpen: typed('skills'),
  });

  const [detecting, setDetecting] = useState(false);
  const detect = useCallback(async () => {
    setDetecting(true);
    try {
      return await api.detectBranchLink(id);
    } finally {
      setDetecting(false);
    }
  }, [api, id]);
  const fillLink = () =>
    detect().then(
      (found) =>
        link.put({ value: found.branch_link, back: { value: link.value }, said: `Saved. ${detectedFrom(found)}` }),
      (e: unknown) => link.refuse(describeError(e), () => void fillLink()),
    );

  const image = badge.value.pinned ? undefined : project.badge.image;
  const globalPrefix = settings.branch_prefix ?? DEFAULT_BRANCH_PREFIX;
  const builtin = meta?.output_styles ?? [];
  const styled = !!(settings.output_styles?.length || builtin.length);
  /** What a field with a text needs to be saved as it is left, and at Enter. */
  const text = (field: typeof name) => ({
    value: field.value,
    'aria-invalid': field.invalid || undefined,
    onBlur: field.commit,
    onKeyDown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) field.commit();
    },
  });
  return (
    <ProjectFrame
      label="Edit project"
      leading={leading}
      small={
        <>
          <ProjectBadge badge={{ ...project.badge, ...badge.value }} size="s" />
          <span className="min-w-0 truncate" title={scratch ? undefined : project.dir}>
            {scratch ? 'Each thread has a folder of its own' : project.dir}
          </span>
        </>
      }
      title={project.name}
      note="Each change is saved at once"
      onClose={onClose}
      columnLabel="About this project"
      column={
        <>
          <ProjectRoutines projectId={id} onOpen={onRoutines} />
          {canImport(meta) && !scratch && <PreviousSessions project={project} />}
          {!scratch && (
            <RemoveProject project={project} threads={threads} onShowThreads={onShowThreads} onRemoved={onRemoved} />
          )}
        </>
      }
    >
      <div className="flex shrink-0 flex-col px-4 pt-1 pb-4 sm:px-6 [@media(max-height:40rem)]:pt-0 [@media(max-height:40rem)]:pb-1 @3xl/page:min-h-0 @3xl/page:overflow-x-hidden @3xl/page:overflow-y-auto">
        {/* No Project keeps its name, and has no branches, remote, folders or previous sessions to offer. */}
        <Field
          row
          label="Name and icon"
          answer={name.answeredAt > badge.answeredAt ? name.answer : badge.answer}
          action={
            image && (
              <Note role="status" className="min-w-0 truncate my-[3px]">
                <span title={image.path}>Using {image.path}</span>
              </Note>
            )
          }
        >
          <div className="flex items-center gap-1.5">
            <IconPicker project={project} choice={badge} />
            <Input
              aria-label="Name"
              className="min-w-0 flex-1"
              disabled={scratch}
              {...text(name)}
              onChange={(e) => name.write(e.target.value)}
            />
          </div>
        </Field>
        {!scratch && (
          <Field
            row
            label="Branch link"
            hint="{branch} is the name of the branch."
            answer={link.answer}
            action={
              offers(project, 'detect_link') && (
                <Button size="xs" tone="info" loading={detecting} onClick={() => void fillLink()}>
                  Detect from git remote
                </Button>
              )
            }
          >
            <Input
              spellCheck={false}
              autoComplete="off"
              placeholder="https://github.com/org/repo/tree/{branch}"
              {...text(link)}
              onChange={(e) => link.write(e.target.value)}
            />
          </Field>
        )}
        {!scratch && (
          <Field
            row
            label="Branch prefix"
            hint={`For new branches. Empty: ${globalPrefix ? `${globalPrefix} from Settings` : 'no prefix, as in Settings'}.`}
            answer={prefix.answer}
          >
            <Input
              code
              spellCheck={false}
              autoComplete="off"
              placeholder={globalPrefix || 'No prefix'}
              {...text(prefix)}
              onChange={(e) => prefix.write(e.target.value)}
            />
          </Field>
        )}
        {styled && (
          <Field row label="Output style" hint="How agents write. A thread can have its own." answer={style.answer}>
            <Select
              wide
              value={style.value}
              items={styleItems(settings, style.value, builtin)}
              onValueChange={(next) => style.put({ value: next, back: { value: style.value } })}
            />
          </Field>
        )}
        <ProjectSkills project={project} choice={skills} />
        {!scratch && (
          <>
            <Separator className="mt-1 mb-3 [@media(max-height:40rem)]:mt-0 [@media(max-height:40rem)]:mb-1.5" />
            <ProjectFolders project={project} onTyped={typed('folder')} />
          </>
        )}
      </div>
    </ProjectFrame>
  );
}
