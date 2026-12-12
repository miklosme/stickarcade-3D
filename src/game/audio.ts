import { assetUrl } from './assets';
import regions from './effects.json';
import type { GameMusic } from './music';
import type { Effect, PlayEffect } from './sound-game';

/** Draw every take before refilling, with no repeat at the seam. The game's
 * Math.random stream must never depend on whether the sound is turned on. */
export class Takes {
  private bags = new Map<Effect, number[]>();
  private last = new Map<Effect, number>();
  private seed = Date.now() >>> 0;

  private random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 2 ** 32;
  }

  next(name: Effect) {
    const choices = regions[name];
    if (choices.length === 1) return choices[0]!;
    let bag = this.bags.get(name);
    if (!bag?.length) {
      bag = choices.map((_, i) => i);
      this.bags.set(name, bag);
    }
    let i = Math.floor(this.random() * bag.length);
    if (bag[i] === this.last.get(name)) i = (i + 1) % bag.length;
    const take = bag.splice(i, 1)[0]!;
    this.last.set(name, take);
    return choices[take]!;
  }
}

export class GameAudio {
  context: AudioContext | null = null;
  enabled = true;
  private hidden = false;
  private output: GainNode | null = null;
  private bytes?: ArrayBuffer;
  private bank?: AudioBuffer;
  private takes = new Takes();
  private last = new Map<Effect, number>();
  private pending?: { name: Effect; time: number };

  constructor(readonly music: GameMusic | null = null) {}

  async preload() {
    void this.music?.preload();
    try {
      const response = await fetch(assetUrl('assets/effects.mp3'));
      if (!response.ok) return;
      this.bytes = await response.arrayBuffer();
      // A keyboard gesture can unlock audio before loading finishes.
      await this.decode();
    } catch {
      /* Sound failure does not block play. */
    }
  }

  private async decode() {
    const context = this.context;
    const bytes = this.bytes;
    if (!context || !bytes) return;
    try {
      const bank = await context.decodeAudioData(bytes.slice(0));
      if (this.context !== context) return;
      this.bank = bank;
      // Release the compressed MP3 buffer once decoded to PCM.
      this.bytes = undefined;
      // The first button press is usually the gesture that starts decoding.
      const pending = this.pending;
      this.pending = undefined;
      if (pending && performance.now() - pending.time < 300) this.play(pending.name);
    } catch (error) {
      console.warn('Unable to decode sound effects', error);
    }
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.pending = undefined;
    if (this.output) this.output.gain.value = enabled ? 1 : 0;
    if (!this.context) return;
    // Suspend the AudioContext when muted so 7 looping music stems do not burn CPU/battery.
    if (!enabled) void this.context.suspend().catch(() => {});
    else if (!this.hidden) void this.context.resume().catch(() => {});
  }

  unlock() {
    if (!this.context) {
      this.context = new AudioContext();
      this.output = this.context.createGain();
      this.output.gain.value = this.enabled ? 1 : 0;
      // Catch loud transients when several hits, a crate and music coincide.
      const limiter = this.context.createDynamicsCompressor();
      limiter.threshold.value = -7;
      limiter.knee.value = 4;
      limiter.ratio.value = 20;
      limiter.attack.value = 0;
      limiter.release.value = 0.08;
      this.output.connect(limiter);
      // Web Audio adds makeup gain. Leave headroom for a wheel hitting a crowd.
      const headroom = this.context.createGain();
      headroom.gain.value = 0.8;
      limiter.connect(headroom);
      headroom.connect(this.context.destination);
      void this.decode();
      this.music?.attach(this.context, this.output);
    }
    if (this.enabled && !this.hidden) {
      void this.context.resume().catch((error) => console.warn('Unable to resume audio', error));
    }
  }

  play: PlayEffect = (name, gain = 1, rate = 1) => {
    const context = this.context;
    if (!this.enabled || this.hidden || !context || !this.output) return;
    if (!this.bank) {
      this.pending = { name, time: performance.now() };
      return;
    }
    // One scatter for thirteen planks. Don't pile up identical layers when
    // one strike connects with a crowd or a render catches up several steps.
    const now = context.currentTime;
    const spacing = name === 'debris' ? 0.5 : name === 'stride' || name === 'scuttle' ? 0.16 : 0.048;
    if (now - (this.last.get(name) ?? -Infinity) < spacing) return;
    this.last.set(name, now);
    const [offset, duration] = this.takes.next(name);
    const source = context.createBufferSource();
    source.buffer = this.bank;
    source.playbackRate.value = rate;
    if (gain === 1) {
      source.connect(this.output);
      source.onended = () => source.disconnect?.();
    } else {
      const volume = context.createGain();
      volume.gain.value = gain;
      source.connect(volume);
      volume.connect(this.output);
      source.onended = () => {
        source.disconnect?.();
        volume.disconnect?.();
      };
    }
    source.start(now, offset! / 1000, duration! / 1000);
  };

  setHidden(hidden: boolean) {
    this.hidden = hidden;
    if (hidden) this.pending = undefined;
    if (!this.context) return;
    if (hidden) void this.context.suspend().catch(() => {});
    else if (this.enabled) void this.context.resume().catch(() => {});
  }

  dispose() {
    this.music?.detach();
    void this.context?.close();
    this.context = null;
    this.output = null;
    this.pending = this.bank = undefined;
    this.last.clear();
  }
}
