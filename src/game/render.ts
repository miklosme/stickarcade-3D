import * as THREE from 'three';
import { HZ, assets, GROUND, HEIGHT, VIEW_WIDTH, clamp } from './assets';
import type { Region } from './types';
import { Game, type Actor } from './engine';
import type { TutorialVariant } from './input-device';
import {
  SHADOW,
  BUSHES_RATE,
  stage,
  stageBack,
  stageGround,
  stageNames,
  WHEEL_FLAT,
  STAGE_NORMAL,
  type StageDraw,
} from './stage';
import { afternoonLight, DAY_CYCLE, daylightAt, runHour, SkyClock, type Daylight } from './daylight';
import { surfaceShader } from './light-surface';
import {
  treeShadeUv,
  MAX_GLOW_LIGHTS,
  type GlowLight,
  glowLights,
  playerAura,
  sunAt,
  TREE_SHADE,
  treeShade,
} from './light';
import { LightRenderer } from './light-render';
import { beanDeathFlightOf } from '../anim/bean';
import { CastRenderer, type CastDraw, type CastLibrary } from './cast';
import { deathFace, FaceDirector, staged as stagedFaces, type FacePose } from './face';
import { PlankVariantTracker } from './cast-crate';
import { ShadowRenderer } from './shadow';
import { isSmokeSprite, SmokeRenderer } from './smoke';
import { isMudSprite, MudSplashRenderer } from './mud';
import { STICK_REACH, stickFrameKey, type StickFrame } from './stick';
import logo from './logo.json';
import artManifest from './art.json';
import uiManifest from './ui.json';
import overlaysManifest from './overlays.json';

interface ArtPage {
  file: string;
  w: number;
  h: number;
  /** The page's normal map: the same layout, for the frames that are `lit` (ART.md). */
  normal?: string;
}
interface ArtFrame {
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  dw: number;
  dh: number;
  ox: number;
  oy: number;
  /** The frame has a normal map: its edges take the sun's light (the batch's lit material). */
  lit?: boolean;
}
export const art = artManifest as {
  scale: number;
  pages: ArtPage[];
  sprites: Record<string, ArtFrame[]>;
};
interface UiGlyph extends ArtFrame {
  shift: number;
}
interface UiFont {
  height: number;
  glyphs: Record<string, UiGlyph>;
}
export const ui = uiManifest as {
  scale: number;
  pages: ArtPage[];
  sprites: Record<string, ArtFrame[]>;
  fonts?: Record<string, UiFont>;
};
export const overlays = overlaysManifest as {
  pages: ArtPage[];
  sprites: Record<string, ArtFrame[]>;
};
/** CSS background slice metrics for drawing a packed remade UI sprite frame inside an HTML element. */
export function uiSpriteStyle(sprite: string, frame: number, scale: number) {
  const f = ui.sprites[sprite]?.[frame];
  if (!f) return null;
  const page = ui.pages[f.page];
  if (!page) return null;
  const width = f.dw * scale;
  const height = f.dh * scale;
  const sx = width / f.w;
  const sy = height / f.h;
  return {
    file: page.file,
    width,
    height,
    backgroundSize: `${page.w * sx}px ${page.h * sy}px`,
    backgroundPosition: `${-f.x * sx}px ${-f.y * sy}px`,
  };
}
const extraPages: ArtPage[] = [...art.pages, ...ui.pages, ...overlays.pages];
const UI_PAGE_OFFSET = art.pages.length;
const OVERLAY_PAGE_OFFSET = art.pages.length + ui.pages.length;

// The batch's base textures (material 0): the Original's atlas pages, then the painted Stage's
// layers (stage.ts), then the logo (logo.json, built by scripts/logo-build.ts). New-style 2D
// sprite art (art.json, built by scripts/art-build.ts), remade 2D UI art (ui.json, built by
// scripts/ui-build.ts), and the packed 4-overlay gradient sheet (overlays.json) are bound to
// separate materials of at most 16 textures each, drawn in order through BufferGeometry groups.
const LOGO_PAGE = assets.pages.length + stageNames.length;
const TEXTURES = LOGO_PAGE + 1;
const MAX_ART_TEXTURES = 16;
/** No Original atlas page is loaded up front: the four overlays live on `overlays.webp`, and all
 *  six Original 2048px pages load lazily only when 2D reference mode or Cast fallback needs them. */
export const EAGER_ORIGINAL_PAGE = -1;
/** Loads an Original atlas page (`assets.pages[page]`) on demand. */
export type OriginalPageLoader = (page: number) => Promise<THREE.Texture>;

/**
 * The colour pictures only the lit material draws, loaded after the art and UI pages: the wheel
 * with the hub's painted highlight taken out (stage.ts, WHEEL_FLAT).
 */
export const litColourPages = [WHEEL_FLAT];
const LIT_COLOUR = TEXTURES + extraPages.length;
const litArtPages = art.pages.flatMap((p, i) => (p.normal ? [TEXTURES + i] : []));
export const normalPages = [STAGE_NORMAL, ...art.pages.flatMap((p) => (p.normal ? [p.normal] : []))];

