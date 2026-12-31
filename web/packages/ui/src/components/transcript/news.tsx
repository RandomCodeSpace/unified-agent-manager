// What is not said between the owner and the agent, as a step in the details of the turn (lib/transcript/news.ts).
import { TriangleAlert } from 'lucide-react';
import { Step } from '@nodaic/chat';
import type { Item, TurnPeer } from '../../api';
import { endsOf } from '../../lib/transcript';
import type { Began } from '../../lib/transcript/news';
import { CHECK_GATE, RESUME_WARNING, isUamNotice } from '../../lib/transcript/notes';
import { Markdown } from '../common';
import { Turn } from './messages';
import { PeerLine, SubagentEnds, ThreadLine } from './arrivals';
import { CICaption, KeptCacheCaption, UamPromptCaption } from './captions';
import { CheckGateNote, ResumeWarning, UamNotes } from './notes';
import { rowOf, useStepPlace, type RowProps } from './row';
import { contained } from './shared';

/** News as a step of the turn's details, at its own time. `head`: what stands at its end and under it when it is the head of its turn. */
export function NewsStep({
  item,
  peers,
  began,
  ...head
}: Readonly<
  {
    item: Item;
    peers?: ReadonlyMap<string, TurnPeer>;
    began?: Began;
  } & Pick<RowProps, 'time' | 'actions' | 'below'>
>) {
  const placeOf = useStepPlace();
  // Ends that came together each have a line of their own under it.
  const ids = endsOf(item).map((one) => one.id);
  const row: RowProps = {
    ...head,
    'data-news': '',
    ...placeOf(item.time),
    ...(ids.length > 1 ? { 'data-history-items': JSON.stringify(ids) } : { 'data-history-anchor': item.id }),
  };
  return contained(item, <News item={item} peers={peers} began={began} row={row} />);
}

function News({
  item,
  peers,
  began,
  row,
}: Readonly<{ item: Item; peers?: ReadonlyMap<string, TurnPeer>; began?: Began; row: RowProps }>) {
  if (began?.id === item.id) {
    if ('uam' in began) return <UamPromptCaption turns={began.uam} row={row} />;
    if ('ci' in began) return <CICaption ci={began.ci} text={item.text} row={row} />;
    if ('woke' in began)
      return began.lines.map((arrival, i) => (
        <ThreadLine key={i} arrival={arrival} row={rowOf(row, i, began.lines.length)} />
      ));
  }
  const peer = peers?.get(item.id);
  if (peer) {
    const asides = !!began && 'peer' in began && began.asides;
    return <PeerLine peer={peer} item={item} asideTurn={asides ? item.id : undefined} row={row} />;
  }
  const text = item.text ?? '';
  if (item.subagent_end) return <SubagentEnds items={endsOf(item)} row={row} />;
  if (item.kept_cache) return <KeptCacheCaption notes={endsOf(item)} row={row} />;
  if (CHECK_GATE.test(text)) return <CheckGateNote text={text} row={row} />;
  if (RESUME_WARNING.test(text)) return <ResumeWarning text={text} row={row} />;
  if (isUamNotice(item)) return <UamNotes text={text} row={row} />;
  // Shortened, it needs the way to the whole text.
  if (item.clipped) return <Turn item={item} streaming={false} className={row?.className} />;
  return <Step icon={<TriangleAlert aria-hidden="true" />} title={<Markdown text={text} uam />} wrap {...row} />;
}
