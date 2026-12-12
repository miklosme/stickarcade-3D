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

const FADE_SECONDS = 0.012;

export class GameAudio {
  private suspendTimer?: ReturnType<typeof setTimeout>;
  private effects = new Set<AudioBufferSourceNode>();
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
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.syncOutput();
  }

  setHidden(hidden: boolean) {
    if (this.hidden === hidden) return;
    this.hidden = hidden;
    this.syncOutput();
  }

  private syncOutput() {
    clearTimeout(this.suspendTimer);
    const audible = this.enabled && !this.hidden;
    if (!audible) this.pending = undefined;
    const context = this.context;
    if (!context || !this.output) return;
    const now = context.currentTime;
    const gain = this.output.gain;
    const level = gain.value;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(audible ? 0 : level, now);
    gain.linearRampToValueAtTime(audible ? 1 : 0, now + FADE_SECONDS);
    if (audible) {
      // A phone can freeze the audio clock before the scheduled stops run.
      for (const effect of this.effects) effect.stop(now);
      void context.resume().catch(() => {});
      return;
    }
    // End one-shots under the fade so a suspended cue can't finish on return.
    for (const effect of this.effects) effect.stop(now + FADE_SECONDS);
    // Give the fade and compressor time to drain before suspending the looping stems.
    this.suspendTimer = setTimeout(() => {
      void context.suspend().catch(() => {});
    }, 35);
  }

  unlock() {
    if (!this.context) {
      this.context = new AudioContext();
      this.output = this.context.createGain();
      this.output.gain.value = this.enabled && !this.hidden ? 1 : 0;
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
    const volume = gain === 1 ? null : context.createGain();
    if (volume) {
      volume.gain.value = gain;
      volume.connect(this.output);
    }
    source.connect(volume ?? this.output);
    this.effects.add(source);
    source.onended = () => {
      this.effects.delete(source);
      source.disconnect();
      volume?.disconnect();
    };
    source.start(now, offset! / 1000, duration! / 1000);
  };

  dispose() {
    clearTimeout(this.suspendTimer);
    this.effects.clear();
    this.music?.detach();
    void this.context?.close();
    this.context = null;
    this.output = null;
    this.pending = this.bank = undefined;
    this.last.clear();
  }
}