const vertexShader = `
attribute float page;
attribute vec4 tint;
varying vec2 texcoord;
varying float texpage;
varying vec4 color;
void main(){ texcoord=uv; texpage=page; color=tint; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }
`;
const shadowShader = `
// the shadow one Stage layer casts on another (stage.ts, StageDraw.shadow)
uniform float shadowOn;   // the page that takes the shadow, -1 for none
uniform float shadowFrom; // the page that casts it
uniform mat3 shadowAt;    // from the taking picture's coordinates to the casting picture's
uniform vec2 shadowStep;  // the distance between two blur taps, in the casting picture's coordinates
uniform float shadowBias; // the mip level a tap reads, so the taps blend into each other
uniform vec3 shadowTint;
// the rows of the taking picture (0 at its top, 1 at its bottom) between which the shadow fades,
// and the share of itself it keeps below them
uniform vec3 shadowFade;
float coverage(){
  if(abs(texpage-shadowOn)<.5){
    vec2 at=(shadowAt*vec3(texcoord.x,1.-texcoord.y,1.)).xy;
    float keep=mix(1.,shadowFade.z,smoothstep(shadowFade.x,shadowFade.y,1.-texcoord.y));
    #ifdef TREE_MAP
    // The projected crown is broad enough to filter on a coarser mip. Four
    // bilinear taps there approximate the nine-tap blur used by the Wheel.
    if(abs(shadowFrom-TREE_PAGE)<.5){
      vec2 uv=vec2(at.x,1.-at.y);
      vec2 d=.54*shadowStep;
      float lod=shadowBias+1.;
      return .25*keep*(textureLod(TREE_MAP,uv+d,lod).a+textureLod(TREE_MAP,uv-d,lod).a+
        textureLod(TREE_MAP,uv+vec2(d.x,-d.y),lod).a+textureLod(TREE_MAP,uv+vec2(-d.x,d.y),lod).a);
    }
    #endif
    float cover=0.;
    for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){
      vec2 tap=at+vec2(float(i),float(j))*shadowStep;
      vec2 inside=step(vec2(0.),tap)*step(tap,vec2(1.));
      cover+=page(shadowFrom,vec2(tap.x,1.-tap.y),shadowBias).a*inside.x*inside.y*(2.-abs(float(i)))*(2.-abs(float(j)));
    }
    return cover/16.*keep;
  }
  return 0.;
}
`;
const fragmentShader = `
uniform sampler2D atlas[${TEXTURES}];
// draw only the pictures' shapes, in black: the sun's occluders (light-render.ts)
uniform float silhouette;
varying vec2 texcoord;
varying float texpage;
varying vec4 color;
vec4 page(float p,vec2 at,float bias){
  ${Array.from({ length: TEXTURES }, (_, i) => `${i ? 'else ' : ''}if(p > ${i - 0.5} && p < ${i + 0.5}) return texture2D(atlas[${i}],at,bias);`).join('\n  ')}
  return vec4(1.);
}
${shadowShader}
void main(){
  vec4 pixel=page(texpage,texcoord,0.);
  pixel.rgb*=mix(vec3(1.),shadowTint,coverage());
  if(silhouette>.5) pixel.rgb=vec3(0.);
  gl_FragColor=pixel*color;
}
`;
function artFragmentShader(count: number) {
  return `
uniform sampler2D atlas[${count}];
varying vec2 texcoord;
varying float texpage;
varying vec4 color;
vec4 page(float p,vec2 at){
  ${Array.from({ length: count }, (_, i) => `${i ? 'else ' : ''}if(p > ${i - 0.5} && p < ${i + 0.5}) return texture2D(atlas[${i}],at,-0.85);`).join('\n  ')}
  return vec4(1.);
}
void main(){
  gl_FragColor=page(texpage,texcoord)*color;
}
`;
}
const litShader = surfaceShader(assets.pages.length, litArtPages, shadowShader);
// One ordered triangle stream preserves GM draw order while batching every atlas.
export class Batch {
  /** When true, `sprite()` and `'digits'` text always draw the Original's art (2D reference mode). */
  original = false;
  /** When true, `sprite()` also resolves remade UI sprites from `src/game/ui.json` (used by `uiBatch`). */
  useUI = false;
  /** When true, the pictures that have a normal map are drawn lit on their edges by the sun. */
  lit = false;
  /** The lit material's place among the materials, or -1 when the normal maps are not loaded. */
  private litMaterial = -1;
  private onPageNeeded?: (page: number) => void;
  geometry = new THREE.BufferGeometry();
  material: THREE.ShaderMaterial;
  private materials: THREE.ShaderMaterial[];
  mesh: THREE.Mesh;
  capacity: number;
  count = 0;
  private groupMaterial = -1;
  private groupStart = 0;
  private allGroups: THREE.GeometryGroup[] = [];
  private segmentGroups: THREE.GeometryGroup[] = [];
  position: Float32Array;
  uv: Float32Array;
  page: Float32Array;
  tint: Float32Array;
  private posAttr: THREE.BufferAttribute;
  private uvAttr: THREE.BufferAttribute;
  private pageAttr: THREE.BufferAttribute;
  private tintAttr: THREE.BufferAttribute;
  constructor(
    textures: THREE.Texture[],
    onPageNeeded?: (page: number) => void,
    options?: { maxQuads?: number; needArt?: boolean; needLit?: boolean },
  ) {
    this.onPageNeeded = onPageNeeded;
    this.capacity = (options?.maxQuads ?? 1024) * 6;
    this.position = new Float32Array(this.capacity * 3);
    this.uv = new Float32Array(this.capacity * 2);
    this.page = new Float32Array(this.capacity);
    this.tint = new Float32Array(this.capacity * 4);
    this.posAttr = new THREE.BufferAttribute(this.position, 3).setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage);
    this.pageAttr = new THREE.BufferAttribute(this.page, 1).setUsage(THREE.DynamicDrawUsage);
    this.tintAttr = new THREE.BufferAttribute(this.tint, 4).setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('uv', this.uvAttr);
    this.geometry.setAttribute('page', this.pageAttr);
    this.geometry.setAttribute('tint', this.tintAttr);
    this.material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        atlas: { value: textures.slice(0, TEXTURES) },
        shadowOn: { value: -1 },
        shadowFrom: { value: -1 },
        shadowAt: { value: new THREE.Matrix3() },
        shadowStep: { value: new THREE.Vector2() },
        shadowBias: { value: 0 },
        shadowTint: { value: new THREE.Vector3(...SHADOW.tint) },
        shadowFade: { value: new THREE.Vector3(2, 3, 1) },
        silhouette: { value: 0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.materials = [this.material];
    const extraEnd = TEXTURES + extraPages.length;
    if (options?.needArt !== false) {
      for (let i = TEXTURES; i < Math.min(textures.length, extraEnd); i += MAX_ART_TEXTURES) {
        const chunk = textures.slice(i, Math.min(i + MAX_ART_TEXTURES, extraEnd));
        this.materials.push(
          new THREE.ShaderMaterial({
            vertexShader,
            fragmentShader: artFragmentShader(chunk.length),
            uniforms: { atlas: { value: chunk } },
            transparent: true,
            depthTest: false,
            depthWrite: false,
            side: THREE.DoubleSide,
            toneMapped: false,
          }),
        );
      }
    }
    const normals = textures.slice(extraEnd + litColourPages.length);
    if (options?.needLit !== false && normals.length === normalPages.length) {
      this.litMaterial = this.materials.length;
      this.materials.push(
        new THREE.ShaderMaterial({
          ...litShader,
          uniforms: {
            ...this.material.uniforms,
            colourMap: {
              value: [
                ...stageNames.map(
                  (name, i) => textures[name === 'wheel' ? LIT_COLOUR : assets.pages.length + i]!,
                ),
                ...litArtPages.map((p) => textures[p]!),
              ],
            },
            normalMap: { value: normals },
            sun: { value: new THREE.Vector2() },
            skyOffset: { value: new THREE.Vector2() },
            daylight: { value: new THREE.Vector4() },
            skyTime: { value: new THREE.Vector4() },
            bushShade: { value: new THREE.Vector4() },
            lights: { value: Array.from({ length: MAX_GLOW_LIGHTS }, () => new THREE.Vector3()) },
            radiance: { value: Array.from({ length: MAX_GLOW_LIGHTS }, () => new THREE.Vector3()) },
            lightCount: { value: 0 },
          },
          transparent: true,
          depthTest: false,
          depthWrite: false,
          side: THREE.DoubleSide,
          toneMapped: false,
        }),
      );
    }
    this.mesh = new THREE.Mesh(this.geometry, this.materials.length > 1 ? this.materials : this.material);
    this.mesh.frustumCulled = false;
  }
  private useMaterial(materialIndex: number) {
    if (this.groupMaterial !== materialIndex) {
      if (this.groupMaterial !== -1 && this.count > this.groupStart) {
        this.geometry.addGroup(this.groupStart, this.count - this.groupStart, this.groupMaterial);
      }
      this.groupMaterial = materialIndex;
      this.groupStart = this.count;
    }
  }
  begin() {
    this.count = 0;
    this.groupMaterial = -1;
    this.groupStart = 0;
    this.allGroups.length = 0;
    this.geometry.groups = this.allGroups;
    this.material.uniforms.shadowOn!.value = -1;
  }
  /** Shared by the Stage behind the Cast and the grass in front. */
  setLights(
    width: number,
    viewX: number,
    lights: readonly Pick<GlowLight, 'x' | 'y' | 'radius' | 'color'>[],
    sky = daylightAt(width, DAY_CYCLE.startHour),
  ) {
    if (this.litMaterial < 0) return;
    const u = this.materials[this.litMaterial]!.uniforms;
    u.sun!.value.set(sky.x, sky.y);
    const anchor = sunAt(width);
    u.skyOffset!.value.set((anchor.x - sky.x) / width, (sky.y - anchor.y) / HEIGHT);
    u.daylight!.value.set(sky.night, sky.dusk, sky.noon, sky.menu);
    u.skyTime!.value.set(sky.strength, sky.seconds, sky.aurora, Number(sky.moon));
    const at = treeShadeUv(viewX, width, BUSHES_RATE, sky);
    u.bushShade!.value.set(at.ax, at.ay, at.bx, at.by);
    u.lightCount!.value = Math.min(lights.length, MAX_GLOW_LIGHTS);
    lights.forEach((l, i) => {
      if (i >= MAX_GLOW_LIGHTS) return;
      u.lights!.value[i].set(l.x, l.y, l.radius);
      u.radiance!.value[i].set(...l.color);
    });
  }
  /** Draw only the pictures' shapes, in black (the sun's occluders), or the pictures themselves. */
  setSilhouette(on: boolean) {
    this.material.uniforms.silhouette!.value = on ? 1 : 0;
  }
  /** Replace a base-atlas texture (e.g. a lazily loaded Original page) and mark the material for rebind. */
  setTexture(page: number, texture: THREE.Texture) {
    if (page < 0 || page >= TEXTURES) return;
    (this.material.uniforms.atlas!.value as THREE.Texture[])[page] = texture;
    this.material.uniformsNeedUpdate = true;
  }
  end() {
    if (this.groupMaterial !== -1 && this.count > this.groupStart) {
      this.geometry.addGroup(this.groupStart, this.count - this.groupStart, this.groupMaterial);
    }
    this.geometry.setDrawRange(0, this.count);
    if (this.count === 0) return;
    const n = this.count;
    this.posAttr.clearUpdateRanges();
    this.posAttr.addUpdateRange(0, n * 3);
    this.posAttr.needsUpdate = true;
    this.uvAttr.clearUpdateRanges();
    this.uvAttr.addUpdateRange(0, n * 2);
    this.uvAttr.needsUpdate = true;
    this.pageAttr.clearUpdateRanges();
    this.pageAttr.addUpdateRange(0, n);
    this.pageAttr.needsUpdate = true;
    this.tintAttr.clearUpdateRanges();
    this.tintAttr.addUpdateRange(0, n * 4);
    this.tintAttr.needsUpdate = true;
  }
  /** Three submits a zero-vertex draw when a material group just touches a draw range.
   * Keep only groups with actual triangles in this part of the world batch. */
  selectSegment(start: number, count: number) {
    this.geometry.setDrawRange(start, count);
    this.segmentGroups.length = 0;
    for (const group of this.allGroups) {
      if (group.start < start + count && group.start + group.count > start) this.segmentGroups.push(group);
    }
    this.geometry.groups = this.segmentGroups;
  }
  quad(
    region: Region | null,
    x: number,
    y: number,
    w: number,
    h: number,
    ox = 0,
    oy = 0,
    sx = 1,
    sy = 1,
    angle = 0,
    color = 0xffffff,
    alpha = 1,
  ) {
    if (alpha <= 0 || sx === 0 || sy === 0) return;
    if (this.count + 6 > this.capacity) throw new Error('Sprite batch capacity exceeded');
    if (region && this.onPageNeeded) this.onPageNeeded(region.page);
    this.useMaterial(region ? 0 : this.groupMaterial === -1 ? 0 : this.groupMaterial);
    const c = angle === 0 ? 1 : Math.cos((angle * Math.PI) / 180);
    const s = angle === 0 ? 0 : Math.sin((angle * Math.PI) / 180);
    const r = ((color >> 16) & 255) / 255;
    const g = ((color >> 8) & 255) / 255;
    const b = (color & 255) / 255;
    const a = alpha < 1 ? alpha : 1;
    const px0 = -ox * sx;
    const px1 = (w - ox) * sx;
    const py0 = -oy * sy;
    const py1 = (h - oy) * sy;
    let u0 = 0,
      u1 = 0,
      v0 = 0,
      v1 = 0,
      pg = -1;
    if (region) {
      const inv = 1 / assets.atlasSize;
      u0 = region.x * inv;
      u1 = (region.x + region.w) * inv;
      v0 = 1 - region.y * inv;
      v1 = 1 - (region.y + region.h) * inv;
      pg = region.page;
    }
    const pos = this.position;
    const uv = this.uv;
    const page = this.page;
    const tint = this.tint;
    const base = this.count;
    this.count = base + 6;
    const x00 = x + px0 * c + py0 * s,
      y00 = y - px0 * s + py0 * c;
    const x10 = x + px1 * c + py0 * s,
      y10 = y - px1 * s + py0 * c;
    const x01 = x + px0 * c + py1 * s,
      y01 = y - px0 * s + py1 * c;
    const x11 = x + px1 * c + py1 * s,
      y11 = y - px1 * s + py1 * c;
    let p3 = base * 3,
      p2 = base * 2,
      p4 = base * 4;
    // 0: (0,0), 1: (1,0), 2: (0,1), 3: (0,1), 4: (1,0), 5: (1,1)
    pos[p3] = x00; pos[p3 + 1] = y00; pos[p3 + 2] = 0;
    pos[p3 + 3] = x10; pos[p3 + 4] = y10; pos[p3 + 5] = 0;
    pos[p3 + 6] = x01; pos[p3 + 7] = y01; pos[p3 + 8] = 0;
    pos[p3 + 9] = x01; pos[p3 + 10] = y01; pos[p3 + 11] = 0;
    pos[p3 + 12] = x10; pos[p3 + 13] = y10; pos[p3 + 14] = 0;
    pos[p3 + 15] = x11; pos[p3 + 16] = y11; pos[p3 + 17] = 0;
    uv[p2] = u0; uv[p2 + 1] = v0;
    uv[p2 + 2] = u1; uv[p2 + 3] = v0;
    uv[p2 + 4] = u0; uv[p2 + 5] = v1;
    uv[p2 + 6] = u0; uv[p2 + 7] = v1;
    uv[p2 + 8] = u1; uv[p2 + 9] = v0;
    uv[p2 + 10] = u1; uv[p2 + 11] = v1;
    for (let k = 0; k < 6; k++) {
      page[base + k] = pg;
      tint[p4] = r; tint[p4 + 1] = g; tint[p4 + 2] = b; tint[p4 + 3] = a;
      p4 += 4;
    }
  }
  private artQuad(
    frame: ArtFrame,
    pageOffset: number,
    x: number,
    y: number,
    sx: number,
    sy: number,
    angle: number,
    color: number,
    alpha: number,
  ) {
    if (alpha <= 0 || sx === 0 || sy === 0 || frame.dw <= 0 || frame.dh <= 0) return;
    if (this.count + 6 > this.capacity) throw new Error('Sprite batch capacity exceeded');
    const absPage = frame.page + pageOffset;
    const pageSpec = extraPages[absPage]!;
    const pair = this.lit && frame.lit && this.litMaterial >= 0 && !pageOffset ? TEXTURES + frame.page : -1;
    this.useMaterial(pair >= 0 ? this.litMaterial : 1 + Math.floor(absPage / MAX_ART_TEXTURES));
    const localPage = pair >= 0 ? pair : absPage % MAX_ART_TEXTURES;
    const c = angle === 0 ? 1 : Math.cos((angle * Math.PI) / 180);
    const s = angle === 0 ? 0 : Math.sin((angle * Math.PI) / 180);
    const r = ((color >> 16) & 255) / 255;
    const g = ((color >> 8) & 255) / 255;
    const b = (color & 255) / 255;
    const a = alpha < 1 ? alpha : 1;
    const px0 = -frame.ox * sx;
    const px1 = (frame.dw - frame.ox) * sx;
    const py0 = -frame.oy * sy;
    const py1 = (frame.dh - frame.oy) * sy;
    const invW = 1 / pageSpec.w;
    const invH = 1 / pageSpec.h;
    const u0 = frame.x * invW;
    const u1 = (frame.x + frame.w) * invW;
    const v0 = 1 - frame.y * invH;
    const v1 = 1 - (frame.y + frame.h) * invH;
    const pos = this.position;
    const uv = this.uv;
    const page = this.page;
    const tint = this.tint;
    const base = this.count;
    this.count = base + 6;
    const x00 = x + px0 * c + py0 * s,
      y00 = y - px0 * s + py0 * c;
    const x10 = x + px1 * c + py0 * s,
      y10 = y - px1 * s + py0 * c;
    const x01 = x + px0 * c + py1 * s,
      y01 = y - px0 * s + py1 * c;
    const x11 = x + px1 * c + py1 * s,
      y11 = y - px1 * s + py1 * c;
    const p3 = base * 3,
      p2 = base * 2;
    let p4 = base * 4;
    pos[p3] = x00; pos[p3 + 1] = y00; pos[p3 + 2] = 0;
    pos[p3 + 3] = x10; pos[p3 + 4] = y10; pos[p3 + 5] = 0;
    pos[p3 + 6] = x01; pos[p3 + 7] = y01; pos[p3 + 8] = 0;
    pos[p3 + 9] = x01; pos[p3 + 10] = y01; pos[p3 + 11] = 0;
    pos[p3 + 12] = x10; pos[p3 + 13] = y10; pos[p3 + 14] = 0;
    pos[p3 + 15] = x11; pos[p3 + 16] = y11; pos[p3 + 17] = 0;
    uv[p2] = u0; uv[p2 + 1] = v0;
    uv[p2 + 2] = u1; uv[p2 + 3] = v0;
    uv[p2 + 4] = u0; uv[p2 + 5] = v1;
    uv[p2 + 6] = u0; uv[p2 + 7] = v1;
    uv[p2 + 8] = u1; uv[p2 + 9] = v0;
    uv[p2 + 10] = u1; uv[p2 + 11] = v1;
    for (let k = 0; k < 6; k++) {
      page[base + k] = localPage;
      tint[p4] = r; tint[p4 + 1] = g; tint[p4 + 2] = b; tint[p4 + 3] = a;
      p4 += 4;
    }
  }
  /** Draw a vertically cropped horizontal strip from `overlays.webp` (used by `s_hero_highlight`). */
  overlayStrip(name: string, top: number, h: number, w: number, alpha: number) {
    if (alpha <= 0 || w <= 0 || h <= 0) return;
    const f = overlays.sprites[name]?.[0];
    if (!f || this.original || this.materials.length <= 1) {
      const strip = assets.sprites[name]!;
      const frame = strip.frames[0]!;
      this.quad(
        { ...frame, x: frame.x + 2, w: frame.w - 4, y: frame.y + top, h },
        0,
        top,
        w,
        h,
        0,
        0,
        1,
        1,
        0,
        0xffffff,
        alpha,
      );
      return;
    }
    if (this.count + 6 > this.capacity) throw new Error('Sprite batch capacity exceeded');
    const absPage = f.page + OVERLAY_PAGE_OFFSET;
    const pageSpec = extraPages[absPage]!;
    this.useMaterial(1 + Math.floor(absPage / MAX_ART_TEXTURES));
    const localPage = absPage % MAX_ART_TEXTURES;
    const invW = 1 / pageSpec.w;
    const invH = 1 / pageSpec.h;
    const u0 = (f.x + 0.5) * invW;
    const u1 = (f.x + f.w - 0.5) * invW;
    const v0 = 1 - (f.y + (top / f.dh) * f.h) * invH;
    const v1 = 1 - (f.y + ((top + h) / f.dh) * f.h) * invH;
    const a = alpha < 1 ? alpha : 1;
    const pos = this.position;
    const uv = this.uv;
    const page = this.page;
    const tint = this.tint;
    const base = this.count;
    this.count = base + 6;
    const p3 = base * 3,
      p2 = base * 2;
    let p4 = base * 4;
    const y1 = top + h;
    pos[p3] = 0; pos[p3 + 1] = top; pos[p3 + 2] = 0;
    pos[p3 + 3] = w; pos[p3 + 4] = top; pos[p3 + 5] = 0;
    pos[p3 + 6] = 0; pos[p3 + 7] = y1; pos[p3 + 8] = 0;
    pos[p3 + 9] = 0; pos[p3 + 10] = y1; pos[p3 + 11] = 0;
    pos[p3 + 12] = w; pos[p3 + 13] = top; pos[p3 + 14] = 0;
    pos[p3 + 15] = w; pos[p3 + 16] = y1; pos[p3 + 17] = 0;
    uv[p2] = u0; uv[p2 + 1] = v0;
    uv[p2 + 2] = u1; uv[p2 + 3] = v0;
    uv[p2 + 4] = u0; uv[p2 + 5] = v1;
    uv[p2 + 6] = u0; uv[p2 + 7] = v1;
    uv[p2 + 8] = u1; uv[p2 + 9] = v0;
    uv[p2 + 10] = u1; uv[p2 + 11] = v1;
    for (let k = 0; k < 6; k++) {
      page[base + k] = localPage;
      tint[p4] = 1; tint[p4 + 1] = 1; tint[p4 + 2] = 1; tint[p4 + 3] = a;
      p4 += 4;
    }
  }
  sprite(
    name: string,
    frame: number,
    x: number,
    y: number,
    sx = 1,
    sy = 1,
    angle = 0,
    color = 0xffffff,
    alpha = 1,
  ) {
    if (!this.original && this.materials.length > 1) {
      const frames = art.sprites[name];
      if (frames?.length) {
        const f = frames[Math.floor(Math.max(0, frame)) % frames.length]!;
        this.artQuad(f, 0, x, y, sx, sy, angle, color, alpha);
        return;
      }
      if (this.useUI) {
        const uiFrames = ui.sprites[name];
        if (uiFrames?.length) {
          const f = uiFrames[Math.floor(Math.max(0, frame)) % uiFrames.length]!;
          this.artQuad(f, UI_PAGE_OFFSET, x, y, sx, sy, angle, color, alpha);
          return;
        }
      }
      const overlayFrames = overlays.sprites[name];
      if (overlayFrames?.length) {
        const f = overlayFrames[Math.floor(Math.max(0, frame)) % overlayFrames.length]!;
        this.artQuad(f, OVERLAY_PAGE_OFFSET, x, y, sx, sy, angle, color, alpha);
        return;
      }
    }
    const s = assets.sprites[name];
    if (!s) throw new Error(`Missing sprite ${name}`);
    const region = s.frames[Math.floor(Math.max(0, frame)) % s.frames.length]!;
    this.quad(region, x, y, s.width, s.height, s.originX, s.originY, sx, sy, angle, color, alpha);
  }
  /** A whole texture, placed and turned about its pivot. `material`: the base one, or the lit one. */
  private picture(page: number, d: Omit<StageDraw, 'name' | 'shadow'>, material = 0) {
    if (this.count + 6 > this.capacity) throw new Error('Sprite batch capacity exceeded');
    this.useMaterial(material);
    const c = Math.cos((d.angle * Math.PI) / 180),
      s = Math.sin((d.angle * Math.PI) / 180);
    const bottom =
      this.lit && page === assets.pages.length + stageNames.indexOf('sky') ? (GROUND + 8) / d.h : 1;
    for (let k = 0; k < 6; k++) {
      const xx = k === 1 || k >= 4 ? 1 : 0;
      const yy = k === 2 || k === 3 || k === 5 ? bottom : 0;
      const px = xx * d.w - d.ox,
        py = yy * d.h - d.oy,
        i = this.count++;
      this.position[i * 3] = d.x + px * c + py * s;
      this.position[i * 3 + 1] = d.y - px * s + py * c;
      this.uv[i * 2] = xx;
      this.uv[i * 2 + 1] = 1 - yy;
      this.page[i] = page;
      this.tint.fill(1, i * 4, i * 4 + 4);
    }
  }
  /** One layer of the painted Stage. `look`: how the shadow on it is drawn (`SHADOW` or `TREE_SHADE`). */
  stage(d: StageDraw, look: ShadowLook = SHADOW) {
    const page = assets.pages.length + stageNames.indexOf(d.name);
    this.picture(page, d, this.lit && this.litMaterial >= 0 ? this.litMaterial : 0);
    if (d.shadow) this.shadow(d, d.shadow, page, look);
  }
  /** The logo, with its pivot where the Original has the origin of s_stickarcade_logo. */
  logo(x: number, y: number) {
    this.picture(LOGO_PAGE, { x, y, ox: logo.ox, oy: logo.oy, w: logo.w, h: logo.h, angle: 0 });
  }
  /** Tell the shader where `from`'s shadow lies on `on`, which is drawn as page `page`. */
  private shadow(on: StageDraw, from: StageDraw, page: number, look: ShadowLook) {
    const u = this.material.uniforms,
      c = Math.cos((from.angle * Math.PI) / 180),
      s = Math.sin((from.angle * Math.PI) / 180);
    // a point of `on` (0..1 across its picture) on screen, seen from `from`'s pivot, then turned
    // back by `from`'s angle into `from`'s picture
    const x0 = on.x - on.ox - from.x,
      y0 = on.y - on.oy - from.y;
    u.shadowOn!.value = page;
    u.shadowFrom!.value = assets.pages.length + stageNames.indexOf(from.name);
    (u.shadowAt!.value as THREE.Matrix3).set(
      (c * on.w) / from.w,
      (-s * on.h) / from.w,
      (c * x0 - s * y0 + from.ox) / from.w,
      (s * on.w) / from.h,
      (c * on.h) / from.h,
      (s * x0 + c * y0 + from.oy) / from.h,
      0,
      0,
      1,
    );
    // Three taps a side, weighted 1 2 1, have the spread of a Gaussian when they are sigma * sqrt(2)
    // apart. Each reads the mip level that is as coarse as that distance, so no step shows.
    const apart = look.soft * Math.SQRT2;
    (u.shadowStep!.value as THREE.Vector2).set(apart / from.w, apart / from.h);
    // in the casting picture's own texels: it may be drawn larger than it is (the trees' shade)
    const texels = (stage.scale * stage.layers[from.name]!.w) / from.w;
    u.shadowBias!.value = Math.max(0, Math.log2(apart * texels) - 1);
    (u.shadowTint!.value as THREE.Vector3).set(...look.tint);
    const rows = look.rows;
    if (rows)
      (u.shadowFade!.value as THREE.Vector3).set(
        (rows[0] - (on.y - on.oy)) / on.h,
        (rows[1] - (on.y - on.oy)) / on.h,
        look.soil ?? 0,
      );
    else (u.shadowFade!.value as THREE.Vector3).set(2, 3, 1);
  }
  background(name: string, x: number, y = 0) {
    const r = assets.backgrounds[name]!;
    this.quad(r, x, y, r.w, r.h);
  }
  rect(x: number, y: number, w: number, h: number, color: number, alpha = 1) {
    this.quad(null, x, y, w, h, 0, 0, 1, 1, 0, color, alpha);
  }
  roundRect(x: number, y: number, w: number, h: number, r: number, color: number, alpha: number) {
    this.rect(x + r, y, w - 2 * r, h, color, alpha);
    this.rect(x, y + r, r, h - 2 * r, color, alpha);
    this.rect(x + w - r, y + r, r, h - 2 * r, color, alpha);
    const tint = [((color >> 16) & 255) / 255, ((color >> 8) & 255) / 255, (color & 255) / 255, alpha];
    for (const [cx, cy, start] of [
      [x + r, y + r, Math.PI],
      [x + w - r, y + r, 1.5 * Math.PI],
      [x + w - r, y + h - r, 0],
      [x + r, y + h - r, 0.5 * Math.PI],
    ]) {
      for (let j = 0; j < 8; j++) {
        const a = start! + (j * Math.PI) / 16,
          b = a + Math.PI / 16;
        for (const [px, py] of [
          [cx, cy],
          [cx! + Math.cos(a) * r, cy! + Math.sin(a) * r],
          [cx! + Math.cos(b) * r, cy! + Math.sin(b) * r],
        ]) {
          const i = this.count++;
          this.position.set([px!, py!, 0], i * 3);
          this.uv.set([0, 0], i * 2);
          this.page[i] = -1;
          this.tint.set(tint, i * 4);
        }
      }
    }
  }
  text(
    value: string | number,
    x: number,
    y: number,
    font = 'digits',
    align: 'left' | 'right' | 'center' = 'left',
    color = 0xffffff,
    alpha = 1,
    maxWidth = Infinity,
  ) {
    let chars = [...String(value)];
    const uiFont =
      !this.original && this.materials.length > 1 && font !== 'digits' ? ui.fonts?.[font] : undefined;
    // one lookup for measuring and drawing, so an unsupported character takes the width of the `?`
    // that is drawn for it
    const uiGlyph = (c: string) => uiFont?.glyphs[c] ?? uiFont?.glyphs['?'];
    const fontGlyph = (c: string) => assets.fonts[font]!.glyphs[c] ?? assets.fonts[font]!.glyphs['?'];
    const measure = (cs: string[]) =>
      cs.reduce(
        (w, c) =>
          w +
          (font === 'digits'
            ? assets.digitMetrics[+c]
              ? assets.digitMetrics[+c]!.width + 5
              : 0
            : uiFont
              ? (uiGlyph(c)?.shift ?? 0)
              : (fontGlyph(c)?.shift ?? 0)),
        0,
      );
    while (chars.length && measure(chars) > maxWidth) chars.pop();
    const width = measure(chars);
    let xx = x - (align === 'right' ? width : align === 'center' ? width / 2 : 0);
    for (const c of chars) {
      if (font === 'digits') {
        const metric = assets.digitMetrics[+c];
        if (!metric) continue;
        if (!this.original && this.materials.length > 1) {
          const uf = ui.sprites.s_font_score?.[+c];
          if (uf) {
            this.artQuad(uf, UI_PAGE_OFFSET, xx - metric.left, y, 1, 1, 0, color, alpha);
            xx += metric.width + 5;
            continue;
          }
        }
        const f = assets.sprites.s_font_score!.frames[+c];
        if (!f) continue;
        const region = { ...f, x: f.x + metric.left, w: metric.width };
        this.quad(region, xx, y, region.w, region.h, 0, 0, 1, 1, 0, color, alpha);
        xx += metric.width + 5;
      } else if (uiFont) {
        const glyph = uiGlyph(c);
        if (!glyph) continue;
        this.artQuad(glyph, UI_PAGE_OFFSET, xx, y, 1, 1, 0, color, alpha);
        xx += glyph.shift;
      } else {
        const glyph = fontGlyph(c);
        if (!glyph) continue;
        this.quad(glyph, xx + glyph.offset, y, glyph.w, glyph.h, 0, 0, 1, 1, 0, color, alpha);
        xx += glyph.shift;
      }
    }
    return width;
  }
  /** Precompile this batch's materials against the currently bound render target. */
  warmup(gl: THREE.WebGLRenderer, camera: THREE.Camera, includeLit: boolean): Promise<THREE.Object3D> {
    if (includeLit || this.litMaterial < 0) return gl.compileAsync(this.mesh, camera);
    const prev = this.mesh.material;
    this.mesh.material = this.materials.filter((_, i) => i !== this.litMaterial);
    try {
      return gl.compileAsync(this.mesh, camera);
    } finally {
      this.mesh.material = prev;
    }
  }
  dispose() {
    this.geometry.dispose();
    for (const m of this.materials) m.dispose();
  }
}
/** How a shadow of one Stage picture on another looks (`SHADOW`, `TREE_SHADE`). */
interface ShadowLook {
  soft: number;
  tint: [number, number, number];
  /** Screen rows between which the shadow fades, and the share of itself it keeps below them. */
  rows?: [number, number];
  soil?: number;
}
export interface GameButton {
  id: string;
  label: string;
  sprite: string;
  x: number;
  y: number;
  frame?: number;
  scale?: number;
  press?: boolean;
}
export function buttons(g: Game): GameButton[] {
  const middle = Math.floor(g.width / 2);
  if (g.paused)
    return [
      { id: 'continue', label: 'Continue', sprite: 's_button_continue', x: middle, y: 250 },
      { id: 'back', label: 'Back to menu', sprite: 's_button_back', x: middle, y: GROUND },
    ];
  if (g.mode === 'scores')
    return [
      { id: 'menu', label: 'Menu', sprite: 's_button_menu', x: 110, y: 430 },
      { id: 'x', label: 'Share on X', sprite: 's_button_twitter', x: g.width - 110, y: 430 },
    ];
  if (!g.started)
    return [
      { id: 'tutorial', label: 'Play tutorial', sprite: 's_button_tutorial', x: 1000 - g.viewX, y: 70 },
      { id: 'play', label: 'Play', sprite: 's_button_play', x: 1000 - 155 - g.viewX, y: GROUND },
      {
        id: 'scores',
        label: 'High scores',
        sprite: 's_button_highscore',
        x: 1000 + 125 - g.viewX,
        y: GROUND,
      },
    ];
  const b: GameButton[] = [];
  if (g.player.alive && g.guiVisible)
    b.push({ id: 'pause', label: 'Pause', sprite: 's_button_pause', x: 0, y: g.guiShift });
  return b;
}
function drawActor(b: Batch, e: Actor, g: Game, sprite = e.sprite) {
  if (!e.visible || !e.alive) return;
  if (e.kind === 'float') {
    b.text(e.value, (e.x | 0) - g.viewX, e.y - 25, 'digits', 'center', e.color, e.alpha);
    return;
  }
  if (!sprite) return;
  if (['hp', 'shield', 'bonus'].includes(e.kind)) b.sprite('s_powerup_glow', 0, e.x - g.viewX, e.y);
  b.sprite(sprite, e.frame, (e.x | 0) - g.viewX, e.y, e.sx, e.sy, e.angle, e.color, e.alpha);
}
/** Returns the vertex count through the trees, where light shafts meet the foreground. */
function drawStageBack(b: Batch, g: Game, painted = true, sky?: Daylight) {
  const layer = (rate: number) => ((g.viewX * rate - 8) | 0) - g.viewX;
  if (painted) {
    // every layer but the near bushes; the hero highlight goes between
    const back = stageBack(g.viewX, g.width, g.windmill, sky);
    for (const d of back.slice(0, -1)) b.stage(d);
    const throughTrees = b.count;
    const haze = 1 - 0.84 * (sky?.night ?? 0);
    if (sky) {
      // The highlight is a vertical gradient. A single strip covers the Stage,
      // with the transparent top and the part hidden behind the soil cropped out.
      const strip = assets.sprites.s_hero_highlight!;
      const top = strip.bbox.top - 1;
      const h = GROUND + 8 - top;
      b.overlayStrip('s_hero_highlight', top, h, g.width, haze);
    } else for (let i = 0; i <= g.width; i += 25) b.sprite('s_hero_highlight', 0, i, 0);
    b.stage(back.at(-1)!);
    return throughTrees;
  } else {
    for (let i = 0; i < g.width; i += 400) b.background('bg_sky', i);
    b.sprite('s_sun', 0, Math.floor(g.width / 2) + 169, 0);
    b.background('bg_thujas', layer(0.9));
    const windmill = 480 + layer(0.8);
    b.sprite('s_windmill', 0, windmill, GROUND);
    b.sprite('s_windmill_wheel', 0, windmill, GROUND - 170, -1, 1, g.windmill);
    b.background('bg_bigbushes', layer(0.7));
    b.sprite('s_barn', 0, 1000 + layer(0.6), GROUND);
    b.background('bg_trees', layer(0.5));
    const throughTrees = b.count;
    for (let i = 0; i <= g.width; i += 25) b.sprite('s_hero_highlight', 0, i, 0);
    b.background('bg_smallbushes', layer(0.3));
    return throughTrees;
  }
}
/**
 * `painted`: draw the painted Stage (STAGE.md). Without it the Original's background layers and
 * sprites are drawn, which the concept-art tools use to make their reference frames.
 */
