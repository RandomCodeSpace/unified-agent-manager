import { Paperclip } from 'lucide-react';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { LIMITS_TEXT, type ComposerTask } from './shared';
import type { AttachControl } from './useComposerAttachments';

/** The file dialog that the button below, or a menu, opens. */
export function FileInput({ attach: { fileInput, answerImages, addFiles } }: Readonly<{ attach: AttachControl }>) {
  return (
    <input
      ref={fileInput}
      type="file"
      multiple
      hidden
      accept={answerImages?.mime_types.join(',')}
      onChange={(e) => {
        addFiles(Array.from(e.target.files ?? []));
        e.target.value = '';
      }}
    />
  );
}

/** Attach files, with the file dialog it opens; its tip says what goes, or why nothing can. */
export function AttachButton({
  task: { newTask, answering },
  attach,
}: Readonly<{ task: ComposerTask; attach: AttachControl }>) {
  const { fileInput, answerImages, reason, gateNote } = attach;
  return (
    <>
      <FileInput attach={attach} />
      {(!answering || answerImages) && (
        <Tip
          label={
            reason || (
              <>
                Attach files
                {gateNote && <span className="block text-muted">{gateNote}</span>}
                <span className="block text-muted">{LIMITS_TEXT}. Paste or drop works too.</span>
                {newTask && <span className="block text-muted">Kept until you leave this new thread.</span>}
              </>
            )
          }
        >
          <Button
            size="icon"
            variant="subtle"
            aria-label={['Attach files', reason || gateNote].filter(Boolean).join('. ')}
            aria-disabled={reason ? 'true' : undefined}
            className="shrink-0 pointer-coarse:size-11"
            tone="neutral"
            onClick={() => !reason && fileInput.current?.click()}
          >
            <Paperclip />
          </Button>
        </Tip>
      )}
    </>
  );
}
