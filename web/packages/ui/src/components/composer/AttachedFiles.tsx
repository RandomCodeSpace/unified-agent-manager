import { removeToken } from '../../lib/composer';
import { FileRefChip, UploadChip } from '../Attachments';
import type { ComposerAttachments } from './useComposerAttachments';
import type { MessageBoxState } from './useMessageBox';

/** The files that go with the message: a chip for each upload, then one for each `@` file its text names. */
export function AttachedFiles({
  box: { text, caret, files, setFiles },
  attachments: { uploads, removeUpload, keepAsText },
  onText,
}: Readonly<{
  box: MessageBoxState;
  attachments: ComposerAttachments;
  onText: (next: string, caret: number) => void;
}>) {
  if (!uploads.length && !files.length) return null;
  /** Takes an `@` file out of the message, its token in the text too. */
  function removeFile(path: string) {
    const next = removeToken(text, path);
    setFiles((f) => f.filter((x) => x !== path));
    onText(next, Math.min(caret, next.length));
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-3">
      {uploads.map((u) => (
        <UploadChip
          key={u.key}
          item={u}
          onRemove={() => removeUpload(u.key)}
          onKeepText={u.text === undefined ? undefined : () => keepAsText(u, onText)}
        />
      ))}
      {files.map((f) => (
        <FileRefChip key={f} path={f} onRemove={() => removeFile(f)} />
      ))}
    </div>
  );
}
