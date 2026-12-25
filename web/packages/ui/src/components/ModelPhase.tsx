import { createContext } from 'react';
import type { ModelCalls } from '../api';

/**
 * The service's model calls in flight across its Threads (`model_calls`); null until a snapshot carries them, as from
 * an older service. Its own context keeps their many updates local to the list of the Threads at work.
 */
export const ModelCallsContext = createContext<ModelCalls | null>(null);
