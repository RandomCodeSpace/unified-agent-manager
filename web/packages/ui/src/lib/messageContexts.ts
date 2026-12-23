import { createContext } from 'react';
import type { MessagePair, PeerMessage } from '../api';

/** The pairs of Threads that message each other (`message_pairs`), from the app state. */
export const MessagePairsContext = createContext<MessagePair[]>([]);

/** Messages that settling or archiving a Thread of their pair left undelivered (`message_outcomes`), from the app state. */
export const MessageOutcomesContext = createContext<PeerMessage[]>([]);
