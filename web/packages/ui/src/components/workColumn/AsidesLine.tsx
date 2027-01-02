// The last line of Work: the asides of the thread.

import { useTaskAsides } from '../AskAside';
import { useActions } from '../Subagents';
import { PAGE_TITLE } from '../../lib/workPages';
import { Head } from './parts';

export function AsidesLine({ sessionId }: Readonly<{ sessionId: string }>) {
  const actions = useActions();
  const asides = useTaskAsides(sessionId);
  const asked = asides.kept.length + (asides.local ? 1 : 0);
  if (!actions || !asked) return null;
  return (
    <Head label={PAGE_TITLE.asides} right={asked} action="Show it" onOpen={() => actions.open({ kind: 'asides' })} />
  );
}
