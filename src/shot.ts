// Dev only: the game's side of `bun run game:shot` (scripts/game-shot.ts). It puts the game in a
// fixed state and stops its clock, so a browser can photograph one frame of it. Vite leaves this
// module out of production builds.
import { GROUND, STEP } from './game/assets';
import { isEnemy, type Actor, type Game, type Kind } from './game/engine';
import { staged as stagedFaces, type FacePose } from './game/face';
import type { TutorialVariant } from './game/input-device';
import { NAG_DELAY_SECONDS, STICK_REACH, stickFrame, ThumbStick, type StickFrame } from './game/stick';

export type Place = Partial<Actor> & { kind: Kind; sprite: string; x: number };
/** A crate created with a fixed id, observed by the renderer, then broken via `game.breakBox`. */
export interface BreakBox {
  id: number;
  x: number;
  y?: number;
  sx?: number;
  /** Number of ticks to advance the spawned debris after breaking (default 5). */
  ticks?: number;
}
/** Actors placed by hand, as concept-art/tools/scene.ts places them. */
export interface StagedScene {
  actors: Place[];
  /** Crates to break through the real `game.breakBox` + plank-tracker path. */
  breakBoxes?: BreakBox[];
  /** The face of a stickman among `actors`, by the actor's `id`. Without one he wears what the game gives him. */
  faces?: Record<number, FacePose>;
  /** The player's pose. Left out, the player is hidden. */
  player?: Partial<Actor>;
  /**
   * The game's own state: the shield and bonus timers, the grey of the death fade, the tick, and
   * for the light system the camera and the wheel's angle.
   */
  game?: Partial<Pick<Game, 'shield' | 'bonus' | 'score' | 'grayscale' | 'tickCount' | 'viewX' | 'windmill'>>;
}

/** What the game's frame loop reads while a shot is set up. */
export interface Shot {
  /** Draw the Cast as the Original's sprites, not as 3D models. */
  sprites: boolean;
  hud: boolean;
  /** Optional forced tutorial variant ('keyboard' or 'touch') for deterministic UI screenshots. */
  tutorialVariant?: TutorialVariant;
  /** The touch Thumbstick and its reminder in the picture. */
  stick?: StickFrame | null;
  /** Frames drawn since the state last changed. */
  drawn: number;
  /** The renderer's `ready`, filled in by the frame loop. */
  ready: Promise<void> | null;
}

export type UiScreen =
  | 'menu'
  | 'pause'
  | 'scores'
  | 'name-entry'
  | 'hud-main'
  | 'hud-powerups'
  | 'tutorial-swipe-left'
  | 'tutorial-swipe-right'
  | 'tutorial-punch'
  | 'tutorial-kick'
  | 'stick-held'
  | 'stick-hint'
  | 'stick-nag';

export interface ShotHook {
  /** Show a staged scene, without the HUD. */
  stage(scene: StagedScene): void;
  /** Play the scripted run from its start to this tick and stop there, with the HUD. */
  live(tick: number): void;
  /** Show a fixed UI screen (title menu, pause, scores, HUD states, tutorial prompts). */
  ui(screen: UiScreen, variant?: TutorialVariant): void;
  sprites(on: boolean): void;
  /** Resolves when the frame on screen shows the current state with everything loaded. */
  settle(): Promise<void>;
}

