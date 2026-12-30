// A fenced `mermaid` block, drawn by Nodaic (loaded on the first one).
import { MermaidBlock } from '@nodaic/graph/mermaid';
import '@nodaic/graph/styles.css';
import { useRef } from 'react';
import { drawnHeight, keepDrawnHeight, keepFrame } from '../lib/diagramHeights';

/** The diagram, live when it is a flowchart. Until the fence has closed (`ready`), the source shows. */
export function DiagramCard({ source, ready }: Readonly<{ source: string; ready: boolean }>) {
  const card = useRef<HTMLElement>(null);
  return (
    <MermaidBlock
      ref={card}
      className="my-2.5"
      text={source}
      growing={!ready}
      defaultView="live"
      // The next visit gives the diagram its room at once, so the text under it does not move.
      height={drawnHeight(source)}
      ahead
      onDrawn={({ height }) => {
        keepDrawnHeight(source, height);
        // Ahead of the drawing, the card takes this height only now.
        requestAnimationFrame(() => {
          if (card.current) keepFrame(card.current.offsetHeight - height);
        });
      }}
    />
  );
}
