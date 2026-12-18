import type { ReactNode } from 'react';
import type { SpecOrgChoices, SpecOrgFile, SpecOrgKind, SpecSetupResult } from '../../api';
import { cn } from '../../lib/cn';
import { orgErrorWords, orgSource } from '../../lib/spec';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

export type OrgError = NonNullable<SpecSetupResult['org_error']>;

/** The org file whose Change field is open, and what it holds. */
export type OrgEditing = { kind: SpecOrgKind; draft: string };

const chipTone = {
  plain: 'bg-fill text-body',
  blue: 'bg-activity-wash text-activity',
  green: 'bg-success-wash text-success',
  amber: 'bg-warning-wash text-warning',
} as const;

export function OrgChip({ tone, children }: Readonly<{ tone: keyof typeof chipTone; children: ReactNode }>) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-full px-1.5 text-caption font-medium whitespace-nowrap',
        chipTone[tone],
      )}
    >
      {children}
    </span>
  );
}

/** "Downloads at setup" for an https address, "Local file" for a path; nothing while the value is neither. */
export function OrgSourceChip({ value, long = false }: Readonly<{ value: string; long?: boolean }>) {
  const kind = orgSource(value);
  if (!kind) return null;
  return kind === 'address' ? (
    <OrgChip tone="blue">{long ? 'Downloads at setup' : 'Downloads'}</OrgChip>
  ) : (
    <OrgChip tone="plain">Local file</OrgChip>
  );
}

const code = (s: string) => <code className="rounded-xs bg-tint-well px-1 font-mono text-code-sm">{s}</code>;

/**
 * The setup dialog's org files (E2A): each file's Settings default with where it comes from, which this Project can
 * change or skip; a file the Project already has is kept. `error`: the file that stopped the last try. `editing`: the
 * file whose Change field is open, held by the dialog.
 */
export function OrgFiles({
  files,
  choices,
  onChoices,
  error,
  editing,
  onEditing: setEditing,
}: Readonly<{
  files: SpecOrgFile[];
  choices: SpecOrgChoices;
  onChoices: (next: SpecOrgChoices) => void;
  error?: OrgError;
  editing: OrgEditing | null;
  onEditing: (editing: OrgEditing | null) => void;
}>) {
  const choose = (kind: SpecOrgKind, choice?: { source?: string; skip?: boolean }) => {
    const { [kind]: _, ...rest } = choices;
    onChoices(choice ? { ...rest, [kind]: choice } : rest);
  };
  const lost = error && !files.some((f) => f.kind === error.kind);
  return (
    <div className="mt-4 flex flex-col gap-1.5 text-ui">
      <span className="font-semibold text-ink">
        Org files{!error && <span className="font-normal text-muted"> · defaults from Settings</span>}
      </span>
      <ul aria-label="Org files" className="divide-y divide-hairline rounded-md bg-tint-well">
        {lost && (
          <li className="px-3 py-2">
            <p role="alert" className="rounded-md bg-warning-wash px-2.5 py-2 text-caption text-warning">
              {error.message}
            </p>
          </li>
        )}
        {files.map((file) => {
          const choice = choices[file.kind];
          const failed = error?.kind === file.kind ? error : undefined;
          const changeAndSkip = (from: string) => (
            <>
              <Button
                size="sm"
                aria-label={`Change ${file.label}`}
                onClick={() => setEditing({ kind: file.kind, draft: from })}
              >
                Change
              </Button>
              <Button size="sm" aria-label={`Skip ${file.label}`} onClick={() => choose(file.kind, { skip: true })}>
                Skip
              </Button>
            </>
          );
          let source: ReactNode = (
            <span title={file.source} className="truncate font-mono text-code-sm text-muted">
              {file.source}
            </span>
          );
          let chip: ReactNode = <OrgSourceChip value={file.source} />;
          let actions: ReactNode = null;
          if (file.state === 'kept') {
            source = <span className="text-caption text-muted">This Project already has {code(file.target)}</span>;
            chip = <OrgChip tone="green">Kept</OrgChip>;
          } else if (choice?.skip) {
            source = <span className="text-caption text-muted">Skipped for this Project</span>;
            chip = null;
            actions = (
              <Button size="sm" aria-label={`Undo skipping ${file.label}`} onClick={() => choose(file.kind)}>
                Undo
              </Button>
            );
          } else if (choice?.source !== undefined) {
            source = (
              <span title={choice.source} className="truncate font-mono text-code-sm text-muted">
                {choice.source}
              </span>
            );
            chip = <OrgChip tone="plain">Changed for this Project</OrgChip>;
            // A failed override can be changed again or skipped, as well as reset.
            actions = (
              <>
                {failed && changeAndSkip(choice.source)}
                <Button size="sm" aria-label={`Reset ${file.label}`} onClick={() => choose(file.kind)}>
                  Reset
                </Button>
              </>
            );
          } else {
            actions = changeAndSkip(file.source);
          }
          if (failed) chip = <OrgChip tone="amber">{failed.stage === 'fetch' ? 'Not reachable' : 'Not valid'}</OrgChip>;
          const edit = editing?.kind === file.kind ? editing : null;
          return (
            <li
              key={file.kind}
              aria-label={file.label}
              className={cn('flex flex-col gap-2 px-3 py-2', choice?.skip && 'opacity-60')}
            >
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <div className="flex min-w-0 flex-1 basis-48 flex-col">
                  <span className="text-ink">{file.label}</span>
                  {source}
                </div>
                {!edit && (
                  <span className="flex shrink-0 items-center gap-1">
                    {chip}
                    {actions}
                  </span>
                )}
              </div>
              {edit && (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const next = edit.draft.trim();
                    if (!orgSource(next)) return;
                    // The default again is no change for this Project.
                    choose(file.kind, next === file.source ? undefined : { source: next });
                    setEditing(null);
                  }}
                >
                  <Input
                    size="md"
                    // eslint-disable-next-line jsx-a11y/no-autofocus -- The owner just pressed Change on this row.
                    autoFocus
                    aria-label={`${file.label} for this Project`}
                    placeholder="A file path or an HTTPS address"
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-0 flex-1 basis-56 font-mono text-code-sm"
                    value={edit.draft}
                    onChange={(e) => setEditing({ kind: file.kind, draft: e.target.value })}
                  />
                  <OrgSourceChip value={edit.draft} />
                  <Button type="submit" size="sm" variant="positive" disabled={!orgSource(edit.draft)}>
                    Done
                  </Button>
                  <Button size="sm" onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                </form>
              )}
              {failed && (
                <p role="alert" className="rounded-md bg-warning-wash px-2.5 py-2 text-caption text-warning">
                  {orgErrorWords({ label: file.label, origin: orgSource(choice?.source ?? '') || file.origin }, failed)}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
