// 3D Cast rendering for the game: poses the Blender models from their baked rig clips, lights them
// from the Stage's sun or moon, renders each visible actor into an anti-aliased HDR target with
// depth testing, and composites it onto the game's world target with NeutralToneMapping and sRGB
// encoding.
//
// Plain-Bun safe: no Vite APIs (import.meta.glob, ?url) or GLB loading here. Browser code loads the
// GLBs in src/game/cast-load.ts and hands the resulting CastLibrary to GameRenderer.
import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { steppedClipTime, type BakedAnimation } from '../anim/clip';
import type { RigSpec } from '../anim/solve';
import { clamp, GROUND, HEIGHT, VIEW_WIDTH } from './assets';
import { type Aura, AURA, CastAura } from './cast-aura';
import { BeanInkRenderer } from './cast-bean-ink';
import {
  expandRect,
  FACE_SLACK,
  isEmptyRect,
  measureModelBounds,
  projectBoundsToScissor,
  RASTER_MARGIN_PX,
  rotateBoxAround,
  type ScissorRect,
} from './cast-bounds';
import {
  addContour,
  applyContourAppearance,
  CONTOUR_MODELS,
  CONTOUR_PX,
  type ContourShell,
} from './cast-contour';
import { CrateWoodMaterial } from './cast-crate';
import { applyFace, findFaceRig, releaseFace, type FaceRig } from './cast-face';
import { REST_FACE, type FacePose } from './face';
import type { Daylight } from './daylight';
import type { Actor } from './engine';
import type { PropDef } from './cast-props';
import {
  applyMergedFrame,
  disposeMergedBatches,
  mergeRigidParts,
  snapshotMergedBatches,
  unionMergedBounds,
  type CachedBatchFrame,
  type MergedBatch,
} from './cast-merge';
import { glintSlide, glowLightsForInto, sunDirectionInto, TREE_SHADE, treeShadeUv, type GlowLight } from './light';

export interface PreparedModel {
  id: string;
  template: THREE.Group;
  spec: RigSpec | null;
  prop?: PropDef;
  clips: Map<string, BakedAnimation>;
  groundClip: boolean;
  matrixNodes: string[];
}

export interface CastLibrary {
  models: Map<string, PreparedModel>;
  bySprite: Map<string, { model: PreparedModel; anim: BakedAnimation | null }>;
  dispose(): void;
}

export interface CastDraw {
  /** Actor that owns this pooled instance, or null for a draw that belongs to no actor. */
  actor: Actor | null;
  /** Actor whose animation loop count this draw follows (usually `actor`). */
  loopSource: Actor | null;
  sprite: string;
  frame: number;
  x: number;
  y: number;
  sx: number;
  sy: number;
  angle: number;
  color: number;
  alpha: number;
  /** Game simulation tick count for deterministic render-only motion on rigid props. */
  tick?: number;
  /** Captured upper-body flight distance (game px) for `s_bean_die`. */
  beanFlight?: number;
  /** The Stickman's aura (src/game/cast-aura.ts): drawn behind him, and his body lit by it. */
  aura?: Aura;
  /** The stickman's expression and gaze (src/game/face.ts); the rest face without it. */
  face?: FacePose;
}

/**
 * What the light system knows this frame (src/game/light.ts): the view, the trees' picture that
 * shades the Cast, and the things that glow. Without it the Cast is lit as the Stage is painted.
 */
export interface CastLight {
  viewX: number;
  width: number;
  daylight: Daylight;
  trees: THREE.Texture | null;
  glow: GlowLight[];
}

// Surface materials have warm rim colours of their own. The moon's rim compensates for that
// bias so even the golden edge of black rubber turns ice blue. All interpolation is linear RGB.
const SUN = { color: new THREE.Color(0xffd18c), rim: new THREE.Vector4(2.15, 1.53, 0.85) };
const NOON = { color: new THREE.Color(0xfff4dd), rim: new THREE.Vector4(1.9, 1.78, 1.6) };
const DUSK = { color: new THREE.Color(0xff9879), rim: new THREE.Vector4(2.65, 1.1, 0.83) };
const MOON = { color: new THREE.Color(0xa6ceff), rim: new THREE.Vector4(0.61, 1.44, 3.64) };
const DUSK_SKY = new THREE.Vector4(0.93, 0.78, 1.02, 0);
const NIGHT_SKY = new THREE.Vector4(0.66, 0.79, 1.12, 1);

// Every Cast material shares the sky and shade for this frame. Each actor gets its own light
// direction, glint position and nearby lights immediately before its draw (lightActor).
const castLight = {
  /** Where the sun's light comes from (+X right, +Y up, +Z to the camera). */
  uCastSunDir: { value: new THREE.Vector3(0.42, 0.86, 0.28).normalize() },
  /** Linear rim colour multiplier and direct light strength at the horizon. */
  uCastKey: { value: SUN.rim.clone() },
  /** Linear colour of the sky reflected in the body and steel, and the moonlit fraction. */
  uCastSky: { value: new THREE.Vector4(1, 1, 1, 0) },
  uCastSkyDir: { value: new THREE.Vector3(-0.62, 0.75, 0.22).normalize() },
  /** The trees' picture, and from a screen point (game px) to the texel of it that shades the point. */
  uCastShadeMap: { value: null as THREE.Texture | null },
  uCastShadeAt: { value: new THREE.Vector4() },
  /** How much of the sun's rim and highlights full shade takes (0: no shade), and one blur tap in u and v. */
  uCastShade: { value: new THREE.Vector3() },
  /** From gl_FragCoord to game pixels: the scale in x and y, and the screen's height. */
  uCastPx: { value: new THREE.Vector3(1, 1, HEIGHT) },
  /** How far the metal's glint streaks have slid, in game px. */
  uCastGlint: { value: 0 },
  /** The two glow lights that reach the actor: place on screen and radius; colour; count. */
  uCastGlowPos: { value: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1)] },
  uCastGlowColor: { value: [new THREE.Vector3(), new THREE.Vector3()] },
  uCastGlowCount: { value: 0 },
  /** The Immortal Stickman's own light (cast-aura.ts): its colour at the body's edges, and strength. */
  uCastBodyGlow: { value: new THREE.Vector4() },
  /** The bonus aura's light on the Stickman's edges: colour, and strength. */
  uCastAuraRim: { value: new THREE.Vector4() },
};

interface RimUniforms {
  uRimSunColor: { value: THREE.Vector3 };
  uRimSkyColor: { value: THREE.Vector3 };
  uRimParams: { value: THREE.Vector4 };
  uLightScale: { value: THREE.Vector4 };
}

interface MaterialSlot {
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
  baseColor: THREE.Color;
  baseEmissive: THREE.Color;
  baseEmissiveIntensity: number;
  materialName: string;
  isStickmanEye: boolean;
  rimUniforms: RimUniforms;
  baseRimScale: number;
}

interface ModelInstance {
  model: PreparedModel;
  wrapper: THREE.Group;
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Map<string, THREE.AnimationAction>;
  activeSprite: string | null;
  activeAction: THREE.AnimationAction | null;
  activeClipT: number;
  /** Contour shells (src/game/cast-contour.ts); empty for models without the contour. */
  contour: ContourShell[];
  /** Contour shell meshes skipped when measuring model bounds (extrusion is added in world XY). */
  contourMeshes: Set<THREE.Object3D>;
  /** Rigid parts merged by material into single draw calls (`src/game/cast-merge.ts`). */
  mergedBatches: MergedBatch[];
  /** Nodes driven by `.scale` animation tracks, toggled `visible = false` when collapsed to zero. */
  scaleVisNodes: THREE.Object3D[];
  /** Cached `crate` pivot node for falling-crate tumble (null for non-crate models). */
  crateNode: THREE.Object3D | null;
  /** The stickman's eye parts (src/game/cast-face.ts); null for every other model. */
  face: FaceRig | null;
  clipPlane: THREE.Plane;
  materials: MaterialSlot[];
  appliedColor: number;
  appliedCrateId: number;
}

interface CachedFrameData {
  box: THREE.Box3;
  batches: CachedBatchFrame[];
}

const STICKMAN_ID = 'models/stickman';
const CRATE_ID = 'models/crate';
const SHIELD_BODY_COLOR = new THREE.Color(0xf4f6fa);
const SHIELD_FACE_COLOR = new THREE.Color(0xffffff);
const SHIELD_EMISSIVE = new THREE.Color(0x555c68);
const TEMP_COLOR = new THREE.Color();
const TEMP_NORMAL = new THREE.Vector3();
const TEMP_POINT = new THREE.Vector3();
const TEMP_EULER = new THREE.Euler();
/** The falling crate's tumble: set when it is posed, read again for its bounds. */
const TEMP_TUMBLE_QUAT = new THREE.Quaternion();
const TEMP_SAVED_QUAT = new THREE.Quaternion();
const TEMP_LOCAL_BOX = new THREE.Box3();
const TEMP_PREV_SCISSOR = new THREE.Vector4();
const TEMP_BODY_RECT: ScissorRect = { x: 0, y: 0, w: 0, h: 0 };
const TEMP_CLEAR_RECT: ScissorRect = { x: 0, y: 0, w: 0, h: 0 };
const TEMP_GLOW_PAIR: [GlowLight | null, GlowLight | null] = [null, null];

function setTargetScissor(target: THREE.WebGLRenderTarget, rect: ScissorRect) {
  target.scissor.set(rect.x, rect.y, rect.w, rect.h);
  target.scissorTest = true;
}

function resetTargetScissor(target: THREE.WebGLRenderTarget) {
  target.scissor.set(0, 0, target.width, target.height);
  target.scissorTest = false;
}

