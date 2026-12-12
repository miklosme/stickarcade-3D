import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { GameAudio, Takes } from './audio';
import regions from './effects.json';

const originalContext = globalThis.AudioContext;
const originalFetch = globalThis.fetch;
const start = mock((_when: number, _at: number, _length: number) => {});
const decode = mock(async () => ({}) as AudioBuffer);
const stop = mock((_when: number) => {});
const suspend = mock(async () => {});
const ramp = mock((_level: number, _time: number) => {});
const master = {
  gain: { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime: ramp },
  connect: () => {},
};
let audio: GameAudio;

beforeEach(() => {
  audio = new GameAudio();
  globalThis.fetch = mock(async () => new Response(new Uint8Array([1, 2]))) as unknown as typeof fetch;
  globalThis.AudioContext = class {
    currentTime = 0;
    destination = {};
    gains = 0;
    createGain = () => (this.gains++ ? { gain: { value: 1 }, connect: () => {} } : master);
    createDynamicsCompressor = () => ({
      threshold: {},
      knee: {},
      ratio: {},
      attack: {},
      release: {},
      connect: () => {},
    });
    createBufferSource = () => ({ playbackRate: { value: 1 }, connect: () => {}, start, stop });
    decodeAudioData = decode;
    resume = async () => {};
    suspend = suspend;
    close = async () => {};
  } as unknown as typeof AudioContext;
});

afterEach(() => {
  audio.dispose();
  decode.mockClear();
  start.mockClear();
  stop.mockClear();
  suspend.mockClear();
  ramp.mockClear();
  globalThis.AudioContext = originalContext;
  globalThis.fetch = originalFetch;
});

test('one fetch and decode after early unlock, including the first click', async () => {
  const loading = audio.preload();
  audio.unlock();
  audio.play('start');
  expect(decode).not.toHaveBeenCalled();
  await loading;
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
  const [offset, duration] = regions.start[0]!;
  expect(start).toHaveBeenCalledWith(0, offset! / 1000, duration! / 1000);
});

test('unlock decodes a preloaded bank and mute and visibility silence effects', async () => {
  await audio.preload();
  audio.unlock();
  await Promise.resolve();
  audio.play('punchAir');
  expect(start).toHaveBeenCalledTimes(1);
  audio.setEnabled(false);
  expect(ramp).toHaveBeenLastCalledWith(0, 0.012);
  expect(stop).toHaveBeenCalledWith(0.012);
  audio.play('kick');
  audio.setEnabled(true);
  expect(ramp).toHaveBeenLastCalledWith(1, 0.012);
  audio.setHidden(true);
  audio.play('kick');
  expect(start).toHaveBeenCalledTimes(1);
  audio.setHidden(false);
  audio.play('kick');
  expect(start).toHaveBeenCalledTimes(2);
});

test('simultaneous duplicate layers are suppressed without losing the target', async () => {
  await audio.preload();
  audio.unlock();
  await Promise.resolve();
  audio.play('kick');
  audio.play('bean');
  audio.play('kick');
  for (let i = 0; i < 13; i++) audio.play('debris');
  expect(start).toHaveBeenCalledTimes(3);
});

test('grass uses every take in each bag and never repeats across bags', () => {
  const takes = new Takes();
  let last: number[] | undefined;
  for (let i = 0; i < 50; i++) {
    const used = new Set<number>();
    for (const _ of regions.grass) {
      const take = takes.next('grass');
      expect(take).not.toEqual(last);
      last = take;
      used.add(take[0]!);
    }
    expect(used.size).toBe(12);
  }
});

test('hiding fades out, cancels cues and stays silent if still muted on return', async () => {
  await audio.preload();
  audio.unlock();
  await Promise.resolve();
  audio.play('pause');
  audio.setHidden(true);
  expect(stop).toHaveBeenCalledWith(0.012);
  expect(ramp).toHaveBeenLastCalledWith(0, 0.012);
  expect(suspend).not.toHaveBeenCalled();
  audio.setEnabled(false);
  audio.setHidden(false);
  await Bun.sleep(60);
  expect(suspend).toHaveBeenCalledTimes(1);
  expect(ramp).toHaveBeenLastCalledWith(0, 0.012);
  audio.setEnabled(true);
  // The phone froze currentTime before the scheduled stop.
  expect(stop).toHaveBeenLastCalledWith(0);
  expect(start).toHaveBeenCalledTimes(1);
});
