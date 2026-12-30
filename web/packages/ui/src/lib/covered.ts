import { createContext } from 'react';

/** True while Settings or Routines cover the Thread beneath (MainPane provides it around the pane). */
export const CoveredContext = createContext(false);
