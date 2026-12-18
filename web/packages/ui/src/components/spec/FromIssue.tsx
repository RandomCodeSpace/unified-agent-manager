import { CircleCheck, CircleDot, ExternalLink, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SpecIssue, SpecIssueRef } from '../../api';
import { cn } from '../../lib/cn';
import { issueExcerpt } from '../../lib/spec';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import type { SpecControl } from './useSpec';

/**
 * The field that takes `#128`, a bare number or the issue's address; Read issue makes the one glab call. It sits inside
 * the composer's form, so it is a group, not a form: Enter in it reads the issue, as a form's would, and never sends.
 */
export function IssueField({
  control,
  disabled,
  onClose,
  className,
}: Readonly<{ control: SpecControl; disabled: boolean; onClose: () => void; className?: string }>) {
  const [ref, setRef] = useState('');
  // The field opens from From issue: the caret goes to it, as a field that replaces the button.
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const off = disabled || control.issueBusy;
  const submit = () => {
    if (ref.trim() && !off) void control.readIssue(ref).then((ok) => ok && onClose());
  };
  return (
    <div role="group" aria-label="GitLab issue" className={cn('flex min-w-0 items-center gap-1', className)}>
      <CircleDot aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <Input
        size="md"
        ref={input}
        aria-label="GitLab issue number or address"
        placeholder="#128 or the issue's address"
        className="w-44 font-mono text-code-sm max-sm:w-32"
        value={ref}
        aria-invalid={!!control.issueError || undefined}
        onChange={(e) => setRef(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
          e.preventDefault();
          submit();
        }}
      />
      <Button type="button" size="sm" variant="secondary" disabled={off || !ref.trim()} onClick={submit}>
        {control.issueBusy ? 'Reading…' : 'Read issue'}
      </Button>
      <Button
        type="button"
        size="icon"
        aria-label="Close the issue field"
        onClick={() => {
          control.dropIssue();
          onClose();
        }}
      >
        <X />
      </Button>
    </div>
  );
}

/** The issue's state: Open or Closed, on a quiet pill. */
function IssueState({ issue }: Readonly<{ issue: SpecIssue }>) {
  const closed = issue.state === 'closed';
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-ui',
        closed ? 'bg-fill text-body' : 'bg-success-wash text-success',
      )}
    >
      {closed ? (
        <CircleCheck aria-hidden="true" className="size-3.5" />
      ) : (
        <CircleDot aria-hidden="true" className="size-3.5" />
      )}
      {closed ? 'Closed' : 'Open'}
    </span>
  );
}

/**
 * The issue a first step starts from, as the composer's attachment: #iid, the title, the state, labels, the address and
 * the description's first lines; a closed one warns and still starts. `lines` 0 leaves the description out.
 */
export function IssueCard({
  issue,
  onRemove,
  lines = 3,
  className,
}: Readonly<{ issue: SpecIssue; onRemove: () => void; lines?: number; className?: string }>) {
  const excerpt = lines ? issueExcerpt(issue.description, lines) : '';
  return (
    <section
      aria-label={`GitLab issue #${issue.iid}`}
      className={cn('flex min-w-0 flex-col gap-1.5 rounded-md bg-raised p-2.5 text-ui shadow-raised', className)}
    >
      <div className="flex min-w-0 items-center gap-2">
        <CircleDot aria-hidden="true" className="size-4 shrink-0 text-muted" />
        <strong className="shrink-0 font-semibold text-ink">#{issue.iid}</strong>
        <span className="min-w-0 flex-1 truncate text-ink" title={issue.title}>
          {issue.title}
        </span>
        <IssueState issue={issue} />
        <Button size="icon-sm" aria-label={`Remove issue #${issue.iid}`} onClick={onRemove}>
          <X />
        </Button>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {issue.labels.map((l) => (
          <span key={l} className="inline-flex h-5 items-center rounded-full bg-fill px-2 text-caption text-body">
            {l}
          </span>
        ))}
        <a
          href={issue.url}
          target="_blank"
          rel="noopener noreferrer"
          className="min-w-0 truncate font-mono text-code-sm text-muted hover:underline"
        >
          {issue.url.replace(/^https:\/\//, '')}
        </a>
      </div>
      {excerpt && <p className="line-clamp-2 text-caption text-body">{excerpt}</p>}
      {issue.state === 'closed' && (
        <p className="flex items-center gap-1.5 rounded-sm bg-warning-wash px-2 py-1 text-caption text-warning">
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
          This issue is closed. You can still start from it.
        </p>
      )}
    </section>
  );
}

/** "From issue #128": the Thread's record, a link that opens the issue. `short` shows "#128" alone. */
export function IssueLink({
  issue,
  short,
  className,
}: Readonly<{ issue: SpecIssueRef; short?: boolean; className?: string }>) {
  return (
    <a
      href={issue.url}
      target="_blank"
      rel="noopener noreferrer"
      title={issue.url}
      aria-label={`From GitLab issue #${issue.iid}, opens on GitLab`}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-activity-wash px-2 text-ui whitespace-nowrap text-activity hover:underline',
        className,
      )}
    >
      <CircleDot aria-hidden="true" className="size-3.5" />
      {short ? `#${issue.iid}` : `From issue #${issue.iid}`}
      {!short && <ExternalLink aria-hidden="true" className="size-3" />}
    </a>
  );
}
