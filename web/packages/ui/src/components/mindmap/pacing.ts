// Frame pacing for the map: holds the best quality level the machine can
// render at the display's own refresh rate.

/** Display refresh rate, read from idle frames: timing rendered frames would take a slow renderer for a slow display. */
export function probeHz(): Promise<number> {
  return new Promise((resolve) => {
    const gaps: number[] = [];
    let prev = 0;
    // A hidden tab gets no frames.
    const giveUp = setTimeout(() => resolve(60), 1000);
    const step = (now: number) => {
      if (prev) gaps.push(now - prev);
      prev = now;
      if (gaps.length < 12) {
        requestAnimationFrame(step);
        return;
      }
      clearTimeout(giveUp);
      // A busy main thread only makes gaps longer, so read one of the short ones.
      const gap = [...gaps].sort((a, b) => a - b)[3];
      resolve(Math.min(240, Math.max(10, Math.round(1000 / gap))));
    };
    requestAnimationFrame(step);
  });
}

export interface Pacer {
  readonly level: number;
  /** True once the lowest level could not hold the display's rate; frames are then held to 30 a second. */
  readonly capped: boolean;
  /** Takes the seconds since the last frame; returns the seconds to advance by, or 0 to skip this frame. */
  frame(interval: number): number;
}

export function createPacer(hz: number, levels: number, onLevel: (level: number) => void): Pacer {
  // A fast display only has to hold 60; a slower one is judged against itself.
  const goal = 1 / Math.min(hz, 60);
  const floor = goal * 1.09;
  const hopeless = goal * 1.25;
  let level = 0;
  let capped = false;
  let warmFor = 0;
  let ema = goal;
  let slowFor = 0;
  let fastFor = 0;
  let upWait = 6;
  let sinceUp = 1e9;
  let acc = 0;

  const govern = (interval: number) => {
    // The first frames compile shaders. Timed, not counted, so a machine drawing one frame a second is not kept waiting.
    if (warmFor < 0.75) {
      warmFor += interval;
      return;
    }
    if (capped) return;
    ema += (interval - ema) * 0.1;
    sinceUp += interval;
    const lowest = level === levels - 1;
    if (ema > (lowest ? hopeless : floor)) {
      slowFor += interval;
      fastFor = 0;
    } else {
      slowFor = 0;
      fastFor = ema < 1.08 / hz ? fastFor + interval : 0;
    }
    if (slowFor > 0.75) {
      slowFor = 0;
      ema = 1 / hz;
      if (lowest) capped = true;
      else {
        onLevel(++level);
        if (sinceUp < 10) upWait = Math.min(upWait * 2, 120);
      }
    }
    if (fastFor > upWait && level > 0) {
      fastFor = 0;
      sinceUp = 0;
      onLevel(--level);
    }
  };

  return {
    get level() {
      return level;
    },
    get capped() {
      return capped;
    },
    frame(interval) {
      govern(Math.min(interval, 0.25));
      if (!capped) return Math.min(interval, 0.1);
      acc += interval;
      // Half a refresh of slack, so jitter never costs a whole extra frame.
      if (acc < 1 / 30 - 0.5 / hz) return 0;
      const dt = Math.min(acc, 0.1);
      acc = 0;
      return dt;
    },
  };
}
