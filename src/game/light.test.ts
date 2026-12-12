import { describe, expect, test } from 'bun:test';
import * as THREE from 'three';
import { assets, GROUND, VIEW_WIDTH } from './assets';
import { Game } from './engine';
import {
  glintSlide,
  glowLights,
  glowLightsFor,
  MAX_GLOW_LIGHTS,
  sunAt,
  sunDirection,
  SUN,
  TREE_SHADE,
  treeShade,
  treeShadeUv,
} from './light';
import { art, Batch, litColourPages, normalPages, overlays, ui } from './render';
import { Scoreboard } from './scores';
import {
  BUSHES_RATE,
  TREES_RATE,
  stage,
  stageBack,
  stageGround,
  stageNames,
  surfaceAtlas,
  surfaceRegion,
  STAGE_NORMAL,
} from './stage';

describe('the sun', () => {
  test('stands where the sky layer has it, stretched with the view', () => {
    expect(sunAt(stage.layers.sky!.w)).toEqual({ x: SUN.x, y: SUN.y });
    expect(sunAt(stage.layers.sky!.w / 2).x).toBeCloseTo(SUN.x / 2);
  });

  test("a thing's light turns toward the sun on screen and never comes from below", () => {
    const s = sunAt(VIEW_WIDTH);
    const left = sunDirection(s.x - 400, GROUND - 60, VIEW_WIDTH);
    const right = sunDirection(s.x + 200, GROUND - 60, VIEW_WIDTH);
    const above = sunDirection(s.x, s.y - 100, VIEW_WIDTH);
    for (const d of [left, right, above]) {
      expect(Math.hypot(...d)).toBeCloseTo(1);
      expect(d[1]).toBeGreaterThan(0);
      expect(d[2]).toBeGreaterThan(0);
    }
    expect(left[0]).toBeGreaterThan(right[0]);
  });

  test('the glints of the metal slide one way left of the sun and the other way right of it', () => {
    const s = sunAt(VIEW_WIDTH);
    expect(glintSlide(s.x - 200, GROUND, VIEW_WIDTH)).toBeGreaterThan(0);
    expect(glintSlide(s.x + 200, GROUND, VIEW_WIDTH)).toBeLessThan(0);
  });
});

describe("the trees' shade", () => {
  test('a point of the play plane is shaded by the tree halfway between it and the sun', () => {
    for (const viewX of [0, 250, 574, 1200]) {
      const s = sunAt(VIEW_WIDTH);
      const trees = stageBack(viewX, VIEW_WIDTH, 0).find((d) => d.name === 'trees')!;
      const uv = treeShadeUv(viewX, VIEW_WIDTH);
      for (const [px, py] of [
        [120, GROUND],
        [700, GROUND - 90],
        [1300, GROUND + 4],
      ] as const) {
        const qx = (s.x + px) / 2,
          qy = (s.y + py) / 2;
        // the trees' own texture coordinate at that point of the screen, v up
        const u = (qx - (trees.x - trees.ox)) / trees.w,
          v = 1 - (qy - (trees.y - trees.oy)) / trees.h;
        expect(px * uv.ax + uv.bx).toBeCloseTo(u, 6);
        expect(py * uv.ay + uv.by).toBeCloseTo(v, 6);
      }
    }
  });

  test('the shade on the nearer bushes follows their own parallax plane', () => {
    const uv = treeShadeUv(574, VIEW_WIDTH, BUSHES_RATE);
    const tree = stageBack(574, VIEW_WIDTH, 0).find((d) => d.name === 'trees')!;
    const t = (1 - TREES_RATE) / (1 - BUSHES_RATE);
    const x = SUN.x + (200 - SUN.x) * t,
      y = SUN.y + (340 - SUN.y) * t;
    expect(200 * uv.ax + uv.bx).toBeCloseTo((x - tree.x + tree.ox) / tree.w, 6);
    expect(340 * uv.ay + uv.by).toBeCloseTo(1 - (y - tree.y + tree.oy) / tree.h, 6);
  });

  test('is the trees made larger about the sun', () => {
    const d = treeShade(300, VIEW_WIDTH);
    const l = stage.layers.trees!;
    expect(d.name).toBe('trees');
    expect(d.w).toBeCloseTo(l.w * TREE_SHADE.scale);
    expect(d.h).toBeCloseTo(l.h * TREE_SHADE.scale);
  });
});

