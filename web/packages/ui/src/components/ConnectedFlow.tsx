import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { toFlowGraph, type ConnectedData } from '../lib/connected';
import FlowDiagram from './FlowDiagram';

/** The graph; ConnectedResult puts every route beside it as text. */
export function ConnectedFlow({
  data,
  variant,
  selectedId,
  onSelect,
  fallback,
}: Readonly<{
  data: ConnectedData;
  variant: 'flow' | 'inline';
  selectedId: string | null;
  onSelect: (id: string) => void;
  fallback: ReactNode;
}>) {
  const { graph, nodeStates, edgeStates } = useMemo(() => toFlowGraph(data), [data]);
  const [unavailable, setUnavailable] = useState<ConnectedData>();
  const onUnavailable = useCallback(() => setUnavailable(data), [data]);
  if (unavailable === data) return fallback;
  const count = data.edges.length;
  return (
    <div className="cr-graph" data-variant={variant}>
      <FlowDiagram
        graph={graph}
        onUnavailable={onUnavailable}
        variant={variant}
        interactive={false}
        ariaLabel={`Routes: ${count} ${count === 1 ? 'link' : 'links'}`}
        selectedId={selectedId}
        onSelect={onSelect}
        nodeStates={nodeStates}
        edgeStates={edgeStates}
      />
    </div>
  );
}
