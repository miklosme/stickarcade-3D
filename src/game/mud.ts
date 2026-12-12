// Procedural grass-masked Bean ground splash particle system (DESIGN.md, RENDERING.md).
//
// Replaces the static 2D `s_bean_mud` sprite with a deterministic, stateless particle splash that
// stains ONLY the painted Stage's grass blades and hanging grass tufts (never air/sky/bushes above
// and never orange-red soil or its shadow below), preserving the painted grass's tuft shading and
// dark olive outlines underneath.
//
// Two-pass rendering into a compact grass-band target (`MUD_BAND_TOP..MUD_BAND_BOTTOM`):
//   1. Accumulate deterministic organic radial ink particles (central splash pools, mostly-sideways
//      outward streaks, narrow top-blade spatters, scattered droplets, and a few short tapered drips)
//      into an additive metaball density field so touching droplets merge smoothly.
//   2. Composite onto `worldTarget` by staining `ground.webp`'s pixels toward the Bean's charcoal-black
//      ink colour (multiply/darken style weighted by density), thinning at hanging-tuft outlines and
//      selecting individual standing blades on the top fringe, adding crisp upper-right wet specular
//      specks, and fading uniformly by the frozen engine's `actor.alpha` (`alphaLoss = 0.005`).
import * as THREE from 'three';
import { clamp, HEIGHT, VIEW_WIDTH } from './assets';
import type { Actor, Game } from './engine';
import { stage } from './stage';

export type MudActorInput = Pick<
  Actor,
  'id' | 'sprite' | 'x' | 'y' | 'sx' | 'sy' | 'frame' | 'alpha' | 'color'
>;

export type MudParticleKind = 'splat' | 'streak' | 'spray' | 'drop' | 'drip';

export interface MudParticle {
  /** Screen-space X center in game pixels. */
  x: number;
  /** Screen-space Y center in game pixels. */
  y: number;
  /** Semi-axis along local X (width for streaks/drips) in game pixels. */
  rx: number;
  /** Semi-axis along local Y (length for streaks/drips) in game pixels. */
  ry: number;
  /** Rotation in radians in screen space (+X right, +Y down). */
  rot: number;
  /** Metaball field weight. */
  weight: number;
  /** 0 = organic rounded blob/drop, 1 = tapered liquid streak/drip. */
  shape: 0 | 1;
  /** Deterministic per-particle seed in [0, 1) for subtle silhouette wobble. */
  seed: number;
  /** Semantic particle tier for tests and tuning. */
  kind: MudParticleKind;
}

export const MUD_SPRITE = 's_bean_mud';
export const isMudSprite = (sprite: string): boolean => sprite === MUD_SPRITE;

/** Vertical band covering all standing grass blades and hanging grass tufts in ground.webp (game px). */
export const MUD_BAND_TOP = 360;
export const MUD_BAND_BOTTOM = 408;
const BAND_HEIGHT = MUD_BAND_BOTTOM - MUD_BAND_TOP;

