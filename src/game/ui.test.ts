import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import * as THREE from 'three';
import original from './original.json';
import uiManifest from './ui.json';
import { assets } from './assets';
import { Game } from './engine';
import { art, Batch, buttons, drawUI, uiSpriteStyle } from './render';
import { Scoreboard } from './scores';
import { stickFrame, ThumbStick } from './stick';
import { stageNames } from './stage';
import type { Assets } from './types';

const orig = original as Assets;
const ui = uiManifest as {
  scale: number;
  pages: { file: string; w: number; h: number }[];
  sprites: Record<
    string,
    {
      page: number;
      x: number;
      y: number;
      w: number;
      h: number;
      dw: number;
      dh: number;
      ox: number;
      oy: number;
    }[]
  >;
  fonts: Record<
    string,
    {
      height: number;
      glyphs: Record<
        string,
        {
          page: number;
          x: number;
          y: number;
          w: number;
          h: number;
          dw: number;
          dh: number;
          ox: number;
          oy: number;
          shift: number;
        }
      >;
    }
  >;
};

const EXPECTED_ORIGINAL_UI_SPRITES = [
  's_bonus',
  's_button_back',
  's_button_continue',
  's_button_highscore',
  's_button_menu',
  's_button_pause',
  's_button_play',
  's_button_tutorial',
  's_button_twitter',
  's_font_score',
  's_hand_swipe_left',
  's_hand_swipe_right',
  's_hand_tap',
  's_hud_monsters',
  's_hud_score',
  's_powerup_bonus_icon',
  's_powerup_shield',
  's_skull',
  's_text_kick',
  's_text_paused',
  's_text_punch',
  's_text_sharescore',
  's_text_swipe',
  's_tutorial_line',
] as const;

const EXPECTED_CUSTOM_UI_SPRITES: Record<
  string,
  { frames: number; width: number; height: number; originX?: number; originY?: number }
> = {
  s_button_cancel: { frames: 1, width: 194, height: 84 },
  s_button_fullscreen: { frames: 2, width: 48, height: 48 },
  s_hand_hold: { frames: 1, width: 212, height: 216, originX: 12, originY: 14 },
  s_button_leave: { frames: 1, width: 194, height: 84 },
  s_button_ok: { frames: 1, width: 194, height: 84 },
  s_button_sound: { frames: 2, width: 48, height: 48 },
  s_key_d: { frames: 2, width: 84, height: 84 },
  s_key_left: { frames: 2, width: 84, height: 84 },
  s_key_right: { frames: 2, width: 84, height: 84 },
  s_key_s: { frames: 2, width: 84, height: 84 },
  s_prompt_panel: { frames: 1, width: 540, height: 290 },
  s_scoreboard_badge: { frames: 1, width: 288, height: 56 },
  s_scoreboard_panel: { frames: 1, width: 816, height: 356 },
  s_stick_base: { frames: 1, width: 160, height: 52 },
  s_stick_knob: { frames: 1, width: 60, height: 60 },
  s_text_kick_key: { frames: 1, width: 365, height: 65 },
  s_text_leave_body: { frames: 1, width: 440, height: 74 },
  s_text_leave_title: { frames: 1, width: 340, height: 56 },
  s_text_move_keys: { frames: 1, width: 427, height: 71 },
  s_text_hold_thumb: { frames: 1, width: 427, height: 71 },
  s_text_punch_key: { frames: 1, width: 357, height: 65 },
  s_text_slide_hold: { frames: 1, width: 427, height: 71 },
  s_text_your_name: { frames: 1, width: 340, height: 56 },
};

const EXPECTED_UI_SPRITES = [
  ...EXPECTED_ORIGINAL_UI_SPRITES,
  ...Object.keys(EXPECTED_CUSTOM_UI_SPRITES),
].sort();

