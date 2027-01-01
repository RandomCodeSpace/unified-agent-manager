// The entries that only UAM knows: a card of the owner's, a plan, and what a call made for the person.
import { Message } from '@nodaic/chat';
import { createContext, use, useContext } from 'react';
import { parseCardPress } from '../../lib/cardPress';
import { rerunShown } from '../../lib/transcript';
import type { AppEntry, UndrawnEntry } from '../../state/entries';
import { CardPressChip } from '../CardPressChip';
import { SessionContext, clockTime } from '../common';
import { InterruptedCard } from '../Handoff';
import { PlanNotice } from '../Plan';
import { UndrawnPart } from '../Undrawn';
import { Contained } from '../VisualBoundary';
import { CallProduct } from './tools';

/** The plan of the Thread as it is now, for the notices of its versions. */
export const PlanContext = createContext<{ version?: number; available?: boolean }>({});

function OwnContent({ what, item }: Readonly<AppEntry>) {
  const sessionId = useContext(SessionContext);
  const plan = use(PlanContext);
  if (what === 'plan')
    return <PlanNotice item={item} sessionId={sessionId} planVersion={plan.version} draftAvailable={plan.available} />;
  if (what !== 'message') return <CallProduct item={item} sessionId={sessionId} />;
  // An interrupted card's Run again: the card again, marked as run, in place of the request it sent.
  const rerun = rerunShown(item.text ?? '');
  if (rerun !== null) return <InterruptedCard ranAgain={clockTime(item.time)} call={{ text: rerun, waiting: false }} />;
  const press = parseCardPress(item.text ?? '');
  return press && <Message from="user">{<CardPressChip press={press} />}</Message>;
}

export const ownContent = (entry: AppEntry | UndrawnEntry) =>
  entry.what === 'undrawn' ? (
    <UndrawnPart what="This part" fault={entry.fault} text={entry.text} />
  ) : (
    <Contained what="This message" of={entry.item}>
      <OwnContent {...entry} />
    </Contained>
  );
