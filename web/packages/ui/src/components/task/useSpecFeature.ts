import { useEffect, useState } from 'react';
import { useApi } from '../../ApiContext';
import type { Changes, SessionDetail, SpecFeature } from '../../api';
import { same } from '../../state/same';
import { useSettings } from '../common';

/** The feature that the Thread builds with Spec Kit, read again when a turn ends and when its changes were read again. */
export function useSpecFeature(session: SessionDetail, live: boolean, changes: Changes | null): SpecFeature | null {
  const api = useApi();
  const on = !!useSettings().spec_kit;
  const [read, setRead] = useState<{ id: string; feature: SpecFeature | null } | null>(null);
  useEffect(() => {
    if (!on) return;
    const controller = new AbortController();
    api.specFeature(session.id, controller.signal).then(
      (feature) => setRead((was) => same(was, { id: session.id, feature })),
      () => {}, // The block stays as it was; the next turn reads again.
    );
    return () => controller.abort();
  }, [api, on, session.id, live, changes]);
  return on && read?.id === session.id ? read.feature : null;
}
