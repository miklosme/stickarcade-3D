// The music director: reads the `Game` state each frame, the way the renderer does, and says how
// the background music should sound. It changes nothing in the game. MUSIC.md has the design.
import { isEnemy, type EnemyKind, type Game } from './engine';

/** What the music player (src/game/music.ts) is told each frame. */
export interface MusicMix {
  /** Game intensity 0..1; the song turns it into stem levels. */
  intensity: number;
  /** The bonus power-up is running: variant stems play. */
  bonus: boolean;
  /** The shield is up: the low end drops away and the overlay stems play. */
  immortal: boolean;
  /** 0 = open, 1 = fully muffled (the player died); a pause muffles partly. */
  muffle: number;
}

/**
 * Intensity once the player has killed the first enemy of each kind with a punch or a kick. A kill
 * by a sheepball, a crate or the saw wheel doesn't count. The Bean is the exception: its milestone
 * waits for the BEAN_KILLS-th Bean, or for the first combo kill if that comes first.
 */
export const MILESTONES: Record<EnemyKind, number> = { bean: 0.3, sheep: 0.45, oct: 0.62, warrior: 0.8 };
/** Beans killed with a punch or a kick before the Bean milestone. */
export const BEAN_KILLS = 3;
/** The last milestone: this many kills in one run. */
export const LATE_KILLS = 150;
export const LATE_INTENSITY = 0.92;
/** How much a full combo streak adds on top of the milestones. */
export const HEAT_RANGE = 0.15;
/** Seconds for the heat to follow a combo up, and to cool down after it. */
const HEAT_ATTACK = 0.9;
const HEAT_RELEASE = 3.5;
/** Intensity per second: a milestone step takes about half a second, the fall to the menu about two bars. */
const SLEW = 0.25;
/** Ticks of the death animation over which the music closes. */
const DEATH_TICKS = 45;
const PAUSE_MUFFLE = 0.7;

export class MusicDirector {
  /** The milestone intensity of this run. It only rises, and falls to 0 back at the menu. */
  base = 0;
  /** 0..1, how hot the combo streak is. */
  heat = 0;
  /** The intensity the music plays at now. */
  intensity = 0;
  private applied = 0;
  private lastBar = -1;
  /** The kinds of enemy the player has killed with a punch or a kick since the menu. */
  readonly meleeKills = new Set<EnemyKind>();
  /** Beans the player has killed with a punch or a kick since the menu. */
  beanKills = 0;
  /** The player has made a combo kill (a punch or kick kill at combo x2 or more) since the menu. */
  comboKill = false;

  private restoreHit: (() => void) | null = null;
  private mix: MusicMix = { intensity: 0, bonus: false, immortal: false, muffle: 0 };

  /**
   * Listen for the player's punches and kicks. `Game.hit` is the player's attack: an enemy alive
   * before it and dead after it was killed by that punch or kick. A sheepball, crate or saw wheel
   * kills in the collision step instead, so those kills are not seen here. The game's rules don't
   * change: the wrapper calls the original and only looks.
   */
  constructor(game: Pick<Game, 'actors' | 'hit' | 'combo'>) {
    const origHit = game.hit;
    const hit = origHit.bind(game);
    const wrapped: typeof game.hit = (type, position) => {
      const alive: typeof game.actors = [];
      for (let i = 0; i < game.actors.length; i++) {
        const e = game.actors[i]!;
        if (e.alive && isEnemy(e)) alive.push(e);
      }
      hit(type, position);
      let kills = 0;
      for (let i = 0; i < alive.length; i++) {
        const e = alive[i]!;
        if (e.alive) continue;
        kills++;
        this.meleeKills.add(e.kind as EnemyKind);
        if (e.kind === 'bean') this.beanKills++;
      }
      // Each kill raises the combo by one (to 5 at most), so a kill at x2 or more leaves it at 3 or more.
      if (kills > 0 && game.combo >= 3) this.comboKill = true;
    };
    game.hit = wrapped;
    this.restoreHit = () => {
      if (game.hit === wrapped) game.hit = origHit;
    };
  }

  dispose() {
    this.restoreHit?.();
    this.restoreHit = null;
  }

  /**
   * @param seconds time since the last call
   * @param bar the music's bar count (GameMusic.bar), or -1 while it isn't playing
   */
  update(game: Game, seconds: number, bar: number): MusicMix {
    seconds = Math.min(seconds, 0.25); // a frame after a hidden tab is not a jump in the music
    const playing = game.mode === 'playing';
    // The run is on once enemies spawn: the movement tutorial before that stays at 0.
    const running = playing && game.canSpawn;
    if (game.mode === 'menu') {
      this.base = this.heat = 0;
      this.meleeKills.clear();
      this.beanKills = 0;
      this.comboKill = false;
    } else if (running) this.base = Math.max(this.base, this.milestone(game));

    // A rise starts on a bar line, so a new stem enters in time. A fall starts right away.
    if (this.base < this.applied || bar < 0 || bar !== this.lastBar) this.applied = this.base;
    this.lastBar = bar;

    if (!game.paused) {
      const hot = running ? (game.combo - 1) / 4 : 0;
      const tau = hot > this.heat ? HEAT_ATTACK : HEAT_RELEASE;
      this.heat += (hot - this.heat) * (1 - Math.exp(-seconds / tau));
    }

    const target = Math.min(1, this.applied + (running ? HEAT_RANGE * this.heat : 0));
    const step = SLEW * seconds;
    this.intensity += Math.max(-step, Math.min(step, target - this.intensity));

    this.mix.intensity = this.intensity;
    this.mix.bonus = playing && game.bonus > 0;
    this.mix.immortal = playing && game.shield > 0;
    this.mix.muffle =
      game.mode === 'dying' ? Math.min(1, game.deathTicks / DEATH_TICKS) : game.paused ? PAUSE_MUFFLE : 0;
    return this.mix;
  }

  private milestone(game: Game): number {
    let intensity = 0;
    for (const kind of this.meleeKills)
      if (kind !== 'bean') intensity = Math.max(intensity, MILESTONES[kind]);
    if (this.beanKills >= BEAN_KILLS || this.comboKill) intensity = Math.max(intensity, MILESTONES.bean);
    return game.killed >= LATE_KILLS ? LATE_INTENSITY : intensity;
  }
}
