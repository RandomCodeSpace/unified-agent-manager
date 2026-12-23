// How high the page in a published page's card was when this browser drew it, by its publish call; 0 for a card that is
// one row. A card keeps the height of its first draw, so a page shorter than the card gets its own height only when it is
// drawn the next time, and then its placeholder has that height too.
const KEY = 'uam.pages';
const KEPT = 200;

type Heights = Record<string, number>;

function read(): Heights {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? '{}') as Heights | null) ?? {};
  } catch {
    return {};
  }
}

/** The height of the page that `callId` published, when this browser drew it before. */
export function pageHeight(callId: string): number | undefined {
  const height = read()[callId];
  return typeof height === 'number' && height >= 0 ? height : undefined;
}

export function keepPageHeight(callId: string, height: number) {
  const { [callId]: before, ...others } = read();
  if (before === height) return;
  const kept = Object.entries(others).slice(1 - KEPT);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...kept, [callId, height]])));
  } catch {
    // Without storage the card keeps its full height.
  }
}
