import { Fragment, useState, type ComponentProps, type ReactNode } from 'react';
import { type ConfigurationFile, type ConfigurationKind } from '../../api';
import { cn } from '../../lib/cn';
import { Markdown, Note, Skeleton, Summary } from '../common';
import { ItemReader, type useCardReader } from '../ConfigCards';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { PanelSection } from '../ui/panel';
import { Segmented } from '../ui/segmented';
import { Textarea } from '../ui/textarea';
import { FRONTMATTER, LABELS, NATIVE_SOURCES, VIEWS, fileName, hasViews, missingFile, sourceOf } from './model';

export function TextArea({ className, ...props }: ComponentProps<typeof Textarea>) {
  return <Textarea rows={6} spellCheck={false} {...props} className={cn('font-mono text-code-sm', className)} />;
}

/** A path that wraps after a slash before it breaks inside a name. */
export function PathText({ path, className }: Readonly<{ path: string; className?: string }>) {
  return (
    <span className={cn('block font-mono text-meta [overflow-wrap:anywhere]', className)}>
      {path.split('/').map((part, i) => (
        <Fragment key={i}>
          {i > 0 && (
            <>
              /<wbr />
            </>
          )}
          {part}
        </Fragment>
      ))}
    </span>
  );
}

/** System error tails in words; the raw message stays one disclosure away. */
const ERROR_WORDS: [RegExp, string][] = [
  [/no such file or directory/i, 'a file or link target is missing'],
  [/permission denied/i, 'the service is not allowed to read it'],
  [/not a directory/i, 'part of its path is not a folder'],
  [/too many levels of symbolic links/i, 'its links point in a loop'],
];

/** A service error about one file: readable words first ("Skill cannot be read: a file or link target is missing"), then its path, the raw text on demand. */
export function FileError({
  message,
  path,
  tone = 'error',
  role,
}: Readonly<{ message: string; path?: string; tone?: 'error' | 'warn'; role?: 'status' }>) {
  const words = ERROR_WORDS.find(([pattern]) => pattern.test(message))?.[1];
  const head = message.split(': ')[0];
  return (
    <div role={role} className={cn('min-w-0 text-caption', tone === 'error' ? 'text-error' : 'text-warning')}>
      {words ? `${head}: ${words}.` : message}
      {path && <PathText path={path} className="mt-1" />}
      {words && (
        <details className="group mt-1 text-muted">
          <Summary className="text-ui font-medium">
            <span className="text-caption font-normal">Details</span>
          </Summary>
          <code className="mt-1 block font-mono text-meta [overflow-wrap:anywhere]">{message}</code>
        </details>
      )}
    </div>
  );
}

/** The saved document, as a preview (frontmatter, then Markdown) or its exact source; hooks are always source. Shared by the file viewer and a card's reader, each of which shows the file's error itself. */
export function DocumentBody({
  file,
  kind,
  view,
}: Readonly<{ file: ConfigurationFile; kind: ConfigurationKind; view: string }>) {
  const content = file.content ?? '';
  const frontmatter = FRONTMATTER.exec(content);
  const body = frontmatter ? content.slice(frontmatter[0].length) : content;
  let emptyText = 'This file is empty.';
  if (file.error) emptyText = 'No document content is available.';
  else if (missingFile(file)) emptyText = 'No saved file at this path.';
  return (
    <>
      {!content && <Note>{emptyText}</Note>}
      {view === 'source' || kind === 'hooks' ? (
        <pre
          role="region"
          aria-label={`${file.name} source`}
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
          tabIndex={0}
          className="max-h-[55dvh] max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded-sm bg-sunken p-3 font-mono text-code-sm"
        >
          {content}
        </pre>
      ) : (
        <>
          {frontmatter && (
            <div className="min-w-0">
              <p className="mb-1 text-ui font-medium">Configuration</p>
              <pre
                role="region"
                aria-label={`${file.name} configuration`}
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
                tabIndex={0}
                className="max-h-64 max-w-full overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-all rounded-sm bg-sunken p-3 font-mono text-code-sm"
              >
                {frontmatter[1]}
              </pre>
            </div>
          )}
          {body.trim() && <Markdown text={body} className="min-w-0 text-chat text-ink" />}
        </>
      )}
    </>
  );
}

export function ConfigurationViewer({
  file,
  kind,
  onClose,
}: Readonly<{ file: ConfigurationFile; kind: ConfigurationKind; onClose: () => void }>) {
  const [open, setOpen] = useState(true);
  const [view, setView] = useState('preview');
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      onClosed={onClose}
      title={<span className="break-all">{kind === 'instructions' ? fileName(file) : file.name}</span>}
      description={<span className="break-all">{file.path}</span>}
      className="min-w-0 max-w-sheet-wide"
    >
      <div className="flex min-w-0 flex-col gap-3">
        {hasViews(file, kind) && (
          <Segmented
            aria-label="Show document as"
            className="self-start"
            value={view}
            onValueChange={setView}
            items={VIEWS}
          />
        )}
        {file.error && (
          <Note tone="error" role="alert">
            {file.error}
          </Note>
        )}
        <DocumentBody file={file} kind={kind} view={view} />
      </div>
    </Dialog>
  );
}