const MAX_PARTICLES = 96;
const QUAD_PAD = 1.28;
const OFFSCREEN_MARGIN = 180;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function hash32(x: number): number {
  let h = x | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function rand01(actorId: number, index: number, channel: number): number {
  return (
    hash32(
      Math.imul(actorId + 1, 0x9e3779b1) ^
        Math.imul(index + 1, 0x85ebca77) ^
        Math.imul(channel + 1, 0xc2b2ae3d),
    ) / 4294967296
  );
}

/**
 * Pure, stateless radial spatter emitter for one `s_bean_mud` actor. Depends only on `actor` and
 * `viewX` (never wall-clock time or Math.random).
 */
export function emitMudActor(actor: MudActorInput, viewX: number, out: MudParticle[]): void {
  if (!isMudSprite(actor.sprite) || actor.alpha <= 0 || actor.sx === 0 || actor.sy === 0) return;

  const frame = clamp(actor.frame, 0, 10);
  const dir = actor.sx < 0 ? -1 : 1;
  const absSx = Math.abs(actor.sx);
  const absSy = Math.abs(actor.sy);
  const ox = (actor.x | 0) - viewX;
  const oy = actor.y;

  // Per-actor impact center on the upper tuft lip so splashes vary organically without repeating.
  const cx = lerp(-58, -42, rand01(actor.id, 99, 0));
  const cy = oy - lerp(1.5, 4.0, rand01(actor.id, 99, 1)) * absSy;
  // Secondary offset sub-pool center (asymmetric, to one side of the main impact).
  const subSide = rand01(actor.id, 99, 2) < 0.65 ? -1 : 1;
  const subX = cx + subSide * lerp(19, 30, rand01(actor.id, 99, 3));
  const subY = oy + lerp(-4.5, 3.0, rand01(actor.id, 99, 4)) * absSy;

  const push = (
    lx: number,
    y: number,
    rx: number,
    ry: number,
    rot: number,
    weight: number,
    shape: 0 | 1,
    seed: number,
    kind: MudParticleKind,
  ) =>
    out.push({
      x: ox + lx * dir * absSx,
      y,
      rx: rx * absSx,
      ry: ry * absSy,
      rot,
      weight,
      shape,
      seed,
      kind,
    });

  // 1. Central irregular splash pool (4 clustered blobs) + asymmetric secondary pool (2 blobs).
  for (let i = 0; i < 6; i++) {
    const u0 = rand01(actor.id, i, 0);
    const u1 = rand01(actor.id, i, 1);
    const u2 = rand01(actor.id, i, 2);
    const u3 = rand01(actor.id, i, 3);
    const u4 = rand01(actor.id, i, 4);
    const secondary = i >= 4;
    const t0 = secondary ? lerp(1.6, 3.2, u0) : i < 3 ? 0 : lerp(0.4, 1.1, u0);
    if (frame < t0) continue;

    const grow = smoothstep(t0, t0 + 1.1, frame);
    const pop = lerp(i < 3 ? 0.62 : 0.42, 1.0, grow);
    const baseX = secondary ? subX : cx;
    const baseY = secondary ? subY : cy;
    const tx = baseX + lerp(-15, 15, u1) * (secondary ? 0.68 : 1);
    const ty = baseY + lerp(-4.5, 5.5, u2) * absSy;
    const rx = lerp(secondary ? 5.6 : 7.4, secondary ? 9.6 : 13.8, u3) * pop;
    const ry = lerp(secondary ? 3.5 : 4.2, secondary ? 6.0 : 7.8, u4) * pop;
    push(
      tx,
      ty + grow * 1.4 * absSy,
      rx,
      ry,
      lerp(-0.35, 0.35, u0) * dir,
      lerp(1.05, 1.32, u3),
      0,
      u4,
      'splat',
    );
  }

  // 2. Outward radial splash streaks thrown mostly sideways from impact across the tuft lip.
  for (let i = 0; i < 12; i++) {
    const idx = 10 + i;
    const u0 = rand01(actor.id, idx, 0);
    const u1 = rand01(actor.id, idx, 1);
    const u2 = rand01(actor.id, idx, 2);
    const u3 = rand01(actor.id, idx, 3);
    const u4 = rand01(actor.id, idx, 4);
    // Asymmetric spread: ~65% thrown backward away from player, ~35% thrown forward/short.
    const back = u0 < 0.66;
    const dist = lerp(14, back ? 60 : 48, Math.pow(u1, 0.82));
    // Shallow outward angle so streaks read as energetic sideways spatter, not vertical bars.
    const spreadY = lerp(-8.5, 14.5, u2);
    const tx = clamp(cx + (back ? -dist : dist), -110, 8);
    const ty = oy + spreadY * absSy;
    const t0 = lerp(0.15, 4.4, clamp(dist / 62, 0, 1) * 0.72 + u3 * 0.28);
    if (frame < t0) continue;

    const flight = lerp(0.45, 1.15, u4);
    const p = smoothstep(t0, t0 + flight, frame);
    const lx = lerp(cx * 0.5 + tx * 0.5, tx, p);
    const py = lerp(cy - 3 * absSy, ty, p);
    const dx = (tx - cx) * dir * absSx;
    const dy = (ty - cy) * 0.65;
    // Quad local +Y points along outward throw vector so teardrop head leads the streak.
    const rot = Math.atan2(-dx, dy);
    const pop = lerp(0.5, 1.0, p);
    push(
      lx,
      py,
      lerp(2.0, 3.8, u3) * pop,
      lerp(5.0, 11.8, u4) * pop,
      rot,
      lerp(0.95, 1.18, u2),
      1,
      u1,
      'streak',
    );
  }

  // 3. Narrow, irregularly spaced top-blade spatters staining individual standing grass blades.
  for (let i = 0; i < 12; i++) {
    const idx = 30 + i;
    const u0 = rand01(actor.id, idx, 0);
    const u1 = rand01(actor.id, idx, 1);
    const u2 = rand01(actor.id, idx, 2);
    const u3 = rand01(actor.id, idx, 3);
    const u4 = rand01(actor.id, idx, 4);
    // Skewed non-uniform distribution so blade clusters have organic empty gaps between them.
    const tx = lerp(-102, 5, (u0 + u1) * 0.5);
    const ty = oy - lerp(6.2, 14.8, u2) * absSy;
    const t0 = lerp(0.0, 3.4, clamp(Math.abs(tx - cx) / 58, 0, 1) * 0.65 + u3 * 0.35);
    if (frame < t0) continue;

    const flight = lerp(0.45, 1.0, u4);
    const p = smoothstep(t0, t0 + flight, frame);
    const lx = lerp(cx * 0.35 + tx * 0.65, tx, p);
    const py = lerp(oy - 19 * absSy, ty, p * p);
    const pop = lerp(0.55, 1.0, p);
    const rot = lerp(-0.5, 0.5, u4) * dir;
    push(
      lx,
      py,
      lerp(2.0, 4.0, u3) * pop,
      lerp(3.2, 6.2, u2) * pop,
      rot,
      lerp(0.96, 1.16, u1),
      0,
      u0,
      'spray',
    );
  }

  // 4. Irregular outer satellite droplets of varied sizes (small flecks to medium drops).
  for (let i = 0; i < 11; i++) {
    const idx = 50 + i;
    const u0 = rand01(actor.id, idx, 0);
    const u1 = rand01(actor.id, idx, 1);
    const u2 = rand01(actor.id, idx, 2);
    const u3 = rand01(actor.id, idx, 3);
    const u4 = rand01(actor.id, idx, 4);
    let tx: number;
    let ty: number;
    let t0: number;
    if (i < 4) {
      tx = lerp(-114, -76, u0);
      ty = oy + lerp(-8, 12, u1) * absSy;
      t0 = lerp(2.4, 5.8, u2);
    } else if (i < 7) {
      tx = lerp(-18, 10, u0);
      ty = oy + lerp(-9, 10, u1) * absSy;
      t0 = lerp(1.6, 4.8, u2);
    } else {
      tx = lerp(-92, -16, u0);
      ty = oy + lerp(5, 17, u1) * absSy;
      t0 = lerp(0.8, 4.2, u2);
    }
    if (frame < t0) continue;

    const p = smoothstep(t0, t0 + lerp(0.45, 0.95, u3), frame);
    const lx = lerp(cx * 0.25 + tx * 0.75, tx, p);
    const py = lerp(ty - 7 * absSy, ty, p * p);
    const r = lerp(1.6, 4.0, Math.pow(u4, 1.25)) * lerp(0.55, 1.0, p);
    push(
      lx,
      py,
      r * lerp(0.9, 1.25, u1),
      r * lerp(0.82, 1.08, u3),
      lerp(-0.6, 0.6, u0) * dir,
      lerp(0.82, 1.0, u4),
      0,
      u2,
      'drop',
    );
  }

  // 5. At most 3 short, irregularly spaced tapered drips near the heaviest pools.
  for (let i = 0; i < 3; i++) {
    const idx = 70 + i;
    const u0 = rand01(actor.id, idx, 0);
    const u1 = rand01(actor.id, idx, 1);
    const u2 = rand01(actor.id, idx, 2);
    const u3 = rand01(actor.id, idx, 3);
    const u4 = rand01(actor.id, idx, 4);
    const anchorX = i < 2 ? cx + lerp(-16, 14, u0) : subX + lerp(-8, 8, u0);
    const t0 = i === 0 ? lerp(0.8, 1.8, u1) : lerp(2.4, 5.2, u1);
    if (frame < t0) continue;

    const prog = smoothstep(t0, t0 + lerp(2.0, 3.6, u2), frame);
    const startY = oy + lerp(-1.5, 2.5, u3) * absSy;
    const len = lerp(2.2, lerp(6.8, 12.6, u4), prog) * absSy;
    // Gentle outward curve along the tuft slope rather than rigid vertical bars.
    const lean = lerp(-4.5, -1.0, u2) * prog;
    const width = lerp(1.55, 2.5, u3) * lerp(0.7, 1.0, smoothstep(t0, t0 + 0.9, frame));
    const rot = Math.atan2(-(lean * dir * absSx), Math.max(len, 1));
    push(
      anchorX + lean * 0.5,
      startY + len * 0.5,
      width,
      Math.max(width * 1.15, len * 0.56),
      rot,
      lerp(0.82, 0.96, u4),
      1,
      u0,
      'drip',
    );
  }
}

const fieldVertexShader = /* glsl */ `
attribute vec4 aUv;   // xy = local [-PAD, +PAD], z = shape (0 blob, 1 tapered streak/drip), w = seed
attribute float aWeight;
varying vec4 vUv;
varying float vWeight;
void main() {
  vUv = aUv;
  vWeight = aWeight;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const fieldFragmentShader = /* glsl */ `
precision highp float;
varying vec4 vUv;
varying float vWeight;

void main() {
  vec2 p = vUv.xy;
  float r2;
  if (vUv.z > 0.5) {
    // Tapered teardrop streak/drip: thin trailing tail (p.y < 0) into a plump leading tip (p.y > 0).
    float ty = clamp(p.y * 0.5 + 0.5, 0.0, 1.0);
    float width = mix(0.38, 1.04, smoothstep(0.0, 0.80, ty));
    width *= 1.0 - 0.14 * sin(ty * 3.14159265) * (0.4 + 0.6 * vUv.w);
    vec2 q = vec2(p.x / max(width, 0.22), p.y);
    r2 = dot(q, q);
  } else {
    float ang = atan(p.y, p.x);
    float phase = vUv.w * 6.2831853;
    float wobble = 1.0 + 0.14 * sin(ang * 3.0 + phase) + 0.08 * cos(ang * 2.0 - phase * 1.7);
    vec2 q = p / max(wobble, 0.65);
    r2 = dot(q, q);
  }
  if (r2 >= 1.0) discard;
  float d = 1.0 - r2;
  gl_FragColor = vec4(d * d * vWeight * 0.25, 0.0, 0.0, 1.0);
}
`;

const compositeVertexShader = /* glsl */ `
varying vec2 vPos;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vPos = world.xy;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const compositeCommonGlsl = /* glsl */ `
precision highp float;

uniform sampler2D uField;
uniform sampler2D uGround;
uniform vec4 uGroundRect; // viewX - groundX, groundY, groundW, groundH
uniform float uGroundX;   // ground layer origin X in world game px
uniform vec4 uBandRect;   // viewWidth, bandTop, bandHeight, hasGround
uniform vec2 uTexel;      // 1 / bandTargetWidth, 1 / bandTargetHeight
uniform vec4 uTint;       // rgb tint, a = actor.alpha

varying vec2 vPos;

const float ISO = 0.24;

float grassMask(vec4 gnd, float gameY) {
  if (gnd.a <= 0.01 || gameY >= 406.0) return 0.0;
  float topBlade = 1.0 - smoothstep(372.5, 374.0, gameY);
  float upperTuft = 1.0 - smoothstep(389.5, 391.5, gameY);
  float gr = gnd.g / max(gnd.r, 0.004);
  float chroma = smoothstep(0.56, 0.70, gr) * smoothstep(0.03, 0.08, gnd.g - gnd.b);
  float yCut = 1.0 - smoothstep(404.5, 406.0, gameY);
  return gnd.a * max(topBlade, max(upperTuft, chroma)) * yCut;
}

float domeHeight(float v) {
  return 1.0 - exp(-2.8 * max(v - ISO, 0.0));
}

bool sampleSplash(
  out vec3 gndRgb,
  out float lum,
  out float mask,
  out float effF,
  out float edgeCov,
  out float fx1,
  out float fx0,
  out float fy1,
  out float fy0
) {
  vec2 bandUv = vec2(
    vPos.x / max(uBandRect.x, 1.0),
    1.0 - (vPos.y - uBandRect.y) / max(uBandRect.z, 1.0)
  );
  float f = texture2D(uField, bandUv).r * 4.0;
  if (f <= 0.08) return false;

  gndRgb = vec3(0.78, 0.72, 0.22);
  mask = 1.0;
  if (uBandRect.w > 0.5) {
    vec2 gUv = vec2(
      (vPos.x + uGroundRect.x) / uGroundRect.z,
      1.0 - (vPos.y - uGroundRect.y) / uGroundRect.w
    );
    float inside = step(0.0, gUv.x) * step(gUv.x, 1.0) * step(0.0, gUv.y) * step(gUv.y, 1.0);
    vec4 gnd = texture2D(uGround, gUv);
    mask = grassMask(gnd, vPos.y) * inside;
    if (mask <= 0.01) return false;
    gndRgb = gnd.rgb;
  }

  lum = dot(gndRgb, vec3(0.299, 0.587, 0.114));
  float isLip = smoothstep(372.2, 374.2, vPos.y);
  float isTop = 1.0 - isLip;

  // On the tuft lip, thin/break the stain at dark painted tuft outlines so ink hugs each tuft
  // instead of crossing dark gaps as a solid sticker.
  float tuftBody = smoothstep(0.24, 0.50, lum);
  float tuftMod = mix(1.0, mix(0.24, 1.0, tuftBody), isLip);

  // On the standing top grass fringe, world-locked blade selectivity darkens individual blades
  // while leaving neighboring blades bright yellow.
  float wx = vPos.x + uGroundRect.x + uGroundX;
  float bladeWave = 0.5 + 0.5 * sin(wx * 1.55 + sin(wx * 0.43) * 1.9);
  float bladeMod = mix(1.0, mix(0.14, 1.32, smoothstep(0.28, 0.70, bladeWave)), isTop);

  effF = f * tuftMod * bladeMod;
  if (effF <= 0.12) return false;

  vec2 dUv = uTexel * 1.35;
  fx1 = texture2D(uField, bandUv + vec2(dUv.x, 0.0)).r * 4.0;
  fx0 = texture2D(uField, bandUv - vec2(dUv.x, 0.0)).r * 4.0;
  fy1 = texture2D(uField, bandUv + vec2(0.0, dUv.y)).r * 4.0;
  fy0 = texture2D(uField, bandUv - vec2(0.0, dUv.y)).r * 4.0;

  vec2 gradF = vec2(fx1 - fx0, -(fy1 - fy0)) * (tuftMod * bladeMod / (2.0 * 1.35));
  float gradLen = max(length(gradF), 0.02);
  edgeCov = smoothstep(-0.85, 0.85, (effF - ISO) / gradLen);
  return edgeCov > 0.004;
}
`;

// Pass 2a (multiplicative): strictly darkens the framebuffer (`dst * mul`, every channel <= 1)
// so overlapping splashes only accumulate darker and never brighten an older stain.
const stainFragmentShader =
  compositeCommonGlsl +
  /* glsl */ `
void main() {
  vec3 gndRgb;
  float lum, mask, effF, edgeCov, fx1, fx0, fy1, fy0;
  if (!sampleSplash(gndRgb, lum, mask, effF, edgeCov, fx1, fx0, fy1, fy0)) discard;

  float thick = smoothstep(ISO, ISO + 0.55, effF);
  vec3 edgeMul = vec3(0.34, 0.33, 0.25);
  vec3 targetCore = mix(
    gndRgb * vec3(0.11, 0.105, 0.085),
    vec3(0.095, 0.090, 0.075) * (0.30 + 1.15 * lum),
    0.72
  );
  vec3 coreMul = clamp(targetCore / max(gndRgb, vec3(0.02)), vec3(0.0), vec3(1.0));
  vec3 stainMul = mix(edgeMul, coreMul, smoothstep(0.0, 0.78, thick));
  float strength = mix(0.68, 0.96, thick) * edgeCov * mask * uTint.a;
  vec3 mul = mix(vec3(1.0), stainMul * uTint.rgb, strength);
  gl_FragColor = vec4(mul, 1.0);
}
`;

// Pass 2b (additive): crisp small wet highlight specks from the upper-right sun over the darkened stain.
const specFragmentShader =
  compositeCommonGlsl +
  /* glsl */ `
void main() {
  vec3 gndRgb;
  float lum, mask, effF, edgeCov, fx1, fx0, fy1, fy0;
  if (!sampleSplash(gndRgb, lum, mask, effF, edgeCov, fx1, fx0, fy1, fy0)) discard;

  float hx = (domeHeight(fx1) - domeHeight(fx0)) * 0.5;
  float hy = -(domeHeight(fy1) - domeHeight(fy0)) * 0.5;
  vec3 N = normalize(vec3(-hx * 3.0, -hy * 3.0, 1.0));
  const vec3 L = normalize(vec3(0.55, -0.68, 0.48));
  const vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float ndh = clamp(dot(N, H), 0.0, 1.0);
  float specMask = smoothstep(ISO + 0.04, ISO + 0.30, effF) * smoothstep(0.34, 0.66, lum);
  float wetSpec = pow(max(ndh, 0.0), 36.0) * 0.68 * specMask;
  if (wetSpec <= 0.004) discard;
  gl_FragColor = vec4(vec3(0.88, 0.82, 0.68) * wetSpec * uTint.rgb, edgeCov * mask * uTint.a);
}
`;

export class MudSplashRenderer {
  private fieldScene = new THREE.Scene();
  private fieldCamera = new THREE.OrthographicCamera(0, VIEW_WIDTH, MUD_BAND_TOP, MUD_BAND_BOTTOM, 0.1, 100);
  private fieldGeometry = new THREE.BufferGeometry();
  private fieldMaterial: THREE.ShaderMaterial;
  private positions = new Float32Array(MAX_PARTICLES * 4 * 3);
  private uvs = new Float32Array(MAX_PARTICLES * 4 * 4);
  private weights = new Float32Array(MAX_PARTICLES * 4);

  private bandTarget: THREE.WebGLRenderTarget | null = null;
  private compositeScene = new THREE.Scene();
  private compositeGeometry = new THREE.PlaneGeometry(1, 1);
  private stainMaterial: THREE.ShaderMaterial;
  private specMaterial: THREE.ShaderMaterial;
  private compositeMesh: THREE.Mesh;

  private groundRect = new THREE.Vector4(
    0,
    stage.layers.ground!.y,
    stage.layers.ground!.w,
    stage.layers.ground!.h,
  );
  private bandRect = new THREE.Vector4(VIEW_WIDTH, MUD_BAND_TOP, BAND_HEIGHT, 0);
  private texel = new THREE.Vector2(1 / VIEW_WIDTH, 1 / BAND_HEIGHT);
  private tint = new THREE.Vector4(1, 1, 1, 1);
  private staging: MudParticle[] = [];

  constructor(groundTexture?: THREE.Texture) {
    this.fieldCamera.position.z = 10;

    const indices = new Uint16Array(MAX_PARTICLES * 6);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const v = i * 4;
      indices.set([v, v + 1, v + 2, v + 2, v + 1, v + 3], i * 6);
    }
    this.fieldGeometry.setIndex(new THREE.BufferAttribute(indices, 1));
    for (const [name, data, size] of [
      ['position', this.positions, 3],
      ['aUv', this.uvs, 4],
      ['aWeight', this.weights, 1],
    ] as const) {
      this.fieldGeometry.setAttribute(
        name,
        new THREE.BufferAttribute(data, size).setUsage(THREE.DynamicDrawUsage),
      );
    }

    this.fieldMaterial = new THREE.ShaderMaterial({
      vertexShader: fieldVertexShader,
      fragmentShader: fieldFragmentShader,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const fieldMesh = new THREE.Mesh(this.fieldGeometry, this.fieldMaterial);
    fieldMesh.frustumCulled = false;
    this.fieldScene.add(fieldMesh);

    this.bandRect.w = groundTexture ? 1 : 0;
    const sharedUniforms = {
      uField: { value: null as THREE.Texture | null },
      uGround: { value: groundTexture ?? null },
      uGroundRect: { value: this.groundRect },
      uGroundX: { value: stage.layers.ground!.x },
      uBandRect: { value: this.bandRect },
      uTexel: { value: this.texel },
      uTint: { value: this.tint },
    };
    this.stainMaterial = new THREE.ShaderMaterial({
      vertexShader: compositeVertexShader,
      fragmentShader: stainFragmentShader,
      uniforms: sharedUniforms,
      transparent: true,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.ZeroFactor,
      blendDst: THREE.SrcColorFactor,
      blendEquationAlpha: THREE.AddEquation,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.specMaterial = new THREE.ShaderMaterial({
      vertexShader: compositeVertexShader,
      fragmentShader: specFragmentShader,
      uniforms: sharedUniforms,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.compositeMesh = new THREE.Mesh(this.compositeGeometry, this.stainMaterial);
    this.compositeMesh.frustumCulled = false;
    this.compositeScene.add(this.compositeMesh);
  }

  private ensureTarget(gl: THREE.WebGLRenderer, worldWidth: number, worldHeight: number) {
    const bandPxH = Math.max(16, Math.round((worldHeight * BAND_HEIGHT) / HEIGHT));
    if (!this.bandTarget) {
      const halfFloat =
        gl.extensions.has('EXT_color_buffer_float') || gl.extensions.has('EXT_color_buffer_half_float');
      this.bandTarget = new THREE.WebGLRenderTarget(worldWidth, bandPxH, {
        format: THREE.RedFormat,
        type: halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        depthBuffer: false,
        stencilBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      });
      this.stainMaterial.uniforms.uField!.value = this.bandTarget.texture;
      this.specMaterial.uniforms.uField!.value = this.bandTarget.texture;
    } else if (this.bandTarget.width !== worldWidth || this.bandTarget.height !== bandPxH) {
      this.bandTarget.setSize(worldWidth, bandPxH);
    }
    this.texel.set(1 / this.bandTarget.width, 1 / this.bandTarget.height);
  }

  private uploadParticles(particles: MudParticle[], flipU: number) {
    const count = Math.min(particles.length, MAX_PARTICLES);
    const corners = [
      [-1, -1],
      [1, -1],
      [-1, 1],
      [1, 1],
    ] as const;
    for (let i = 0; i < count; i++) {
      const p = particles[i]!;
      const c = Math.cos(p.rot);
      const s = Math.sin(p.rot);
      const hw = p.rx * QUAD_PAD;
      const hh = p.ry * QUAD_PAD;
      const vBase = i * 4;
      for (let k = 0; k < 4; k++) {
        const [cx, cy] = corners[k]!;
        const lx = cx * hw;
        const ly = cy * hh;
        const po = (vBase + k) * 3;
        this.positions[po] = p.x + lx * c - ly * s;
        this.positions[po + 1] = p.y + lx * s + ly * c;
        this.positions[po + 2] = 0;
        const uo = (vBase + k) * 4;
        this.uvs[uo] = cx * flipU * QUAD_PAD;
        this.uvs[uo + 1] = cy * QUAD_PAD;
        this.uvs[uo + 2] = p.shape;
        this.uvs[uo + 3] = p.seed;
        this.weights[vBase + k] = p.weight;
      }
    }
    const vertCount = count * 4;
    this.fieldGeometry.setDrawRange(0, count * 6);
    for (const attr of Object.values(this.fieldGeometry.attributes)) {
      const buf = attr as THREE.BufferAttribute;
      buf.clearUpdateRanges();
      buf.addUpdateRange(0, vertCount * buf.itemSize);
      buf.needsUpdate = true;
    }
  }

  render(
    gl: THREE.WebGLRenderer,
    g: Game,
    camera: THREE.OrthographicCamera,
    worldTarget: THREE.WebGLRenderTarget,
  ): void {
    let setup = false;
    for (const e of g.actors) {
      if (!e.visible || !e.alive || !isMudSprite(e.sprite) || e.alpha <= 0 || e.sx === 0 || e.sy === 0)
        continue;
      const sx = (e.x | 0) - g.viewX;
      if (sx < -OFFSCREEN_MARGIN || sx > g.width + OFFSCREEN_MARGIN) continue;

      this.staging.length = 0;
      emitMudActor(e, g.viewX, this.staging);
      if (this.staging.length === 0) continue;

      if (!setup) {
        setup = true;
        this.ensureTarget(gl, worldTarget.width, worldTarget.height);
        this.fieldCamera.right = g.width;
        this.fieldCamera.updateProjectionMatrix();
        this.groundRect.x = g.viewX - stage.layers.ground!.x;
        this.bandRect.x = g.width;
        this.compositeMesh.position.set(g.width * 0.5, MUD_BAND_TOP + BAND_HEIGHT * 0.5, 0);
        this.compositeMesh.scale.set(g.width, BAND_HEIGHT, 1);
      }

      this.uploadParticles(this.staging, e.sx < 0 ? -1 : 1);
      // Fit the composite quad horizontally to this splash's screen X bounds instead of shading the
      // entire 1386 px band width (~6x fewer mud composite pixels per splash).
      let minX = g.width;
      let maxX = 0;
      for (let i = 0; i < this.staging.length; i++) {
        const p = this.staging[i]!;
        const pad = Math.max(p.rx, p.ry) * QUAD_PAD + 6;
        if (p.x - pad < minX) minX = p.x - pad;
        if (p.x + pad > maxX) maxX = p.x + pad;
      }
      minX = Math.max(0, Math.floor(minX));
      maxX = Math.min(g.width, Math.ceil(maxX));
      if (maxX <= minX) continue;
      this.compositeMesh.position.set((minX + maxX) * 0.5, MUD_BAND_TOP + BAND_HEIGHT * 0.5, 0);
      this.compositeMesh.scale.set(maxX - minX, BAND_HEIGHT, 1);

      gl.setRenderTarget(this.bandTarget);
      gl.setClearColor(0x000000, 0);
      gl.clear(true, false, false);
      gl.render(this.fieldScene, this.fieldCamera);

      this.tint.set(
        ((e.color >> 16) & 255) / 255,
        ((e.color >> 8) & 255) / 255,
        (e.color & 255) / 255,
        clamp(e.alpha, 0, 1),
      );
      gl.setRenderTarget(worldTarget);
      this.compositeMesh.material = this.stainMaterial;
      gl.render(this.compositeScene, camera);
      this.compositeMesh.material = this.specMaterial;
      gl.render(this.compositeScene, camera);
    }
  }

  /** Precompile the mud field, stain and wet-highlight programs against their real render targets. */
  warmup(
    gl: THREE.WebGLRenderer,
    camera: THREE.OrthographicCamera,
    worldTarget: THREE.WebGLRenderTarget,
  ): Promise<THREE.Object3D>[] {
    this.ensureTarget(gl, worldTarget.width, worldTarget.height);
    const prev = this.compositeMesh.material;
    const pending: Promise<THREE.Object3D>[] = [];
    try {
      gl.setRenderTarget(this.bandTarget);
      pending.push(gl.compileAsync(this.fieldScene, this.fieldCamera));
      gl.setRenderTarget(worldTarget);
      this.compositeMesh.material = this.stainMaterial;
      pending.push(gl.compileAsync(this.compositeScene, camera));
      this.compositeMesh.material = this.specMaterial;
      pending.push(gl.compileAsync(this.compositeScene, camera));
    } finally {
      this.compositeMesh.material = prev;
    }
    return pending;
  }

  dispose(): void {
    this.bandTarget?.dispose();
    this.bandTarget = null;
    this.fieldGeometry.dispose();
    this.fieldMaterial.dispose();
    this.compositeGeometry.dispose();
    this.stainMaterial.dispose();
    this.specMaterial.dispose();
  }
}