export function drawWorld(b: Batch, g: Game, hideUI = false, painted = true) {
  b.begin();
  drawStageBack(b, g, painted);
  if (g.bonus > 0 && g.player.visible) {
    // Cosmetic noise must not consume the gameplay RNG stream.
    b.sprite(
      g.player.sprite,
      g.player.frame,
      g.player.x - g.viewX + Math.sin(g.tickCount * 13) * 5,
      g.player.y + Math.cos(g.tickCount * 7) * 5,
      g.player.sx,
      1,
      0,
      0xff0000,
      0.5,
    );
  }
  for (const e of [...g.actors].sort((a, b) => b.depth - a.depth || a.id - b.id))
    if (e.kind !== 'skull' && e.kind !== 'mud' && !(hideUI && e.kind === 'float')) drawActor(b, e, g);
  b.end();
}
/** `shade`: lay the trees' shade on the grass (the light system; src/game/light.ts). */
export function drawGround(b: Batch, g: Game, painted = true, shade = false, sky?: Daylight) {
  b.begin();
  if (painted) {
    const ground = stageGround(g.viewX);
    if (shade) b.stage({ ...ground, shadow: treeShade(g.viewX, g.width, 0, sky) }, TREE_SHADE);
    else b.stage(ground);
  } else b.background('bg_ground', -8 - g.viewX);
  b.end();
}
// In-game HUD and prompts: score, lives, shield/bonus timers, the immortal
// glow, flashes, the logo and the tutorial. Staged stills (`hideUI`) omit them.
/** Where the tutorial's thumbstick picture stands, in game pixels (the left half, above the bottom edge). */
const STICK_DEMO_X = 150;
const STICK_DEMO_Y = 300;
/** The track and the knob, with the track kept on screen (a thumb in the margin around the view still steers). */
function drawStick(b: Batch, g: Game, baseX: number, baseY: number, knobX: number, alpha: number) {
  const dx = clamp(baseX, 81, g.width - 81) - baseX;
  const y = clamp(baseY, 32, HEIGHT - 32);
  b.sprite('s_stick_base', 0, baseX + dx, y, 1, 1, 0, 0xffffff, alpha * 0.9);
  b.sprite('s_stick_knob', 0, knobX + dx, y, 1, 1, 0, 0xffffff, alpha);
}
function drawHud(
  b: Batch,
  g: Game,
  half: number,
  tutorialVariant: TutorialVariant,
  promptOpen = false,
  stick: StickFrame | null = null,
) {
  if (!g.shield) {
    b.sprite('s_hud_score', 0, 0, g.guiShift);
    b.sprite('s_hud_monsters', 0, g.width, g.guiShift);
    b.text(g.guiScore, 32, g.guiShift + 32, 'digits', 'left', g.bonus ? 0xbd1717 : 0xffffff);
    b.text(g.killed, g.width - 12, g.guiShift + 12, 'digits', 'right');
  } else b.sprite('s_glow_immortal', 0, 0, 0, g.width / 800);
  if (g.shield) {
    b.sprite('s_powerup_shield', 0, g.width - 135, HEIGHT - 30 - g.hudBonusPush);
    b.text(Math.ceil(g.shield / 30), g.width - 10, HEIGHT - 50 - g.hudBonusPush, 'digits', 'right');
  }
  if (g.bonus) {
    b.sprite('s_powerup_bonus_icon', 0, g.width - 135, HEIGHT + 30 - g.hudBonusPush);
    b.text(Math.ceil(g.bonus / 30), g.width - 10, HEIGHT - g.hudBonusPush, 'digits', 'right', 0xbd1717);
  }
  if (g.guiVisible && !g.shield)
    for (const e of g.actors)
      if (e.kind === 'skull' && e.sx > 0) b.sprite(e.sprite, 0, e.x, e.y, e.sx, e.sy, e.angle);
  if (g.bonusSign) b.sprite('s_bonus', 0, half, GROUND - 250, 1, 1, 0, 0xffffff, clamp(g.bonusSign, 0, 1));
  if (g.hudFlash) b.rect(0, 0, g.width, HEIGHT, 0xffffff, g.hudFlash);
  if (!promptOpen) {
    if (g.logoX < 2000) b.logo(g.logoX - g.viewX, 220);
    if (g.started && g.menuAlpha > 0) {
      b.sprite('s_button_play', 0, 1000 - 155 - g.viewX, GROUND, 1, 1, 0, 0xffffff, g.menuAlpha);
      b.sprite('s_button_highscore', 0, 1000 + 125 - g.viewX, GROUND, 1, 1, 0, 0xffffff, g.menuAlpha);
      b.sprite('s_button_tutorial', 0, 1000 - g.viewX, 70, 1, 1, 0, 0xffffff, g.menuAlpha);
    }
  }
  const t = g.tutorial;
  // The tutorial run's Nag takes the banner's place: one message at a time.
  const nag = !!stick?.nag && !b.original && !promptOpen;
  if (t && t.alpha > 0 && g.player.alive && !nag) {
    b.sprite('s_tutorial_fade', 0, 0, 0, g.width / 853, 1, 0, 0xffffff, t.alpha);
    const useKeyboard = tutorialVariant === 'keyboard' && !b.original;
    const promptAlpha = Math.min(0.95, t.alpha);
    if (!t.type) {
      if (useKeyboard) {
        b.sprite('s_text_move_keys', 0, half, 85, 1, 1, 0, 0xffffff, t.alpha);
        const phase = Math.sin((t.pulse * Math.PI) / 180);
        const leftDown = phase < -0.25;
        const rightDown = phase > 0.25;
        b.sprite(
          's_key_left',
          leftDown ? 1 : 0,
          half - 49,
          182 + (leftDown ? 5 : 0),
          1,
          1,
          0,
          0xffffff,
          promptAlpha,
        );
        b.sprite(
          's_key_right',
          rightDown ? 1 : 0,
          half + 49,
          182 + (rightDown ? 5 : 0),
          1,
          1,
          0,
          0xffffff,
          promptAlpha,
        );
      } else if (!b.original) {
        // Slide and hold: the knob slides to one end, stays there while the hand holds it, and
        // slides back. It hides while the player holds the real stick.
        b.sprite('s_text_slide_hold', 0, half, 85, 1, 1, 0, 0xffffff, t.alpha);
        if (!stick?.active) {
          const swing = clamp(Math.sin((t.pulse * Math.PI) / 180) * 1.8, -1, 1);
          const knobX = STICK_DEMO_X + swing * STICK_REACH;
          drawStick(b, g, STICK_DEMO_X, STICK_DEMO_Y, knobX, promptAlpha);
          b.sprite('s_hand_hold', 0, knobX, STICK_DEMO_Y, 0.8, 0.8, 0, 0xffffff, Math.min(0.9, t.alpha));
        }
      } else {
        b.sprite('s_text_swipe', 0, half, 85, 1, 1, 0, 0xffffff, t.alpha);
        b.sprite(
          Math.sin((t.pulse * Math.PI) / 180) < 0 ? 's_hand_swipe_left' : 's_hand_swipe_right',
          0,
          150 - Math.cos((t.pulse * Math.PI) / 180) * 15,
          305,
          1,
          1,
          0,
          0xffffff,
          Math.min(0.9, t.alpha),
        );
      }
    } else if (t.type) {
      const kick = t.type === 'bean' || t.type === 'oct';
      if (useKeyboard) {
        b.sprite(kick ? 's_text_kick_key' : 's_text_punch_key', 0, half, 85, 1, 1, 0, 0xffffff, t.alpha);
        const pressed = Math.sin((t.pulse * Math.PI) / 180) >= 0;
        b.sprite(
          kick ? 's_key_d' : 's_key_s',
          pressed ? 1 : 0,
          half,
          182 + (pressed ? 5 : 0),
          1,
          1,
          0,
          0xffffff,
          promptAlpha,
        );
      } else {
        b.sprite(kick ? 's_text_kick' : 's_text_punch', 0, half, 85, 1, 1, 0, 0xffffff, t.alpha);
        b.sprite('s_tutorial_line', 0, half, 310, 1, 1, 0, 0xffffff, t.alpha);
        b.sprite('s_hand_tap', 0, g.width - 200, kick ? 345 : 245, 1, 1, 0, 0xffffff, Math.min(0.9, t.alpha));
      }
    }
  }
  if (stick && !b.original && g.mode === 'playing' && g.player.alive && !g.paused && !promptOpen) {
    if (stick.alpha > 0) drawStick(b, g, stick.baseX, stick.baseY, stick.knobX, 0.85 * stick.alpha);
    if (nag) {
      // The Nag stands where the tutorial banner stood, on the tutorial's fade.
      b.sprite('s_tutorial_fade', 0, 0, 0, g.width / 853, 1, 0, 0xffffff, stick.hint);
      b.sprite('s_text_hold_thumb', 0, half, 85, 1, 1, 0, 0xffffff, stick.hint);
    }
    // The reminder after a flick: below the score signboard and below a tutorial banner.
    else if (stick.hint > 0) b.sprite('s_text_hold_thumb', 0, half, 165, 1, 1, 0, 0xffffff, stick.hint);
  }
}
/** hideUI: leave out the in-game HUD and pause button (used by `bun run game:shot` for staged stills). */
export function drawUI(
  b: Batch,
  g: Game,
  hideUI = false,
  skipMud = false,
  tutorialVariant: TutorialVariant = 'touch',
  promptOpen = false,
  stick: StickFrame | null = null,
) {
  b.begin();
  const half = Math.floor(g.width / 2);
  if (!skipMud) for (const e of g.actors) if (e.kind === 'mud') drawActor(b, e, g);
  if (!hideUI) drawHud(b, g, half, tutorialVariant, promptOpen, stick);
  if (g.paused) {
    b.sprite('s_pause_fade', 0, 0, 0, g.width / 853, 1, 0, 0xffffff, g.pauseOpaque);
    if (!promptOpen) b.sprite('s_text_paused', 0, half, 110);
  }
  if (g.mode === 'scores') {
    const value = g.score || g.board.entries[0]!.score;
    if (b.original || !ui.sprites.s_scoreboard_panel) {
      b.rect(16, 32, half - 24, GROUND - 64, 0, 0.9);
      b.rect(half + 8, 32, half - 24, GROUND - 64, 0, 0.9);
      let highlighted = false;
      g.board.shown.forEach((entry, i) => {
        const right = i >= 5,
          x = right ? half + 16 : 24,
          y = 56 + (i % 5) * 60;
        // the entry this run put on the board (its score can be below g.score: kills after death)
        const highlight = !highlighted && entry === g.board.latest && entry.score > 0;
        if (highlight) highlighted = true;
        const color = highlight ? 0xffd200 : 0xffffff;
        // Clip long names within their original column, leaving scores readable.
        const scoreWidth = b.text(
          entry.score,
          right ? g.width - 32 : half - 24,
          y,
          'font_highscore',
          'right',
          color,
        );
        b.text(
          `${i < 9 ? ' ' : ''}${i + 1}. ${entry.name}`,
          x,
          y,
          'font_highscore',
          'left',
          color,
          1,
          half - 64 - scoreWidth - 16,
        );
      });
      const width = String(value)
        .split('')
        .reduce((n, c) => n + (assets.fonts.font_bigscore!.glyphs[c]?.shift || 0), 0);
      b.roundRect(half - width / 2 - 8, 390, width + 16, assets.fonts.font_bigscore!.height, 10, 0, 0.4);
      b.text(value, half, 390, 'font_bigscore', 'center', 0xffd200);
      b.sprite('s_text_sharescore', 0, half, 450);
    } else {
      // Native painted-wood arcade scoreboard: chestnut frame with crimson "SCOREBOARD" crest
      // and two 5-slat charcoal-wood panels, plus a matching wooden plaque for the big score.
      const panelCy = 192;
      const panelTop = panelCy - 118.8;
      const rowH = 271.1 / 5;
      b.sprite('s_scoreboard_panel', 0, half, panelCy);

      let highlighted = false;
      g.board.shown.forEach((entry, i) => {
        const right = i >= 5;
        const row = i % 5;
        const colLeft = right ? half + 14 : half - 380;
        const colRight = right ? half + 385 : half - 13;
        const colW = colRight - colLeft;
        const rowTop = panelTop + row * rowH;
        const textY = Math.round(rowTop + rowH / 2 - 15.5);
        // the entry this run put on the board (its score can be below g.score: kills after death)
        const highlight = !highlighted && entry === g.board.latest && entry.score > 0;
        if (highlight) highlighted = true;
        if (highlight) {
          b.roundRect(colLeft + 4, rowTop + 5, colW - 8, rowH - 10, 8, 0xb82e1c, 0.48);
          b.roundRect(colLeft + 7, rowTop + 9, 5, rowH - 18, 2.5, 0xffd200, 0.95);
        }
        const color = highlight ? 0xffd200 : 0xffffff;
        const padX = 18;
        const scoreWidth = b.text(entry.score, colRight - padX, textY, 'font_highscore', 'right', color);
        b.text(
          `${i < 9 ? ' ' : ''}${i + 1}. ${entry.name}`,
          colLeft + padX,
          textY,
          'font_highscore',
          'left',
          color,
          1,
          colW - padX * 2 - scoreWidth - 16,
        );
      });

      const badgeCy = 408;
      b.sprite('s_scoreboard_badge', 0, half, badgeCy);
      b.text(value, half, badgeCy - 20, 'font_bigscore', 'center', 0xffd200);
      b.sprite('s_text_sharescore', 0, half, 456);
    }
  }
  if (!promptOpen)
    for (const button of buttons(g))
      if (!hideUI || button.id !== 'pause')
        b.sprite(
          button.sprite,
          button.frame || 0,
          button.x,
          button.y,
          button.scale || 1,
          button.scale || 1,
          0,
          0xffffff,
          button.id === 'pause' ? g.pauseAlpha : button.id === 'continue' ? g.pauseOpaque + 0.3 : 1,
        );
  b.end();
}