export function ConfigurationReader({
  reader,
  id,
  opened,
  kind,
  scopeLabel,
  locked,
  actionsOff,
  hasDraft,
  error,
  bodyError,
  view,
  onViewChange,
  onOpenBody,
  onEdit,
  onToggleDisabled,
  onRemove,
  onToggleGlobalSkill,
  onClose,
  onClosed,
  confirms,
}: Readonly<{
  reader: NonNullable<ReturnType<typeof useCardReader<ConfigurationFile>>['reader']>;
  id: string;
  opened: ConfigurationFile;
  kind: ConfigurationKind;
  scopeLabel: string;
  locked: boolean;
  actionsOff: boolean;
  hasDraft: boolean;
  error: string | null;
  bodyError: string | null;
  view: string;
  onViewChange: (view: string) => void;
  onOpenBody: (file: ConfigurationFile) => void;
  onEdit: (file: ConfigurationFile) => void;
  onToggleDisabled: (file: ConfigurationFile) => void;
  onRemove: (file: ConfigurationFile) => void;
  onToggleGlobalSkill: (name: string, enabled: boolean) => void;
  onClose: () => void;
  onClosed: () => void;
  confirms: ReactNode;
}>) {
  const label = LABELS[kind];
  const title = kind === 'instructions' ? fileName(opened) : opened.name;
  let documentBody: ReactNode = null;
  if (!opened.metadata_only) {
    if (opened.content !== undefined) documentBody = <DocumentBody file={opened} kind={kind} view={view} />;
    else if (bodyError)
      documentBody = (
        <Note tone="error" role="alert">
          {bodyError}{' '}
          <Button size="sm" onClick={() => onOpenBody(opened)}>
            Retry
          </Button>
        </Note>
      );
    else documentBody = <Skeleton label="Loading document…" rows={3} />;
  }
  return (
    <ItemReader
      reader={reader}
      id={id}
      label={kind === 'instructions' ? fileName(opened) : `${label} ${opened.name}`}
      title={title}
      facts={[sourceOf(opened, kind, scopeLabel), opened.disabled && 'Disabled', !opened.editable && 'Read only']
        .filter(Boolean)
        .join(' · ')}
      actions={
        opened.editable && (
          <>
            {!opened.disabled && (
              <Button size="sm" variant="secondary" disabled={actionsOff} onClick={() => onEdit(opened)}>
                {kind === 'instructions' ? `${opened.revision ? 'Edit' : 'Add'} ${fileName(opened)}` : 'Edit'}
              </Button>
            )}
            {opened.revision && kind !== 'instructions' && (
              <>
                <Button size="sm" disabled={actionsOff} onClick={() => onToggleDisabled(opened)}>
                  {opened.disabled ? 'Enable' : 'Disable'}
                </Button>
                <Button size="sm" variant="danger" disabled={actionsOff} onClick={() => onRemove(opened)}>
                  Remove
                </Button>
              </>
            )}
          </>
        )
      }
      onClose={onClose}
      onClosed={onClosed}
    >
      {opened.disabled && <Note>Disabled — enable to make this file available to new and reopened threads.</Note>}
      {!opened.editable && (
        <Note>
          {opened.read_only_reason ||
            'Discovered from another source. Read only here; manage this file at the path shown below.'}
        </Note>
      )}
      {opened.editable && locked && <Note>Turn on Terminal in UAM and access to manage {kind}.</Note>}
      {opened.editable && !locked && hasDraft && <Note>Finish or cancel the open form to change this file.</Note>}
      {opened.error && <FileError message={opened.error} />}
      {opened.native && (
        <div className="flex min-w-0 flex-col gap-1">
          {/* Copilot's own name for it, only when that is not the name in the reader's head. */}
          {(opened.native.display_name || opened.native.name) !== title && (
            <p className="text-caption text-muted [overflow-wrap:anywhere]">
              Copilot: {opened.native.display_name || opened.native.name}
              {opened.native.display_name && opened.native.display_name !== opened.native.name
                ? ` (${opened.native.name})`
                : ''}{' '}
              · {NATIVE_SOURCES[opened.native.source] ?? (opened.native.source || 'Other')}
            </p>
          )}
          {opened.native.description && (
            <p className="break-words text-caption text-muted">{opened.native.description}</p>
          )}
          {opened.native.enabled === false && (
            <Note>Disabled globally in Copilot. This is separate from the file toggle.</Note>
          )}
          {kind === 'skills' && opened.native.enabled !== undefined && (
            <p className="flex flex-wrap items-center gap-x-2 text-caption text-muted">
              Copilot global setting: {opened.native.enabled ? 'On' : 'Off'}
              <Button
                size="sm"
                aria-label={`Turn ${opened.native.enabled ? 'off' : 'on'} ${opened.native.name} globally in Copilot`}
                disabled={actionsOff}
                onClick={() =>
                  opened.native && onToggleGlobalSkill(opened.native.name, opened.native.enabled !== false)
                }
              >
                {opened.native.enabled ? 'Turn off globally' : 'Turn on globally'}
              </Button>
            </p>
          )}
        </div>
      )}
      {opened.path && (
        <PanelSection label="Path">
          <PathText path={opened.path} className="text-body" />
        </PanelSection>
      )}
      {!opened.metadata_only && (
        <PanelSection
          label="Document"
          action={
            hasViews(opened, kind) && (
              <Segmented aria-label="Show document as" value={view} onValueChange={onViewChange} items={VIEWS} />
            )
          }
        >
          {hasDraft && !missingFile(opened) && (
            <Note>This shows the saved file; any unsaved editor changes stay in the editor.</Note>
          )}
          {documentBody}
        </PanelSection>
      )}
      {/* A refused Disable, Enable or Remove keeps the reader open and says why here. */}
      {!hasDraft && error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      {confirms}
    </ItemReader>
  );
}
