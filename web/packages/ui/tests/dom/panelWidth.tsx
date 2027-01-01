import { Workspace } from '@nodaic/ui';
import { useMemo, type ReactNode } from 'react';
import { PanelFrameContext } from '../../src/components/ui/side-panel';

/** What the frame around the panel (task/ThreadFrame.tsx) gives to a tab in it: `end`, in the line at its top. */
export function PanelWidth({ end = null, children }: { end?: ReactNode; children: ReactNode }) {
  const frame = useMemo(() => ({ tabbed: false, end }), [end]);
  return <PanelFrameContext value={frame}>{children}</PanelFrameContext>;
}

/** An open file beside the conversation, with the name, Close and Esc that the frame gives to it. */
export function PreviewBeside({
  name,
  onClose,
  file,
  children,
}: {
  /** The file's; null while none is open. */
  name: string | null;
  onClose: () => void;
  file: ReactNode;
  children: ReactNode;
}) {
  const close = (
    <button type="button" onClick={onClose}>
      Close preview
    </button>
  );
  return (
    <Workspace
      panel={{
        label: `Preview ${name}`,
        open: name !== null,
        onOpenChange: (open) => !open && onClose(),
        content: <PanelWidth end={close}>{file}</PanelWidth>,
      }}
    >
      {children}
    </Workspace>
  );
}
