// Loads and shows a look of Nodaic. Apart from lib/theme.ts, which the frame of a diagram has too: that frame is one
// document and takes no files of a look.

import { LOOK_KEY, loadLook, show, store, type Look } from './theme';

/** Paper's styles are part of the app; those of another look load when it is chosen. */
async function load(look: Look): Promise<void> {
  if (look === 'transit') await import('../looks/transit');
}

const put = (look: Look) =>
  show((page) => {
    page.ndLook = look;
  });

/** Before the first draw: the styles of the stored look, or Paper when they do not come. The choice stays stored. */
export async function startLook(): Promise<void> {
  try {
    await load(loadLook());
  } catch {
    put('paper');
  }
}

/** The last choice: the owner can choose again while styles load. */
let chosen: Look | undefined;

/** Shows the look once its styles are here, and stores the choice. One that does not load changes nothing. */
export async function saveLook(look: Look): Promise<void> {
  chosen = look;
  await load(look);
  if (look !== chosen) return;
  store(LOOK_KEY, look);
  put(look);
}
