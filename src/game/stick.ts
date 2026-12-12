// The touch Thumbstick: a picture of the movement gesture, drawn under the thumb on the left half.
// It changes nothing in the game. The gesture's input stays as it was (App.tsx: a slide past
// TOUCH_THRESHOLD picks a direction and lifting the thumb stops); the stick only shows it, so a
// player sees that the stickman runs while the thumb stays down.
//
// The knob follows the thumb 1:1, sideways and up and down. The track floats: it is put down where
// the thumb lands, moves up and down with it, is dragged along when the thumb slides past its end,
// and is shifted so the knob always sits on the side the stickman runs to (the input turns him
// after a short slide back, before the knob would cross the middle).
//
// It teaches, then gets out of the way. Once the player has run with the thumb held down for
// LEARN_SECONDS in all, it fades out and stays hidden. Short flicks don't count towards learning.
//
// Only during the tutorial below 3,000 points, lifting the running thumb for NAG_DELAY_SECONDS
// brings the reminder, and it stays until the thumb is down again. This is the Nag: it takes the
// tutorial banner's place, and the stickman's punches and kicks hit nothing while it shows
// (`Game.harmless`), so the tutorial goes on only with the thumb back down.
//
// Whenever the reminder shows, the stick comes back with it: it shows where the thumb let go, with
// the knob in the middle, until the thumb is down again, and the count that hides it starts again.
// Times are in seconds, on the clock the caller passes (`performance.now() / 1000` in the game).

/** Half the length the knob travels each way from the track's middle, in game pixels. */
export const STICK_REACH = 48;
/** How far from the middle the knob sits at least while the stickman runs. */
export const STICK_MIN_OFFSET = 18;
/** Running time with the thumb held down after which the stick hides. */
export const LEARN_SECONDS = 6;
/** A run let go of sooner than this is a flick. */
export const FLICK_SECONDS = 0.5;
/** How long the stick takes to fade out once learned. */
export const STICK_FADE_SECONDS = 0.4;
const HINT_FADE_IN = 0.05;
/** In a tutorial run, how long a running thumb may stay up before the reminder shows. */
export const NAG_DELAY_SECONDS = 1;

export class ThumbStick {
  /** The pointer that holds the stick, or null while no thumb is down. */
  pointer: number | null = null;
  baseX = 0;
  baseY = 0;
  knobX = 0;
  /** Running time with the thumb held down, from runs already ended. */
  held = 0;
  /** When the current gesture started running, or null. */
  runStart: number | null = null;
  /** When the stick was learned, or null while it is not. */
  learnedAt: number | null = null;
  /** In a tutorial run: when the reminder shows unless the thumb is back, or null. */
  nagAt: number | null = null;
  private nagShown = false;

  get active() {
    return this.pointer !== null;
  }

  /** A movement gesture starts at (x, y), in game coordinates. */
  start(pointer: number, x: number, y: number) {
    if (this.pointer !== null) return;
    this.pointer = pointer;
    this.nagAt = null;
    this.baseX = this.knobX = x;
    this.baseY = y;
  }

  /** The thumb is at (x, y) at time `now`, and the game runs in `direction` (-1, 0 or 1). */
  move(pointer: number, x: number, y: number, direction: number, now: number) {
    if (pointer !== this.pointer) return;
    this.knobX = x;
    this.baseY = y;
    if (x - this.baseX > STICK_REACH) this.baseX = x - STICK_REACH;
    else if (this.baseX - x > STICK_REACH) this.baseX = x + STICK_REACH;
    if (direction && direction * (x - this.baseX) < STICK_MIN_OFFSET)
      this.baseX = x - direction * STICK_MIN_OFFSET;
    if (direction && this.runStart === null) this.runStart = now;
    this.learn(now);
  }

  /**
   * The thumb lifts at time `now`. `counts` is false when the game was not being played (dead,
   * paused): such a run teaches nothing. `canNag`: the Nag is allowed.
   */
  end(pointer: number, now: number, counts = true, canNag = false) {
    if (pointer !== this.pointer) return;
    this.pointer = null;
    const start = this.runStart;
    this.runStart = null;
    if (start === null || !counts) return;
    const ran = now - start;
    if (ran >= FLICK_SECONDS) {
      this.held += ran;
      this.learn(now);
    }
    if (canNag) {
      this.nagAt = now + NAG_DELAY_SECONDS;
      this.nagShown = false;
      this.knobX = this.baseX;
    }
  }

  /** The thumb is let go of without a decision (focus lost, tab hidden): nothing is learned. */
  clear() {
    this.pointer = null;
    this.runStart = null;
    this.nagAt = null;
  }

  /**
   * Called each frame. When the Nag is no longer allowed, cancel it even if the thumb is still
   * up. When the reminder shows, the
   * stick comes back with it. `running`: the stickman runs from touch input, which starts the
   * run's time even when the thumb holds still (a slide made before he was on screen).
   */
  update(now: number, canNag: boolean, running = false) {
    if (running && this.active && this.runStart === null) this.runStart = now;
    if (!canNag) this.nagAt = null;
    if (this.nagAt === null || this.nagShown || this.active || now < this.nagAt) return;
    this.nagShown = true;
    this.learnedAt = null;
    this.held = 0;
  }

  private learn(now: number) {
    if (this.learnedAt !== null) return;
    const running = this.runStart === null ? 0 : now - this.runStart;
    if (this.held + running >= LEARN_SECONDS) this.learnedAt = now;
  }

  /**
   * The stick's opacity at time `now`: under the thumb until learned and faded, and where the thumb
   * let go while the reminder shows.
   */
  alpha(now: number) {
    if (!this.active) return this.hintAlpha(now);
    this.learn(now);
    if (this.learnedAt === null) return 1;
    return Math.max(0, 1 - (now - this.learnedAt) / STICK_FADE_SECONDS);
  }

  /** The tutorial run's reminder (the Nag) shows at time `now`. */
  nagging(now: number) {
    return this.nagAt !== null && !this.active && now >= this.nagAt;
  }

  /** The reminder's opacity at time `now`. */
  hintAlpha(now: number) {
    return this.nagging(now) ? Math.min(1, (now - this.nagAt!) / HINT_FADE_IN) : 0;
  }
}

/** What the renderer draws of the Thumbstick in one frame. */
export interface StickFrame {
  /** A thumb is down on the stick (drawn or not). */
  active: boolean;
  baseX: number;
  baseY: number;
  knobX: number;
  /** 0 hides the stick. */
  alpha: number;
  /** The reminder's opacity; 0 hides it. */
  hint: number;
  /** The reminder is the tutorial run's Nag: it replaces the tutorial banner. */
  nag: boolean;
}

/** `canNag`, `running`: see `ThumbStick.update`. */
export function stickFrame(stick: ThumbStick, now: number, canNag = false, running = false): StickFrame {
  stick.update(now, canNag, running);
  return {
    active: stick.active,
    baseX: stick.baseX,
    baseY: stick.baseY,
    knobX: stick.knobX,
    alpha: stick.alpha(now),
    hint: stick.hintAlpha(now),
    nag: stick.nagging(now),
  };
}

/** Changes whenever the stick's picture does (for `renderFrameKey`). */
export function stickFrameKey(frame: StickFrame | null) {
  if (!frame || (!frame.active && !frame.alpha && !frame.hint)) return '';
  const r = (v: number) => v.toFixed(2);
  return [
    frame.active ? 1 : 0,
    frame.nag ? 1 : 0,
    frame.baseX,
    frame.baseY,
    frame.knobX,
    frame.alpha,
    frame.hint,
  ]
    .map(r)
    .join(',');
}
