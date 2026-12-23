import { Paperclip } from 'lucide-react';
import { Button } from '../ui/button';
import { Tip } from '../ui/tooltip';
import { LIMITS_TEXT, type ComposerTask } from './shared';
import type { AttachControl } from './useComposerAttachments';

/** Attach files, with the file dialog it opens; its tip says what goes, or why nothing can. */
export function AttachButton({
  task: { newTask, answering },
  attach: { fileInput, answerImages, reason, gateNote, addFiles },
}: Readonly<{ task: ComposerTask; attach: AttachControl }>) {
  return (
    <>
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
      {(!answering || answerImages) && (
        <Tip
          label={
            reason || (
              <>
                Attach files
                {gateNote && <span className="block text-on-primary/70">{gateNote}</span>}
                <span className="block text-on-primary/70">{LIMITS_TEXT}. Paste or drop works too.</span>
                {newTask && <span className="block text-on-primary/70">Kept until you leave this new thread.</span>}
              </>
            )
          }
        >
          <Button
            size="icon"
            variant="subtle"
            aria-label={['Attach files', reason || gateNote].filter(Boolean).join('. ')}
            aria-disabled={reason ? 'true' : undefined}
            className="shrink-0 text-muted pointer-coarse:size-11"
            onClick={() => !reason && fileInput.current?.click()}
          >
            <Paperclip />
          </Button>
        </Tip>
      )}
    </>
  );
}
