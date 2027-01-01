// The window that changes a group of the list: its name and its threads. Without an ID it makes a new group.
import { Combobox, Dialog, Field } from '@nodaic/ui';
import { X } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, readOnly, taskName, type SessionSummary } from '../../api';
import { usePage } from '../../lib/page';
import { groupMembers, groupNames, threadGroupName } from '../../lib/tasks';
import { ProjectBadge } from '../common/status';
import { Button } from '../ui/button';
import { Input } from '../ui/input';

/** Which group is open: `add` is the thread that it starts with. */
export interface GroupTarget {
  id?: string;
  add?: string;
}

const nameOf = (s: SessionSummary) => taskName(s) || 'New thread';
const NONE: readonly string[] = [];

export function EditGroup({
  target: { id = '', add },
  open,
  close,
  onClosed,
}: Readonly<{ target: GroupTarget; open: boolean; close: () => void; onClosed: () => void }>) {
  const api = useApi();
  const form = useId();
  const input = useRef<HTMLInputElement>(null);
  const sessions = usePage((s) => s.sessions);
  const projects = usePage((s) => s.projects);
  const projectOf = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const now = useMemo(() => groupMembers(sessions, id), [sessions, id]);
  const named = now[0]?.thread_group?.name ?? '';
  // Only what the owner changed is sent: a thread that an agent starts meanwhile stays.
  const [draft, setDraft] = useState(named);
  const [added, setAdded] = useState<readonly string[]>(add ? [add] : NONE);
  const [removed, setRemoved] = useState<readonly string[]>(NONE);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const members = useMemo(
    () => [
      ...now.filter((s) => !removed.includes(s.id)),
      ...added.flatMap((one) => sessions.filter((s) => s.id === one && s.thread_group?.id !== id)),
    ],
    [now, removed, added, sessions, id],
  );
  const groups = useMemo(() => new Map(groupNames(sessions).map((g) => [g.id, g.name])), [sessions]);
  const others = useMemo(() => {
    const inside = new Set(members.map((s) => s.id));
    return sessions
      .filter((s) => !readOnly(s) && !inside.has(s.id) && projectOf.has(s.project_id))
      .map((s) => ({
        value: s.id,
        label: nameOf(s),
        detail: [projectOf.get(s.project_id)?.name, s.thread_group?.id !== id && groups.get(s.thread_group?.id ?? '')]
          .filter(Boolean)
          .join(' · '),
      }));
  }, [sessions, members, projectOf, groups, id]);

  const name = draft.trim();
  const long = [...name].length > 120;
  const gone = !!id && !now.length;
  const same = !!id && name === named && !added.length && !removed.length;
  const off = busy || long || gone || same || (!id && !members.length);

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      if (id && !members.length) await api.dropGroup(id);
      else await api.editGroup({ id, ...(name !== named && { name }), add: added, remove: removed });
      close();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  const put = (one: string) => {
    if (now.some((s) => s.id === one)) setRemoved(removed.filter((other) => other !== one));
    else setAdded([...added, one]);
  };
  const take = (one: string) => {
    if (added.includes(one)) setAdded(added.filter((other) => other !== one));
    else setRemoved([...removed, one]);
  };
  return (
    <Dialog
      title={id ? 'Edit group' : 'New group'}
      open={open}
      initialFocus={input}
      onOpenChange={(o) => !o && !busy && close()}
      onClosed={onClosed}
      actions={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button type="submit" form={form} variant="primary" loading={busy} disabled={off}>
            {id ? (members.length ? 'Save' : 'Ungroup') : 'Make group'}
          </Button>
        </>
      }
    >
      <form
        id={form}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!off) void save();
        }}
      >
        <Field label="Name" error={gone ? 'This group is gone.' : long ? 'Use at most 120 characters.' : error}>
          <Input
            ref={input}
            placeholder={members.length ? threadGroupName(members, true) : 'Automatic name'}
            value={draft}
            readOnly={busy}
            onChange={(e) => {
              setDraft(e.target.value);
              setError('');
            }}
          />
        </Field>
        <div className="flex flex-col gap-1.5">
          <p className="text-ui font-medium text-ink" id={`${form}threads`}>
            Threads <span className="font-normal text-muted tabular-nums">{members.length}</span>
          </p>
          <ul
            aria-labelledby={`${form}threads`}
            className="max-h-[40dvh] divide-y divide-hairline overflow-y-auto empty:hidden"
          >
            {members.map((s) => {
              const project = projectOf.get(s.project_id);
              return (
                <li key={s.id} className="flex min-w-0 items-center gap-2.5 py-1.5">
                  {project && <ProjectBadge badge={project.badge} size="m" />}
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-ui text-ink" title={nameOf(s)}>
                      {nameOf(s)}
                    </span>
                    <span className="truncate text-caption text-muted">{project?.name}</span>
                  </span>
                  <Button
                    size="icon-sm"
                    tone="neutral"
                    disabled={busy}
                    aria-label={`Remove ${nameOf(s)} from the group`}
                    onClick={() => take(s.id)}
                  >
                    <X />
                  </Button>
                </li>
              );
            })}
          </ul>
          <Combobox
            aria-label="Add a thread"
            placeholder="Add a thread"
            options={others}
            value={null}
            disabled={busy}
            empty="No other thread."
            onValueChange={(one) => one && put(one)}
          />
        </div>
      </form>
    </Dialog>
  );
}
