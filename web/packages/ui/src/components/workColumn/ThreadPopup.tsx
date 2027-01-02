// "Thread details": a popup with tabs beside the ring of the message field, on a phone from the bottom. Its head is there
// at once; what is in it comes with the code of the pages (useWorkColumn.ts reads it ahead).

import { IconButton, Tabs } from '@nodaic/ui';
import { RotateCw } from 'lucide-react';
import { memo, useState } from 'react';
import type { SessionDetail } from '../../api';
import { sameProps } from '../../lib/sameProps';
import { useLateCode } from '../../lib/useLateCode';
import { POPUP_TITLE, useWorkPage, type PopupTab } from '../../lib/workPages';
import { sameOutsideTranscript } from '../../state/same';
import { Skeleton } from '../common';
import { useCodeLost } from '../common/primitives';
import { AnchoredReader } from '../ui/reader';
import { Contained } from '../VisualBoundary';
import { loadPages } from './OpenPage';
import { popupTabs } from './popupTabs';
import type { WorkColumnPlace } from './useWorkColumn';

interface ThreadPopupProps {
  column: Pick<WorkColumnPlace, 'popups' | 'closePopup'>;
  session: SessionDetail;
}

/** A streamed step of the conversation does not draw it. What it takes of the column stays the same for the thread. */
export const ThreadPopup = memo(Popup, (a: Readonly<ThreadPopupProps>, b: Readonly<ThreadPopupProps>) =>
  sameProps(a, b, { column: (x, y) => x.popups === y.popups, session: sameOutsideTranscript }),
);

function Popup({ column: { popups, closePopup }, session }: Readonly<ThreadPopupProps>) {
  const asked = useWorkPage(popups);
  // It stays until it is out of view.
  const [drawn, setDrawn] = useState(asked);
  if (asked && asked !== drawn) setDrawn(asked);
  const [reads, setReads] = useState(0);
  /** The tab that a press chose in the popup that is open. */
  const [chosen, setChosen] = useState<{ n: number; tab: PopupTab } | null>(null);
  const lost = useCodeLost();
  const code = useLateCode(!!drawn && loadPages, () => {
    closePopup();
    lost();
  });
  if (!drawn) return null;
  const { n, to } = drawn;
  const own = chosen?.n === n ? chosen.tab : undefined;
  const tabs = popupTabs(session, own);
  const tab = own ?? (tabs.find(({ value }) => value === to.tab) ?? tabs[0])?.value;
  return (
    <AnchoredReader
      key={n}
      open={!!asked}
      anchor={to.anchor}
      finalFocus={() => to.opener}
      title={POPUP_TITLE}
      aside={
        (tab === 'context' || tab === 'usage') && (
          <IconButton label="Refresh" size="small" tone="neutral" onClick={() => setReads((x) => x + 1)}>
            <RotateCw />
          </IconButton>
        )
      }
      // One height for all tabs, so that the popup stays as it is from one to the other. Only the open tab scrolls.
      className="h-[37rem] sm:w-[480px] [&_.nd-body]:flex-1 [&_.nd-body]:overflow-hidden [&_.nd-body-content]:h-full [&>.nd-modal-body]:flex-1"
      onClose={closePopup}
      onClosed={() => setDrawn(null)}
    >
      {tab && (
        <div className="flex h-full min-h-0 flex-col">
          <Tabs
            fill
            // The groups have margins of their own: their text stands below the title.
            className="[&>.nd-tab-panel]:relative [&>.nd-tab-panel]:-mx-4.5 [&>.nd-tab-panel]:overflow-x-hidden"
            label={POPUP_TITLE}
            value={tab}
            onValueChange={(next) => setChosen({ n, tab: next })}
            options={tabs.map(({ value, label }) => ({
              value,
              label,
              content: (
                <Contained what="This tab" of={`${n} ${value}`} close={{ label: 'Close', onClose: closePopup }}>
                  {code ? (
                    <div className="flex flex-col">
                      <code.PopupContent tab={value} session={session} asked={reads} />
                    </div>
                  ) : (
                    <Skeleton label="Loading…" rows={6} className="gap-2 py-2" />
                  )}
                </Contained>
              ),
            }))}
          />
        </div>
      )}
    </AnchoredReader>
  );
}
