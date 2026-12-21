/**
 * The owner's question for the turn a result belongs to. The transcript may provide it at the turn
 * level; a connected result reads it only for an explicit format and a few timing or dependency
 * words (lib/presentation.ts). Kept apart so providing it pulls in no view, chart or graph code.
 */
import { createContext } from 'react';

export const PresentationAskContext = createContext<string | undefined>(undefined);
