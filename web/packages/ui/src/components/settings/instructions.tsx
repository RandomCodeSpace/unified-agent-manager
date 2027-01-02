// A text for agents that the owner can change, in Git and pipelines and in New threads.
import { Code, InlineForm } from '@nodaic/ui';
import { useId } from 'react';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { SettingRow } from './parts';
import { useKept, useRows } from './save';

/**
 * Instructions for agents: their first line at rest, and a form below the row. Empty is the default. A `long` default is
 * there to change, not to write anew: the form starts with it.
 */
export function Instructions({
  id,
  title,
  help,
  standard,
  placeholder,
  saved,
  long,
  onSave,
}: Readonly<{
  id: string;
  title: string;
  help?: string;
  /** What the default is, in a few words. */
  standard?: string;
  placeholder: string;
  saved: string;
  long?: boolean;
  onSave: (text: string) => Promise<boolean>;
}>) {
  const [draft, setDraft] = useKept<string | null>(id, null);
  const { waits } = useRows();
  const label = useId();
  const busy = waits(id);
  const open = draft !== null;
  const close = () => setDraft(null);
  const first = saved.split('\n', 1)[0]!;
  /** What the form starts with. */
  const now = saved || (long ? placeholder : '');
  const same = draft?.trim() === now || draft?.trim() === saved;
  return (
    <>
      <SettingRow
        id={id}
        title={title}
        help={help ? `${help} Empty uses the default.` : 'Empty uses the default.'}
        fact={
          !saved ? (
            `Default${standard ? `: ${standard}` : ''}`
          ) : long ? (
            'Your own text'
          ) : (
            <Code plain>{first.length > 80 ? `${first.slice(0, 80)}…` : first}</Code>
          )
        }
      >
        <Button
          size="sm"
          variant="secondary"
          aria-expanded={open}
          aria-label={`Change ${title}`}
          disabled={busy}
          onClick={() => (open ? close() : setDraft(now))}
        >
          Change
        </Button>
      </SettingRow>
      {open && (
        <InlineForm
          aria-label={title}
          onCancel={() => same && close()}
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy && !same) void onSave(draft.trim()).then((ok) => ok && close());
          }}
          actions={
            <>
              <Button type="submit" variant="primary" loading={busy} disabled={same}>
                Save
              </Button>
              <Button variant="secondary" disabled={busy} onClick={close}>
                Cancel
              </Button>
              {saved && (
                <Button variant="secondary" disabled={busy} onClick={() => void onSave('').then((ok) => ok && close())}>
                  Reset to default
                </Button>
              )}
            </>
          }
        >
          <label htmlFor={label} className="sr-only">
            {title}
          </label>
          <Textarea
            id={label}
            rows={long ? 20 : 6}
            maxLength={long ? 12000 : 4000}
            spellCheck={false}
            placeholder={placeholder}
            value={draft}
            readOnly={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
        </InlineForm>
      )}
    </>
  );
}
