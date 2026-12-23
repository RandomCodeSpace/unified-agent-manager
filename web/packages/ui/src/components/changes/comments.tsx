import { useEffect, useRef } from 'react';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';

/** Where a comment on a line is written, under that line. */
export function CommentBox({
  label,
  onSave,
  onCancel,
}: Readonly<{ label: string; onSave: (body: string) => void; onCancel: () => void }>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  const save = () => {
    const body = ref.current?.value.trim() ?? '';
    if (body) onSave(body);
  };
  return (
    <form
      className="ml-6 mr-2 flex flex-col gap-1.5 rounded-md bg-raised p-2 shadow-raised"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Textarea
        ref={ref}
        rows={3}
        aria-label={label}
        placeholder="What should the agent change here?"
        className="min-h-0 px-2 py-1.5"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
          if (e.key === 'Escape') {
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <span className="flex items-center justify-end gap-1.5">
        <Button size="sm" variant="subtle" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit">
          Add comment
        </Button>
      </span>
    </form>
  );
}