/** A seeded generator (mulberry32), so the scripted run is the same every time. */
function seeded(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createShot(
  game: Game,
  shot: { current: Shot | null },
  observe?: { current: (() => void) | null },
): ShotHook {
  const set = (hud: boolean, tutorialVariant?: TutorialVariant, stick: StickFrame | null = null) => {
    shot.current = {
      sprites: shot.current?.sprites ?? false,
      hud,
      tutorialVariant,
      stick,
      drawn: 0,
      ready: null,
    };
  };
  /** The scripted run's input: walk to the nearest enemy, face it, and punch or kick it. */
  const input = () => {
    const p = game.player;
    if (!p.visible || !p.alive) return;
    const foe = game.actors
      .filter((e) => e.alive && isEnemy(e))
      .sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x))[0];
    const side = foe ? Math.sign(foe.x - p.x) || 1 : 0;
    if (!foe || (Math.abs(foe.x - p.x) < 110 && p.sx === side)) game.touchMove(0);
    else game.touchMove(side);
    if (foe && Math.abs(foe.x - p.x) < 110)
      game.attack(foe.kind === 'bean' || foe.kind === 'oct' ? 'kick' : 'punch');
  };
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  return {
    stage(scene) {
      // the face director must not carry what it saw in the picture before this one
      stagedFaces.epoch++;
      stagedFaces.faces.clear();
      for (const [id, face] of Object.entries(scene.faces ?? {})) stagedFaces.faces.set(Number(id), face);
      game.random = seeded(1);
      game.reset();
      observe?.current?.();
      game.started = true;
      game.mode = 'playing';
      Object.assign(game, scene.game);
      Object.assign(game.player, { visible: !!scene.player, ...scene.player });
      for (const a of scene.actors) Object.assign(game.create(a.kind, a.x, a.y ?? GROUND, a.sprite), a);
      if (scene.breakBoxes?.length) {
        // Create each crate with its exact variant id, let the renderer observe it live, then break
        // it through the real engine `breakBox` path and advance the debris a few ticks.
        const maxId = Math.max(game.nextId, ...scene.breakBoxes.map((b) => b.id + 1));
        game.nextId = maxId;
        const boxes = scene.breakBoxes.map((b) => {
          const box = game.create('box', b.x, b.y ?? GROUND, 's_box1');
          box.id = b.id;
          box.sx = b.sx ?? 1;
          box.hitX = b.x;
          return { box, ticks: b.ticks ?? 5 };
        });
        observe?.current?.();
        const maxTicks = Math.max(...boxes.map((b) => b.ticks));
        for (const { box } of boxes) game.breakBox(box);
        game.actors = game.actors.filter((e) => e.alive);
        observe?.current?.();
        for (let t = 0; t < maxTicks; t++) {
          for (const e of game.actors) {
            if (!e.alive) continue;
            if (e.kind === 'plank') {
              e.angle += e.rotate;
              if (e.y < GROUND) e.vy += 1;
              if (e.y > GROUND) {
                e.y = GROUND;
                e.vy = e.vx = e.rotate = 0;
              }
              e.x += e.vx;
              e.y += e.vy;
            } else if (e.kind === 'smoke') {
              e.frame += e.imageSpeed;
            } else if (['wheel', 'hp', 'shield', 'bonus'].includes(e.kind)) {
              e.alive = false;
            }
          }
          game.actors = game.actors.filter((e) => e.alive);
          observe?.current?.();
        }
        game.sounds.length = 0;
      }
      set(false);
    },
    live(to) {
      stagedFaces.epoch++;
      stagedFaces.faces.clear();
      // Always from the start, with new actors: the renderer keeps what it saw of an actor (which
      // loop of its animation it is on), so a picture must not depend on the pictures before it.
      game.random = seeded(1);
      game.reset();
      observe?.current?.();
      game.start();
      // skip the tutorial, as a player with a high score does
      game.tutorial = null;
      game.guiVisible = game.canSpawn = true;
      for (let tick = 0; tick < to; tick++) {
        input();
        game.accumulator = 0;
        game.advance(STEP);
        observe?.current?.();
      }
      game.sounds.length = 0;
      set(true);
    },
    ui(screen, variant) {
      stagedFaces.epoch++;
      stagedFaces.faces.clear();
      game.random = seeded(1);
      game.reset();
      game.hudFlash = 0;
      if (screen === 'menu') {
        set(true, variant);
        return;
      }
      if (screen === 'scores') {
        game.board.entries = [
          { name: 'Champion', score: 24800 },
          { name: 'Kicker_99', score: 18500 },
          { name: 'StickHero', score: 12400 },
          { name: 'Brawler', score: 9600 },
          { name: 'M.J.', score: 7200 },
          { name: 'Pixel-Kid', score: 5400 },
          { name: 'SheepBop', score: 3100 },
          { name: 'Octo', score: 1800 },
          { name: '<nobody>', score: 0 },
          { name: '<nobody>', score: 0 },
        ];
        game.score = 12400;
        game.scoreName = 'StickHero';
        game.board.latest = game.board.entries[2]!;
        game.showScores();
        set(true, variant);
        return;
      }
      game.start();
      game.tutorial = null;
      game.logoX = 2400;
      game.menuAlpha = 0;
      game.guiVisible = true;
      game.guiShift = 0;
      game.pauseAlpha = 1;
      for (const a of game.actors) if (a.kind === 'skull') a.sx = a.sy = 1;
      if (screen === 'pause') {
        game.guiScore = 12340;
        game.killed = 27;
        game.paused = true;
        game.pauseOpaque = 0.7;
      } else if (screen === 'name-entry') {
        game.score = game.guiScore = 12340;
        game.killed = 27;
        game.die();
        game.deathTicks = 120;
        game.grayscale = 1;
        game.needsName = true;
      } else if (screen === 'hud-main') {
        // Shows score signboard, pause icon, monster counter splat, skull lives, BONUS popup,
        // all ten digits (0..9) across score/killed/floats, and bonus HUD icon.
        game.guiScore = 123456;
        game.killed = 7890;
        game.bonus = 180;
        game.hudBonusPush = 60;
        game.bonusSign = 1;
        const f1 = game.create('float', game.player.x - 160, GROUND - 150);
        f1.value = 100;
        f1.color = 0xffffff;
        const f2 = game.create('float', game.player.x + 170, GROUND - 170);
        f2.value = 200;
        f2.color = 0x2b80d5;
      } else if (screen === 'hud-powerups') {
        game.shield = 240;
        game.bonus = 180;
        game.hudBonusPush = 60;
      } else if (screen === 'tutorial-swipe-left' || screen === 'tutorial-swipe-right') {
        game.guiVisible = false;
        game.guiShift = -140;
        game.pauseAlpha = 0;
        game.tutorial = {
          move: false,
          left: 0,
          right: 0,
          alpha: 1,
          pulse: screen === 'tutorial-swipe-left' ? 225 : 45,
          taught: new Set(),
          teaching: null,
          type: null,
        };
      } else if (screen === 'tutorial-punch' || screen === 'tutorial-kick' || screen === 'stick-nag') {
        game.guiVisible = false;
        game.guiShift = -140;
        game.pauseAlpha = 0;
        game.tutorial = {
          move: true,
          left: 500,
          right: 500,
          alpha: 1,
          pulse: 0,
          taught: new Set(),
          teaching: null,
          type: screen === 'tutorial-kick' ? 'bean' : 'warrior',
        };
      }
      let stick: StickFrame | null = null;
      if (screen === 'stick-held') {
        // A thumb put down on the left half, slid right past the knob's reach and drifted up.
        const s = new ThumbStick();
        s.start(1, 150, 350);
        s.move(1, 150 + STICK_REACH + 12, 330, 1, 0);
        stick = stickFrame(s, 0.1);
      } else if (screen === 'stick-hint') {
        // The Nag during a gap between lessons.
        const s = new ThumbStick();
        s.start(1, 150, 350);
        s.move(1, 180, 350, 1, 0);
        s.end(1, 0.2, true, true);
        stick = stickFrame(s, 2, true);
      } else if (screen === 'stick-nag') {
        // A tutorial run, a Skeleton being taught, and the running thumb let go of: the Nag in the
        // banner's place.
        const s = new ThumbStick();
        s.start(1, 150, 350);
        s.move(1, 180, 350, 1, 0);
        s.end(1, 2, true, true);
        stick = stickFrame(s, 2 + NAG_DELAY_SECONDS + 1, true);
      }
      game.sounds.length = 0;
      set(true, variant, stick);
    },
    sprites(on) {
      if (!shot.current) throw new Error('Set up a shot first');
      shot.current = { ...shot.current, sprites: on, drawn: 0, ready: null };
    },
    async settle() {
      const s = () => shot.current!;
      while (!s().ready) await frame();
      for (;;) {
        const pending = s().ready!;
        await pending;
        if (s().ready === pending) break;
      }
      const from = s().drawn;
      while (s().drawn < from + 2) await frame();
    },
  };
}
