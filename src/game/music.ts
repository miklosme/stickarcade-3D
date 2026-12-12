// The background music player: every stem of one song, started at the same instant and looping
// for good. Nothing ever restarts; `update` only moves gains and two filters on the running loop,
// so the stems stay in time through every screen. The music director (music-director.ts) says
// what to play. MUSIC.md has the design.
import { assetUrl } from './assets';
import { glideRate, SongClock, songRate, stemLevels, type Song } from '../music/levels';
import type { MusicMix } from './music-director';

/** The music's level under the sound effects. */
export const MUSIC_LEVEL = 0.6;
/** Seconds for the music to fade in once its stems are decoded. */
const FADE_IN = 1.5;
/** The low-pass closes to this (Hz) when fully muffled, and the music drops by this much. */
const MUFFLED_HZ = 350;
const MUFFLED_DROP = 0.4;
const OPEN_HZ = 20000;
const FLAT_HZ = 20;

const SILENT: MusicMix = { intensity: 0, bonus: false, immortal: false, muffle: 0 };

export class GameMusic {
  bytes = new Map<string, ArrayBuffer>();
  private context: AudioContext | null = null;
  private destination: AudioNode | null = null;
  private gains = new Map<string, GainNode>();
  private sources: AudioBufferSourceNode[] = [];
  private bus: GainNode | null = null;
  private highpass: BiquadFilterNode | null = null;
  private lowpass: BiquadFilterNode | null = null;
  private aimed = new Map<AudioParam, number>();
  private mix = SILENT;
  private clock = new SongClock();
  private starting = false;
  private loaded = false;

  constructor(
    readonly song: Song,
    readonly name: string,
  ) {}

  get loopSeconds() {
    return (this.song.bars * 4 * 60) / this.song.bpm;
  }

  /** Bars played since the music started, or -1 while it isn't playing. */
  get bar() {
    if (!this.context || !this.bus) return -1;
    const t = this.clock.position(this.context.currentTime);
    return t < 0 ? -1 : Math.floor(t / (this.loopSeconds / this.song.bars));
  }

  /** Fetch the stems. The game doesn't wait for this: the music comes in when it is ready. */
  async preload() {
    const results = await Promise.all(
      this.song.stems.map(async ({ id }) => {
        try {
          const response = await fetch(assetUrl(`music/${this.name}/${id}.ogg`));
          if (!response.ok) return false;
          this.bytes.set(id, await response.arrayBuffer());
          return true;
        } catch {
          return false;
        }
      }),
    );
    this.loaded = results.every(Boolean);
    if (!this.loaded) console.warn(`Unable to load the music stems of ${this.name}`);
    void this.start();
  }

  /** Give the music its audio context, once a user gesture has made one. */
  attach(context: AudioContext, destination: AudioNode) {
    this.context = context;
    this.destination = destination;
    void this.start();
  }

  private async start() {
    const context = this.context;
    if (!context || !this.destination || !this.loaded || this.starting || this.bus) return;
    this.starting = true;
    try {
      // Decode stems sequentially to avoid an 8-way CPU/memory spike on first user tap.
      // Every stem or none: a song with a stem missing is not the song.
      const buffers: AudioBuffer[] = [];
      for (const { id } of this.song.stems) {
        if (this.context !== context || !this.destination) return;
        buffers.push(await context.decodeAudioData(this.bytes.get(id)!.slice(0)));
      }
      if (this.context !== context || !this.destination) return;
      const now = context.currentTime;
      const bus = context.createGain();
      bus.gain.value = 0;
      bus.gain.setTargetAtTime(this.busLevel(this.mix), now, FADE_IN / 3);
      this.aimed.set(bus.gain, this.busLevel(this.mix)); // the first update leaves the fade-in alone
      const lowpass = context.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = this.lowpassHz(this.mix);
      const highpass = context.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = this.highpassHz(this.mix);
      highpass.connect(lowpass).connect(bus).connect(this.destination);
      const levels = stemLevels(this.song, this.mix.intensity, this.mix);
      const startTime = now + 0.1;
      this.clock.start(startTime);
      this.song.stems.forEach((stem, i) => {
        const gain = context.createGain();
        gain.gain.value = levels[stem.id] ?? 0;
        // An overlay stem is what is left when the low end drops away: it skips the high-pass.
        gain.connect(stem.state && stem.replaces === undefined ? lowpass : highpass);
        const source = context.createBufferSource();
        source.buffer = buffers[i]!;
        source.loop = true;
        source.loopStart = 0;
        source.loopEnd = this.loopSeconds; // the exact loop length: every stem wraps at the same point
        source.connect(gain);
        source.start(startTime);
        this.gains.set(stem.id, gain);
        this.sources.push(source);
      });
      this.bus = bus;
      this.lowpass = lowpass;
      this.highpass = highpass;
    } catch (error) {
      console.warn(`Unable to decode the music stems of ${this.name}`, error);
    } finally {
      this.starting = false;
    }
  }

  private busLevel(mix: MusicMix) {
    return MUSIC_LEVEL * (1 - MUFFLED_DROP * mix.muffle);
  }
  private lowpassHz(mix: MusicMix) {
    return OPEN_HZ * (MUFFLED_HZ / OPEN_HZ) ** mix.muffle;
  }
  private highpassHz(mix: MusicMix) {
    return mix.immortal ? (this.song.immortal?.highpass ?? FLAT_HZ) : FLAT_HZ;
  }

  /** Move a parameter toward a value; a repeat of the same value costs nothing. */
  private aim(param: AudioParam, value: number, seconds: number) {
    if (this.aimed.get(param) === value) return;
    this.aimed.set(param, value);
    param.setTargetAtTime(value, this.context!.currentTime, seconds);
  }

  /** Play this mix from now on. Call it every frame. */
  update(mix: MusicMix) {
    this.mix = mix;
    if (!this.context || !this.bus || !this.lowpass || !this.highpass) return;
    const levels = stemLevels(this.song, mix.intensity, mix);
    // The director already glides the intensity; a state swaps its stems inside a beat.
    for (const stem of this.song.stems) this.aim(this.gains.get(stem.id)!.gain, levels[stem.id] ?? 0, 0.06);
    const rate = songRate(this.song, mix);
    if (rate !== this.clock.rate) {
      const time = this.context.currentTime + 0.03;
      glideRate(this.sources, this.clock.rate, rate, time);
      this.clock.setRate(rate, time);
    }
    // The low end sweeps away as the shield comes up, and slams back the moment it ends.
    this.aim(this.highpass.frequency, this.highpassHz(mix), mix.immortal ? 0.35 : 0.03);
    this.aim(this.lowpass.frequency, this.lowpassHz(mix), 0.15);
    this.aim(this.bus.gain, this.busLevel(mix), 0.15);
  }

  /** Let go of the audio context. The fetched stems stay, so `attach` can start the music again. */
  detach() {
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        /* never started */
      }
    }
    this.sources = [];
    this.gains.clear();
    this.aimed.clear();
    this.bus = this.lowpass = this.highpass = null;
    this.context = this.destination = null;
  }
}
