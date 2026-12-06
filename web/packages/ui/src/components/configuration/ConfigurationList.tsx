import { type Configuration, type ConfigurationFile, type ConfigurationKind, type Project } from '../../api';
import { Note } from '../common';
import { CardGroup, ItemCard } from '../ConfigCards';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { AlertDialog, type useConfirm } from '../ui/dialog';
import { Input } from '../ui/input';
import { FileError, PathText } from './DocumentViewer';
import { LABELS, NATIVE_SOURCES, fileName, sourceOf, summaryOf } from './model';

export function groupConfigurationFiles(
  data: Configuration | null,
  kind: ConfigurationKind,
  projectId: string,
  filter: string,
) {
  const discoveredFiles = data
    ? kind === 'instructions'
      ? (data.instruction_files ?? [data.instructions])
      : data[kind]
    : [];
  const files = kind === 'skills' ? discoveredFiles.filter((file) => !file.error) : discoveredFiles;
  const conflictDetails = data?.conflict_details?.filter((detail) => detail.kind === kind) ?? [];
  const unreadableSkills =
    kind === 'skills'
      ? discoveredFiles.filter((file) => file.error && !conflictDetails.some((detail) => detail.path === file.path))
      : [];
  // Cards grouped by source in the order the service lists the sources (the scope's own first); Skills show the filter's matches.
  const scopeLabel = projectId ? 'Project' : 'Global';
  const sources = [...new Set(files.map((file) => sourceOf(file, kind, scopeLabel)))];
  const discovery = data?.discovery?.[kind];
  const query = filter.trim().toLowerCase();
  const shown =
    kind === 'skills'
      ? files.filter(
          (file) =>
            !query ||
            file.name.toLowerCase().includes(query) ||
            file.path.toLowerCase().includes(query) ||
            file.native?.name.toLowerCase().includes(query) ||
            file.native?.description?.toLowerCase().includes(query),
        )
      : files;
  const groups = sources
    .map((source) => ({ source, files: shown.filter((file) => sourceOf(file, kind, scopeLabel) === source) }))
    .filter((group) => group.files.length > 0);
  return { discoveredFiles, files, conflictDetails, unreadableSkills, scopeLabel, discovery, shown, groups };
}

type FileTarget = { file: ConfigurationFile; projectId: string };

export function ItemConfirms({
  kind,
  projects,
  files,
  busy,
  removal,
  activation,
  globalSkill,
  onRemove,
  onSetDisabled,
  onSetGlobalSkill,
}: Readonly<{
  kind: ConfigurationKind;
  projects: Project[];
  files: ConfigurationFile[];
  busy: boolean;
  removal: ReturnType<typeof useConfirm<FileTarget>>;
  activation: ReturnType<typeof useConfirm<FileTarget>>;
  globalSkill: ReturnType<typeof useConfirm<{ name: string; enabled: boolean }>>;
  onRemove: () => void;
  onSetDisabled: () => void;
  onSetGlobalSkill: () => void;
}>) {
  const label = LABELS[kind];
  return (
    <>
      <AlertDialog
        {...removal.props}
        title={`Remove ${removal.target?.file.name ?? label}?`}
        description={
          <>
            {kind === 'skills'
              ? 'Removes the skill definition while keeping supporting files.'
              : `Deletes this ${label} file.`}
            <span className="mt-2 block">
              Scope:{' '}
              {removal.target?.projectId
                ? (projects.find((project) => project.id === removal.target?.projectId)?.name ?? 'Project')
                : 'Global (all projects)'}
            </span>
            <span className="mb-2 block break-all font-mono text-meta">{removal.target?.file.path}</span>If other paths
            link to this resolved file, removing it affects those aliases too. This cannot be undone here. Running
            threads keep their current configuration.
          </>
        }
        confirmLabel="Remove"
        busy={busy}
        onConfirm={onRemove}
      />
      <AlertDialog
        {...activation.props}
        title={`${activation.target?.file.disabled ? 'Enable' : 'Disable'} ${activation.target?.file.name ?? label}?`}
        description={
          <>
            {activation.target?.file.disabled
              ? 'Restores the saved file to its discovery name. Any same-name definitions will be checked again.'
              : 'Keeps the file with a disabled filename so Copilot does not load it. You can enable it again here.'}
            <span className="mt-2 block">
              Scope:{' '}
              {activation.target?.projectId
                ? (projects.find((project) => project.id === activation.target?.projectId)?.name ?? 'Project')
                : 'Global (all projects)'}
            </span>
            <span className="mb-2 block break-all font-mono text-meta">{activation.target?.file.path}</span>This also
            affects aliases of the resolved file. Running threads keep their current configuration.
          </>
        }
        confirmLabel={activation.target?.file.disabled ? 'Enable' : 'Disable'}
        busy={busy}
        onConfirm={onSetDisabled}
      />
      <AlertDialog
        {...globalSkill.props}
        title={`Turn ${globalSkill.target?.enabled ? 'off' : 'on'} ${globalSkill.target?.name ?? 'skill'} in Copilot globally?`}
        description={`Copilot global setting. ${globalSkill.target?.enabled ? 'Adds this name to' : 'Removes this name from'} Copilot's disabled skills list for every project and thread on this server. It applies to every skill named ${globalSkill.target?.name ?? ''}, including these listed here:`}
        confirmLabel={globalSkill.target?.enabled ? 'Turn off globally' : 'Turn on globally'}
        busy={busy}
        onConfirm={onSetGlobalSkill}
      >
        <ul className="my-1 flex flex-col gap-1 text-caption">
          {files
            .filter((file) => file.native?.name === globalSkill.target?.name)
            .map((file) => (
              <li key={`${file.native?.source}:${file.path}`} className="break-all">
                <span className="font-medium">
                  {NATIVE_SOURCES[file.native?.source ?? ''] ?? (file.native?.source || 'Other')}
                </span>
                {file.path && <span className="font-mono text-meta text-muted"> {file.path}</span>}
              </li>
            ))}
        </ul>
        <p className="text-caption text-muted">
          No file is renamed or changed; each file's Disable/Enable stays separate. Running threads keep their current
          configuration.
        </p>
      </AlertDialog>
    </>
  );
}

