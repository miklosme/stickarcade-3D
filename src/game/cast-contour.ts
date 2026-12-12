import * as THREE from 'three';

// The cast contour: a thin line around a model's outer silhouette, drawn the way the smoke draws
// its contour (src/game/smoke.ts). Every mesh gets a shell, pushed out along smoothed normals by
// CONTOUR_PX in view space, in a darker, greyer shade of the mesh's own colour. The shells write no
// depth and draw before every fill (renderOrder -1), so the fills cover them wherever the model
// is, and the line shows only around the outer edge, with no lines where parts overlap.

/**
 * Models that get the contour, each with the lightness of its line as a fraction of the fill's
 * lightness. The Sheep's is darker than the Skeleton's: its fleece is near white.
 */
export const CONTOUR_MODELS = new Map<string, number>([
  ['models/skeleton', 0.4],
  ['models/sheep', 0.28],
]);

/** Contour width in game px. The Cast camera's view units are game px, so it does not scale with the actor. */
export const CONTOUR_PX = 0.7;

/** The contour colour of a fill colour: the same hue, much darker and greyer. */
export function contourColor(fill: THREE.Color, lightness = 0.4, out = new THREE.Color()): THREE.Color {
  const hsl = fill.getHSL({ h: 0, s: 0, l: 0 });
  return out.setHSL(hsl.h, hsl.s * 0.4, hsl.l * lightness);
}

/**
 * Normals averaged over vertices at the same position, so a shell does not split open along hard
 * edges and UV seams. Cached on the geometry, which clones of a model share.
 */
export function contourNormals(geometry: THREE.BufferGeometry): THREE.BufferAttribute {
  const existing = geometry.getAttribute('contourNormal');
  if (existing) return existing as THREE.BufferAttribute;
  const pos = geometry.getAttribute('position');
  const nrm = geometry.getAttribute('normal');
  const sums = new Map<string, THREE.Vector3>();
  const keys: string[] = [];
  for (let i = 0; i < pos.count; i++) {
    const key = `${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}`;
    keys.push(key);
    const sum = sums.get(key) ?? new THREE.Vector3();
    if (nrm) sum.set(sum.x + nrm.getX(i), sum.y + nrm.getY(i), sum.z + nrm.getZ(i));
    sums.set(key, sum);
  }
  const out = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  keys.forEach((key, i) => {
    v.copy(sums.get(key)!).normalize();
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
  });
  const attribute = new THREE.BufferAttribute(out, 3);
  geometry.setAttribute('contourNormal', attribute);
  return attribute;
}

const WIDTH_UNIFORM = { value: CONTOUR_PX };

export interface ContourShell {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  /** The contour colour of the mesh's untinted fill. */
  baseColor: THREE.Color;
}

function contourMaterial(color: THREE.Color, clip: THREE.Plane[] | null): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ color, depthWrite: false, clippingPlanes: clip });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.contourWidth = WIDTH_UNIFORM;
    shader.vertexShader =
      'attribute vec3 contourNormal;\nuniform float contourWidth;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        `vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
        mvPosition.xyz += normalize( normalMatrix * contourNormal ) * contourWidth;
        gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  material.customProgramCacheKey = () => 'cast-contour-v1';
  return material;
}

/** Give every mesh under `root` a contour shell. Call after the meshes have their final materials. */
export function addContour(root: THREE.Object3D, lightness = 0.4): ContourShell[] {
  const meshes: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !(o as THREE.SkinnedMesh).isSkinnedMesh) meshes.push(o as THREE.Mesh);
  });
  // Deduplicate contour materials across meshes sharing the same tint colour and clipping planes
  // (e.g. Skeleton's 17 bone parts share 1 contour material instead of 17 distinct materials).
  const byKey = new Map<string, { material: THREE.MeshBasicMaterial; baseColor: THREE.Color }>();
  const shells: ContourShell[] = [];
  for (const mesh of meshes) {
    contourNormals(mesh.geometry);
    const fill = [mesh.material].flat()[0] as THREE.MeshStandardMaterial;
    const baseColor = contourColor(fill.color ?? new THREE.Color(0xffffff), lightness);
    const clip = fill.clippingPlanes ?? null;
    const key = `${baseColor.getHex()}:${clip ? clip.length : 0}`;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { material: contourMaterial(baseColor.clone(), clip), baseColor };
      byKey.set(key, entry);
    }
    const shell = new THREE.Mesh(mesh.geometry, entry.material);
    shell.name = `${mesh.name}_contour`;
    shell.renderOrder = -1;
    shell.matrixAutoUpdate = false;
    shell.updateMatrix();
    shell.raycast = () => {};
    mesh.add(shell);
    shells.push({ mesh: shell, material: entry.material, baseColor: entry.baseColor });
  }
  return shells;
}

/** Match the shells to the actor's look: tinted like the fills when the actor carries a colour other than white. */
const TINT = new THREE.Color();

export function applyContourAppearance(shells: ContourShell[], color: number) {
  if (color === 0xffffff) {
    for (const shell of shells) shell.material.color.copy(shell.baseColor);
    return;
  }
  TINT.setHex(color);
  for (const shell of shells) {
    shell.material.color.copy(shell.baseColor).multiply(TINT);
  }
}
