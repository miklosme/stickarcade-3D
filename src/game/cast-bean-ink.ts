// Procedural 3D metaball renderer for the Bean's death (`s_bean_die`) in CastRenderer.
//
// Reads the deterministic blob field from `beanDeathField(frame)` (src/anim/bean.ts) and
// raymarches a C2-smooth polynomial union (`smin`) of the ellipsoids in model space, clipped
// smoothly at the ground plane (y = 0). This gives liquid ink merging, concave necking between
// the upper and lower spheres, and organic pinch-off into charcoal-black drops.
//
// The raymarch only finds the surface: it runs inside a MeshStandardMaterial that CastRenderer
// prepares exactly like the living bean's rubber (`prepareCastMaterial`), so the ink is lit by the
// same sun, hemisphere fill, stage environment reflection and warm Fresnel rim as the bean it
// comes from, and keeps the bean's shine.
import * as THREE from 'three';
import { beanDeathField, INK_BLOBS } from '../anim/bean';

const MAX_BLOBS = INK_BLOBS;
/**
 * Model units kept around the ink for its anti-aliased edge. The shader's distance estimate runs
 * short beside flat puddles: along the quad's border it reads as little as 2.76 (frame 8) where
 * the margin is 4.6. The shader caps the edge's width (`MAX_PX_SIZE` × 0.9) below that, so the
 * quad covers the edge at any framebuffer scale.
 */
const EDGE_MARGIN = 4;
/** Largest pixel footprint, in model units, that the shader widens the edge for. */
const MAX_PX_SIZE = 2.5;

/** Stretches the unit quad over this frame's ink, so no pixel outside it is shaded. */
const INK_VERTEX_DECL = /* glsl */ `
uniform vec4 uRect; // xy = lower left corner, zw = size, in model space
varying vec2 vInkLocal;
`;

const INK_VERTEX_BODY = /* glsl */ `
#include <begin_vertex>
transformed = vec3( uRect.xy + ( position.xy + 0.5 ) * uRect.zw, 0.0 );
vInkLocal = transformed.xy;
`;

const INK_FRAGMENT_DECL = /* glsl */ `
uniform int uCount;
uniform int uTierSplit;
uniform vec4 uBlobPos[${MAX_BLOBS}]; // xyz = center, w = cos(angle)
uniform vec4 uBlobRad[${MAX_BLOBS}]; // xyz = semi-axes, w = sin(angle)
uniform vec3 uBlobInvR[${MAX_BLOBS}]; // 1.0 / semi-axes
uniform vec3 uBlend;                 // x = mainBlend, y = dropBlend, z = budBlend
uniform vec2 uZBounds;               // x = zStart, y = maxDist
uniform mat3 uNormalMat;
varying vec2 vInkLocal;

// The Cast's flat-puddle treatment (prepareCastMaterial) reads a per-mesh varying; the ink decides
// it per pixel, so a puddle lying low on the grass does not catch the grazing sky reflection and rim.
float inkFlat = 0.0;
#define vCastFlat inkFlat

// Cubic polynomial smooth minimum (C2-continuous normals, exact outside blend zone).
float smin(float a, float b, float k) {
  if (k <= 0.001) return min(a, b);
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * h * k * (1.0 / 6.0);
}

// Smooth maximum (for a soft rounded liquid meniscus where ink touches the ground y = 0).
float smax(float a, float b, float k) {
  return -smin(-a, -b, k);
}

// Signed distance to a Z-rotated ellipsoid (IQ gradient-normalized approximation).
float sdBlob(vec3 p, vec4 posCos, vec4 radSin, vec3 invR) {
  vec3 q = p - posCos.xyz;
  float c = posCos.w;
  float s = radSin.w;
  vec3 local = vec3(c * q.x + s * q.y, -s * q.x + c * q.y, q.z);
  vec3 scaled = local * invR;
  float k0 = length(scaled);
  if (k0 < 1e-4) {
    vec3 r = radSin.xyz;
    return -min(r.x, min(r.y, r.z));
  }
  float k1 = length(scaled * invR);
  return k0 * (k0 - 1.0) / max(k1, 1e-5);
}

float mapInk(vec3 p) {
  float dMain = 1e5;
  float dDrop = 1e5;
  for (int i = 0; i < ${MAX_BLOBS}; i++) {
    if (i >= uCount) break;
    float d = sdBlob(p, uBlobPos[i], uBlobRad[i], uBlobInvR[i]);
    if (i < uTierSplit) {
      dMain = smin(dMain, d, uBlend.x);
    } else {
      dDrop = smin(dDrop, d, uBlend.y);
    }
  }
  float d = dMain;
  if (uTierSplit < uCount) {
    d = smin(dMain, dDrop, uBlend.z);
  }
  // Never poke below the grass root line (y = 5.8); soften contact into a liquid meniscus.
  return smax(d, 5.8 - p.y, 0.85);
}

vec3 calcInkNormal(vec3 p) {
  const vec2 e = vec2(0.08, -0.08);
  vec3 g =
    e.xyy * mapInk(p + e.xyy) +
    e.yyx * mapInk(p + e.yyx) +
    e.yxy * mapInk(p + e.yxy) +
    e.xxx * mapInk(p + e.xxx);
  // On a saddle between two necking blobs the gradient can vanish: face the camera there.
  float len = length(g);
  return len > 1e-5 ? g / len : vec3(0.0, 0.0, 1.0);
}
`;

