import { ChevronDown, FolderOpen, TriangleAlert } from 'lucide-react';
import { Suspense, useState } from 'react';
import type { BackupPreview } from '../../../api';
import { cn } from '../../../lib/cn';
import { inNameOrder } from '../../../state/lists';
import { Button, corner } from '../../ui/button';
import { Input } from '../../ui/input';
import { Mark, Heading } from './parts';
import { lazyAgain } from '../../../lib/lazyAgain';

const FolderPicker = lazyAgain(() => import('../../FolderPicker').then((m) => ({ default: m.FolderPicker })));

/** Project folders: the ones found here in one line (Show lists them), then each missing one with its new folder. */
export function ProjectFolders({
  preview,
  remap,
  onRemap,
}: Readonly<{ preview: BackupPreview; remap: Record<string, string>; onRemap: (id: string, dir: string) => void }>) {
  const projects = inNameOrder(preview.projects);
  const found = projects.filter((p) => p.found);
  const missing = projects.filter((p) => !p.found);
  const [showFound, setShowFound] = useState(false);
  const [choosing, setChoosing] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <Heading>Project folders</Heading>
      {found.length > 0 && (
        <>
          <div className="flex items-center gap-2">
            <Mark ok>
              {found.length === 1
                ? '1 Project folder found on this machine'
                : `${found.length} Project folders found on this machine`}
            </Mark>
            <span className="flex-1" />
            <Button variant="link" aria-expanded={showFound} onClick={() => setShowFound(!showFound)}>
              {showFound ? 'Hide' : 'Show'}
              <ChevronDown aria-hidden="true" className={cn(showFound && 'rotate-180')} />
            </Button>
          </div>
          {showFound && (
            <ul aria-label="Project folders found" className="flex flex-col gap-1 pl-6">
              {found.map((p) => (
                <li key={p.id} className="flex min-w-0 gap-2 text-caption">
                  <span className="text-ink">{p.name}</span>
                  <span className="truncate font-mono text-muted">{p.dir}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {missing.map((p) => {
        const value = remap[p.id] ?? '';
        const skipped = value === 'skip';
        const sameRemote = p.suggestion?.same_remote ? p.suggestion : null;
        // A folder of the same name only: offered, never filled in for the owner.
        const nameOnly = p.suggestion && !p.suggestion.same_remote ? p.suggestion : null;
        return (
          <div
            key={p.id}
            role="group"
            aria-label={p.name}
            className={cn('flex flex-col gap-2 border border-hairline px-3 py-2.5', corner.md)}
          >
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-ui">
              <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
              <span className="font-semibold text-ink">{p.name}</span>
              <span className="truncate font-mono text-caption text-muted line-through">{p.dir}</span>
              <span className="text-caption text-warning">not on this machine</span>
            </p>
            {skipped ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-caption text-muted">
                  Skipped. It comes in archived, with its threads.
                </p>
                <Button size="sm" variant="secondary" onClick={() => onRemap(p.id, sameRemote?.dir ?? '')}>
                  Use a folder
                </Button>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    aria-label={`New folder for ${p.name}`}
                    placeholder="/path/to/project"
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-0 flex-1 basis-48 font-mono"
                    value={value}
                    onChange={(e) => onRemap(p.id, e.target.value)}
                  />
                  <Button
                    variant="secondary"
                    aria-label={`Choose a folder for ${p.name}`}
                    aria-expanded={choosing === p.id}
                    onClick={() => setChoosing(choosing === p.id ? null : p.id)}
                  >
                    <FolderOpen />
                    Choose
                  </Button>
                  <Button
                    aria-label={`Skip ${p.name}`}
                    onClick={() => {
                      setChoosing(null);
                      onRemap(p.id, 'skip');
                    }}
                  >
                    Skip
                  </Button>
                </div>
                {choosing === p.id && (
                  <Suspense fallback={null}>
                    <FolderPicker
                      id={`remap-${p.id}`}
                      start={value || nameOnly?.dir || ''}
                      onUse={(dir) => {
                        onRemap(p.id, dir);
                        setChoosing(null);
                      }}
                      onClose={() => setChoosing(null)}
                    />
                  </Suspense>
                )}
                {sameRemote && value === sameRemote.dir && (
                  <Mark ok>Folder found. Same remote{p.git_remote ? `, ${p.git_remote}` : ''}.</Mark>
                )}
                {nameOnly && value !== nameOnly.dir && (
                  <p className="flex flex-wrap items-center gap-x-2 text-caption text-muted">
                    <span>
                      A folder of the same name is at <span className="font-mono">{nameOnly.dir}</span>, with another
                      remote or none.
                    </span>
                    <Button variant="link" onClick={() => onRemap(p.id, nameOnly.dir)}>
                      Use it
                    </Button>
                  </p>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
