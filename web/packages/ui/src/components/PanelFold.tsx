import { Row } from '@nodaic/ui';
import { useState, type ReactNode } from 'react';

/** One fold of a Tools tab: a compact row with its name and `end` opposite; closed at first. */
export function PanelFold({
  label,
  end,
  quiet,
  defaultOpen = false,
  children,
}: Readonly<{ label: ReactNode; end?: ReactNode; quiet?: boolean; defaultOpen?: boolean; children: ReactNode }>) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div data-panel-fold="" className="flex flex-col">
      <Row
        size="small"
        look={quiet ? 'quiet' : 'plain'}
        className="-mx-2"
        end={end}
        expanded={open}
        onExpandedChange={setOpen}
      >
        {label}{' '}
      </Row>
      <div hidden={!open} className="pt-1 pb-2 pl-5">
        {children}
      </div>
    </div>
  );
}