/** Raymarches the ink at the start of the fragment: discards misses, sets alpha and the normal. */
const INK_FRAGMENT_MARCH = /* glsl */ `
vec3 inkNormal = vec3(0.0, 0.0, 1.0);
{
  if (uCount <= 0) discard;

  float pxSize = clamp(max(fwidth(vInkLocal.x), fwidth(vInkLocal.y)), 0.25, ${MAX_PX_SIZE.toFixed(1)});

  // Fast 2D XY bounding reject so empty quad pixels exit immediately.
  float xyBound = 1e5;
  for (int i = 0; i < ${MAX_BLOBS}; i++) {
    if (i >= uCount) break;
    float maxR = max(uBlobRad[i].x, uBlobRad[i].y);
    xyBound = min(xyBound, length(vInkLocal - uBlobPos[i].xy) - maxR);
  }
  if (xyBound > max(uBlend.x, uBlend.z) * 0.55 + pxSize * 2.0) discard;

  // Orthographic ray along -Z in model space.
  float zStart = uZBounds.x;
  float t = 0.0;
  float minD = 1e5;
  float minT = 0.0;
  bool hit = false;

  for (int march = 0; march < 44; march++) {
    vec3 p = vec3(vInkLocal, zStart - t);
    float d = mapInk(p);
    if (d < minD) {
      minD = d;
      minT = t;
    }
    if (d < 0.015) {
      hit = true;
      break;
    }
    t += max(d * 0.85, 0.08);
    if (t > uZBounds.y) break;
  }

  float hitT = t;
  if (!hit) {
    float aaWidth = pxSize * 0.9;
    if (minD > aaWidth) discard;
    diffuseColor.a *= 1.0 - smoothstep(0.0, aaWidth, minD);
    hitT = minT;
  }

  vec3 hitPos = vec3(vInkLocal, zStart - hitT);
  vec3 nLocal = calcInkNormal(hitPos);
  // The camera looks down -Z without rotating, so world space is view space.
  inkNormal = normalize(uNormalMat * nLocal);
  inkFlat = (1.0 - smoothstep(7.2, 11.5, hitPos.y)) * smoothstep(0.62, 0.92, inkNormal.y);
}
#include <clipping_planes_fragment>
`;

const INK_FRAGMENT_NORMAL = /* glsl */ `
#include <normal_fragment_maps>
normal = inkNormal;
`;

const TINT = new THREE.Color();

export class BeanInkRenderer {
  readonly wrapper = new THREE.Group();
  private mesh: THREE.Mesh;
  private geometry: THREE.PlaneGeometry;
  private material: THREE.MeshStandardMaterial;
  private baseColor: THREE.Color;
  private blobPos: THREE.Vector4[];
  private blobRad: THREE.Vector4[];
  private blobInvR: THREE.Vector3[];
  private blendUniform = new THREE.Vector3();
  private zBounds = new THREE.Vector2(28, 56);
  private normalMat = new THREE.Matrix3();
  private rect = new THREE.Vector4();
  private uniforms: Record<'uCount' | 'uTierSplit', { value: number }> & Record<string, THREE.IUniform>;