describe('glow lights', () => {
  const game = () => {
    const g = new Game(VIEW_WIDTH, new Scoreboard(), () => 0.5);
    g.actors = [];
    g.viewX = 500;
    g.player.visible = true;
    return g;
  };

  test('the floating pick-ups on screen glow, the others do not', () => {
    const g = game();
    const hp = g.create('hp', 800, GROUND - 80);
    g.create('bonus', 500 + VIEW_WIDTH + 900, GROUND - 80);
    g.create('bean', 820, GROUND);
    const gone = g.create('shield', 900, GROUND - 80);
    gone.alive = false;
    const lights = glowLights(g);
    expect(lights.map((l) => l.source)).toEqual([hp]);
    expect(lights[0]!.x).toBe(300);
    expect(lights[0]!.y).toBe(GROUND - 80);
  });

  test('the shielded player glows, and the light goes out with the shield', () => {
    const g = game();
    expect(glowLights(g)).toEqual([]);
    g.shield = 200;
    const full = glowLights(g);
    expect(full.map((l) => l.source)).toEqual([g.player]);
    g.shield = 6;
    const low = glowLights(g);
    expect(Math.max(...low[0]!.color)).toBeLessThan(Math.max(...full[0]!.color));
    g.shield = 0;
    expect(glowLights(g)).toEqual([]);
  });

  test('overlapping auras share a source and fade independently', () => {
    const g = game();
    g.bonus = 60;
    const red = glowLights(g)[0]!;
    expect(red.color[0]).toBeGreaterThan(red.color[2]);
    g.bonus = 15;
    g.shield = 60;
    const both = glowLights(g);
    expect(both).toHaveLength(1);
    expect(glowLightsFor(both, g.player, red.x, red.y)).toHaveLength(0);
    g.bonus = 0;
    const blue = glowLights(g)[0]!;
    expect(blue.color[2]).toBeGreaterThan(blue.color[0]);
    blue.color.forEach((v, i) => expect(both[0]!.color[i]).toBeCloseTo(v + red.color[i]! * 0.5));
  });

  test('pick-ups light nearby surfaces in their own colour and respect alpha', () => {
    const g = game();
    const hp = g.create('hp', 790, GROUND - 75);
    const shield = g.create('shield', 850, GROUND - 75);
    const bonus = g.create('bonus', 910, GROUND - 75);
    const colour = (actor: typeof hp) => glowLights(g).find((l) => l.source === actor)!.color;
    const red = colour(hp);
    expect(red[0]).toBeGreaterThan(red[1]);
    expect(colour(bonus)[1]).toBeGreaterThan(red[1]);
    expect(colour(shield)[2]).toBeGreaterThan(colour(shield)[0]);
    hp.alpha = 0.5;
    expect(colour(hp)[0]).toBeCloseTo(red[0] / 2);
    hp.alpha = 0;
    expect(glowLights(g).map((l) => l.source)).not.toContain(hp);
  });

  test('no more lights than the shaders take, the same ones every time', () => {
    const g = game();
    for (let i = 0; i < MAX_GLOW_LIGHTS + 3; i++) g.create('hp', 600 + i * 40, GROUND - 80);
    const a = glowLights(g),
      b = glowLights(g);
    expect(a.length).toBe(MAX_GLOW_LIGHTS);
    expect(a.map((l) => l.source.id)).toEqual(b.map((l) => l.source.id));
  });

  test('a thing takes the two lights that reach it, and never its own', () => {
    const g = game();
    const near = g.create('hp', 800, GROUND - 80),
      next = g.create('bonus', 860, GROUND - 80),
      far = g.create('shield', 1300, GROUND - 80);
    const lights = glowLights(g);
    expect(lights.length).toBe(3);
    const at = glowLightsFor(lights, null, 310, GROUND - 60);
    expect(at.map((l) => l.source)).toEqual([near, next]);
    expect(at.map((l) => l.source)).not.toContain(far);
    expect(glowLightsFor(lights, near, 300, GROUND - 80).map((l) => l.source)).toEqual([next]);
  });
});

