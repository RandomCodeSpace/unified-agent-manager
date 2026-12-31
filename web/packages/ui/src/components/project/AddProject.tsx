// Add a project, as a page beside the thread list, in one step: the folder in the sheet, its name and the button in the
// column.
import { Field, Heading, Row, RowList, Text } from '@nodaic/ui';
import { Folder } from 'lucide-react';
import { useEffect, useEffectEvent, useId, useMemo, useState, type ReactNode, type SubmitEvent } from 'react';
import { describeError, isStatus, type Project } from '../../api';
import { useApi } from '../../ApiContext';
import { parentOf } from '../../lib/folders';
import { usePage } from '../../lib/page';
import { Note, useApp } from '../common';
import { FolderBrowser, useFolderChoice } from '../FolderPicker';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { ColumnPart, ProjectFrame } from './ProjectFrame';

const nameOf = (path: string) => path.split('/').filter(Boolean).at(-1) ?? '/';
/** In a narrow place the recent folders stand above the folders, so there are only a few. */
const FEW = 3;

function RecentFolders({
  folders,
  onOpen,
  short = false,
}: Readonly<{
  folders: readonly string[];
  onOpen: (path: string) => void;
  /** One line for each. */
  short?: boolean;
}>) {
  return (
    <RowList label="Recent folders" className="-mx-2.5">
      {folders.map((path) => {
        const parent = parentOf(path) ?? '/';
        return (
          <Row
            key={path}
            size={short ? undefined : 'small'}
            arrow={short}
            mark={<Folder aria-hidden="true" />}
            detail={<span title={path}>{short ? `in ${nameOf(parent)}` : parent}</span>}
            detailPlace={short ? 'beside' : undefined}
            onClick={() => onOpen(path)}
          >
            {nameOf(path)}
          </Row>
        );
      })}
    </RowList>
  );
}

export function AddProject({
  leading,
  onAdded,
  onExisting,
  onClose,
  onTyped,
}: Readonly<{
  leading: ReactNode;
  onAdded: (project: Project) => void;
  /** The folder has a project already. */
  onExisting: (projectId: string) => void;
  onClose: () => void;
  /** Something is written that is not used yet. */
  onTyped: (typed: boolean) => void;
}>) {
  const api = useApi();
  const { meta } = useApp();
  const form = useId();
  const list = useId();
  const projects = usePage((s) => s.projects);
  const choice = useFolderChoice({ start: '' });
  const { target, first, selected, shownPath } = choice;
  const [name, setName] = useState('');
  const [suggestIcon, setSuggestIcon] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ of: string; text: string } | null>(null);
  const recent = useMemo(() => {
    const taken = new Set(projects.map((p) => p.dir));
    return (meta?.recent_workdirs ?? []).filter((dir) => !taken.has(dir));
  }, [meta, projects]);
  const typed = choice.typed || !!name.trim();
  useEffect(() => onTyped(typed), [typed, onTyped]);
  // The keyboard starts in the folders, also as the page comes back.
  const start = useEffectEvent(choice.focusList);
  useEffect(() => start(), []);

  async function add() {
    if (!target || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await api.createProject({ dir: target, name: name.trim() || undefined });
      onAdded(added);
      if (suggestIcon && !added.badge.image) void api.suggestProjectIcon(added.id, { assign: true }).catch(() => {});
    } catch (e) {
      const existing = isStatus(e, 409) ? e.body.project_id : undefined;
      if (typeof existing === 'string' && existing) return onExisting(existing);
      setError({ of: target, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <ProjectFrame
      fixed
      label="Add a project"
      leading={leading}
      small={
        <>
          <Folder aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">Threads run in the folder that you choose</span>
        </>
      }
      title="Add a project"
      onClose={onClose}
      columnLabel="New project"
      column={
        <>
          <form
            id={form}
            aria-label="New project"
            className="flex flex-col gap-2.5"
            onSubmit={(e: SubmitEvent) => {
              e.preventDefault();
              void add();
            }}
          >
            <Heading level={2} size="s" className="@max-2xl/page:hidden">
              New project
            </Heading>
            <Field label="Name">
              <Input
                value={name}
                placeholder={first ? 'The name of the folder' : nameOf(selected ?? shownPath)}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Checkbox checked={suggestIcon} disabled={busy} onCheckedChange={setSuggestIcon}>
              Let AI choose an icon from the name if the folder has none
            </Checkbox>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="primary" loading={busy} disabled={!target}>
                Add project
              </Button>
              {first && <Note>{first}</Note>}
            </div>
            {error && error.of === target && (
              <Note tone="error" role="alert">
                {error.text}
              </Note>
            )}
          </form>
          {recent.length > 0 && (
            <ColumnPart title="Recent folders" className="gap-1 @max-2xl/page:hidden">
              <RecentFolders folders={recent} onOpen={choice.open} />
            </ColumnPart>
          )}
        </>
      }
    >
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- every control inside is focusable; this only relays Ctrl/Cmd+Enter from them. */}
      <div
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || (!e.ctrlKey && !e.metaKey)) return;
          e.preventDefault();
          void add();
        }}
      >
        <FolderBrowser page choice={choice} id={list} className="flex-1">
          {recent.length > 0 && (
            <div className="shrink-0 px-4.5 pb-1 sm:px-6 @2xl/page:hidden">
              <h2 className="font-normal">
                <Text as="span" size="s" tone="neutral">
                  Recent
                </Text>
              </h2>
              <RecentFolders short folders={recent.slice(0, FEW)} onOpen={choice.open} />
              <h2 className="pt-1.5 font-normal">
                <Text as="span" size="s" tone="neutral">
                  In {nameOf(shownPath)}
                </Text>
              </h2>
            </div>
          )}
        </FolderBrowser>
      </div>
    </ProjectFrame>
  );
}