  /**
   * `prepareMaterial` is the Cast's own material setup (`prepareCastMaterial` for the bean's rubber),
   * applied after the ink's raymarch hooks so it adds its rim and light scaling on top of them.
   */
  constructor(prepareMaterial: (material: THREE.MeshStandardMaterial) => void) {
    this.blobPos = Array.from({ length: MAX_BLOBS }, () => new THREE.Vector4());
    this.blobRad = Array.from({ length: MAX_BLOBS }, () => new THREE.Vector4());
    this.blobInvR = Array.from({ length: MAX_BLOBS }, () => new THREE.Vector3(1, 1, 1));
    // A unit square: `uRect` stretches it over the ink of the frame being drawn.
    this.geometry = new THREE.PlaneGeometry(1, 1);
    this.uniforms = {
      uCount: { value: 0 },
      uTierSplit: { value: 0 },
      uBlobPos: { value: this.blobPos },
      uBlobRad: { value: this.blobRad },
      uBlobInvR: { value: this.blobInvR },
      uBlend: { value: this.blendUniform },
      uZBounds: { value: this.zBounds },
      uNormalMat: { value: this.normalMat },
      uRect: { value: this.rect },
    };
    // The bean's rubber, as its GLB has it (src/game/cast.ts tunes it the same way for both).
    this.material = new THREE.MeshStandardMaterial({
      name: 'rubber',
      color: new THREE.Color(0.019, 0.019, 0.024),
      roughness: 0.42,
      metalness: 0,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader =
        INK_VERTEX_DECL + shader.vertexShader.replace('#include <begin_vertex>', INK_VERTEX_BODY);
      shader.fragmentShader =
        INK_FRAGMENT_DECL +
        shader.fragmentShader
          .replace('#include <clipping_planes_fragment>', INK_FRAGMENT_MARCH)
          .replace('#include <normal_fragment_maps>', INK_FRAGMENT_NORMAL);
    };
    this.material.customProgramCacheKey = () => 'bean-ink-v2';
    prepareMaterial(this.material);
    this.baseColor = this.material.color.clone();
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.wrapper.add(this.mesh);
  }

  /**
   * Updates the shader uniforms and world transform for one stepped frame of `s_bean_die`.
   * Returns false when all ink has vanished (nothing to render).
   */
  prepare(
    frame: number,
    x: number,
    y: number,
    sx: number,
    sy: number,
    angleDeg: number,
    colorHex: number,
    flightDistance?: number,
  ): boolean {
    const field = beanDeathField(frame, flightDistance);
    // The shader blends the first `uTierSplit` blobs as the body and the rest as drops, so pack
    // tier 0 first. The quad is fitted to what is packed.
    let idx = 0;
    let tier0 = 0;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let tier = 0; tier <= 1; tier++) {
      for (const b of field.blobs) {
        if (b.tier !== tier || b.radius.x <= 0.1 || b.radius.y <= 0.1 || b.radius.z <= 0.1) continue;
        this.blobPos[idx]!.set(b.position.x, b.position.y, b.position.z, Math.cos(b.angle));
        this.blobRad[idx]!.set(b.radius.x, b.radius.y, b.radius.z, Math.sin(b.angle));
        this.blobInvR[idx]!.set(1 / b.radius.x, 1 / b.radius.y, 1 / b.radius.z);
        idx++;
        const reach = Math.max(b.radius.x, b.radius.y);
        minX = Math.min(minX, b.position.x - reach);
        maxX = Math.max(maxX, b.position.x + reach);
        minY = Math.min(minY, b.position.y - reach);
        maxY = Math.max(maxY, b.position.y + reach);
        minZ = Math.min(minZ, b.position.z - b.radius.z);
        maxZ = Math.max(maxZ, b.position.z + b.radius.z);
      }
      if (tier === 0) tier0 = idx;
    }
    const count = idx;
    if (count === 0) return false;
    // Room for the smooth union's swell between blobs and for the anti-aliased edge.
    const margin = Math.max(field.mainBlend, field.budBlend) * 0.55 + EDGE_MARGIN;
    this.rect.set(minX - margin, minY - margin, maxX - minX + 2 * margin, maxY - minY + 2 * margin);
    const zStart = Math.min(28, maxZ + margin);
    const zEnd = Math.max(-28, minZ - margin);
    this.zBounds.set(zStart, Math.max(1, zStart - zEnd));

    this.uniforms.uCount.value = count;
    this.uniforms.uTierSplit.value = tier0;
    this.blendUniform.set(field.mainBlend, field.dropBlend, field.budBlend);

    // Tinted like a living Cast material: its base colour times the actor's colour.
    this.material.color.copy(this.baseColor);
    if (colorHex !== 0xffffff) this.material.color.multiply(TINT.setHex(colorHex));

    const rad = (angleDeg * Math.PI) / 180;
    const zScale = (Math.abs(sx) + Math.abs(sy)) / 2;
    this.wrapper.position.set(x, -y, 0);
    this.wrapper.rotation.set(0, 0, rad);
    this.wrapper.scale.set(sx, sy, zScale);
    this.wrapper.updateMatrixWorld(true);
    this.normalMat.getNormalMatrix(this.wrapper.matrixWorld);
    return true;
  }

  /** Local-space bounding box of the prepared ink quad (`uRect` at `z = 0`). */
  getBounds(out = new THREE.Box3()): THREE.Box3 {
    out.min.set(this.rect.x, this.rect.y, 0);
    out.max.set(this.rect.x + this.rect.z, this.rect.y + this.rect.w, 0);
    return out;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
