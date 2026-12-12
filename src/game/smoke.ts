// Stylized cartoon smoke particle system (DESIGN.md, RENDERING.md).
//
// Replaces the static 2D smoke sprites (`s_smoke`, `s_smoke_bordered`) with a deterministic,
// stateless particle cluster per engine smoke actor. Every particle's position, size, rotation,
// lobe shape, and shading is a pure function of the frozen engine's actor state (id, sprite,
// position, angle, frame, scale, alpha, color), so:
//   - pausing the game freezes the smoke;
//   - jumping straight to any tick (`stickarcadeShot.live(tick)`) or drawing a frame twice yields
//     identical pixels;
//   - GameMaker depth order is preserved by interleaving contiguous smoke batches in `planWorld`;
//   - lighting stays locked to the Stage's upper-right sun even as puffs turn and billow.
import * as THREE from 'three';
import { assets, clamp, GROUND } from './assets';
import type { Actor } from './engine';

export type SmokeActorInput = Pick<
  Actor,
  'id' | 'sprite' | 'x' | 'y' | 'sx' | 'sy' | 'angle' | 'frame' | 'alpha' | 'color'
>;

export interface SmokeParticle {
  /** Screen-space X center in game pixels. */
  x: number;
  /** Screen-space Y center in game pixels. */
  y: number;
  /** Visual radius in game pixels (quad spans [-QUAD_PAD*radius, +QUAD_PAD*radius]). */
  radius: number;
  /** Organic lobe silhouette rotation in radians (sun lighting stays world-locked). */
  rot: number;
  /** Opacity in [0, 1]. */
  alpha: number;
  /** Deterministic per-particle seed in [0, 1) controlling lobe layout. */
  seed: number;
  /** 0 = multi-lobe billowing cloud puff, 1 = small round drifting pufflet/bead. */
  wisp: number;
  /** Macro lighting bias in [-0.35, +0.35]. */
  shade: number;
  /** Depth sort key within a contiguous smoke batch (smaller draws behind). */
  layer: number;
  /** RGB tint multiplier (1, 1, 1 for untinted smoke). */
  r: number;
  g: number;
  b: number;
}

export const SMOKE_SPRITES = new Set(['s_smoke', 's_smoke_bordered']);

export function isSmokeSprite(sprite: string): boolean {
  return SMOKE_SPRITES.has(sprite);
}

const PARTICLES_PER_ACTOR = 15;
const MAX_PARTICLES = 512;
/** Two quads per particle: an outer contour pass behind all fills, then the shaded fill pass. */
const MAX_QUADS = MAX_PARTICLES * 2;
const QUAD_PAD = 1.38;
const TAU = Math.PI * 2;