const compositeVertex = `
varying vec2 at;
void main() {
  at = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

// Exact Three.js NeutralToneMapping and sRGBTransferOETF, applied after un-premultiplying the
// MSAA-resolved linear HDR buffer so silhouette edges stay clean with zero dark halo.
const compositeFragment = `
uniform sampler2D map;
uniform float opacity;
uniform float exposure;
varying vec2 at;

vec3 neutralToneMapping(vec3 color) {
  const float StartCompression = 0.8 - 0.04;
  const float Desaturation = 0.15;
  color *= exposure;
  float x = min(color.r, min(color.g, color.b));
  float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  color -= offset;
  float peak = max(color.r, max(color.g, color.b));
  if (peak < StartCompression) return color;
  float d = 1.0 - StartCompression;
  float newPeak = 1.0 - d * d / (peak + d - StartCompression);
  color *= newPeak / peak;
  float g = 1.0 - 1.0 / (Desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3(newPeak), g);
}

vec3 linearToSRGB(vec3 c) {
  c = max(c, vec3(0.0));
  return mix(
    pow(c, vec3(0.41666)) * 1.055 - vec3(0.055),
    c * 12.92,
    vec3(lessThanEqual(c, vec3(0.0031308)))
  );
}

void main() {
  vec4 tex = texture2D(map, at);
  if (tex.a <= 0.0005) discard;
  vec3 linear = tex.rgb / tex.a;
  vec3 srgb = linearToSRGB(clamp(neutralToneMapping(linear), 0.0, 1.0));
  gl_FragColor = vec4(srgb, tex.a * opacity);
}
`;

/**
 * Environment map for the game's Stage: pale sunlit sky over warm grass/terracotta ground bounce
 * (so angled metal never reflects a dark navy void), with a soft round upper-right-front sun disc
 * that gives glossy jelly a single round highlight rather than a rectangular panel reflection.
 */
function createStageEnvironment() {
  const scene = new THREE.Scene();
  const sky = new THREE.SphereGeometry(40, 32, 16);
  const colors: number[] = [];
  const top = new THREE.Color(0.5, 0.68, 0.86);
  const horizon = new THREE.Color(0.84, 0.86, 0.84);
  const ground = new THREE.Color(0.48, 0.45, 0.36);
  const c = new THREE.Color();
  const y = sky.attributes.position!;
  for (let i = 0; i < y.count; i++) {
    const h = y.getY(i) / 40;
    if (h >= 0) c.lerpColors(horizon, top, Math.pow(h, 0.55));
    else c.lerpColors(horizon, ground, Math.pow(-h, 0.45));
    colors.push(c.r, c.g, c.b);
  }
  sky.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  scene.add(new THREE.Mesh(sky, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));

  const disc = (radius: number, at: [number, number, number], color: THREE.Color) => {
    const mesh = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 32),
      new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
    );
    mesh.position.set(...at);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };
  // Concentric round warm sun discs aligned with the key light direction (220, 380, 300) so the
  // key specular and environment reflection merge into one clean round highlight on glossy jelly.
  disc(5.0, [12.4, 21.5, 16.9], new THREE.Color(1.0, 0.96, 0.88).multiplyScalar(1.6));
  disc(2.6, [12.2, 21.1, 16.6], new THREE.Color(1.0, 0.98, 0.92).multiplyScalar(6.0));
  return scene;
}

const CAST_RIM_VERTEX_DECL_GLSL = /* glsl */ `
uniform vec4 uLightScale;
varying float vCastFlat;
`;

const CAST_METAL_VERTEX_DECL_GLSL = /* glsl */ `
varying vec3 vCastObjOffset;
`;

const CAST_METAL_VERTEX_BODY_GLSL = /* glsl */ `
#include <begin_vertex>
{
  vec3 castWorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
  vec3 castObjCenter = ( modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
  vCastObjOffset = castWorldPos - castObjCenter;
}
`;

const CAST_RIM_VERTEX_BODY_GLSL = /* glsl */ `
#include <begin_vertex>
{
  // Ratio of perpendicular height to horizontal scale |d / a| on the mesh's modelMatrix
  // (invariant to Z rotation and shear). Enabled only for jelly (uLightScale.w > 0.5) so a
  // flattened death puddle (|d/a| ~ 0.12) does not catch grazing sky mirror reflection and rim.
  if ( uLightScale.w > 0.5 ) {
    float castAxisW2 = max( dot( modelMatrix[0].xyz, modelMatrix[0].xyz ), 1e-4 );
    float castHeightRatio = length( cross( modelMatrix[0].xyz, modelMatrix[1].xyz ) ) / castAxisW2;
    vCastFlat = 1.0 - smoothstep( 0.22, 0.45, castHeightRatio );
  } else {
    vCastFlat = 0.0;
  }
}
`;

const CAST_RIM_FRAG_DECL_GLSL = /* glsl */ `
uniform vec3 uRimSunColor;
uniform vec3 uRimSkyColor;
uniform vec4 uRimParams;
uniform vec4 uLightScale;
uniform vec3 uCastSunDir;
uniform vec4 uCastKey;
uniform vec4 uCastSky;
uniform vec3 uCastSkyDir;
uniform sampler2D uCastShadeMap;
uniform vec4 uCastShadeAt;
uniform vec3 uCastShade;
uniform vec3 uCastPx;
uniform vec3 uCastGlowPos[ 2 ];
uniform vec3 uCastGlowColor[ 2 ];
uniform int uCastGlowCount;
uniform vec4 uCastBodyGlow;
uniform vec4 uCastAuraRim;
varying float vCastFlat;
`;

// The trees' shade on the Cast (src/game/light.ts, TREE_SHADE): how much of the sun reaches this
// fragment. It takes the sun's rim and the highlights, never the body's own light. castPx is the
// fragment on screen in game pixels (+Y down).
const CAST_SHADE_GLSL = /* glsl */ `
vec2 castPx = vec2( gl_FragCoord.x * uCastPx.x, uCastPx.z - gl_FragCoord.y * uCastPx.y );
float castSun = 1.0;
if ( uCastShade.x > 0.0 ) {
  vec2 castUv = vec2( castPx.x * uCastShadeAt.x + uCastShadeAt.y, castPx.y * uCastShadeAt.z + uCastShadeAt.w );
  if ( castUv.x >= 0.0 && castUv.x <= 1.0 && castUv.y >= 0.0 && castUv.y <= 1.0 ) {
    vec2 castTap = uCastShade.yz;
    float castCover = texture2D( uCastShadeMap, castUv, 2.5 ).a * 2.0
      + texture2D( uCastShadeMap, castUv + vec2( castTap.x, 0.0 ), 2.5 ).a
      + texture2D( uCastShadeMap, castUv - vec2( castTap.x, 0.0 ), 2.5 ).a
      + texture2D( uCastShadeMap, castUv + vec2( 0.0, castTap.y ), 2.5 ).a
      + texture2D( uCastShadeMap, castUv - vec2( 0.0, castTap.y ), 2.5 ).a;
    castSun = 1.0 - uCastShade.x * castCover / 6.0;
  }
}
`;

const CAST_METAL_FRAG_DECL_GLSL = /* glsl */ `
uniform vec4 uMetalParams;
uniform vec3 uMetalTint;
uniform float uCastGlint;
varying vec3 vCastObjOffset;
`;

const CAST_PHYSICAL_FLAT_GLSL = /* glsl */ `
#include <lights_physical_fragment>
if ( vCastFlat > 0.001 ) {
  #ifdef USE_CLEARCOAT
    material.clearcoat *= ( 1.0 - 0.98 * vCastFlat );
  #endif
  material.roughness = mix( material.roughness, 0.56, vCastFlat );
}
`;

const CAST_SUNLIGHT_GLSL = /* glsl */ `
#include <lights_fragment_end>
${CAST_SHADE_GLSL}
reflectedLight.directDiffuse *= uLightScale.x * mix(vec3(.22,.45,.78),vec3(1.),castSun);
reflectedLight.directSpecular *= uLightScale.y * castSun;
reflectedLight.indirectDiffuse *= uLightScale.z * mix(vec3(.62,.81,1.08),vec3(.86,.94,1.04),castSun) * uCastSky.rgb;
reflectedLight.indirectSpecular *= uCastSky.rgb;
// The directional light already fades at the horizon. Fade the custom glints and rim with it.
castSun *= uCastKey.w;
`;

const CAST_LIGHTS_END_GLSL = /* glsl */ `
${CAST_SUNLIGHT_GLSL}
if ( vCastFlat > 0.001 ) {
  reflectedLight.directSpecular *= ( 1.0 - 0.92 * vCastFlat );
  reflectedLight.indirectSpecular *= ( 1.0 - 0.98 * vCastFlat );
  reflectedLight.indirectDiffuse *= mix( 1.0, 0.52, vCastFlat );
  reflectedLight.directDiffuse *= mix( 1.0, 0.78, vCastFlat );
}
`;

// Stylized cartoony brushed metal reflection for the Skeleton's sword & shield and the saw wheel
// power-up: neutral cool-steel banded studio reflection on a smooth, subtly brushed base, paired
// with crisp hard-edged world-aligned diagonal cartoon glint bands and a clean darker contrast
// band across broad flat faces, plus X-balanced bevel specular glints so mirrored (facing-left)
// gear reads identically to facing-right gear without turning dark or blowing out.
const CAST_METAL_LIGHTS_END_GLSL = /* glsl */ `
${CAST_SUNLIGHT_GLSL}
{
  vec3 mN0 = normalize( geometryNormal );
  vec3 mV = normalize( geometryViewDir );

  // Subtle brushed texture modulation recovered from diffuseColor vs base diffuse (visible up
  // close, never noisy or blotchy at game scale).
  float mBaseLuma = max( dot( diffuse, vec3( 0.299, 0.587, 0.114 ) ), 1e-4 );
  float mTexLuma = dot( diffuseColor.rgb, vec3( 0.299, 0.587, 0.114 ) );
  float mBrushRaw = clamp( mTexLuma / mBaseLuma, 0.55, 1.35 );
  float mBrush = mix( 1.0, mBrushRaw / 0.72, 0.34 );

  // Smooth virtual curvature across flat camera-facing plates (saw disc, shield face, sword flats).
  vec2 mCurl = clamp( vCastObjOffset.xy / 64.0, -1.0, 1.0 ) * uMetalParams.w;
  vec3 mN = normalize( vec3( mN0.x + mCurl.x, mN0.y + mCurl.y, max( mN0.z, 0.14 ) ) );

  // Banded cartoon studio-reflection elevation: X-balanced with a small lean toward where the sun
  // is for this actor (uCastSunDir), so mirrored facing-left shields and blades keep the same crisp
  // steel read as facing-right, and the bright band shifts as the metal walks past the sun.
  float mElev = clamp( mN.y * 0.92 + mN.x * ( 0.05 + 0.22 * uCastSunDir.x * uCastKey.w ), -1.0, 1.0 );

  // Neutral cool-steel studio reflection bands (slight cool cast, never saturated blue).
  vec3 mHorizonDark = vec3( 0.27, 0.29, 0.33 );
  vec3 mGroundBounce = vec3( 0.50, 0.49, 0.47 );
  vec3 mSkyMid = vec3( 0.77, 0.80, 0.84 );
  vec3 mSkyBright = vec3( 1.08, 1.10, 1.12 );

  vec3 mLower = mix( mGroundBounce, mHorizonDark, smoothstep( -0.68, -0.06, mElev ) );
  vec3 mUpper = mix( mSkyMid, mSkyBright, smoothstep( 0.30, 0.70, mElev ) );
  vec3 mBandCol = mix( mLower, mUpper, smoothstep( -0.04, 0.14, mElev ) );

  // Clean crisp secondary highlight band on curved upper bevels and teeth.
  float mCrownBand = smoothstep( 0.26, 0.34, mElev ) * ( 1.0 - smoothstep( 0.44, 0.52, mElev ) );
  mBandCol += vec3( 0.24, 0.25, 0.27 ) * mCrownBand;

  // World/view-aligned diagonal cartoon glint bands + clean darker contrast band across broad flat
  // faces: stays anchored to the Stage's moving light while the saw wheel spins and lands
  // identically on both Skeleton facings.
  // The streaks mirror a world that stands still: they slide over the metal as it moves (uCastGlint).
  float mDiag = dot( vCastObjOffset.xy, normalize( vec2( 0.70, 0.71 ) ) );
  float mPhase = mod( mDiag + uCastGlint + 44.0, 88.0 ) - 44.0;
  float mFrontMask = smoothstep( 0.20, 0.62, max( mN0.z, 0.0 ) );

  // Clean darker steel reflection band on the lower-left side of the diagonal.
  float mDarkBand = smoothstep( -27.5, -24.5, mPhase ) * ( 1.0 - smoothstep( -10.5, -7.5, mPhase ) );
  // Bold primary diagonal cartoon highlight streak + crisp narrow parallel glint streak.
  float mMainStreak = smoothstep( 2.6, 4.4, mPhase ) * ( 1.0 - smoothstep( 15.2, 17.0, mPhase ) );
  float mThinStreak = smoothstep( 20.4, 21.8, mPhase ) * ( 1.0 - smoothstep( 25.0, 26.4, mPhase ) );
  // In the trees' shade the glints and the bevel sparks go nearly out; the steel body stays.
  float mGlint = clamp( mMainStreak * 0.86 + mThinStreak * 1.0, 0.0, 1.0 ) * mFrontMask * uMetalParams.y * castSun;
  float mDarkAmt = mDarkBand * mFrontMask * uMetalParams.y * uCastKey.w;

  // Dual X-balanced crisp specular glints on bevels, blade ridge, shield rim and saw teeth.
  vec3 mH1 = normalize( normalize( vec3( 0.34, 0.74, 0.58 ) ) + mV );
  vec3 mH2 = normalize( normalize( vec3( -0.34, 0.74, 0.58 ) ) + mV );
  float mSpec1 = pow( max( dot( mN0, mH1 ), 0.0 ), 36.0 ) * 0.90;
  float mSpec2 = pow( max( dot( mN0, mH2 ), 0.0 ), 34.0 ) * 0.84;
  float mSpec = ( mSpec1 + mSpec2 ) * uMetalParams.z * castSun;

  // Assemble smooth cool-steel body, clean darker band, crisp cartoon glint bands, and bevel glints.
  float mActive = clamp( uRimParams.w, 0.0, 1.0 );
  vec3 mSteelBody = uMetalTint * mBrush;
  vec3 mCartoonMetal = mBandCol * mSteelBody * uMetalParams.x * uCastSky.rgb;
  mCartoonMetal *= mix( 1.0, 0.62, mDarkAmt );
  mCartoonMetal += vec3( 0.86, 0.89, 0.93 ) * mGlint * mix( 0.88, 1.08, clamp( mBrushRaw / 0.72, 0.0, 1.0 ) );
  mCartoonMetal += vec3( 1.02, 1.02, 1.00 ) * mSpec;

  reflectedLight.indirectSpecular = mix( reflectedLight.indirectSpecular, mCartoonMetal, 0.90 * mActive );
}
`;

const CAST_RIM_FRAGMENT_GLSL = /* glsl */ `
{
  float castNdv = clamp( dot( geometryNormal, geometryViewDir ), 0.0, 1.0 );
  float castFresnel = pow( 1.0 - castNdv, uRimParams.x );
  float castSunMask = smoothstep( uRimParams.y, 0.80, dot( geometryNormal, uCastSunDir ) );
  float castSkyMask = smoothstep( uRimParams.z, 0.76, dot( geometryNormal, uCastSkyDir ) );
  float castRimMul = uRimParams.w * ( 1.0 - vCastFlat );
  vec3 castEdgeLight = uRimSunColor * uCastKey.rgb * castSunMask * castSun + uRimSkyColor * castSkyMask;
  // Soft skylight survives tree cover. Fresnel confines it to the edges of black rubber.
  castEdgeLight += vec3( .08, .19, .45 ) * uCastSky.w;
  outgoingLight += castEdgeLight * castFresnel * castRimMul;
  // Glow lights (a floating pick-up, the shielded player): a coloured rim on the side that faces
  // the light, and a little of the light on the surface itself. A thing without a rim (the eyes)
  // takes none.
  float castGlowOn = step( 0.001, uRimParams.w ) * ( 1.0 - vCastFlat );
  if ( uCastGlowCount > 0 && castGlowOn > 0.0 ) {
    for ( int i = 0; i < 2; i ++ ) {
      if ( i >= uCastGlowCount ) break;
      vec3 castGlow = uCastGlowPos[ i ];
      vec2 castTo = vec2( castGlow.x - castPx.x, castPx.y - castGlow.y );
      float castReach = 1.0 / ( 1.0 + 3.0 * dot( castTo, castTo ) / ( castGlow.z * castGlow.z ) );
      float castFace = dot( geometryNormal, normalize( vec3( castTo, castGlow.z * 0.45 ) ) );
      float castGlowRim = pow( 1.0 - castNdv, 2.0 ) * smoothstep( 0.0, 0.7, castFace );
      outgoingLight += uCastGlowColor[ i ] * castReach * castGlowOn
        * ( castGlowRim * 2.45 + (diffuseColor.rgb + .025) * max( castFace, 0.0 ) * .68 );
    }
  }
  // The Stickman's auras (cast-aura.ts). Immortal, he is a light: a white-hot core that keeps a
  // little of its shading, so the head stays round, going to the glow's colour at the edges, past
  // white (the tone mapping rolls it off). In the bonus, the flames' red catches his edges.
  if ( uCastBodyGlow.w > 0.0 ) {
    float castEdge = smoothstep( 0.2, 0.95, 1.0 - castNdv );
    vec3 castHot = vec3( 1.25 ) * ( 0.8 + 0.2 * castNdv ) + outgoingLight * 0.25;
    vec3 castGlowBody = mix( castHot, uCastBodyGlow.rgb * 1.7, castEdge );
    outgoingLight = mix( outgoingLight, castGlowBody, uCastBodyGlow.w * castGlowOn );
  }
  if ( uCastAuraRim.w > 0.0 )
    outgoingLight += uCastAuraRim.rgb * pow( 1.0 - castNdv, 1.8 ) * uCastAuraRim.w * castGlowOn;
}
#include <opaque_fragment>
`;

/**
 * Tunes GLB material response for the game's stage lighting and attaches the screen-space
 * (world-oriented) sun/sky Fresnel rim shader so turning a model never flips the light.
 */
function prepareCastMaterial(
  mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  modelId: string,
  isStickmanEye: boolean,
): { rimUniforms: RimUniforms; baseRimScale: number } {
  let sunColor = new THREE.Vector3(0.18, 0.14, 0.08);
  let skyColor = new THREE.Vector3(0.0, 0.0, 0.0);
  let fresnelPow = 2.6;
  let sunBias = 0.15;
  let skyBias = 0.4;
  let baseRimScale = 1.0;
  // (directDiffuse, directSpecular, indirectDiffuse, flatPuddleEnable)
  const lightScale = new THREE.Vector4(1.0, 1.0, 1.0, 0.0);
  // Stylized cartoon metal parameters for Skeleton sword/shield and saw wheel:
  // uMetalParams = (bandGain, sheenStrength, specBoost, virtualCurl); null for non-metal materials.
  let metalParams: THREE.Vector4 | null = null;
  let metalTint: THREE.Vector3 | null = null;
  const isStylizedMetalTarget =
    (modelId === 'models/skeleton' || modelId === 'models/powerup-wheel') &&
    (mat.name === 'steel' || mat.name === 'steelPanel' || mat.name === 'steelDark');

  if (isStickmanEye || mat.name === 'pupil') {
    baseRimScale = 0.0;
    mat.envMapIntensity = 0.25;
  } else if (isStylizedMetalTarget) {
    if (mat.name === 'steel') {
      // Bright neutral cool silver-steel: sword blade, shield bevelled rim, saw wheel teeth & rim rings.
      mat.color.setRGB(0.84, 0.87, 0.91);
      mat.metalness = 0.84;
      mat.roughness = 0.18;
      mat.envMapIntensity = 0.88;
      sunColor.set(0.46, 0.48, 0.51);
      skyColor.set(0.36, 0.39, 0.43);
      fresnelPow = 2.5;
      sunBias = 0.05;
      skyBias = 0.07;
      lightScale.set(0.16, 0.12, 0.7, 0.0);
      metalParams = new THREE.Vector4(0.84, 0.24, 0.78, 0.12);
      metalTint = new THREE.Vector3(0.7, 0.73, 0.77);
    } else if (mat.name === 'steelPanel') {
      // Smooth cool steel grey: shield recessed face and saw wheel disc / hub cap with bold glint bands.
      mat.color.setRGB(0.58, 0.61, 0.65);
      mat.metalness = 0.85;
      mat.roughness = 0.22;
      mat.envMapIntensity = 0.88;
      sunColor.set(0.28, 0.3, 0.33);
      skyColor.set(0.24, 0.26, 0.29);
      fresnelPow = 2.7;
      sunBias = 0.08;
      skyBias = 0.1;
      lightScale.set(0.12, 0.08, 0.7, 0.0);
      metalParams = new THREE.Vector4(0.78, 0.48, 0.45, 0.14);
      metalTint = new THREE.Vector3(0.48, 0.51, 0.55);
    } else {
      // steelDark: lustrous dark neutral gunmetal for sword crossguard/pommel, shield back & wheel hub collar.
      mat.color.setRGB(0.28, 0.3, 0.33);
      mat.metalness = 0.8;
      mat.roughness = 0.26;
      mat.envMapIntensity = 0.74;
      sunColor.set(0.36, 0.38, 0.41);
      skyColor.set(0.26, 0.28, 0.32);
      fresnelPow = 2.5;
      sunBias = 0.08;
      skyBias = 0.1;
      lightScale.set(0.2, 0.16, 0.68, 0.0);
      metalParams = new THREE.Vector4(0.56, 0.16, 0.62, 0.1);
      metalTint = new THREE.Vector3(0.26, 0.28, 0.31);
    }
  } else if (modelId.startsWith('models/powerup-')) {
    if (mat.name === 'powerupRed') {
      mat.color.setRGB(0.76, 0.035, 0.032);
      mat.roughness = 0.22;
      mat.envMapIntensity = 0.78;
      sunColor.set(0.55, 0.22, 0.14);
      skyColor.set(0.1, 0.06, 0.08);
      fresnelPow = 3.2;
      sunBias = 0.08;
      skyBias = 0.2;
    } else if (mat.name === 'powerupRedSide') {
      mat.color.setRGB(0.32, 0.012, 0.018);
      mat.roughness = 0.3;
      mat.envMapIntensity = 0.45;
      sunColor.set(0.28, 0.1, 0.08);
      fresnelPow = 3.0;
      sunBias = 0.15;
    } else if (mat.name === 'powerupIvory') {
      mat.color.setRGB(0.86, 0.8, 0.7);
      mat.roughness = 0.34;
      mat.envMapIntensity = 0.36;
      sunColor.set(0.22, 0.19, 0.12);
      fresnelPow = 2.8;
      sunBias = 0.16;
      lightScale.set(1.06, 1.0, 0.92, 0.0);
    } else if (mat.name === 'powerupWing') {
      mat.color.setRGB(0.86, 0.8, 0.7);
      mat.roughness = 0.48;
      mat.envMapIntensity = 0.18;
      sunColor.set(0.2, 0.17, 0.1);
      fresnelPow = 3.0;
      sunBias = 0.2;
      lightScale.set(1.14, 1.0, 0.68, 0.0);
    } else if (mat.name === 'powerupBezel') {
      mat.color.setRGB(0.038, 0.042, 0.052);
      mat.roughness = 0.38;
      mat.metalness = 0.14;
      mat.envMapIntensity = 0.45;
      sunColor.set(0.95, 0.82, 0.56);
      skyColor.set(0.12, 0.16, 0.22);
      fresnelPow = 2.6;
      sunBias = 0.08;
      skyBias = 0.22;
    } else if (mat.name === 'powerupSilver') {
      mat.color.setRGB(0.82, 0.84, 0.86);
      mat.roughness = 0.26;
      mat.metalness = 0.36;
      mat.envMapIntensity = 0.88;
      sunColor.set(0.3, 0.28, 0.24);
      fresnelPow = 2.8;
      sunBias = 0.12;
    } else if (mat.name === 'powerupWood') {
      mat.roughness = 0.62;
      mat.envMapIntensity = 0.42;
      sunColor.set(0.24, 0.16, 0.08);
      fresnelPow = 2.8;
      sunBias = 0.18;
    } else if (mat.name === 'steel') {
      mat.color.setRGB(0.56, 0.59, 0.63);
      mat.metalness = 0.42;
      mat.roughness = 0.32;
      mat.envMapIntensity = 0.92;
      sunColor.set(0.28, 0.27, 0.24);
      skyColor.set(0.12, 0.15, 0.18);
      fresnelPow = 2.8;
      sunBias = 0.1;
      skyBias = 0.2;
    } else if (mat.name === 'steelPanel') {
      mat.color.setRGB(0.32, 0.35, 0.39);
      mat.metalness = 0.52;
      mat.roughness = 0.44;
      mat.envMapIntensity = 0.86;
      sunColor.set(0.18, 0.18, 0.17);
      skyColor.set(0.1, 0.13, 0.16);
      fresnelPow = 3.0;
      sunBias = 0.14;
      skyBias = 0.22;
    } else if (mat.name === 'steelDark') {
      mat.color.setRGB(0.08, 0.09, 0.11);
      mat.metalness = 0.42;
      mat.roughness = 0.42;
      mat.envMapIntensity = 0.65;
      sunColor.set(0.3, 0.26, 0.2);
      fresnelPow = 2.8;
      sunBias = 0.14;
    } else {
      mat.envMapIntensity = 0.45;
    }
  } else if (mat.name === 'rubber' || mat.name === 'grip') {
    // Charcoal-black rubber: neutralize the GLB's slight blue bias so cores stay crisp black.
    // Thin limbs (stickman) get a bright warm sun-side edge; plump bodies (bean) keep a tight
    // thin warm rim with zero cool sky wash so they never turn pale grey.
    if (modelId === 'models/bean') {
      mat.color.setRGB(0.011, 0.011, 0.01);
      mat.roughness = 0.36;
      mat.envMapIntensity = 0.24;
      sunColor.set(0.85, 0.72, 0.46);
      skyColor.set(0.0, 0.0, 0.0);
      fresnelPow = 2.9;
      sunBias = 0.14;
    } else if (modelId === STICKMAN_ID) {
      mat.color.setRGB(0.012, 0.011, 0.009);
      mat.envMapIntensity = 0.28;
      sunColor.set(2.15, 1.68, 0.95);
      skyColor.set(0.0, 0.0, 0.0);
      fresnelPow = 1.92;
      sunBias = -0.02;
      skyBias = 0.2;
    } else {
      mat.color.setRGB(0.01, 0.01, 0.01);
      mat.roughness = Math.max(mat.roughness ?? 0.42, 0.44);
      mat.envMapIntensity = 0.2;
      sunColor.set(0.84, 0.72, 0.5);
      skyColor.set(0.0, 0.0, 0.0);
      fresnelPow = 2.9;
      sunBias = 0.14;
    }
  } else if (mat.name === 'jelly') {
    // Glossy cerulean jelly: sunlit cerulean body with a tight 1-2 px pale cyan silhouette rim
    // so emerging domes stay rich blue rather than washing out. Flat puddle detection (w=1) keeps
    // the squashed death puddle deep cerulean instead of catching grazing sky mirror reflection.
    mat.color.setRGB(0.036, 0.292, 0.595);
    mat.envMapIntensity = 0.72;
    sunColor.set(0.46, 0.6, 0.7);
    skyColor.set(0.3, 0.44, 0.54);
    fresnelPow = 4.2;
    sunBias = 0.04;
    skyBias = 0.1;
    lightScale.set(1.0, 1.0, 1.0, 1.0);
  } else if (mat.name === 'bone') {
    // Matte warm ivory bone lifted to match the concept skull luminance while keeping warm shadow fill.
    mat.color.setRGB(0.95, 0.87, 0.69);
    mat.envMapIntensity = 0.35;
    sunColor.set(0.18, 0.14, 0.08);
    fresnelPow = 3.0;
    sunBias = 0.22;
    lightScale.set(1.04, 1.0, 1.1, 0.0);
  } else if (mat.name === 'steelPanel') {
    // Recessed shield body: neutral satin gunmetal weighted toward broad X-symmetric IBL and
    // hemisphere fill (attenuated direct key) so right- and left-facing shields share the concept grey.
    mat.color.setRGB(0.255, 0.262, 0.274);
    mat.metalness = 0.62;
    mat.roughness = 0.66;
    mat.envMapIntensity = 1.09;
    sunColor.set(0.04, 0.04, 0.04);
    skyColor.set(0.04, 0.05, 0.06);
    fresnelPow = 3.2;
    sunBias = 0.22;
    skyBias = 0.22;
    lightScale.set(0.14, 0.12, 1.0, 0.0);
  } else if (mat.name === 'steel') {
    // Shield bevel and sword blade: crisp satin cool steel weighted toward X-symmetric IBL so
    // two-facet bevel shading reads cleanly both ways without a left-facing specular streak.
    mat.color.setRGB(0.49, 0.505, 0.52);
    mat.metalness = 0.34;
    mat.roughness = 0.62;
    mat.envMapIntensity = 0.86;
    sunColor.set(0.09, 0.09, 0.09);
    skyColor.set(0.08, 0.09, 0.09);
    fresnelPow = 3.2;
    sunBias = 0.15;
    skyBias = 0.2;
    lightScale.set(0.32, 0.08, 1.18, 0.0);
  } else if (mat.name === 'steelDark') {
    mat.color.setRGB(0.19, 0.205, 0.225);
    mat.metalness = 0.42;
    mat.roughness = 0.46;
    mat.envMapIntensity = 0.75;
    sunColor.set(0.18, 0.16, 0.13);
    fresnelPow = 2.8;
    sunBias = 0.15;
  } else if (mat.name === 'face') {
    // Stickman face: softer light-to-shade ratio lifting the lower-left shadow quarter while
    // keeping the lit upper-right quarter locked at ~225.
    mat.envMapIntensity = 0.46;
    sunColor.set(0.16, 0.14, 0.09);
    fresnelPow = 3.0;
    sunBias = 0.22;
    lightScale.set(0.68, 0.78, 1.3, 0.0);
  } else if (mat.name === 'wool') {
    // Sheep wool: lower ambient fill deepens the shaded undersides and lobe crevices while keeping
    // the sunlit upper fleece bright.
    mat.envMapIntensity = 0.14;
    sunColor.set(0.16, 0.14, 0.09);
    fresnelPow = 3.0;
    sunBias = 0.22;
    lightScale.set(1.16, 1.0, 0.8, 0.0);
  } else if (mat.name === 'eyeWhite') {
    // Matte light surfaces: warm-neutral ground bounce keeps shadow sides luminous without flattening form.
    mat.envMapIntensity = 0.28;
    sunColor.set(0.16, 0.14, 0.09);
    fresnelPow = 3.0;
    sunBias = 0.22;
  } else if (modelId === 'models/crate') {
    mat.envMapIntensity = 0.42;
    sunColor.set(0.24, 0.17, 0.08);
    fresnelPow = 2.6;
    sunBias = 0.14;
    lightScale.set(1.04, 1.0, 1.12, 0.0);
  } else {
    mat.envMapIntensity = 0.35;
  }

  const rimUniforms: RimUniforms = {
    uRimSunColor: { value: sunColor },
    uRimSkyColor: { value: skyColor },
    uRimParams: { value: new THREE.Vector4(fresnelPow, sunBias, skyBias, baseRimScale) },
    uLightScale: { value: lightScale },
  };
  // A material may already carry a shader of its own (the crate's wood, src/game/cast-crate.ts):
  // the rim is added after it, not in its place.
  const own = mat.onBeforeCompile;
  const ownKey = mat.customProgramCacheKey;
  const metalUniforms =
    metalParams && metalTint
      ? { uMetalParams: { value: metalParams }, uMetalTint: { value: metalTint } }
      : null;
  mat.customProgramCacheKey = () =>
    `${ownKey.call(mat)}|cast-rim-v4${metalUniforms ? '|stylized-metal-v2' : ''}`;
  mat.onBeforeCompile = (shader, renderer) => {
    own.call(mat, shader, renderer);
    shader.uniforms.uRimSunColor = rimUniforms.uRimSunColor;
    shader.uniforms.uRimSkyColor = rimUniforms.uRimSkyColor;
    shader.uniforms.uRimParams = rimUniforms.uRimParams;
    shader.uniforms.uLightScale = rimUniforms.uLightScale;
    Object.assign(shader.uniforms, castLight);
    if (metalUniforms) {
      shader.uniforms.uMetalParams = metalUniforms.uMetalParams;
      shader.uniforms.uMetalTint = metalUniforms.uMetalTint;
      shader.vertexShader =
        CAST_RIM_VERTEX_DECL_GLSL +
        CAST_METAL_VERTEX_DECL_GLSL +
        shader.vertexShader
          .replace('#include <begin_vertex>', CAST_METAL_VERTEX_BODY_GLSL)
          .replace('#include <begin_vertex>', CAST_RIM_VERTEX_BODY_GLSL);
      shader.fragmentShader =
        CAST_RIM_FRAG_DECL_GLSL +
        CAST_METAL_FRAG_DECL_GLSL +
        shader.fragmentShader
          .replace('#include <lights_physical_fragment>', CAST_PHYSICAL_FLAT_GLSL)
          .replace('#include <lights_fragment_end>', CAST_METAL_LIGHTS_END_GLSL)
          .replace('#include <opaque_fragment>', CAST_RIM_FRAGMENT_GLSL);
    } else {
      shader.vertexShader =
        CAST_RIM_VERTEX_DECL_GLSL +
        shader.vertexShader.replace('#include <begin_vertex>', CAST_RIM_VERTEX_BODY_GLSL);
      shader.fragmentShader =
        CAST_RIM_FRAG_DECL_GLSL +
        shader.fragmentShader
          .replace('#include <lights_physical_fragment>', CAST_PHYSICAL_FLAT_GLSL)
          .replace('#include <lights_fragment_end>', CAST_LIGHTS_END_GLSL)
          .replace('#include <opaque_fragment>', CAST_RIM_FRAGMENT_GLSL);
    }
  };
  mat.needsUpdate = true;
  return { rimUniforms, baseRimScale };
}

function disposeObjectTree(object: THREE.Object3D, disposeGeometry: boolean) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  object.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    // a cloned instance has its own skeleton, and with it its own bone texture
    if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) (mesh as THREE.SkinnedMesh).skeleton.dispose();
    if (disposeGeometry && mesh.geometry) geometries.add(mesh.geometry);
    for (const m of [mesh.material].flat()) if (m) materials.add(m);
  });
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
}

function patchSkeletonUploadDedup(skeleton: THREE.Skeleton) {
  let prevMatrices: Float32Array | null = null;
  const origUpdate = skeleton.update.bind(skeleton);
  skeleton.update = () => {
    origUpdate();
    const cur = skeleton.boneMatrices;
    if (!cur) return;
    let changed = !prevMatrices || prevMatrices.length !== cur.length;
    if (!changed) {
      for (let i = 0; i < cur.length; i++) {
        if (cur[i] !== prevMatrices![i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      if (!prevMatrices || prevMatrices.length !== cur.length) {
        prevMatrices = new Float32Array(cur.length);
      }
      prevMatrices.set(cur);
    } else if (skeleton.boneTexture) {
      skeleton.boneTexture.needsUpdate = false;
    }
  };
}

function cloneInstance(model: PreparedModel): ModelInstance {
  const wrapper = new THREE.Group();
  const root = SkeletonUtils.clone(model.template);
  wrapper.add(root);
  for (const name of model.matrixNodes) {
    const node = root.getObjectByName(name);
    if (node) node.matrixAutoUpdate = false;
  }
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const cloned = new Map<string, MaterialSlot>();
  const materials: MaterialSlot[] = [];

  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) {
      o.frustumCulled = false;
      patchSkeletonUploadDedup((o as THREE.SkinnedMesh).skeleton);
    }
    if (!mesh.isMesh) return;
    // The eyes have their own material, so that they stay dark when the shield whitens the body.
    const isStickmanEye = model.id === STICKMAN_ID && [mesh.material].flat().some((m) => m.name === 'eye');
    const remap = (src: THREE.Material): THREE.Material => {
      const key = `${src.uuid}:${isStickmanEye ? 'eye' : 'std'}`;
      const existing = cloned.get(key);
      if (existing) return existing.material;
      const mat = src.clone() as THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial;
      if (model.groundClip) {
        mat.clippingPlanes = [clipPlane];
        mat.clipShadows = true;
      }
      const { rimUniforms, baseRimScale } = prepareCastMaterial(mat, model.id, isStickmanEye);
      const slot: MaterialSlot = {
        material: mat,
        baseColor: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
        baseEmissive: mat.emissive ? mat.emissive.clone() : new THREE.Color(0x000000),
        baseEmissiveIntensity: mat.emissiveIntensity ?? 1,
        materialName: mat.name,
        isStickmanEye,
        rimUniforms,
        baseRimScale,
      };
      cloned.set(key, slot);
      materials.push(slot);
      return mat;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(remap) : remap(mesh.material);
  });
  const shade = CONTOUR_MODELS.get(model.id);
  const contour = shade === undefined ? [] : addContour(root, shade);
  const contourMeshes = new Set<THREE.Object3D>(contour.map((c) => c.mesh));
  const mergedBatches = mergeRigidParts(wrapper, root, contour, contourMeshes);
  const mergedNodes = new Set<THREE.Object3D>();
  for (const batch of mergedBatches) for (const part of batch.parts) mergedNodes.add(part.node);

  // Track every animated node driven by a `.scale` track (excluding merged holders which are
  // handled per-part in `snapshotMergedBatches`) so collapsed parts skip submission & bone uploads.
  const scaleVisSet = new Set<THREE.Object3D>();
  for (const anim of model.clips.values()) {
    for (const track of anim.clip.tracks) {
      if (!track.name.endsWith('.scale')) continue;
      const nodeName = track.name.slice(0, -6);
      const node = root.getObjectByName(nodeName);
      if (node && node.visible && !mergedNodes.has(node)) scaleVisSet.add(node);
    }
  }

  wrapper.visible = false;
  return {
    model,
    wrapper,
    root,
    mixer: new THREE.AnimationMixer(root),
    actions: new Map(),
    activeSprite: null,
    activeAction: null,
    activeClipT: -1,
    contour,
    contourMeshes,
    mergedBatches,
    scaleVisNodes: [...scaleVisSet],
    crateNode: model.id === CRATE_ID ? (root.getObjectByName('crate') ?? null) : null,
    face: model.id === STICKMAN_ID ? findFaceRig(root) : null,
    clipPlane,
    materials,
    appliedColor: -1,
    appliedCrateId: -1,
  };
}

function syncScaleVisibility(inst: ModelInstance) {
  const nodes = inst.scaleVisNodes;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const s = node.scale;
    node.visible = !(Math.abs(s.x) <= 0.002 && Math.abs(s.y) <= 0.002 && Math.abs(s.z) <= 0.002);
  }
}

function applyAppearance(inst: ModelInstance, color: number) {
  if (inst.appliedColor === color) return;
  inst.appliedColor = color;
  applyContourAppearance(inst.contour, color);

  const isStickman = inst.model.id === STICKMAN_ID;
  for (const slot of inst.materials) {
    const { material } = slot;
    if (!material.color) continue;
    if (isStickman) {
      if (color === 0) {
        // Normal black stickman: use the model's authored materials untouched.
        material.color.copy(slot.baseColor);
        if (material.emissive) {
          material.emissive.copy(slot.baseEmissive);
          material.emissiveIntensity = slot.baseEmissiveIntensity;
        }
        slot.rimUniforms.uRimParams.value.w = slot.baseRimScale;
      } else if (color === 0xffffff) {
        // Shield state: reads as the Original's glowing white stickman, keeping dark eyes readable.
        if (slot.isStickmanEye) {
          material.color.copy(slot.baseColor);
          if (material.emissive) {
            material.emissive.copy(slot.baseEmissive);
            material.emissiveIntensity = slot.baseEmissiveIntensity;
          }
          slot.rimUniforms.uRimParams.value.w = 0;
        } else {
          material.color.copy(slot.materialName === 'face' ? SHIELD_FACE_COLOR : SHIELD_BODY_COLOR);
          if (material.emissive) {
            material.emissive.copy(SHIELD_EMISSIVE);
            material.emissiveIntensity = 1;
          }
          slot.rimUniforms.uRimParams.value.w = 0.15;
        }
      } else {
        TEMP_COLOR.setHex(color);
        material.color.copy(TEMP_COLOR);
        if (material.emissive) {
          material.emissive.copy(slot.baseEmissive);
          material.emissiveIntensity = slot.baseEmissiveIntensity;
        }
        slot.rimUniforms.uRimParams.value.w = slot.baseRimScale;
      }
    } else if (color === 0xffffff) {
      material.color.copy(slot.baseColor);
      if (material.emissive) {
        material.emissive.copy(slot.baseEmissive);
        material.emissiveIntensity = slot.baseEmissiveIntensity;
      }
      slot.rimUniforms.uRimParams.value.w = slot.baseRimScale;
    } else {
      TEMP_COLOR.setHex(color);
      material.color.copy(slot.baseColor).multiply(TEMP_COLOR);
      if (material.emissive) {
        material.emissive.copy(slot.baseEmissive);
        material.emissiveIntensity = slot.baseEmissiveIntensity;
      }
      slot.rimUniforms.uRimParams.value.w = slot.baseRimScale;
    }
  }
}

/**
 * Precompile only visible subtrees: three.js `compile` traverses invisible nodes too, which would
 * compile programs the game never draws (such as the bean template's hidden ink spheres).
 */
function compileVisible(
  gl: THREE.WebGLRenderer,
  root: THREE.Object3D,
  camera: THREE.Camera,
  targetScene: THREE.Scene,
): Promise<THREE.Object3D> {
  const hidden: { node: THREE.Object3D; parent: THREE.Object3D }[] = [];
  const collectHidden = (o: THREE.Object3D) => {
    if (!o.visible) {
      if (o.parent) hidden.push({ node: o, parent: o.parent });
      return;
    }
    for (const child of o.children) collectHidden(child);
  };
  collectHidden(root);
  for (const { node, parent } of hidden) parent.remove(node);
  try {
    return gl.compileAsync(root, camera, targetScene);
  } finally {
    for (const { node, parent } of hidden) parent.add(node);
  }
}

/** Further than any model reaches from its origin, in game px at scale 1. */
const OFFSCREEN_REACH = 320;

export class CastRenderer {
  private scene = new THREE.Scene();
  // +X right, +Y up, +Z toward camera: game (x, y) maps to 3D (x, -y, 0).
  private camera = new THREE.OrthographicCamera(0, VIEW_WIDTH, 0, -HEIGHT, 1, 600);
  private castTarget: THREE.WebGLRenderTarget | null = null;
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private canvas: HTMLCanvasElement | null = null;
  /** The environment is baked into a render target, which a restored WebGL context comes back without. */
  private dropEnvironment = () => {
    this.envTarget?.dispose();
    this.envTarget = null;
    this.scene.environment = null;
  };
  private compositeScene = new THREE.Scene();
  private compositeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private compositeGeometry = new THREE.PlaneGeometry(2, 2);
  private compositeMaterial: THREE.ShaderMaterial;
  // The bean's death ink is lit as the living bean's rubber, so the bean keeps its shine as it bursts.
  private beanInk = new BeanInkRenderer((mat) => prepareCastMaterial(mat, 'models/bean', false));
  private aura = new CastAura();

  /** One shared instance per model (each actor is rendered alone, so no per-actor cloning needed). */
  private instances = new Map<string, ModelInstance>();
  private loops = new WeakMap<Actor, { sprite: string; frame: number; loop: number }>();
  /** Cached model-space 3D bounds & merged part matrices per stepped animation keyframe. */
  private frameData = new WeakMap<BakedAnimation, Map<number, CachedFrameData>>();
  /** Cached model-space 3D bounds & merged part matrices for rigid props (no animation clips). */
  private propData = new WeakMap<PreparedModel, CachedFrameData>();
  /** The light of the frame being drawn; null draws the Cast lit as the Stage is painted. */
  private light: CastLight | null = null;
  private key = new THREE.DirectionalLight(SUN.color, 3.42);
  private fill = new THREE.HemisphereLight(0xd8e8f4, 0x7c7b72, 0.5);
  private lastCameraRight = VIEW_WIDTH;

  constructor() {
    this.camera.position.set(0, 0, 300);

    // One directional light for both sun and moon keeps the jelly's round highlight single.
    this.key.position.set(220, 380, 300);
    this.scene.add(this.fill, this.key);
    this.beanInk.wrapper.visible = false;
    this.scene.add(this.beanInk.wrapper);
    this.scene.environmentIntensity = 0.62;
    this.scene.matrixWorldAutoUpdate = false;
    this.scene.updateMatrixWorld(true);

    this.compositeMaterial = new THREE.ShaderMaterial({
      vertexShader: compositeVertex,
      fragmentShader: compositeFragment,
      uniforms: {
        map: { value: null },
        opacity: { value: 1 },
        exposure: { value: 1 },
      },
      transparent: true,
      blending: THREE.NormalBlending,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const quad = new THREE.Mesh(this.compositeGeometry, this.compositeMaterial);
    quad.frustumCulled = false;
    this.compositeScene.add(quad);
    this.compositeScene.matrixWorldAutoUpdate = false;
    this.compositeScene.updateMatrixWorld(true);
  }

  private ensureGpu(gl: THREE.WebGLRenderer, width: number, height: number) {
    if (!this.envTarget) {
      const pmrem = new THREE.PMREMGenerator(gl);
      const source = createStageEnvironment();
      this.envTarget = pmrem.fromScene(source, 0.05);
      disposeObjectTree(source, true);
      pmrem.dispose();
      this.scene.environment = this.envTarget.texture;
      if (!this.canvas) {
        this.canvas = gl.domElement;
        this.canvas.addEventListener('webglcontextrestored', this.dropEnvironment);
      }
    }
    if (!this.castTarget) {
      const supportsHalfFloat =
        gl.extensions.has('EXT_color_buffer_float') || gl.extensions.has('EXT_color_buffer_half_float');
      const samples = gl.capabilities.isWebGL2 ? Math.min(4, gl.capabilities.maxSamples) : 0;
      this.castTarget = new THREE.WebGLRenderTarget(width, height, {
        type: supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        depthBuffer: true,
        stencilBuffer: false,
        // Depth is never read after an actor's pass; skipping resolve saves 4.1 MB VRAM,
        // removes 7,700+ depth blits and lets mobile tile GPUs discard MSAA buffers on-chip.
        resolveDepthBuffer: false,
        storeMultisampledDepthBuffer: false,
        storeMultisampledColorBuffer: false,
        samples,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
      });
      this.compositeMaterial.uniforms.map!.value = this.castTarget.texture;
    } else if (this.castTarget.width !== width || this.castTarget.height !== height) {
      this.castTarget.setSize(width, height);
    }
  }

  private loopOf(actor: Actor | null, sprite: string, pos: number): number {
    if (!actor) return 0;
    const prev = this.loops.get(actor);
    if (!prev || prev.sprite !== sprite) {
      this.loops.set(actor, { sprite, frame: pos, loop: 0 });
      return 0;
    }
    if (pos < prev.frame - 1e-6) prev.loop++;
    prev.frame = pos;
    return prev.loop;
  }

  private getInstance(model: PreparedModel): ModelInstance {
    let inst = this.instances.get(model.id);
    if (!inst) {
      inst = cloneInstance(model);
      this.scene.add(inst.wrapper);
      this.instances.set(model.id, inst);
    }
    return inst;
  }

  beginFrame(light: CastLight | null = null) {
    this.light = light;
    const u = castLight;
    const { night = 0, dusk = 0, noon = 0, strength = 1 } = light?.daylight ?? {};
    this.key.color.copy(SUN.color).lerp(NOON.color, noon).lerp(DUSK.color, dusk).lerp(MOON.color, night);
    this.key.intensity = (3.42 - 0.36 * noon - 0.58 * night) * strength;
    // Hand the light to the hemisphere as the disc sets, keeping faces bright at the handoff.
    this.fill.intensity = 0.5 + 0.12 * night + 1.25 * (1 - strength);
    u.uCastKey.value
      .copy(SUN.rim)
      .lerp(NOON.rim, noon)
      .lerp(DUSK.rim, dusk)
      .lerp(MOON.rim, night)
      .setW(strength);
    u.uCastSky.value.set(1, 1, 1, 0).lerp(DUSK_SKY, dusk).lerp(NIGHT_SKY, night);

    // Follow the key across the sky with the existing environment reflection and let sky fill
    // catch the opposite edge. Fade to the same neutral direction at both ends of each arc.
    const left = light ? 1 - THREE.MathUtils.smoothstep(light.daylight.x / light.width, 0.33, 0.67) : 0;
    const side = (1 - 2 * left) * strength;
    this.scene.environmentRotation.y = (side - 1) * Math.atan2(220, 300);
    u.uCastSkyDir.value.set(-0.62 * side, 0.75, 0.22).normalize();
    u.uCastShadeMap.value = light?.trees ?? null;
    if (light?.trees) {
      const at = treeShadeUv(light.viewX, light.width, 0, light.daylight);
      u.uCastShadeAt.value.set(at.ax, at.bx, at.ay, at.by);
      u.uCastShade.value.set(
        (1 - TREE_SHADE.keep) * strength,
        TREE_SHADE.soft * Math.SQRT2 * at.ax,
        TREE_SHADE.soft * Math.SQRT2 * -at.ay,
      );
    } else u.uCastShade.value.set(0, 0, 0);
  }

  /** Set the shared light uniforms for one actor at this place on screen, before it is drawn. */
  private lightActor(draw: CastDraw, logicalWidth: number, target: THREE.WebGLRenderTarget) {
    const u = castLight,
      light = this.light;
    u.uCastPx.value.set(logicalWidth / target.width, HEIGHT / target.height, HEIGHT);
    const aura = draw.aura;
    if (aura) {
      const ih = AURA.immortal.halo;
      const bm = AURA.bonus.mid;
      u.uCastBodyGlow.value.set(ih[0], ih[1], ih[2], clamp(aura.immortal, 0, 1) * 0.85);
      u.uCastAuraRim.value.set(bm[0], bm[1], bm[2], clamp(aura.bonus, 0, 1) * 1.4);
    } else {
      u.uCastBodyGlow.value.w = 0;
      u.uCastAuraRim.value.w = 0;
    }
    const glowCount = light ? glowLightsForInto(light.glow, draw.actor, draw.x, draw.y - 45, TEMP_GLOW_PAIR) : 0;
    u.uCastGlowCount.value = glowCount;
    for (let i = 0; i < glowCount; i++) {
      const l = TEMP_GLOW_PAIR[i]!;
      u.uCastGlowPos.value[i]!.set(l.x, l.y, l.radius);
      const c = l.color;
      u.uCastGlowColor.value[i]!.set(c[0], c[1], c[2]);
    }
    if (!light) {
      this.key.position.set(220, 380, 300);
      this.key.updateMatrixWorld();
      u.uCastSunDir.value.set(0.42, 0.86, 0.28).normalize();
      u.uCastGlint.value = 0;
      return;
    }
    // the light of the actor's middle: a thing of the Cast is small beside its distance to the sun
    sunDirectionInto(draw.x, draw.y - 45, light.width, light.daylight, u.uCastSunDir.value);
    // Keep a frontal component on the key so the face reads under a high sun.
    const direction = u.uCastSunDir.value;
    this.key.position.set(direction.x, direction.y, direction.z + 0.38);
    this.key.updateMatrixWorld();
    u.uCastGlint.value = glintSlide(draw.x, draw.y, light.width, light.daylight);
  }

  endFrame() {
    // Shared instances stay warm across frames; nothing to recycle.
  }

  private measureAndSnapshot(inst: ModelInstance): CachedFrameData {
    inst.wrapper.position.set(0, 0, 0);
    inst.wrapper.rotation.order = 'XYZ';
    inst.wrapper.rotation.set(0, 0, 0);
    inst.wrapper.scale.set(1, 1, 1);
    inst.wrapper.updateMatrixWorld(true);
    const box = measureModelBounds(inst.root, inst.contourMeshes);
    if (inst.mergedBatches.length > 0) unionMergedBounds(inst.mergedBatches, inst.root, box);
    if (inst.face && !box.isEmpty()) box.expandByScalar(FACE_SLACK);
    const batches =
      inst.mergedBatches.length > 0 ? snapshotMergedBatches(inst.mergedBatches, inst.wrapper, inst.root) : [];
    return { box, batches };
  }

  private frameDataFor(inst: ModelInstance, anim: BakedAnimation | null, time: number): CachedFrameData {
    if (anim) {
      let byTime = this.frameData.get(anim);
      if (!byTime) {
        byTime = new Map();
        this.frameData.set(anim, byTime);
      }
      let data = byTime.get(time);
      if (!data) {
        data = this.measureAndSnapshot(inst);
        byTime.set(time, data);
      }
      return data;
    }
    let data = this.propData.get(inst.model);
    if (!data) {
      data = this.measureAndSnapshot(inst);
      this.propData.set(inst.model, data);
    }
    return data;
  }

  private syncCamera(logicalWidth: number) {
    if (this.lastCameraRight !== logicalWidth) {
      this.lastCameraRight = logicalWidth;
      this.camera.right = logicalWidth;
      this.camera.updateProjectionMatrix();
    }
  }

  private compositeScissored(
    gl: THREE.WebGLRenderer,
    worldTarget: THREE.WebGLRenderTarget,
    rect: ScissorRect,
    alpha: number,
  ) {
    this.compositeMaterial.uniforms.opacity!.value = alpha;
    TEMP_PREV_SCISSOR.copy(worldTarget.scissor);
    const prevScissorTest = worldTarget.scissorTest;
    setTargetScissor(worldTarget, rect);
    gl.setRenderTarget(worldTarget);
    gl.render(this.compositeScene, this.compositeCamera);
    worldTarget.scissor.copy(TEMP_PREV_SCISSOR);
    worldTarget.scissorTest = prevScissorTest;
    gl.setRenderTarget(worldTarget);
  }

  renderActor(
    gl: THREE.WebGLRenderer,
    library: CastLibrary,
    draw: CastDraw,
    logicalWidth: number,
    worldTarget: THREE.WebGLRenderTarget,
  ) {
    const entry = library.bySprite.get(draw.sprite);
    if (!entry) return;
    const alpha = clamp(draw.alpha, 0, 1);
    if (alpha <= 0 || draw.sx === 0 || draw.sy === 0) return;

    const { model, anim } = entry;
    // Sample the baked rig clip at the sprite's whole frame and loop count so 3D stays on the 2D pose.
    // The loop is counted for an actor that is not drawn too, so it comes back on the right one.
    const pos = anim ? Math.max(0, draw.frame) % anim.count : 0;
    const loop = anim ? this.loopOf(draw.loopSource, draw.sprite, pos) : 0;

    // An actor far off the screen (a sheepball kicked away) is not posed at all. One nearer the
    // edge is posed, and skipped below when its scissor rectangle is empty.
    const reach = OFFSCREEN_REACH * Math.max(Math.abs(draw.sx), Math.abs(draw.sy));
    if (draw.x < -reach || draw.x > logicalWidth + reach || draw.y < -reach || draw.y > HEIGHT + reach)
      return;

    this.ensureGpu(gl, worldTarget.width, worldTarget.height);
    const target = this.castTarget!;

    // Bean death (`s_bean_die`): render the procedural two-sphere ink field through the 3D
    // smooth-union metaball shader so the spheres merge, neck and disintegrate in the bean's rubber.
    if (draw.sprite === 's_bean_die') {
      const steppedFrame = Math.floor(pos);
      if (
        !this.beanInk.prepare(
          steppedFrame,
          draw.x,
          draw.y,
          draw.sx,
          draw.sy,
          draw.angle,
          draw.color,
          draw.beanFlight,
        )
      )
        return;
      const bodyRect = projectBoundsToScissor(
        this.beanInk.getBounds(TEMP_LOCAL_BOX),
        this.beanInk.wrapper.matrixWorld,
        logicalWidth,
        HEIGHT,
        target.width,
        target.height,
        0,
        RASTER_MARGIN_PX,
        TEMP_BODY_RECT,
      );
      if (isEmptyRect(bodyRect)) return;
      this.lightActor(draw, logicalWidth, target);
      const clearRect = expandRect(bodyRect, 1, 1, 1, 1, target.width, target.height, TEMP_CLEAR_RECT);
      this.syncCamera(logicalWidth);
      this.beanInk.wrapper.visible = true;
      setTargetScissor(target, clearRect);
      gl.setRenderTarget(target);
      gl.setClearColor(0x000000, 0);
      gl.clear(true, true, false);
      gl.render(this.scene, this.camera);
      this.beanInk.wrapper.visible = false;
      resetTargetScissor(target);
      this.compositeScissored(gl, worldTarget, bodyRect, alpha);
      return;
    }

    const inst = this.getInstance(model);
    let clipT = 0;
    if (anim) {
      clipT = steppedClipTime(anim, pos, loop);
      if (inst.activeSprite !== draw.sprite || inst.activeClipT !== clipT) {
        if (inst.activeSprite !== draw.sprite) {
          inst.activeAction?.stop();
          let action = inst.actions.get(draw.sprite);
          if (!action) {
            action = inst.mixer.clipAction(anim.clip);
            inst.actions.set(draw.sprite, action);
          }
          action.reset().play();
          inst.activeAction = action;
          inst.activeSprite = draw.sprite;
        }
        inst.activeAction!.time = clipT;
        inst.mixer.update(0);
        inst.activeClipT = clipT;
        syncScaleVisibility(inst);
      }
    }

    // Measure/fetch untumbled model-space bounds & merged part matrices before applying face gaze or crate tumble.
    const data = this.frameDataFor(inst, anim, clipT);
    const localBox = data.box;

    // The stickman's eyes take the expression, and the face ball turns with his gaze. The mixer
    // owns the face's turn, so it is given back after the draw.
    if (inst.face) applyFace(inst.face, draw.face ?? REST_FACE);

    // A crate dropping from the sky holds frame 0 while vy > 0; add a smooth, deterministic 3D
    // tumble driven solely by altitude and actor id, easing to 0 before impact so landing never pops.
    // Restore the mixer's quaternion after rendering so paused/held frames never accumulate tumble
    // across Three.js PropertyMixer cache hits.
    let tumbledCrate: THREE.Object3D | null = null;
    if (model.id === CRATE_ID) {
      const crateId = draw.actor?.id ?? 0;
      if (inst.appliedCrateId !== crateId) {
        inst.appliedCrateId = crateId;
        for (const slot of inst.materials) {
          if (slot.material instanceof CrateWoodMaterial) slot.material.setVariantForActor(crateId);
        }
      }
      if (draw.actor && !draw.actor.kicked && draw.actor.vy > 0 && draw.y < GROUND) {
        const crateNode = inst.crateNode;
        if (crateNode) {
          tumbledCrate = crateNode;
          TEMP_SAVED_QUAT.copy(crateNode.quaternion);
          const fallT = clamp((GROUND - draw.y) / GROUND, 0, 1);
          const ease = fallT * fallT;
          const phase = (draw.actor.id * 2.3999632) % (Math.PI * 2);
          const tumbleYaw = Math.sin(fallT * Math.PI * 1.5 + phase) * 0.2 * ease;
          const tumblePitch = Math.cos(fallT * Math.PI * 1.2 + phase * 0.7) * 0.1 * ease;
          TEMP_EULER.set(tumblePitch, tumbleYaw, 0, 'XYZ');
          TEMP_TUMBLE_QUAT.setFromEuler(TEMP_EULER);
          crateNode.quaternion.premultiply(TEMP_TUMBLE_QUAT);
        }
      }
    }

    // Place in 3D space (+X right, +Y up, +Z toward camera).
    const rad = (draw.angle * Math.PI) / 180;
    const zScale = (Math.abs(draw.sx) + Math.abs(draw.sy)) / 2;
    inst.wrapper.position.set(draw.x, -draw.y, 0);
    if (model.prop) {
      const { pitch, yaw } = model.prop.pose(draw.actor, draw.tick ?? 0);
      inst.wrapper.rotation.order = 'YXZ';
      inst.wrapper.rotation.set(pitch, yaw, rad);
    } else {
      inst.wrapper.rotation.order = 'XYZ';
      inst.wrapper.rotation.set(0, 0, rad);
    }
    inst.wrapper.scale.set(draw.sx, draw.sy, zScale);
    inst.wrapper.updateMatrixWorld(true);

    // Project the posed 3D bounds to render-target pixels; skip draws wholly outside the viewport.
    const drawBox = tumbledCrate
      ? rotateBoxAround(localBox, tumbledCrate.position, TEMP_TUMBLE_QUAT, TEMP_LOCAL_BOX)
      : localBox;
    const worldMargin = inst.contour.length > 0 ? CONTOUR_PX : 0;
    const bodyRect = projectBoundsToScissor(
      drawBox,
      inst.wrapper.matrixWorld,
      logicalWidth,
      HEIGHT,
      target.width,
      target.height,
      worldMargin,
      RASTER_MARGIN_PX,
      TEMP_BODY_RECT,
    );
    if (isEmptyRect(bodyRect)) {
      if (tumbledCrate) tumbledCrate.quaternion.copy(TEMP_SAVED_QUAT);
      if (inst.face) releaseFace(inst.face);
      return;
    }
    if (inst.mergedBatches.length > 0) {
      const edgeClipped =
        bodyRect.x <= 0 ||
        bodyRect.x + bodyRect.w >= target.width ||
        bodyRect.y <= 0 ||
        bodyRect.y + bodyRect.h >= target.height;
      applyMergedFrame(
        inst.mergedBatches,
        data.batches,
        inst.wrapper.matrixWorld,
        logicalWidth,
        HEIGHT,
        edgeClipped,
      );
    }

    this.lightActor(draw, logicalWidth, target);

    // The aura's blurs read the whole target and reach far beyond the body, so the one actor that
    // carries an aura keeps full-screen passes.
    const hasAura = !!draw.aura && (draw.aura.immortal > 0 || draw.aura.bonus > 0);
    const clearRect = expandRect(bodyRect, 1, 1, 1, 1, target.width, target.height, TEMP_CLEAR_RECT);

    // Move the ground clipping plane with the actor (used by the octopus).
    if (model.groundClip) {
      const s = Math.sign(draw.sy) || 1;
      TEMP_NORMAL.set(-Math.sin(rad) * s, Math.cos(rad) * s, 0);
      TEMP_POINT.set(draw.x, -draw.y, 0);
      inst.clipPlane.setFromNormalAndCoplanarPoint(TEMP_NORMAL, TEMP_POINT);
    }

    applyAppearance(inst, draw.color);
    this.syncCamera(logicalWidth);

    // Render this actor alone into the MSAA HDR target (exact self-occlusion, zero interpenetration).
    // Scissoring `target` limits the clear, mesh draw, and WebGL 2 MSAA resolve (`blitFramebuffer`).
    inst.wrapper.visible = true;
    if (!hasAura) setTargetScissor(target, clearRect);
    gl.setRenderTarget(target);
    gl.setClearColor(0x000000, 0);
    gl.clear(true, true, false);
    gl.render(this.scene, this.camera);
    inst.wrapper.visible = false;
    resetTargetScissor(target);
    if (tumbledCrate) tumbledCrate.quaternion.copy(TEMP_SAVED_QUAT);
    if (inst.face) releaseFace(inst.face);

    // The aura goes behind him, before he is laid over it.
    if (hasAura) this.aura.render(gl, target, worldTarget, draw.aura!, logicalWidth, HEIGHT);

    // Composite onto worldTarget with NeutralToneMapping, linear -> sRGB, and actor alpha.
    this.compositeScissored(gl, worldTarget, bodyRect, alpha);
  }

  /**
   * Incremental warm-up steps for every Cast shader program: stage PMREM + castTarget + composite,
   * bean death ink, Stickman auras, and one step per loaded model (keeping each shared instance
   * ready for reuse).
   */
  warmupSteps(
    gl: THREE.WebGLRenderer,
    library: CastLibrary,
    worldTarget: THREE.WebGLRenderTarget,
  ): (() => Promise<unknown>[])[] {
    const steps: (() => Promise<unknown>[])[] = [
      () => {
        this.ensureGpu(gl, worldTarget.width, worldTarget.height);
        gl.setRenderTarget(worldTarget);
        return [gl.compileAsync(this.compositeScene, this.compositeCamera)];
      },
      () => {
        this.ensureGpu(gl, worldTarget.width, worldTarget.height);
        gl.localClippingEnabled = true;
        gl.setRenderTarget(this.castTarget);
        this.beanInk.wrapper.visible = true;
        try {
          return [compileVisible(gl, this.beanInk.wrapper, this.camera, this.scene)];
        } finally {
          this.beanInk.wrapper.visible = false;
        }
      },
      () => this.aura.warmup(gl, worldTarget),
    ];
    for (const model of library.models.values()) {
      if (CONTOUR_MODELS.has(model.id)) {
        steps.push(() => {
          this.getInstance(model);
          return [];
        });
      }
      steps.push(() => {
        this.ensureGpu(gl, worldTarget.width, worldTarget.height);
        const inst = this.getInstance(model);
        gl.localClippingEnabled = true;
        gl.setRenderTarget(this.castTarget);
        inst.wrapper.visible = true;
        try {
          return [compileVisible(gl, inst.wrapper, this.camera, this.scene)];
        } finally {
          inst.wrapper.visible = false;
        }
      });
    }
    return steps;
  }

  dispose() {
    for (const inst of this.instances.values()) {
      disposeMergedBatches(inst.mergedBatches);
      disposeObjectTree(inst.wrapper, false);
    }
    this.instances.clear();
    this.castTarget?.dispose();
    this.castTarget = null;
    this.canvas?.removeEventListener('webglcontextrestored', this.dropEnvironment);
    this.canvas = null;
    this.dropEnvironment();
    this.compositeGeometry.dispose();
    this.compositeMaterial.dispose();
    this.beanInk.dispose();
    this.aura.dispose();
  }
}
