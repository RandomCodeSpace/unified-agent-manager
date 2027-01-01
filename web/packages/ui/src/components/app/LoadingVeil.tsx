import { Tag } from '@nodaic/ui';
import { useContext } from 'react';
import { PaneContext, usePane } from '../../lib/shownPane';
import { Appear } from '../ui/appear';
import { Spinner } from '../ui/spinner';

/**
 * While the stream (re)opens past the quiet period: a `canvas` veil over the pane below its header
 * that takes the pointer, with a spinner at its centre. It fades both ways (Appear); the header stays usable.
 */
export function LoadingVeil() {
  const { loading } = useContext(PaneContext);
  const streamed = usePane((pane) => pane.streamed);
  return (
    <Appear
      show={loading && streamed}
      className="absolute inset-x-0 top-header bottom-0 z-20 items-center justify-center bg-canvas/70"
    >
      <output>
        <Tag>
          <Spinner />
          Loading…
        </Tag>
      </output>
    </Appear>
  );
}