/** Outer cartoon contour width in game pixels for a particle of radius `r` (DESIGN.md: 1.2–2 px). */
export function smokeOutlinePx(radius: number): number {
  return clamp(radius * 0.28, 0.85, 1.85);
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** 32-bit Murmur3-style integer hash for deterministic per-particle variation. */
function hash32(x: number): number {
  let h = x | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function rand01(actorId: number, index: number, channel: number): number {
  const mixed = hash32(
    Math.imul(actorId + 1, 0x9e3779b1) ^
      Math.imul(index + 1, 0x85ebca77) ^
      Math.imul(channel + 1, 0xc2b2ae3d),
  );
  return mixed / 4294967296;
}

/**
 * Pure, stateless particle emitter for one engine smoke actor. Appends active particles to `out`.
 * Depends only on `actor` and `viewX` (never wall-clock time or Math.random).
 */
export function emitSmokeActor(actor: SmokeActorInput, viewX: number, out: SmokeParticle[]): void {
  if (!isSmokeSprite(actor.sprite)) return;
  if (actor.alpha <= 0 || actor.sx === 0 || actor.sy === 0) return;

  const spec = assets.sprites[actor.sprite];
  const totalFrames = spec ? spec.frames.length : actor.sprite === 's_smoke' ? 13 : 18;
  const t = actor.frame / totalFrames;
  if (t < 0 || t >= 1) return;

  // Match the Original sprite's visual center: s_smoke has origin (0,0) on a 100x100 frame,
  // while s_smoke_bordered has origin (50,50).
  const rad = (actor.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const w = spec ? spec.width : 100;
  const h = spec ? spec.height : 100;
  const ox = spec ? spec.originX : actor.sprite === 's_smoke' ? 0 : 50;
  const oy = spec ? spec.originY : actor.sprite === 's_smoke' ? 0 : 50;
  const localCx = (w * 0.5 - ox) * actor.sx;
  const localCy = (h * 0.5 - oy) * actor.sy;
  const cx = (actor.x | 0) - viewX + localCx * cos + localCy * sin;
  let cy = actor.y - localCx * sin + localCy * cos;

  // Keep puffs spawned low near the grass from sinking out of view under the soil layer.
  if (cy > GROUND - 14) cy = GROUND - 14 + (cy - (GROUND - 14)) * 0.25;

  const scale = (Math.abs(actor.sx) + Math.abs(actor.sy)) * 0.5;
  const actorAlpha = clamp(actor.alpha, 0, 1);
  const r = ((actor.color >> 16) & 255) / 255;
  const g = ((actor.color >> 8) & 255) / 255;
  const b = (actor.color & 255) / 255;

  // Base angular phase from actor.angle + id so each puff cluster rotates differently while staying
  // stratified around the compass (no lopsided clumping).
  const baseAngle = rad + rand01(actor.id, 99, 0) * TAU;
  // Bordered smoke lives 18 frames (~38% longer) and covers a slightly fuller initial volume.
  const borderedBoost = actor.sprite === 's_smoke_bordered' ? 1.07 : 0.96;

  for (let i = 0; i < PARTICLES_PER_ACTOR; i++) {
    const u0 = rand01(actor.id, i, 0);
    const u1 = rand01(actor.id, i, 1);
    const u2 = rand01(actor.id, i, 2);
    const u3 = rand01(actor.id, i, 3);
    const u4 = rand01(actor.id, i, 4);
    const u5 = rand01(actor.id, i, 5);
    const u6 = rand01(actor.id, i, 6);

    let dir: number;
    let rStart: number;
    let rTravel: number;
    let rise: number;
    let peakR: number;
    let tStart: number;
    let tEnd: number;
    let wisp: number;
    let layerBase: number;
    let shadeBase: number;
    let curlAmp: number;
    let spin: number;

    if (i < 3) {
      // Tier 0: Back shadow billows (soft cool underside volume behind the core).
      dir = baseAngle + (i / 3) * TAU + (u0 - 0.5) * 0.8;
      rStart = lerp(3, 8, u1);
      rTravel = lerp(15, 25, u2);
      rise = lerp(10, 20, u3);
      peakR = lerp(17, 23, u4) * borderedBoost;
      tStart = 0;
      tEnd = lerp(0.62, 0.84, u5);
      wisp = 0.0;
      layerBase = -0.6 + u6 * 0.25;
      shadeBase = -0.16;
      curlAmp = lerp(-5, 5, u0);
      spin = lerp(-1.0, 1.0, u3);
    } else if (i < 7) {
      // Tier 1: Main chunky hero billows forming the plush cauliflower core.
      const k = i - 3;
      dir = baseAngle + 0.45 + (k / 4) * TAU + (u0 - 0.5) * 0.65;
      rStart = lerp(2, 8, u1);
      rTravel = lerp(17, 29, u2);
      rise = lerp(14, 28, u3);
      peakR = lerp(17.5, 24, u4) * borderedBoost;
      tStart = 0;
      // One inner billow clears earlier so the cloud opens up organically as it expands.
      tEnd = k === 0 ? lerp(0.54, 0.68, u5) : lerp(0.72, 0.94, u5);
      wisp = 0.0;
      layerBase = -0.1 + u6 * 0.35;
      shadeBase = -0.02;
      curlAmp = lerp(-7, 7, u1);
      spin = lerp(-1.3, 1.3, u2);
    } else if (i < 10) {
      // Tier 2: Sunlit foreground crown lobes catching the upper-right sun.
      const k = i - 7;
      // Bias slightly upward and right so the sunlit face sits cleanly in front.
      dir = -0.75 + (k - 1) * 1.15 + (u0 - 0.5) * 0.6;
      rStart = lerp(3, 9, u1);
      rTravel = lerp(18, 32, u2);
      rise = lerp(16, 32, u3);
      peakR = lerp(13, 18.5, u4) * borderedBoost;
      tStart = lerp(0.0, 0.03, u5);
      tEnd = lerp(0.74, 0.96, u5);
      wisp = 0.08;
      layerBase = 0.38 + u6 * 0.32;
      shadeBase = 0.09;
      curlAmp = lerp(-6, 6, u0);
      spin = lerp(-1.6, 1.6, u3);
    } else {
      // Tier 3: Detached satellite pufflets and tiny comic drifting beads on the outer edges.
      const k = i - 10;
      const tiny = k >= 2;
      dir = baseAngle + 0.7 + (k / 5) * TAU + (u0 - 0.5) * 0.75;
      rStart = lerp(10, 18, u1);
      rTravel = tiny ? lerp(28, 48, u2) : lerp(22, 38, u2);
      rise = tiny ? lerp(24, 46, u3) : lerp(18, 36, u3);
      peakR = (tiny ? lerp(3.8, 6.2, u4) : lerp(7.8, 11.8, u4)) * borderedBoost;
      tStart = tiny ? lerp(0.02, 0.09, u1) : lerp(0.0, 0.05, u1);
      tEnd = lerp(0.8, 1.0, u5);
      wisp = tiny ? 0.92 : 0.42;
      layerBase = 0.2 + u6 * 0.65;
      shadeBase = 0.04;
      curlAmp = lerp(-8, 8, u2);
      spin = lerp(-2.1, 2.1, u4);
    }

    if (t < tStart || t >= tEnd) continue;
    const u = (t - tStart) / (tEnd - tStart); // local normalized age in [0, 1)

    // Explosive ease-out radial expansion with strong air drag so smoke bursts fast then billows.
    const drag = 1 - Math.pow(1 - u, 2.5);
    const dist = (rStart + rTravel * drag) * scale;
    const dx = Math.cos(dir) * dist;
    const dy = Math.sin(dir) * dist * 0.88; // slight horizontal stretch as clouds settle

    // Buoyant rise + gentle sideways comic curl as the smoke drifts upward.
    const buoy = rise * Math.pow(u, 1.15) * scale;
    const curl = Math.sin(u * Math.PI) * curlAmp * scale;

    let px = cx + dx + curl;
    let py = cy + dy - buoy;

    // Soft ground cushion: puffs near the grass roll sideways along the ground instead of clipping under soil.
    const floorY = GROUND - 8;
    if (py > floorY) {
      const over = py - floorY;
      py = floorY + over * 0.22;
      px += (dx >= 0 ? 1 : -1) * over * 0.35;
    }

    // Size envelope: snappy cartoon burst pop-in, plump plateau, smooth shrink to zero. A puff that
    // starts after the burst grows from nothing, since it is opaque from its first tick.
    const grow = lerp(tStart > 0 ? 0 : 0.52, 1.0, smoothstep(0.0, 0.16, u));
    const shrink = 1 - smoothstep(0.46, 1.0, u);
    const radius = peakR * scale * grow * Math.pow(shrink, 0.74);
    if (radius < 1.35) continue;

    // Cartoon smoke stays opaque for its whole life and leaves by shrinking to nothing, as the
    // Original's does. A see-through puff would show its neighbours' contour lines through its fill.
    const alpha = actorAlpha;

    // Macro lighting bias: puffs on the upper-right of the cluster catch more sun; lower-left puffs
    // sit slightly deeper in cool shade, unifying overlapping billows into one 3D cloud mass.
    const sunDot = (dx * 0.64 - dy * 0.77) / Math.max(24 * scale, 1);
    const shade = clamp(shadeBase + sunDot * 0.11 + (u6 - 0.5) * 0.05, -0.32, 0.3);

    const rot = u0 * TAU + spin * u;
    const layer = layerBase + (py - cy) * -0.002 + (actor.id % 7) * 0.0005;

    out.push({
      x: px,
      y: py,
      radius,
      rot,
      alpha,
      seed: u4,
      wisp,
      shade,
      layer,
      r,
      g,
      b,
    });
  }
}

const smokeVertexShader = /* glsl */ `
attribute vec4 aUv;
attribute vec4 aShape;
attribute vec4 aTint;
varying vec4 vUv;
varying vec4 vShape;
varying vec4 vTint;
void main() {
  vUv = aUv;
  vShape = aShape;
  vTint = aTint;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

// Stylized cartoon puff shader:
// - Two passes per contiguous smoke batch, driven by aUv.w:
//   * Outline pass (aUv.w > 0): expanded outer cartoon contour drawn behind all fills so only the
//     outer boundary of a puff cluster gets a line (never interior overlap rings). Coloured in a
//     darker cool-slate shade of the smoke's own shadow (DESIGN.md "The line"), slightly heavier
//     on the underside.
//   * Fill pass (aUv.w == 0): 5-lobe smooth-union silhouette in rotated local space, smooth
//     paraboloid-smax 3D lobe height field, and world-locked upper-right sun lighting in soft
//     warm-cream to cool-slate tone steps (DESIGN.md).
const smokeFragmentShader = /* glsl */ `
precision highp float;
varying vec4 vUv;
varying vec4 vShape;
varying vec4 vTint;

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float smax(float a, float b, float k) {
  return -smin(-a, -b, k);
}

float puffHeight(vec2 q, vec2 c0, vec2 c1, vec2 c2, vec2 c3, vec2 c4,
                 float rMain, float r1, float r2, float r3, float r4, float kh) {
  vec2 v0 = q - c0;
  vec2 v1 = q - c1;
  vec2 v2 = q - c2;
  vec2 v3 = q - c3;
  vec2 v4 = q - c4;
  float h0 = rMain - dot(v0, v0) / rMain + 0.08;
  float h1 = r1    - dot(v1, v1) / r1    + 0.04;
  float h2 = r2    - dot(v2, v2) / r2    + 0.01;
  float h3 = r3    - dot(v3, v3) / r3    - 0.01;
  float h4 = r4    - dot(v4, v4) / r4    - 0.03;
  return smax(smax(smax(h0, h1, kh), smax(h2, h3, kh), kh), h4, kh);
}

void main() {
  vec2 p = vUv.xy;
  float aa = vUv.z;
  float outlineSdf = vUv.w;
  float rot = vShape.x;
  float seed = vShape.y;
  float wisp = vShape.z;
  float shadeBias = vShape.w;

  float cr = cos(rot);
  float sr = sin(rot);
  // Rotate into lobe space so the organic silhouette turns with the particle.
  vec2 q = vec2(p.x * cr + p.y * sr, -p.x * sr + p.y * cr);

  // Compute the 5 lobe centres and radii ONCE per fragment instead of 3x via repeated evalPuff calls.
  float a0 = seed * 6.2831853;
  float j1 = fract(seed * 17.31) * 0.55 - 0.275;
  float j2 = fract(seed * 31.73) * 0.55 - 0.275;
  float j3 = fract(seed * 53.19) * 0.55 - 0.275;
  float j4 = fract(seed * 71.41) * 0.55 - 0.275;

  float spread = mix(0.38, 0.07, wisp);
  float rMain = mix(0.70, 0.89, wisp);
  float r1 = mix(0.52 + 0.06 * fract(seed * 7.13), 0.58, wisp);
  float r2 = mix(0.47 + 0.06 * fract(seed * 11.47), 0.55, wisp);
  float r3 = mix(0.42 + 0.06 * fract(seed * 19.83), 0.52, wisp);
  float r4 = mix(0.36 + 0.06 * fract(seed * 29.17), 0.48, wisp);

  vec2 c0 = vec2(cos(a0 + 1.1), sin(a0 + 1.1)) * mix(0.06, 0.0, wisp);
  vec2 c1 = vec2(cos(a0 + j1),          sin(a0 + j1))          * (spread * (0.94 + 0.16 * fract(seed * 3.7)));
  vec2 c2 = vec2(cos(a0 + 1.65 + j2),   sin(a0 + 1.65 + j2))   * (spread * (0.90 + 0.18 * fract(seed * 5.3)));
  vec2 c3 = vec2(cos(a0 + 3.35 + j3),   sin(a0 + 3.35 + j3))   * (spread * (0.86 + 0.18 * fract(seed * 8.9)));
  vec2 c4 = vec2(cos(a0 + 4.90 + j4),   sin(a0 + 4.90 + j4))   * (spread * (0.82 + 0.18 * fract(seed * 13.1)));

  vec2 v0 = q - c0;
  vec2 v1 = q - c1;
  vec2 v2 = q - c2;
  vec2 v3 = q - c3;
  vec2 v4 = q - c4;

  float k2 = mix(0.21, 0.30, wisp);
  float sdf = smin(
    smin(smin(length(v0) - rMain, length(v1) - r1, k2), smin(length(v2) - r2, length(v3) - r3, k2), k2),
    length(v4) - r4,
    k2
  );

  if (outlineSdf > 0.0) {
    // Heavier, deeper cool-slate contour on the lower-left underside; lighter on the sunlit side.
    float pLen = length(p);
    vec2 pDir = pLen > 1e-4 ? p / pLen : vec2(0.0, 1.0);
    float underBias = clamp(dot(pDir, normalize(vec2(-0.58, 0.66))) * 0.5 + 0.5, 0.0, 1.0);
    float outerWidth = outlineSdf * mix(0.88, 1.16, underBias);
    float outAa = aa * 0.65;
    float outerCov = 1.0 - smoothstep(-outAa, outAa, sdf - outerWidth);
    if (outerCov <= 0.004) discard;
    // Draw solid inside when opaque so overlapping puffs erase interior outlines. Puffs are opaque
    // in play (they leave by shrinking); only a see-through smoke actor, which the engine never
    // makes, takes the outer ring, so that it does not darken through its own fill.
    float innerRing = smoothstep(-aa, aa, sdf);
    float solidKeep = smoothstep(0.65, 0.98, vTint.a);
    float cov = outerCov * max(innerRing, solidKeep);
    if (cov <= 0.004) discard;
    vec3 outlineCol = mix(vec3(0.27, 0.32, 0.37), vec3(0.18, 0.23, 0.28), underBias);
    gl_FragColor = vec4(outlineCol * vTint.rgb, cov * vTint.a);
    return;
  }

  float cov = 1.0 - smoothstep(-aa, aa, sdf);
  if (cov <= 0.004) discard;

  // Smooth paraboloid domes: +r at center, 0 at circle rim, negative outside so distant lobes never interfere.
  float h0 = rMain - dot(v0, v0) / rMain + 0.08;
  float h1 = r1    - dot(v1, v1) / r1    + 0.04;
  float h2 = r2    - dot(v2, v2) / r2    + 0.01;
  float h3 = r3    - dot(v3, v3) / r3    - 0.01;
  float h4 = r4    - dot(v4, v4) / r4    - 0.03;

  float kh = mix(0.12, 0.24, wisp);
  float centerH = smax(smax(smax(h0, h1, kh), smax(h2, h3, kh), kh), h4, kh);

  // Find top two lobe heights for soft inter-lobe crease shading.
  float top1 = h0;
  float top2 = -10.0;
  if (h1 > top1) { top2 = top1; top1 = h1; } else if (h1 > top2) { top2 = h1; }
  if (h2 > top1) { top2 = top1; top1 = h2; } else if (h2 > top2) { top2 = h2; }
  if (h3 > top1) { top2 = top1; top1 = h3; } else if (h3 > top2) { top2 = h3; }
  if (h4 > top1) { top2 = top1; top1 = h4; } else if (h4 > top2) { top2 = h4; }
  float centerValley = (1.0 - smoothstep(0.0, 0.16, top1 - top2)) * (1.0 - wisp);

  // Finite-difference gradient of the smooth lobe height field, rotated back to world/screen space.
  float eps = 0.045;
  float hx = puffHeight(q + vec2(eps, 0.0), c0, c1, c2, c3, c4, rMain, r1, r2, r3, r4, kh) - centerH;
  float hy = puffHeight(q + vec2(0.0, eps), c0, c1, c2, c3, c4, rMain, r1, r2, r3, r4, kh) - centerH;
  vec2 gLobe = vec2(-hx, -hy) / eps;
  vec2 gWorld = vec2(gLobe.x * cr - gLobe.y * sr, gLobe.x * sr + gLobe.y * cr);

  vec3 nLocal = normalize(vec3(gWorld, 0.96));
  vec3 nMacro = normalize(vec3(p * 0.92, 0.88));
  vec3 N = normalize(mix(nLocal, nMacro, 0.34));

  // Sun is up and to the right (+X right, -Y up in screen coords, +Z toward viewer).
  const vec3 L = normalize(vec3(0.58, -0.66, 0.48));
  float ndotl = dot(N, L);
  float sunTerm = clamp(ndotl * 0.60 + 0.40, 0.0, 1.0);

  // Soft underside wrap on the lower-left of each puff so overlapping billows separate cleanly.
  float under = smoothstep(0.15, 0.98, dot(p, normalize(vec2(-0.58, 0.66))));

  // Subtle soft crease in shaded lobe valleys (keeps sunlit cream crests crisp and clean).
  float valley = centerValley * (1.0 - sunTerm * 0.68);
  float light = clamp(sunTerm + shadeBias - valley * 0.12 - under * 0.07, 0.0, 1.0);

  // Palette sampled from scene-crate-burst.webp & smoke.webp (DESIGN.md: ~3:1 contrast,
  // warm cream lights, cool sage-slate shadows, no pure white, no neutral grey, no black).
  const vec3 colDeep  = vec3(0.56, 0.60, 0.62); // #8f999e soft cool slate underside
  const vec3 colShade = vec3(0.71, 0.74, 0.74); // #b5bdbd soft cool sage mid-shadow
  const vec3 colBody  = vec3(0.86, 0.85, 0.80); // #dbd9cc warm linen body
  const vec3 colLit   = vec3(0.95, 0.93, 0.88); // #f2ede0 warm sunlit cream crown

  // Stylized tone steps with short, soft transitions (DESIGN.md "Light").
  float t1 = smoothstep(0.10, 0.28, light);
  float t2 = smoothstep(0.32, 0.52, light);
  float t3 = smoothstep(0.58, 0.76, light);
  vec3 col = mix(colDeep, colShade, t1);
  col = mix(col, colBody, t2);
  col = mix(col, colLit, t3);

  // Soft warm sunlit rim along the upper-right edge so stacked clouds separate cleanly.
  float edge = smoothstep(-0.38, -0.02, sdf);
  float rimSun = edge * smoothstep(0.24, 0.86, dot(N.xy, normalize(vec2(0.58, -0.66))));
  col += vec3(0.032, 0.028, 0.018) * rimSun;

  // Subtle warm ground bounce on the lower rim so undersides stay luminous.
  float bounce = edge * smoothstep(0.28, 0.92, N.y) * (1.0 - sunTerm);
  col += vec3(0.026, 0.022, 0.012) * bounce;

  gl_FragColor = vec4(col * vTint.rgb, cov * vTint.a);
}
`;

export class SmokeRenderer {
  private scene = new THREE.Scene();
  private geometry = new THREE.BufferGeometry();
  private material: THREE.ShaderMaterial;
  private mesh: THREE.Mesh;

  private positions = new Float32Array(MAX_QUADS * 4 * 3);
  private uvs = new Float32Array(MAX_QUADS * 4 * 4);
  private shapes = new Float32Array(MAX_QUADS * 4 * 4);
  private tints = new Float32Array(MAX_QUADS * 4 * 4);

  private quadCount = 0;
  private staging: SmokeParticle[] = [];

  constructor() {
    const indices = new Uint16Array(MAX_QUADS * 6);
    for (let i = 0; i < MAX_QUADS; i++) {
      const v = i * 4;
      const o = i * 6;
      indices[o] = v;
      indices[o + 1] = v + 1;
      indices[o + 2] = v + 2;
      indices[o + 3] = v + 2;
      indices[o + 4] = v + 1;
      indices[o + 5] = v + 3;
    }
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    for (const [name, data, itemSize] of [
      ['position', this.positions, 3],
      ['aUv', this.uvs, 4],
      ['aShape', this.shapes, 4],
      ['aTint', this.tints, 4],
    ] as const) {
      this.geometry.setAttribute(
        name,
        new THREE.BufferAttribute(data, itemSize).setUsage(THREE.DynamicDrawUsage),
      );
    }

    this.material = new THREE.ShaderMaterial({
      vertexShader: smokeVertexShader,
      fragmentShader: smokeFragmentShader,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  /** Reset frame buffers before walking the world actor list. */
  begin(): void {
    this.quadCount = 0;
    this.staging.length = 0;
  }

  /** Queue particles for one smoke actor into the current contiguous smoke segment. */
  addActor(actor: SmokeActorInput, viewX: number): void {
    emitSmokeActor(actor, viewX, this.staging);
  }

  private writeQuad(p: SmokeParticle, outline: boolean): void {
    const qi = this.quadCount++;
    const safeR = Math.max(p.radius, 1);
    const outlinePx = outline ? smokeOutlinePx(p.radius) : 0;
    const outlineSdf = outline ? outlinePx / safeR : 0;
    const half = outline ? p.radius * QUAD_PAD + outlinePx * 1.2 + 1.5 : p.radius * QUAD_PAD;
    const uvMax = half / safeR;
    const aa = clamp(1.15 / safeR, 0.02, 0.35);

    const x0 = p.x - half;
    const x1 = p.x + half;
    const y0 = p.y - half;
    const y1 = p.y + half;

    const vBase = qi * 4;
    const pOff = vBase * 3;
    // 0: top-left, 1: top-right, 2: bottom-left, 3: bottom-right
    this.positions[pOff] = x0;
    this.positions[pOff + 1] = y0;
    this.positions[pOff + 2] = 0;
    this.positions[pOff + 3] = x1;
    this.positions[pOff + 4] = y0;
    this.positions[pOff + 5] = 0;
    this.positions[pOff + 6] = x0;
    this.positions[pOff + 7] = y1;
    this.positions[pOff + 8] = 0;
    this.positions[pOff + 9] = x1;
    this.positions[pOff + 10] = y1;
    this.positions[pOff + 11] = 0;

    const uOff = vBase * 4;
    this.uvs[uOff] = -uvMax;
    this.uvs[uOff + 1] = -uvMax;
    this.uvs[uOff + 2] = aa;
    this.uvs[uOff + 3] = outlineSdf;
    this.uvs[uOff + 4] = uvMax;
    this.uvs[uOff + 5] = -uvMax;
    this.uvs[uOff + 6] = aa;
    this.uvs[uOff + 7] = outlineSdf;
    this.uvs[uOff + 8] = -uvMax;
    this.uvs[uOff + 9] = uvMax;
    this.uvs[uOff + 10] = aa;
    this.uvs[uOff + 11] = outlineSdf;
    this.uvs[uOff + 12] = uvMax;
    this.uvs[uOff + 13] = uvMax;
    this.uvs[uOff + 14] = aa;
    this.uvs[uOff + 15] = outlineSdf;

    const sOff = vBase * 4;
    for (let c = 0; c < 4; c++) {
      const o = sOff + c * 4;
      this.shapes[o] = p.rot;
      this.shapes[o + 1] = p.seed;
      this.shapes[o + 2] = p.wisp;
      this.shapes[o + 3] = p.shade;

      this.tints[o] = p.r;
      this.tints[o + 1] = p.g;
      this.tints[o + 2] = p.b;
      this.tints[o + 3] = p.alpha;
    }
  }

  /**
   * Flush all queued smoke particles for the current contiguous depth segment into the GPU buffer:
   * first an expanded cartoon contour pass for every particle, then all shaded fills sorted
   * back-to-front by layer so adjacent emitters coalesce into one outlined cloud cluster.
   * Returns the index range `{ start, count }` in index units, or `null` if empty.
   */
  flushSegment(): { start: number; count: number } | null {
    const n = this.staging.length;
    if (n === 0) return null;

    if (n > 1) {
      this.staging.sort((a, b) => a.layer - b.layer);
    }

    const startQuad = this.quadCount;
    const avail = Math.floor((MAX_QUADS - this.quadCount) / 2);
    const take = Math.min(n, avail);

    for (let i = 0; i < take; i++) this.writeQuad(this.staging[i]!, true);
    for (let i = 0; i < take; i++) this.writeQuad(this.staging[i]!, false);

    this.staging.length = 0;
    const drawn = this.quadCount - startQuad;
    return drawn > 0 ? { start: startQuad * 6, count: drawn * 6 } : null;
  }

  /** Upload all smoke particle vertices written this frame in one pass. */
  end(): void {
    const vertCount = this.quadCount * 4;
    if (vertCount === 0) return;
    for (const attr of Object.values(this.geometry.attributes)) {
      const buf = attr as THREE.BufferAttribute;
      buf.clearUpdateRanges();
      buf.addUpdateRange(0, vertCount * buf.itemSize);
      buf.needsUpdate = true;
    }
  }

  /** Draw one contiguous smoke segment into the active render target. */
  renderRange(gl: THREE.WebGLRenderer, camera: THREE.OrthographicCamera, start: number, count: number): void {
    if (count <= 0) return;
    this.geometry.setDrawRange(start, count);
    gl.render(this.scene, camera);
  }

  /** Precompile the smoke puff program into the currently bound world render target. */
  warmup(gl: THREE.WebGLRenderer, camera: THREE.OrthographicCamera): Promise<THREE.Object3D> {
    return gl.compileAsync(this.scene, camera);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