describe('remade 2D UI atlas (src/game/ui.json)', () => {
  test('covers all 47 remade UI sprites (62 frames) without Facebook', () => {
    expect(Object.keys(ui.sprites).sort()).toEqual(EXPECTED_UI_SPRITES);
    expect(ui.sprites['s_btn_facebook']).toBeUndefined();
    let totalFrames = 0;
    for (const name of EXPECTED_ORIGINAL_UI_SPRITES) {
      const spec = orig.sprites[name];
      expect(spec).toBeDefined();
      const frames = ui.sprites[name]!;
      expect(frames.length).toBe(spec!.frames.length);
      totalFrames += frames.length;
    }
    for (const [name, custom] of Object.entries(EXPECTED_CUSTOM_UI_SPRITES)) {
      expect(orig.sprites[name]).toBeUndefined();
      const frames = ui.sprites[name]!;
      expect(frames.length).toBe(custom.frames);
      totalFrames += frames.length;
    }
    expect(totalFrames).toBe(62);
  });

  test('covers remade 2x bitmap fonts with exact Original metrics and all printable ASCII glyphs', () => {
    expect(Object.keys(ui.fonts).sort()).toEqual(['font_bigscore', 'font_highscore']);
    for (const name of ['font_highscore', 'font_bigscore'] as const) {
      const origFont = orig.fonts[name]!;
      const remade = ui.fonts[name]!;
      expect(remade.height).toBe(origFont.height);
      for (let code = 32; code <= 126; code++) {
        const ch = String.fromCharCode(code);
        const origGlyph = origFont.glyphs[ch]!;
        const g = remade.glyphs[ch];
        expect(g).toBeDefined();
        expect(g!.shift).toBe(origGlyph.shift);
        if (ch !== ' ') {
          const page = ui.pages[g!.page];
          expect(page).toBeDefined();
          expect(g!.w).toBeGreaterThan(0);
          expect(g!.h).toBeGreaterThan(0);
          expect(g!.x + g!.w).toBeLessThanOrEqual(page!.w);
          expect(g!.y + g!.h).toBeLessThanOrEqual(page!.h);
        }
      }
    }
  });

  test('every packed frame fits within its atlas page and aligns inside sprite bounds', async () => {
    const root = resolve(import.meta.dir, '../..');
    expect(ui.pages.length).toBeGreaterThan(0);
    for (const page of ui.pages) {
      expect(await Bun.file(`${root}/public/${page.file}`).exists()).toBe(true);
      expect(page.w).toBeLessThanOrEqual(2048);
      expect(page.h).toBeLessThanOrEqual(2048);
    }

    // scripts/ui-build.ts adds a 2-atlas-px transparent margin around each trimmed frame (~1 game px at 2x).
    const MARGIN_TOLERANCE = 1.5;

    for (const [name, frames] of Object.entries(ui.sprites)) {
      const origSpec = orig.sprites[name];
      const custom = EXPECTED_CUSTOM_UI_SPRITES[name];
      const spec = origSpec
        ? origSpec
        : {
            width: custom!.width,
            height: custom!.height,
            originX: custom!.originX ?? custom!.width / 2,
            originY: custom!.originY ?? custom!.height / 2,
          };
      for (const [idx, f] of frames.entries()) {
        const page = ui.pages[f.page];
        expect(page).toBeDefined();
        expect(f.x).toBeGreaterThanOrEqual(0);
        expect(f.y).toBeGreaterThanOrEqual(0);
        expect(f.w).toBeGreaterThan(0);
        expect(f.h).toBeGreaterThan(0);
        expect(f.x + f.w).toBeLessThanOrEqual(page!.w);
        expect(f.y + f.h).toBeLessThanOrEqual(page!.h);

        // Drawn quad in sprite pixel coordinates: left = originX - ox, top = originY - oy.
        const left = spec.originX - f.ox;
        const top = spec.originY - f.oy;
        const right = left + f.dw;
        const bottom = top + f.dh;

        expect(left).toBeGreaterThanOrEqual(-MARGIN_TOLERANCE);
        expect(top).toBeGreaterThanOrEqual(-MARGIN_TOLERANCE);
        expect(right).toBeLessThanOrEqual(spec.width + MARGIN_TOLERANCE);
        expect(bottom).toBeLessThanOrEqual(spec.height + MARGIN_TOLERANCE);

        if (name === 's_font_score') {
          const metric = orig.digitMetrics[idx]!;
          expect(left).toBeGreaterThanOrEqual(metric.left - MARGIN_TOLERANCE);
          expect(right).toBeLessThanOrEqual(metric.left + metric.width + MARGIN_TOLERANCE);
        }
      }
    }
  });

  test('scores screen buttons show Menu and Share on X without Facebook', () => {
    const game = new Game(853, new Scoreboard());
    game.showScores();
    const list = buttons(game);
    expect(list.map((b) => b.id)).toEqual(['menu', 'x']);
    const share = list.find((b) => b.id === 'x')!;
    expect(share.label).toBe('Share on X');
    expect(share.sprite).toBe('s_button_twitter');
  });

  test('sound button exposes distinct on and off CSS sprite slices', () => {
    const on = uiSpriteStyle('s_button_sound', 0, 1.5);
    const off = uiSpriteStyle('s_button_sound', 1, 1.5);
    expect(on).not.toBeNull();
    expect(off).not.toBeNull();
    expect(on!.width).toBeGreaterThan(60);
    expect(off!.width).toBeGreaterThan(60);
    expect(on!.backgroundPosition).not.toBe(off!.backgroundPosition);
  });

  test('Batch draws remade UI when useUI is true and falls back to Original when original is true', () => {
    const totalTextures = assets.pages.length + stageNames.length + 1 + art.pages.length + ui.pages.length;
    const textures = Array.from({ length: totalTextures }, () => new THREE.Texture());
    const batch = new Batch(textures);
    batch.useUI = true;

    batch.begin();
    batch.sprite('s_button_play', 0, 100, 100);
    batch.text(42, 200, 50, 'digits');
    batch.text('1. Hero', 50, 80, 'font_highscore');
    batch.text(12400, 426, 390, 'font_bigscore', 'center');
    batch.end();
    expect(batch.geometry.groups.length).toBe(1);
    expect(batch.geometry.groups[0]!.materialIndex).toBe(1);

    batch.original = true;
    batch.begin();
    batch.sprite('s_button_play', 0, 100, 100);
    batch.text(42, 200, 50, 'digits');
    batch.text('1. Hero', 50, 80, 'font_highscore');
    batch.text(12400, 426, 390, 'font_bigscore', 'center');
    batch.end();
    expect(batch.geometry.groups.length).toBe(1);
    expect(batch.geometry.groups[0]!.materialIndex).toBe(0);

    batch.dispose();
    textures.forEach((t) => t.dispose());
  });

  test('drawUI draws keyboard tutorial lessons without throwing and falls back cleanly in original 2D mode', () => {
    const totalTextures = assets.pages.length + stageNames.length + 1 + art.pages.length + ui.pages.length;
    const textures = Array.from({ length: totalTextures }, () => new THREE.Texture());
    const batch = new Batch(textures);
    batch.useUI = true;

    const game = new Game(853, new Scoreboard());
    game.start();
    game.hudFlash = 0;

    // Move lesson: keyboard vs touch vs original
    game.tutorial!.alpha = 1;
    game.tutorial!.pulse = 225;
    game.tutorial!.type = null;
    drawUI(batch, game, false, true, 'keyboard');
    const kbMoveVerts = batch.count;
    drawUI(batch, game, false, true, 'touch');
    const touchMoveVerts = batch.count;
    // Touch draws the thumbstick picture (track, knob and holding hand): 1 more quad than the 2
    // arrow keycaps
    expect(touchMoveVerts - kbMoveVerts).toBe(6);
    // While the player holds the real stick, the picture hides and the real track and knob show
    const thumb = new ThumbStick();
    thumb.start(1, 200, 300);
    const stick = stickFrame(thumb, 0);
    drawUI(batch, game, false, true, 'touch', false, stick);
    expect(batch.count).toBe(touchMoveVerts - 6);
    // Outside the Nag window, a flick adds no second banner or resting stick.
    thumb.move(1, 230, 300, 1, 0);
    thumb.end(1, 0.2);
    drawUI(batch, game, false, true, 'touch', false, stickFrame(thumb, 1));
    expect(batch.count).toBe(touchMoveVerts);
    // The Original's swipe hand in original 2D mode
    batch.original = true;
    expect(() => drawUI(batch, game, false, true, 'touch', false, stick)).not.toThrow();
    batch.original = false;

    // Attack lessons (punch & kick): keyboard omits s_tutorial_line (1 fewer quad = 6 fewer vertices)
    for (const enemyType of ['warrior', 'bean'] as const) {
      game.tutorial!.type = enemyType;
      drawUI(batch, game, false, true, 'keyboard');
      const kbAttackVerts = batch.count;
      drawUI(batch, game, false, true, 'touch');
      const touchAttackVerts = batch.count;
      expect(touchAttackVerts - kbAttackVerts).toBe(6);

      // Original 2D reference mode falls back to Original sprites without throwing
      batch.original = true;
      expect(() => drawUI(batch, game, false, true, 'keyboard')).not.toThrow();
      batch.original = false;
    }

    batch.dispose();
    textures.forEach((t) => t.dispose());
  });
});