export function ConfigurationConflicts({
  kind,
  projectId,
  data,
  globalData,
  globalError,
  files,
  discovery,
  conflictDetails,
  unreadableSkills,
  actionsOff,
  onRefresh,
  onViewFile,
  onAskActivation,
  onAskRemoval,
}: Readonly<{
  kind: ConfigurationKind;
  projectId: string;
  data: Configuration;
  globalData: Configuration | null;
  globalError: string | null;
  files: ConfigurationFile[];
  discovery: NonNullable<Configuration['discovery']>[ConfigurationKind] | undefined;
  conflictDetails: NonNullable<Configuration['conflict_details']>;
  unreadableSkills: ConfigurationFile[];
  actionsOff: boolean;
  onRefresh: () => void;
  onViewFile: (file: ConfigurationFile, fileKind: ConfigurationKind, scope: string) => void;
  onAskActivation: (target: FileTarget) => void;
  onAskRemoval: (target: FileTarget) => void;
}>) {
  return (
    <>
      {discovery && !discovery.supported && (
        <Note role="status">
          Native {kind} discovery is unavailable in this Copilot version. Showing managed files.
        </Note>
      )}
      {discovery?.supported && !discovery.ready && (
        <Note tone="warn" role="status">
          Native {kind} discovery is incomplete. Managed files remain available.
        </Note>
      )}
      {discovery?.warnings?.map((warning, index) => (
        <Note key={index} tone="warn" role="status">
          {warning}
        </Note>
      ))}
      {conflictDetails.map((detail) => (
        <FileError
          key={`${detail.path ?? ''}:${detail.message}`}
          tone="warn"
          role="status"
          message={detail.message}
          path={detail.path}
        />
      ))}
      {unreadableSkills.map((file) => (
        <FileError
          key={file.path}
          tone="warn"
          role="status"
          message={file.error?.startsWith('Skill ') ? file.error : `Skill unavailable: ${file.error}`}
          path={file.path}
        />
      ))}
      {globalError && (
        <Note tone="error" role="alert">
          Could not load Global definitions: {globalError}{' '}
          <Button size="sm" onClick={onRefresh}>
            Retry Global definitions
          </Button>
        </Note>
      )}
      {data.conflicts
        ?.filter((conflict) => conflict.kind === kind)
        .map((conflict) => (
          <div key={conflict.name} className="min-w-0" role="status">
            <Note tone="warn">
              Multiple{' '}
              {conflict.kind === 'agents' ? 'agent files share the filename' : 'skill folders share the directory name'}{' '}
              {conflict.name}. Review each file, then disable or remove the unwanted definition.
            </Note>
            <ul className="mt-2 flex flex-col gap-3">
              {conflict.paths.map((path) => {
                const local = files.find((file) => file.path === path);
                const file = local ?? globalData?.[conflict.kind].find((file) => file.path === path);
                const target = file && { file, projectId: local ? projectId : '' };
                const unavailable = !file
                  ? globalError
                    ? 'Global definition unavailable. Retry above.'
                    : globalData || !projectId
                      ? 'This file is no longer in the listing. Reload before changing it.'
                      : 'Loading Global definition…'
                  : !file.editable || file.error || !file.revision
                    ? file.read_only_reason || file.error || 'Read only here; manage this file at its source.'
                    : '';
                return (
                  <li key={path} className="flex min-w-0 flex-wrap items-start gap-2">
                    <div className="min-w-0 flex-1 max-sm:basis-full">
                      <PathText path={path} className="text-muted" />
                      <span className="text-meta text-muted">{local && projectId ? 'Project' : 'Global'}</span>
                      {unavailable && <Note>{unavailable}</Note>}
                    </div>
                    <Button
                      size="sm"
                      disabled={!file}
                      onClick={() => {
                        if (file) onViewFile(file, kind, local ? projectId : '');
                      }}
                    >
                      View
                    </Button>
                    <Button
                      size="sm"
                      disabled={!!unavailable || actionsOff}
                      onClick={() => target && onAskActivation(target)}
                    >
                      Disable
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={!!unavailable || actionsOff}
                      onClick={() => target && onAskRemoval(target)}
                    >
                      Remove
                    </Button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
    </>
  );
}

export function ConfigurationCardGrid({
  kind,
  files,
  shown,
  groups,
  filter,
  opened,
  readerOpen,
  controlsId,
  onFilterChange,
  onOpenCard,
}: Readonly<{
  kind: ConfigurationKind;
  files: ConfigurationFile[];
  shown: ConfigurationFile[];
  groups: { source: string; files: ConfigurationFile[] }[];
  filter: string;
  opened: ConfigurationFile | undefined;
  readerOpen: boolean;
  controlsId: string;
  onFilterChange: (value: string) => void;
  onOpenCard: (file: ConfigurationFile, button: HTMLButtonElement) => void;
}>) {
  const label = LABELS[kind];
  // A skill name found in more than one source names its source on its card too.
  const duplicated = (file: ConfigurationFile) =>
    kind === 'skills' && files.some((other) => other !== file && other.name === file.name);
  const nameOf = (file: ConfigurationFile) => (kind === 'instructions' ? fileName(file) : file.name);
  return (
    <>
      {kind === 'skills' && files.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Input
            type="search"
            size="md"
            aria-label="Filter skills"
            placeholder="Filter by name or path"
            className="w-64 max-w-full"
            value={filter}
            onChange={(event) => onFilterChange(event.target.value)}
          />
          <span aria-live="polite" className="text-caption text-muted tabular-nums">
            {shown.length === files.length
              ? `${files.length} ${files.length === 1 ? 'skill' : 'skills'}`
              : `${shown.length} of ${files.length} skills`}
          </span>
        </div>
      )}
      <div role="group" aria-label={`${kind} in this scope`} className="flex min-w-0 flex-col gap-4">
        {groups.map((group) => (
          <CardGroup key={group.source} label={group.source} count={group.files.length}>
            {group.files.map((file) => (
              <ItemCard
                key={file.metadata_only ? `${file.native?.source}:${file.native?.id}:${file.path}` : file.path}
                name={nameOf(file)}
                label={`View ${kind === 'instructions' ? fileName(file) : `${label} ${file.name}`}`}
                detail={summaryOf(file, kind)}
                chips={
                  (!file.editable ||
                    file.disabled ||
                    file.error ||
                    file.native?.enabled === false ||
                    duplicated(file)) && (
                    <>
                      {duplicated(file) && <Chip fill="outline">in {group.source}</Chip>}
                      {file.error && (
                        <Chip tone="error" fill="outline">
                          Error
                        </Chip>
                      )}
                      {file.disabled && <Chip fill="outline">Disabled</Chip>}
                      {file.native?.enabled === false && <Chip fill="outline">Off in Copilot</Chip>}
                      {!file.editable && <Chip fill="outline">Read only</Chip>}
                    </>
                  )
                }
                expanded={opened === file && readerOpen}
                controls={controlsId}
                onOpen={(button) => onOpenCard(file, button)}
              />
            ))}
          </CardGroup>
        ))}
      </div>
      {files.length === 0 && <Note>No {kind} in this scope.</Note>}
      {files.length > 0 && shown.length === 0 && <Note>No skills match “{filter.trim()}”.</Note>}
    </>
  );
}
