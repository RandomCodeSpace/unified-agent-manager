import { Workspace } from '@nodaic/ui';
import { useMemo, useState, type ReactNode } from 'react';
import { PanelFrameContext } from '../../src/components/ui/side-panel';

/** What the frame around the panels (task/ThreadFrame.tsx) gives to the panel in it: it can be wider, and `end`. */
export function PanelWidth({ end = null, children }: { end?: ReactNode; children: ReactNode }) {
  const [wide, setWide] = useState(false);
  const frame = useMemo(
    () => ({ tabbed: false, width: { wide, toggleWide: () => setWide((w) => !w) }, end }),
    [wide, end],
  );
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
