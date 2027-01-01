import { type Command, type FileEntry } from '../../api';
import { cn } from '../../lib/cn';
import { commandReason } from '../../lib/composer';

/** The row's accessible name: the command, its aliases, and why it cannot run or what it does. */
export function commandLabel(c: Command, live: boolean): string {
  const names = [c.name, ...(c.aliases ?? [])].map((name) => `/${name}`).join(', ');
  return [names, c.input_hint, c.description, commandReason(c, live)].filter(Boolean).join('. ');
}

/** `off`: it cannot run now, and the row has one colour for all of it. */
export function CommandRow({ c, off = false }: Readonly<{ c: Command; off?: boolean }>) {
  const quiet = off ? undefined : 'text-muted';
  return (
    <>
      <span className="min-w-24 shrink-0 text-caption font-medium">/{c.name}</span>{' '}
      {c.aliases?.length ? (
        <span className={cn('truncate text-caption', quiet)} title={c.aliases.map((name) => `/${name}`).join(', ')}>
          {c.aliases.map((name) => `/${name}`).join(', ')}
        </span>
      ) : null}{' '}
      {c.input_hint && (
        <span className={cn('min-w-0 truncate text-caption', quiet)} title={c.input_hint}>
          {c.input_hint}
        </span>
      )}{' '}
      {c.description && (
        <span className={cn('min-w-0 flex-1 truncate text-caption', quiet)} title={c.description}>
          {c.description}
        </span>
      )}
    </>
  );
}

/** A Thread to name in the message, with its Project. */
export function ThreadRow({ name, project }: Readonly<{ name: string; project?: string }>) {
  return (
    <>
      <span className="min-w-0 truncate text-caption" title={name}>
        {name}
      </span>{' '}
      {project && <span className="shrink-0 text-caption text-muted">{project}</span>}
    </>
  );
}

/** The path of a file; its folder gives up its room first. */
export function FilePath({ f }: Readonly<{ f: FileEntry }>) {
  const cut = f.path.lastIndexOf('/');
  const dir = cut >= 0 ? f.path.slice(0, cut + 1) : '';
  const base = f.path.slice(cut + 1);
  return (
    <span className="flex min-w-0 text-caption">
      {dir && (
        <span className="min-w-0 truncate text-muted" title={f.path}>
          {dir}
        </span>
      )}
      <span className="shrink-0">
        {base}
        {f.type === 'directory' && '/'}
      </span>
    </span>
  );
}