describe('the lit material of the sprite batch', () => {
  const base =
    assets.pages.length + stageNames.length + 1 + art.pages.length + ui.pages.length + overlays.pages.length;
  const wheel = () => stageBack(0, VIEW_WIDTH, 30).find((d) => d.name === 'wheel')!;
  const draw = (batch: Batch) => {
    batch.begin();
    batch.stage(wheel());
    batch.sprite('s_plank', 0, 100, 100);
    batch.end();
    return batch.geometry.groups.map((g) => g.materialIndex);
  };

  test('all solid layers have disjoint regions inside the shipped atlas', async () => {
    expect(normalPages[0]).toBe(STAGE_NORMAL);
    expect(await Bun.file('public/' + STAGE_NORMAL).exists()).toBe(true);
    const names = Object.keys(surfaceAtlas.origins) as (keyof typeof surfaceAtlas.origins)[];
    expect(stageNames.filter((n) => n !== 'sky').sort()).toEqual([...names].sort());
    for (const name of names) {
      const a = surfaceRegion(name);
      expect(a.x + a.w).toBeLessThan(surfaceAtlas.w);
      expect(a.y + a.h).toBeLessThan(surfaceAtlas.h);
      for (const other of names)
        if (other !== name) {
          const b = surfaceRegion(other);
          expect(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y).toBe(true);
        }
    }
  });

  test('the lit stage keeps one material across the parallax layers and resets the shadow', () => {
    const textures = Array.from(
      { length: base + litColourPages.length + normalPages.length },
      () => new THREE.Texture(),
    );
    const b = new Batch(textures);
    b.lit = true;
    b.setLights(VIEW_WIDTH, 574, []);
    b.begin();
    for (const d of stageBack(574, VIEW_WIDTH, 45)) b.stage(d);
    b.end();
    expect(b.geometry.groups).toHaveLength(1);
    const index = b.geometry.groups[0]!.materialIndex!;
    const material = (b.mesh.material as THREE.ShaderMaterial[])[index]!;
    expect(material.uniforms.shadowOn!.value).toBe(assets.pages.length + stageNames.indexOf('tower'));
    b.begin();
    b.stage(stageGround(574));
    expect(material.uniforms.shadowOn!.value).toBe(-1);
    b.dispose();
    textures.forEach((t) => t.dispose());
  });

  test('the shaft pass splits the Stage without drawing empty material groups', () => {
    const textures = Array.from(
      { length: base + litColourPages.length + normalPages.length },
      () => new THREE.Texture(),
    );
    const batch = new Batch(textures);
    batch.lit = true;
    const layers = stageBack(574, VIEW_WIDTH, 0);
    for (let frame = 0; frame < 2; frame++) {
      batch.begin();
      for (const d of layers.slice(0, -1)) batch.stage(d);
      const split = batch.count;
      batch.sprite('s_hero_highlight', 0, 0, 0);
      batch.stage(layers.at(-1)!);
      batch.end();
      const groups = [...batch.geometry.groups];
      expect(groups).toHaveLength(3);
      batch.selectSegment(0, split);
      expect(batch.geometry.groups).toEqual([groups[0]!]);
      batch.selectSegment(split, batch.count - split);
      expect(batch.geometry.groups).toEqual(groups.slice(1));
    }
    batch.dispose();
    textures.forEach((t) => t.dispose());
  });

  test('the planks and the wheel have a normal map', () => {
    for (const frame of art.sprites.s_plank!) expect(normalPages).toContain(art.pages[frame.page]!.normal!);
    expect(art.sprites.s_plank!.every((f) => f.lit)).toBe(true);
    expect(art.sprites.s_powerup_glow!.some((f) => f.lit)).toBe(false);
  });

  test('draws the wheel and the planks only when the light is on', () => {
    const textures = Array.from(
      { length: base + litColourPages.length + normalPages.length },
      () => new THREE.Texture(),
    );
    const batch = new Batch(textures);
    // off (the 2D reference, the UI): the wheel in the base material, the plank in the art one
    expect(draw(batch)).toEqual([0, 1]);
    batch.lit = true;
    const lit = draw(batch);
    expect(lit.length).toBe(1);
    expect(lit[0]).toBeGreaterThan(1);
    batch.dispose();
    textures.forEach((t) => t.dispose());
  });

  test('without the normal maps there is no lit material, and nothing changes', () => {
    const textures = Array.from({ length: base }, () => new THREE.Texture());
    const batch = new Batch(textures);
    batch.lit = true;
    expect(draw(batch)).toEqual([0, 1]);
    batch.dispose();
    textures.forEach((t) => t.dispose());
  });
});
