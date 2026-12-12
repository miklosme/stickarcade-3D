import { describe, expect, test } from 'bun:test';
import {
  LEARN_SECONDS,
  NAG_DELAY_SECONDS,
  STICK_FADE_SECONDS,
  STICK_MIN_OFFSET,
  STICK_REACH,
  stickFrame,
  stickFrameKey,
  ThumbStick,
} from './stick';

/** One run: the thumb goes down at `from`, runs right at once and lifts after `seconds`. */
function run(s: ThumbStick, from: number, seconds: number, counts = true) {
  s.start(1, 100, 300);
  s.move(1, 130, 300, 1, from);
  s.end(1, from + seconds, counts);
}

describe('ThumbStick', () => {
  test('appears where the thumb lands and disappears when it lifts', () => {
    const s = new ThumbStick();
    expect(s.active).toBe(false);
    expect(s.alpha(0)).toBe(0);
    s.start(1, 120, 300);
    expect(s.active).toBe(true);
    expect(s.alpha(0)).toBe(1);
    expect([s.baseX, s.baseY, s.knobX]).toEqual([120, 300, 120]);
    s.end(1, 0.1);
    expect(s.active).toBe(false);
    expect(s.alpha(0.1)).toBe(0);
  });

  test('belongs to the first thumb only', () => {
    const s = new ThumbStick();
    s.start(1, 120, 300);
    s.start(2, 200, 200);
    s.move(2, 260, 200, 1, 0);
    expect([s.baseX, s.baseY, s.knobX]).toEqual([120, 300, 120]);
    s.end(2, 0.1);
    expect(s.active).toBe(true);
  });

  test('the knob follows the thumb, and the track is dragged past its reach', () => {
    const s = new ThumbStick();
    s.start(1, 100, 300);
    s.move(1, 130, 300, 1, 0);
    expect([s.baseX, s.knobX]).toEqual([100, 130]);
    s.move(1, 100 + STICK_REACH + 40, 300, 1, 0);
    expect(s.knobX - s.baseX).toBe(STICK_REACH);
  });

  test('the track follows the thumb up and down', () => {
    const s = new ThumbStick();
    s.start(1, 100, 300);
    s.move(1, 130, 260, 1, 0);
    expect(s.baseY).toBe(260);
    s.move(1, 130, 380, 1, 0);
    expect(s.baseY).toBe(380);
  });

  test('the knob sits on the side the stickman runs to', () => {
    const s = new ThumbStick();
    s.start(1, 100, 300);
    s.move(1, 100 + STICK_REACH, 300, 1, 0);
    // A short slide back turns him left while the thumb is still right of the track's middle.
    s.move(1, 100 + STICK_REACH - 16, 300, -1, 0);
    expect(s.knobX - s.baseX).toBe(-STICK_MIN_OFFSET);
    // Before a direction is picked, the knob may sit anywhere within reach.
    const t = new ThumbStick();
    t.start(1, 100, 300);
    t.move(1, 104, 300, 0, 0);
    expect(t.knobX - t.baseX).toBe(4);
  });

  test('hides after enough running with the thumb held down, over several runs', () => {
    const s = new ThumbStick();
    run(s, 0, LEARN_SECONDS / 2);
    run(s, 10, LEARN_SECONDS / 2 - 0.5);
    expect(s.learnedAt).toBeNull();
    // The last part is learned during a run: the stick fades out under the thumb.
    s.start(1, 100, 300);
    s.move(1, 130, 300, 1, 20);
    expect(s.alpha(20.4)).toBe(1);
    expect(s.alpha(20.5)).toBe(1);
    expect(s.alpha(20.5 + STICK_FADE_SECONDS / 2)).toBeCloseTo(0.5);
    expect(s.alpha(20.5 + STICK_FADE_SECONDS)).toBeCloseTo(0);
    s.end(1, 22);
    // And stays hidden on the next runs.
    s.start(1, 100, 300);
    expect(s.alpha(30)).toBe(0);
  });

  test('outside the Nag window even repeated flicks never show a reminder', () => {
    const s = new ThumbStick();
    run(s, 0, 0.2);
    expect(s.hintAlpha(0.5)).toBe(0);
    run(s, 1, LEARN_SECONDS);
    run(s, 10, 0.2);
    run(s, 11, 0.2);
    expect(s.learnedAt).not.toBeNull();
    expect(stickFrame(s, 11.5).hint).toBe(0);
    expect(stickFrame(s, 13).nag).toBe(false);
  });

  test('a slide that never ran, a run outside of play, and a lost focus teach nothing', () => {
    const s = new ThumbStick();
    s.start(1, 100, 300);
    s.move(1, 104, 300, 0, 0);
    s.end(1, 0.1);
    run(s, 1, 0.2, false);
    s.start(1, 100, 300);
    s.move(1, 130, 300, 1, 2);
    s.clear();
    expect(s.nagAt).toBeNull();
    expect(s.held).toBe(0);
  });

  test('in a tutorial run, any running thumb let go of brings the reminder until it is back', () => {
    const s = new ThumbStick();
    // A long run, learned and hidden: outside the tutorial, letting go would be a deliberate stop.
    s.start(1, 100, 300);
    s.move(1, 140, 300, 1, 0);
    s.end(1, LEARN_SECONDS + 1, true, true);
    const up = LEARN_SECONDS + 1;
    s.update(up + NAG_DELAY_SECONDS / 2, true);
    expect(s.hintAlpha(up + NAG_DELAY_SECONDS / 2)).toBe(0);
    s.update(up + NAG_DELAY_SECONDS + 0.1, true);
    expect(s.hintAlpha(up + NAG_DELAY_SECONDS + 0.1)).toBe(1);
    // It stays, with the stick where the thumb let go, and the hide count starts again.
    s.update(up + 30, true);
    expect(s.hintAlpha(up + 30)).toBe(1);
    expect(s.alpha(up + 30)).toBe(1);
    expect(s.knobX).toBe(s.baseX);
    expect(s.learnedAt).toBeNull();
    // Until the thumb is back down.
    s.start(1, 120, 300);
    expect(s.hintAlpha(up + 31)).toBe(0);
    expect(s.alpha(up + 31)).toBe(1);
  });

  test('in a tutorial run, a thumb back within the delay brings no reminder', () => {
    const s = new ThumbStick();
    s.start(1, 100, 300);
    s.move(1, 130, 300, 1, 3);
    s.end(1, 5, true, true);
    s.update(5 + NAG_DELAY_SECONDS / 2, true);
    s.start(1, 100, 300);
    s.update(5 + NAG_DELAY_SECONDS * 2, true);
    expect(s.hintAlpha(5 + NAG_DELAY_SECONDS * 2)).toBe(0);
  });

  test('a slide made before the stickman is on screen counts once he runs, thumb held still', () => {
    const s = new ThumbStick();
    s.start(1, 100, 300);
    s.move(1, 130, 300, 0, 0);
    s.update(1, true, true);
    s.end(1, 3, true, true);
    s.update(3 + NAG_DELAY_SECONDS, true);
    expect(s.hintAlpha(3 + NAG_DELAY_SECONDS + 0.1)).toBe(1);
  });

  test('the tutorial reminder goes when the tutorial is over or the game stops', () => {
    const s = new ThumbStick();
    s.start(1, 100, 300);
    s.move(1, 130, 300, 1, 0);
    s.end(1, 2, true, true);
    s.update(4, true);
    expect(s.hintAlpha(4)).toBe(1);
    s.update(4.1, false);
    expect(s.hintAlpha(4.1)).toBe(0);
  });

  test('the frame key changes with the picture and is empty when nothing shows', () => {
    const s = new ThumbStick();
    expect(stickFrameKey(stickFrame(s, 0))).toBe('');
    expect(stickFrameKey(null)).toBe('');
    s.start(1, 100, 300);
    const a = stickFrameKey(stickFrame(s, 0));
    s.move(1, 110, 300, 1, 0);
    expect(stickFrameKey(stickFrame(s, 0))).not.toBe(a);
    s.end(1, 0.1, true, true);
    expect(stickFrameKey(stickFrame(s, 2, true))).not.toBe('');
    expect(stickFrameKey(stickFrame(s, 2, false))).toBe('');
  });
});