const screenVertex = `varying vec2 at; void main(){at=uv;gl_Position=vec4(position.xy,0.,1.);}`;
function screenMaterial(fragment: string, uniforms: Record<string, THREE.IUniform>) {
  return new THREE.ShaderMaterial({
    vertexShader: screenVertex,
    fragmentShader: fragment,
    uniforms,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}
type WorldStep =
  | { kind: 'stage'; start: 0; count: number }
  | { kind: 'batch'; start: number; count: number }
  | { kind: 'cast'; draw: CastDraw }
  | { kind: 'smoke'; start: number; count: number };

const SAVED_CLEAR = new THREE.Color();
const SAVED_VIEWPORT = new THREE.Vector4();
const SAVED_SCISSOR = new THREE.Vector4();

function withPreservedState<T>(gl: THREE.WebGLRenderer, fn: () => T): T {
  const prevTarget = gl.getRenderTarget();
  const prevAutoClear = gl.autoClear;
  const prevClipping = gl.localClippingEnabled;
  const prevScissorTest = gl.getScissorTest();
  gl.getClearColor(SAVED_CLEAR);
  const prevClearAlpha = gl.getClearAlpha();
  gl.getViewport(SAVED_VIEWPORT);
  gl.getScissor(SAVED_SCISSOR);
  try {
    return fn();
  } finally {
    gl.setClearColor(SAVED_CLEAR, prevClearAlpha);
    gl.autoClear = prevAutoClear;
    gl.localClippingEnabled = prevClipping;
    gl.setViewport(SAVED_VIEWPORT);
    gl.setScissor(SAVED_SCISSOR);
    gl.setScissorTest(prevScissorTest);
    gl.setRenderTarget(prevTarget);
  }
}

/** The world is fill-rate intensive on high-density screens. If it repeatedly
 * misses the 30 Hz cadence by a wide margin, spend fewer pixels on the offscreen
 * world. The UI stays at device resolution. Hold the choice until a resize to
 * avoid reallocating targets as a busy fight comes and goes. */
export class WorldResolution {
  private lastDraw = 0;
  private slow = 0;
  private width = 0;
  private height = 0;

  fit(size: THREE.Vector2, now: number) {
    const gap = now - this.lastDraw;
    this.lastDraw = now;
    if (size.x !== this.width || size.y !== this.height) {
      this.width = size.x;
      this.height = size.y;
      this.slow = 0;
    } else if (this.slow < 10) {
      // Ignore isolated stalls and gaps while paused or in a background tab.
      this.slow = gap > 55 && gap < 500 ? this.slow + 1 : Math.max(0, this.slow - 2);
    }
    if (this.slow >= 10 && size.y > HEIGHT) {
      size.multiplyScalar(Math.max(HEIGHT / size.y, 0.8)).round();
    }
  }
}

export class GameRenderer {
  /** Draw the game without its HUD (render-only; used by `bun run game:shot` for staged stills). */
  hideUI = false;
  /** While an in-game prompt is open, omit pause/menu overlays underneath so they never collide. */
  promptOpen = false;
  /**
   * Draw the Cast as the Original's sprites, not as 3D models. `bun run game:shot` sets it to make
   * the 2D picture of a frame, which the 3D picture's outline, size and place are checked against.
   */
  sprites = false;
  /** Which tutorial prompt style to draw ('keyboard' on fine-pointer/keyboard devices, 'touch' on touch devices). */
  tutorialVariant: TutorialVariant = 'touch';
  /** The touch Thumbstick and its reminder in this frame (`stickFrame`), or null. */
  stick: StickFrame | null = null;
  /** Resolves when everything the renderer draws with is loaded; a frame drawn before may lack models. */
  ready: Promise<void> = Promise.resolve();
  /** Counts changes to what the renderer draws with that the Game state does not show (a model or a page arriving). */
  revision = 0;
  batchScene = new THREE.Scene();
  groundScene = new THREE.Scene();
  screen = new THREE.Scene();
  camera = new THREE.OrthographicCamera(0, VIEW_WIDTH, 0, HEIGHT, 0.1, 100);
  worldTarget = new THREE.WebGLRenderTarget(VIEW_WIDTH, HEIGHT, { depthBuffer: false });
  worldBatch: Batch;
  groundBatch: Batch;
  uiBatch: Batch;
  screenGeometry = new THREE.PlaneGeometry(2, 2);
  displayMaterial: THREE.ShaderMaterial;
  private displayMesh: THREE.Mesh;
  private cast: CastLibrary | null = null;
  private castRenderer = new CastRenderer();
  private skyClock = new SkyClock(
    typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  private faceDirector = new FaceDirector();
  /** The stickman's face this frame; every stickman drawn wears it. */
  private face: FacePose | null = null;
  private plankTracker = new PlankVariantTracker();
  private shadowRenderer: ShadowRenderer;
  private mudRenderer: MudSplashRenderer;
  private smokeRenderer = new SmokeRenderer();
  private lightRenderer: LightRenderer;
  private treesTexture: THREE.Texture | null;
  private drawSize = new THREE.Vector2();
  private resolution = new WorldResolution();
  private gl: THREE.WebGLRenderer | null = null;
  private warmupStarted = false;
  private warmupHandle: number | null = null;
  private disposed = false;
  private loadOriginalPage?: OriginalPageLoader;
  private originalPages = new Set<number>(EAGER_ORIGINAL_PAGE >= 0 ? [EAGER_ORIGINAL_PAGE] : []);
  private batches: Batch[];
  private sortedActors: Actor[] = [];
  private lastCameraRight = VIEW_WIDTH;
  private hasWorldFrame = false;
  constructor(textures: THREE.Texture[], cast?: Promise<CastLibrary>, loadOriginalPage?: OriginalPageLoader) {
    this.camera.position.z = 10;
    this.loadOriginalPage = loadOriginalPage;
    const onPageNeeded = loadOriginalPage ? (page: number) => this.requestOriginalPage(page) : undefined;
    const groundTexture = textures[assets.pages.length + stageNames.indexOf('ground')];
    this.shadowRenderer = new ShadowRenderer(groundTexture);
    this.mudRenderer = new MudSplashRenderer(groundTexture);
    this.treesTexture = textures[assets.pages.length + stageNames.indexOf('trees')] ?? null;
    const lightBatch = new Batch(textures, undefined, { maxQuads: 64, needArt: false, needLit: false });
    this.lightRenderer = new LightRenderer(lightBatch);
    this.worldBatch = new Batch(textures, onPageNeeded, { maxQuads: 1024, needArt: true, needLit: true });
    this.groundBatch = new Batch(textures, onPageNeeded, { maxQuads: 64, needArt: false, needLit: true });
    this.uiBatch = new Batch(textures, onPageNeeded, { maxQuads: 512, needArt: true, needLit: false });
    this.batches = [this.worldBatch, this.groundBatch, this.uiBatch, lightBatch];
    this.uiBatch.useUI = true;
    this.batchScene.add(this.worldBatch.mesh);
    this.batchScene.matrixWorldAutoUpdate = false;
    this.batchScene.updateMatrixWorld(true);
    this.groundScene.add(this.groundBatch.mesh);
    this.groundScene.matrixWorldAutoUpdate = false;
    this.groundScene.updateMatrixWorld(true);
    this.displayMaterial = screenMaterial(
      `
      uniform sampler2D image;uniform float rate;varying vec2 at;
      void main(){vec4 tex=texture2D(image,at);float gray=dot(tex.rgb,vec3(.21,.71,.07));gl_FragColor=vec4(mix(tex.rgb,vec3(gray),rate),tex.a);}
    `,
      { image: { value: this.worldTarget.texture }, rate: { value: 0 } },
    );
    const display = new THREE.Mesh(this.screenGeometry, this.displayMaterial);
    display.frustumCulled = false;
    display.renderOrder = -10;
    this.displayMesh = display;
    this.uiBatch.mesh.renderOrder = 0;
    this.screen.add(display, this.uiBatch.mesh);
    this.screen.matrixWorldAutoUpdate = false;
    this.screen.updateMatrixWorld(true);
    if (cast) {
      this.ready = cast.then((library) => {
        if (!this.disposed) {
          this.cast = library;
          this.revision++;
          if (this.gl) this.startWarmup();
        }
      });
      // Without the models the game plays on with the sprites. `ready` still rejects for game:shot.
      this.ready.catch(() => this.requestAllOriginalPages());
    }
  }
  private requestOriginalPage(page: number) {
    if (!this.loadOriginalPage || this.disposed) return;
    if (page < 0 || page >= TEXTURES || this.originalPages.has(page)) return;
    this.originalPages.add(page);
    const p = this.loadOriginalPage(page).then(
      (texture) => {
        if (this.disposed) return;
        for (const batch of this.batches) batch.setTexture(page, texture);
        this.revision++;
      },
      (error) => {
        // The page stays in `originalPages`: it is not asked for again. `Batch.quad` asks on every
        // tick, so a retry here would be a request per tick for as long as the page is unreachable.
        if (!this.disposed) console.error(`Unable to load original atlas page ${page}`, error);
        throw error;
      },
    );
    this.ready = Promise.all([this.ready, p]).then(() => undefined);
    this.ready.catch(() => {});
  }
  private requestAllOriginalPages() {
    for (let i = 0; i < assets.pages.length; i++) this.requestOriginalPage(i);
    // 2D reference mode uses the painted `wheel.webp` (with baked hub highlight) rather than `wheel.flat.webp`.
    this.requestOriginalPage(assets.pages.length + stageNames.indexOf('wheel'));
  }
  private planWorld(g: Game, library: CastLibrary, sky: Daylight): WorldStep[] {
    const b = this.worldBatch;
    b.begin();
    this.smokeRenderer.begin();
    const steps: WorldStep[] = [];
    let segStart = 0;
    const flush = () => {
      if (b.count > segStart) {
        steps.push({ kind: 'batch', start: segStart, count: b.count - segStart });
        segStart = b.count;
      }
    };
    const flushSmoke = () => {
      const range = this.smokeRenderer.flushSegment();
      if (range) steps.push({ kind: 'smoke', start: range.start, count: range.count });
    };
    // The change of material at the hero highlight is already a draw boundary.
    segStart = drawStageBack(b, g, true, sky);
    steps.push({ kind: 'stage', start: 0, count: segStart });
    // The bonus ghost: in 3D the Stickman's red aura takes its place (cast-aura.ts), drawn with him.
    if (g.bonus > 0 && g.player.visible && !library.bySprite.has(g.player.sprite)) {
      const gx = g.player.x - g.viewX + Math.sin(g.tickCount * 13) * 5;
      const gy = g.player.y + Math.cos(g.tickCount * 7) * 5;
      b.sprite(g.player.sprite, g.player.frame, gx, gy, g.player.sx, 1, 0, 0xff0000, 0.5);
    }
    const aura = playerAura(g);
    const sorted = this.sortedActors;
    sorted.length = g.actors.length;
    for (let i = 0; i < g.actors.length; i++) sorted[i] = g.actors[i]!;
    sorted.sort((a, b) => b.depth - a.depth || a.id - b.id);
    for (let i = 0; i < sorted.length; i++) {
      const e = sorted[i]!;
      if (
        e.kind === 'skull' ||
        e.kind === 'mud' ||
        isMudSprite(e.sprite) ||
        (this.hideUI && e.kind === 'float')
      )
        continue;
      if (!e.visible || !e.alive) continue;
      if (e.kind !== 'float' && e.sprite && library.bySprite.has(e.sprite)) {
        flushSmoke();
        if (e.kind === 'hp' || e.kind === 'bonus' || e.kind === 'shield') {
          const tint = e.kind === 'shield' ? 0x8ddaff : e.kind === 'hp' ? 0xff8870 : 0xffd06a;
          b.sprite('s_powerup_glow', 0, e.x - g.viewX, e.y, 1, 1, 0, tint, 0.52 * e.alpha);
        }
        flush();
        if (e.alpha > 0 && e.sx !== 0 && e.sy !== 0) {
          steps.push({
            kind: 'cast',
            draw: {
              actor: e,
              loopSource: e,
              sprite: e.sprite,
              frame: e.frame,
              x: (e.x | 0) - g.viewX,
              y: e.y,
              sx: e.sx,
              sy: e.sy,
              angle: e.angle,
              color: e.color,
              alpha: e.alpha,
              tick: g.tickCount,
              beanFlight: e.sprite === 's_bean_die' ? beanDeathFlightOf(e) : undefined,
              aura: e === g.player && (aura.immortal > 0 || aura.bonus > 0) ? aura : undefined,
            },
          });
        }
      } else if (e.kind !== 'float' && e.sprite && isSmokeSprite(e.sprite)) {
        flush();
        this.smokeRenderer.addActor(e, g.viewX);
      } else {
        flushSmoke();
        drawActor(b, e, g, this.plankTracker.spriteFor(e));
      }
    }
    flush();
    flushSmoke();
    b.end();
    this.smokeRenderer.end();
    return steps;
  }
  private faceFor(draw: CastDraw): FacePose | undefined {
    // a draw with no actor of its own wears the face of the one it follows
    const of = draw.actor ?? draw.loopSource;
    const fixed = of && stagedFaces.faces.get(of.id);
    if (fixed) return fixed;
    if (draw.sprite === 's_stickman_die') return deathFace(draw.frame);
    return this.face ?? undefined;
  }
  /** Observe the current game state so plank debris matches its broken crate's wood variant. */
  observe(g: Game) {
    this.plankTracker.observe(g);
    // the face has timed expressions too: a scripted run of `game:shot` is watched tick by tick
    this.face = this.faceDirector.update(g);
  }
  render(gl: THREE.WebGLRenderer, g: Game, still = false, uiOnly = false) {
    if (this.lastCameraRight !== g.width) {
      this.lastCameraRight = g.width;
      this.camera.right = g.width;
      this.camera.updateProjectionMatrix();
    }
    const use3D = !this.sprites && !!this.cast;
    // Fast path when only UI changed (e.g. touch Thumbstick moving at 60/120 Hz or pause fade):
    // reuse the cached offscreen `worldTarget` and redraw only `uiBatch` over it.
    if (uiOnly && !still && this.hasWorldFrame) {
      this.uiBatch.original = this.sprites;
      drawUI(this.uiBatch, g, this.hideUI, use3D, this.tutorialVariant, this.promptOpen, this.stick);
      const prevAutoClear = gl.autoClear;
      gl.autoClear = false;
      gl.setRenderTarget(null);
      gl.render(this.screen, this.camera);
      gl.autoClear = prevAutoClear;
      return;
    }

    this.plankTracker.observe(g);
    this.face = this.faceDirector.update(g);
    gl.getDrawingBufferSize(this.drawSize);
    if (!still && !this.sprites && this.cast) this.resolution.fit(this.drawSize, performance.now());
    if (this.worldTarget.width !== this.drawSize.x || this.worldTarget.height !== this.drawSize.y) {
      this.worldTarget.setSize(this.drawSize.x, this.drawSize.y);
    }
    if (this.sprites) this.requestAllOriginalPages();
    this.worldBatch.original = this.sprites;
    this.uiBatch.original = this.sprites;
    // The light system goes with the 3D Cast: the 2D reference picture has neither.
    this.worldBatch.lit = use3D;
    this.groundBatch.lit = use3D;
    // Staged shots have an absolute run tick and no preceding menu or score screen.
    let sky: Daylight;
    if (still) {
      const hour = runHour(g.started ? g.tickCount : 0);
      sky = daylightAt(
        g.width,
        hour,
        g.tickCount / HZ,
        Number(g.score > DAY_CYCLE.auroraScore),
        g.started ? afternoonLight(hour, Number(g.score >= DAY_CYCLE.goldenScore)) : 1,
      );
    } else sky = this.skyClock.update(g);
    const glow = use3D ? glowLights(g) : [];
    if (use3D) {
      this.worldBatch.setLights(g.width, g.viewX, glow, sky);
      this.groundBatch.setLights(g.width, g.viewX, glow, sky);
    }
    drawGround(this.groundBatch, g, true, use3D, sky);
    drawUI(this.uiBatch, g, this.hideUI, use3D, this.tutorialVariant, this.promptOpen, this.stick);
    this.displayMaterial.uniforms.rate!.value = use3D && !still ? sky.gray : g.grayscale;

    const prevAutoClear = gl.autoClear;
    const prevClipping = gl.localClippingEnabled;
    gl.autoClear = false;

    if (!use3D) {
      drawWorld(this.worldBatch, g, this.hideUI);
      gl.setRenderTarget(this.worldTarget);
      gl.setClearColor(0x000000, 1);
      gl.clear(true, false, false);
      gl.render(this.batchScene, this.camera);
      // the ground goes over the Cast: its grass stands in front of their feet
      gl.render(this.groundScene, this.camera);
    } else {
      gl.localClippingEnabled = true;
      const steps = this.planWorld(g, this.cast!, sky);
      gl.setRenderTarget(this.worldTarget);
      gl.setClearColor(0x000000, 1);
      gl.clear(true, false, false);
      this.castRenderer.beginFrame({
        viewX: g.viewX,
        width: g.width,
        trees: this.treesTexture,
        daylight: sky,
        glow,
      });
      for (const step of steps) {
        if (step.kind === 'stage' || step.kind === 'batch') {
          this.worldBatch.selectSegment(step.start, step.count);
          gl.setRenderTarget(this.worldTarget);
          gl.render(this.batchScene, this.camera);
          if (step.kind === 'stage') this.lightRenderer.render(gl, g, this.camera, this.worldTarget, sky);
        } else if (step.kind === 'smoke') {
          gl.setRenderTarget(this.worldTarget);
          this.smokeRenderer.renderRange(gl, this.camera, step.start, step.count);
        } else {
          if (step.draw.sprite.startsWith('s_stickman')) step.draw.face = this.faceFor(step.draw);
          this.castRenderer.renderActor(gl, this.cast!, step.draw, g.width, this.worldTarget);
        }
      }
      this.castRenderer.endFrame();
      // the ground goes over the Cast: its grass stands in front of their feet
      gl.setRenderTarget(this.worldTarget);
      gl.render(this.groundScene, this.camera);
      this.shadowRenderer.render(gl, g, this.cast!, this.camera, (e) => beanDeathFlightOf(e));
      this.mudRenderer.render(gl, g, this.camera, this.worldTarget);
    }
    this.hasWorldFrame = true;

    // `displayMesh` is an opaque full-screen quad and the default canvas has no depth buffer, so
    // clearing the canvas before blitting `worldTarget` is unnecessary.
    gl.setRenderTarget(null);
    gl.render(this.screen, this.camera);

    gl.autoClear = prevAutoClear;
    gl.localClippingEnabled = prevClipping;

    if (!this.gl) {
      this.gl = gl;
      gl.domElement.addEventListener('webglcontextrestored', this.restartWarmup);
    }
    // a no-op once the warm-up has started; after a restored context it starts here again, behind
    // the frame that has rebuilt the Cast's environment
    if (this.cast) this.startWarmup();
  }
  /** A restored context has lost every program: the next drawn frame starts the warm-up again. */
  private restartWarmup = () => {
    this.hasWorldFrame = false;
    if (this.warmupHandle !== null) cancelAnimationFrame(this.warmupHandle);
    this.warmupHandle = null;
    this.warmupStarted = false;
  };
  /**
   * Precompile every shader program used in play, one small step per animation frame via
   * `compileAsync` (`KHR_parallel_shader_compile`), without relying on `render` being called again.
   */
  private startWarmup() {
    if (this.warmupStarted || this.disposed || !this.gl || !this.cast) return;
    if (typeof requestAnimationFrame !== 'function') return;
    this.warmupStarted = true;
    const gl = this.gl;
    const library = this.cast;
    const steps: (() => Promise<unknown>[])[] = [
      ...this.castRenderer.warmupSteps(gl, library, this.worldTarget),
      () => {
        gl.localClippingEnabled = true;
        gl.setRenderTarget(this.worldTarget);
        return [
          this.worldBatch.warmup(gl, this.camera, true),
          this.shadowRenderer.warmup(gl, this.camera),
          this.smokeRenderer.warmup(gl, this.camera),
          ...this.lightRenderer.warmup(gl, this.camera, this.worldTarget),
        ];
      },
      () => {
        gl.localClippingEnabled = true;
        return this.mudRenderer.warmup(gl, this.camera, this.worldTarget);
      },
      () => {
        gl.localClippingEnabled = false;
        gl.setRenderTarget(null);
        return [gl.compileAsync(this.displayMesh, this.camera), this.uiBatch.warmup(gl, this.camera, false)];
      },
    ];
    let index = 0;
    const runNext = () => {
      this.warmupHandle = null;
      if (this.disposed || gl.getContext().isContextLost()) return;
      const step = steps[index++];
      if (!step) return;
      withPreservedState(gl, () => {
        for (const p of step()) p.catch(() => {});
      });
      if (index < steps.length && !this.disposed) {
        this.warmupHandle = requestAnimationFrame(runNext);
      }
    };
    this.warmupHandle = requestAnimationFrame(runNext);
  }
  dispose() {
    this.disposed = true;
    if (this.warmupHandle !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(this.warmupHandle);
      this.warmupHandle = null;
    }
    this.gl?.domElement.removeEventListener('webglcontextrestored', this.restartWarmup);
    this.gl = null;
    this.castRenderer.dispose();
    this.shadowRenderer.dispose();
    this.mudRenderer.dispose();
    this.smokeRenderer.dispose();
    this.lightRenderer.dispose();
    this.worldBatch.dispose();
    this.groundBatch.dispose();
    this.uiBatch.dispose();
    this.worldTarget.dispose();
    this.screenGeometry.dispose();
    this.displayMaterial.dispose();
  }
}

export interface RenderFrameInput {
  game: Pick<
    Game,
    | 'tickCount'
    | 'mode'
    | 'started'
    | 'paused'
    | 'pauseOpaque'
    | 'width'
    | 'viewX'
    | 'guiVisible'
    | 'needsName'
    | 'scoreName'
    | 'nextId'
    | 'board'
    | 'player'
  >;
  renderer: Pick<GameRenderer, 'revision' | 'hideUI' | 'promptOpen' | 'sprites' | 'tutorialVariant'> & {
    stick?: StickFrame | null;
  };
  /** Drawing buffer size in physical pixels (`gl.getDrawingBufferSize`). */
  bufferWidth: number;
  bufferHeight: number;
  /** R3F canvas CSS size and DPR; any change triggers `gl.setSize`, which clears the canvas. */
  canvasWidth: number;
  canvasHeight: number;
  dpr: number;
  /** Incremented on canvas/page invalidations (WebGL context restored, page becoming visible again). */
  epoch?: number;
}

/**
 * Key over every input that can change the rendered canvas. Two consecutive animation frames with
 * the same key produce an identical picture, so the frame loop can skip `GameRenderer.render`.
 * Kept in one place so new non-tick inputs (or a `GameRenderer.revision` bump) are easy to add.
 * The player's `sx`, `sprite`, `frame` and `action` are in it because input changes them between
 * two ticks (a turn, a punch): they are not redundant with `tickCount`.
 */
/**
 * Key over every input that affects the offscreen world (`worldTarget`). When this matches the
 * previous frame but `renderFrameKey` changed (e.g. touch Thumbstick movement or pause fade),
 * `GameRenderer.render(..., uiOnly = true)` skips the 3D world pass and redraws only `uiBatch`.
 */
export function worldFrameKey({
  game,
  renderer,
  bufferWidth,
  bufferHeight,
  canvasWidth,
  canvasHeight,
  dpr,
  epoch = 0,
}: RenderFrameInput): string {
  const p = game.player;
  return `${game.tickCount}|${game.mode}|${game.started ? 1 : 0}|${game.paused ? 1 : 0}|${game.width}|${game.viewX}|${game.nextId}|${p.visible ? 1 : 0}|${p.alive ? 1 : 0}|${p.sx}|${p.sprite}|${p.frame}|${p.action}|${renderer.revision}|${renderer.hideUI ? 1 : 0}|${renderer.sprites ? 1 : 0}|${bufferWidth}|${bufferHeight}|${canvasWidth}|${canvasHeight}|${dpr}|${epoch}`;
}

export function renderFrameKey(input: RenderFrameInput): string {
  const { game, renderer } = input;
  const latest = game.board.latest;
  const latestKey = latest ? `${latest.name}\x1f${latest.score}` : '';
  return `${worldFrameKey(input)}|${game.pauseOpaque}|${game.guiVisible ? 1 : 0}|${game.needsName ? 1 : 0}|${game.scoreName}|${latestKey}|${game.board.revision}|${renderer.promptOpen ? 1 : 0}|${renderer.tutorialVariant}|${stickFrameKey(renderer.stick ?? null)}`;
}
