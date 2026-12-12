// Load-time rigid-part mesh merging for CastRenderer.
//
// Characters such as Stickman, Skeleton, Sheep and Bean are built from 12–17 rigid meshes sharing
// one material (`rubber` or `bone`) that are transformed per keyframe. Merging same-material rigid
// meshes into a single indexed BufferGeometry driven by `uPartMatrices` + `uPartNormalMatrices`
// cuts draw calls by 60–80% while keeping vertex positions, non-uniform stretch normals, mirroring
// and silhouette contours bit-for-bit identical.
import * as THREE from 'three';
import { contourNormals, type ContourShell } from './cast-contour';

const MAX_MERGED_PARTS = 24;
const ZERO_MAT4 = new THREE.Matrix4().set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
const ZERO_MAT3 = new THREE.Matrix3().set(0, 0, 0, 0, 0, 0, 0, 0, 0);
const TEMP_SCALE = new THREE.Vector3();
const TEMP_INV_WRAPPER = new THREE.Matrix4();
const TEMP_PART_MAT = new THREE.Matrix4();

export interface MergedPartRef {
  /** Transform node left in the rig hierarchy (replaces the source mesh, keeping all children visible). */
  node: THREE.Object3D;
  /** Source geometry used for per-keyframe bounding box measurement and edge frustum culling. */
  geometry: THREE.BufferGeometry;
  /** Start offset and count inside the merged geometry's full index buffer. */
  indexStart: number;
  indexCount: number;
}

export interface MergedBatch {
  parts: MergedPartRef[];
  mesh: THREE.Mesh;
  contourMesh: THREE.Mesh | null;
  fullIndex: THREE.BufferAttribute;
  fullIndexData: Uint16Array | Uint32Array;
  clippedIndex: THREE.BufferAttribute;
  clippedIndexData: Uint16Array | Uint32Array;
  partMatrices: THREE.Matrix4[];
  partNormalMatrices: THREE.Matrix3[];
  partMatricesUniform: { value: THREE.Matrix4[] };
  partNormalMatricesUniform: { value: THREE.Matrix3[] };
}

export interface CachedBatchFrame {
  visible: boolean;
  /** Model-space (root-local) bounding sphere per part for edge frustum culling; null if hidden. */
  spheres: (THREE.Sphere | null)[];
  matrices: THREE.Matrix4[];
  normalMatrices: THREE.Matrix3[];
}

function isEligibleMesh(mesh: THREE.Mesh, contourMeshes: ReadonlySet<THREE.Object3D>): boolean {
  if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return false;
  if (contourMeshes.has(mesh)) return false;
  if (Array.isArray(mesh.material)) return false;
  // Never merge hidden template parts (e.g. bean's inkSphere).
  for (let p: THREE.Object3D | null = mesh; p; p = p.parent) {
    if (!p.visible) return false;
  }
  const mat = mesh.material as THREE.MeshStandardMaterial;
  // Stylized metal reads `modelMatrix * vec4(0,0,0,1)` for per-piece object center; keep separate.
  if (mat.name === 'steel' || mat.name === 'steelPanel' || mat.name === 'steelDark') return false;
  // Stickman eye/face parts are few and mutated by applyFace after keyframe caching.
  if (mat.name === 'eye' || mat.name === 'face') return false;
  return true;
}

function attributeSignature(geometry: THREE.BufferGeometry, hasContour: boolean): string {
  const hasUv = !!geometry.getAttribute('uv');
  const hasColor = !!geometry.getAttribute('color');
  const colorSize = hasColor ? geometry.getAttribute('color')!.itemSize : 0;
  return `${hasUv ? 'u' : ''}:${colorSize}:${hasContour ? 'c' : ''}`;
}

function mergeGeometries(
  parts: THREE.Mesh[],
  hasContour: boolean,
): {
  geometry: THREE.BufferGeometry;
  fullIndex: THREE.BufferAttribute;
  fullIndexData: Uint16Array | Uint32Array;
  ranges: { start: number; count: number }[];
} {
  const hasUv = !!parts[0]!.geometry.getAttribute('uv');
  const colorAttr0 = parts[0]!.geometry.getAttribute('color');
  const hasColor = !!colorAttr0;
  const colorSize = hasColor ? colorAttr0.itemSize : 0;

  let totalVerts = 0;
  let totalIndices = 0;
  for (const part of parts) {
    const g = part.geometry;
    const pos = g.getAttribute('position');
    totalVerts += pos.count;
    totalIndices += g.index ? g.index.count : pos.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const partIndices = new Float32Array(totalVerts);
  const uvs = hasUv ? new Float32Array(totalVerts * 2) : null;
  const colors = hasColor ? new Float32Array(totalVerts * colorSize) : null;
  const cNormals = hasContour ? new Float32Array(totalVerts * 3) : null;
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);
  const ranges: { start: number; count: number }[] = [];

  let vOffset = 0;
  let iOffset = 0;
  for (let partIdx = 0; partIdx < parts.length; partIdx++) {
    const g = parts[partIdx]!.geometry;
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    const uv = hasUv ? g.getAttribute('uv') : null;
    const col = hasColor ? g.getAttribute('color') : null;
    const cn = hasContour ? contourNormals(g) : null;
    const count = pos.count;

    for (let i = 0; i < count; i++) {
      const v = vOffset + i;
      const v3 = v * 3;
      positions[v3] = pos.getX(i);
      positions[v3 + 1] = pos.getY(i);
      positions[v3 + 2] = pos.getZ(i);
      if (nrm) {
        normals[v3] = nrm.getX(i);
        normals[v3 + 1] = nrm.getY(i);
        normals[v3 + 2] = nrm.getZ(i);
      }
      partIndices[v] = partIdx;
      if (uvs && uv) {
        uvs[v * 2] = uv.getX(i);
        uvs[v * 2 + 1] = uv.getY(i);
      }
      if (colors && col) {
        const vc = v * colorSize;
        colors[vc] = col.getX(i);
        colors[vc + 1] = col.getY(i);
        colors[vc + 2] = col.getZ(i);
        if (colorSize === 4) colors[vc + 3] = col.getW(i);
      }
      if (cNormals && cn) {
        cNormals[v3] = cn.getX(i);
        cNormals[v3 + 1] = cn.getY(i);
        cNormals[v3 + 2] = cn.getZ(i);
      }
    }

    const start = iOffset;
    if (g.index) {
      const idx = g.index;
      for (let i = 0; i < idx.count; i++) indices[iOffset++] = vOffset + idx.getX(i);
    } else {
      for (let i = 0; i < count; i++) indices[iOffset++] = vOffset + i;
    }
    ranges.push({ start, count: iOffset - start });
    vOffset += count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('aPartIndex', new THREE.BufferAttribute(partIndices, 1));
  if (uvs) merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) merged.setAttribute('color', new THREE.BufferAttribute(colors, colorSize));
  if (cNormals) merged.setAttribute('contourNormal', new THREE.BufferAttribute(cNormals, 3));
  const fullIndex = new THREE.BufferAttribute(indices, 1);
  merged.setIndex(fullIndex);
  return { geometry: merged, fullIndex, fullIndexData: indices, ranges };
}

function patchMergedFillMaterial(
  material: THREE.Material,
  partCount: number,
  partMatricesUniform: { value: THREE.Matrix4[] },
  partNormalMatricesUniform: { value: THREE.Matrix3[] },
) {
  const prevCompile = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.call(material, shader, renderer);
    shader.uniforms.uPartMatrices = partMatricesUniform;
    shader.uniforms.uPartNormalMatrices = partNormalMatricesUniform;
    shader.vertexShader =
      `attribute float aPartIndex;\nuniform mat4 uPartMatrices[${partCount}];\nuniform mat3 uPartNormalMatrices[${partCount}];\n` +
      shader.vertexShader
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
          int castPartIdx = int( aPartIndex + 0.5 );
          objectNormal = uPartNormalMatrices[ castPartIdx ] * objectNormal;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          transformed = ( uPartMatrices[ castPartIdx ] * vec4( transformed, 1.0 ) ).xyz;`,
        );
  };
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|rigid-merge-${partCount}`;
  material.needsUpdate = true;
}

function patchMergedContourMaterial(
  material: THREE.MeshBasicMaterial,
  partCount: number,
  partMatricesUniform: { value: THREE.Matrix4[] },
  partNormalMatricesUniform: { value: THREE.Matrix3[] },
) {
  const prevCompile = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.call(material, shader, renderer);
    shader.uniforms.uPartMatrices = partMatricesUniform;
    shader.uniforms.uPartNormalMatrices = partNormalMatricesUniform;
    shader.vertexShader =
      `attribute float aPartIndex;\nuniform mat4 uPartMatrices[${partCount}];\nuniform mat3 uPartNormalMatrices[${partCount}];\n` +
      shader.vertexShader.replace(
        /vec4 mvPosition = modelViewMatrix \* vec4\( transformed, 1\.0 \);[\s\S]*?gl_Position = projectionMatrix \* mvPosition;/,
        `int castPartIdx = int( aPartIndex + 0.5 );
        vec3 castPartPos = ( uPartMatrices[ castPartIdx ] * vec4( transformed, 1.0 ) ).xyz;
        vec3 castPartNrm = uPartNormalMatrices[ castPartIdx ] * contourNormal;
        float castPartLen = length( castPartNrm );
        vec4 mvPosition = modelViewMatrix * vec4( castPartPos, 1.0 );
        if ( castPartLen > 1e-4 ) {
          mvPosition.xyz += normalize( normalMatrix * castPartNrm ) * contourWidth;
        }
        gl_Position = projectionMatrix * mvPosition;`,
      );
  };
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|rigid-merge-${partCount}`;
  material.needsUpdate = true;
}

/**
 * Merges groups of >=2 rigid meshes sharing the same material under `root` into single GPU meshes
 * attached directly to `wrapper`. Source meshes remain in `root` with `visible = false` so rig
 * animation and bounds measurement stay exact, while WebGL draw calls drop dramatically.
 */
export function mergeRigidParts(
  wrapper: THREE.Group,
  root: THREE.Object3D,
  contour: ContourShell[],
  contourMeshes: Set<THREE.Object3D>,
): MergedBatch[] {
  const contourByParent = new Map<THREE.Object3D, ContourShell>();
  for (const shell of contour) {
    if (shell.mesh.parent) contourByParent.set(shell.mesh.parent, shell);
  }

  const groups = new Map<string, { material: THREE.Material; parts: THREE.Mesh[]; hasContour: boolean }>();
  const materialOrder = new Map<THREE.Material, number>();
  let nextMatId = 0;

  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!isEligibleMesh(mesh, contourMeshes)) return;
    const mat = mesh.material as THREE.Material;
    let matId = materialOrder.get(mat);
    if (matId === undefined) {
      matId = nextMatId++;
      materialOrder.set(mat, matId);
    }
    const hasContour = contourByParent.has(mesh);
    const key = `${matId}:${attributeSignature(mesh.geometry, hasContour)}`;
    let group = groups.get(key);
    if (!group) {
      group = { material: mat, parts: [], hasContour };
      groups.set(key, group);
    }
    group.parts.push(mesh);
  });

  const batches: MergedBatch[] = [];
  for (const group of groups.values()) {
    if (group.parts.length < 2 || group.parts.length > MAX_MERGED_PARTS) continue;
    // Only merge if ALL meshes using this material are in this single batch (so patching the
    // material's shader does not break an unmerged mesh sharing the same material instance).
    let totalUsingMaterial = 0;
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !contourMeshes.has(m) && m.material === group.material) totalUsingMaterial++;
    });
    if (totalUsingMaterial !== group.parts.length) continue;

    const { geometry, fullIndex, fullIndexData, ranges } = mergeGeometries(group.parts, group.hasContour);
    const clippedIndexData =
      fullIndexData instanceof Uint32Array
        ? new Uint32Array(fullIndexData.length)
        : new Uint16Array(fullIndexData.length);
    const clippedIndex = new THREE.BufferAttribute(clippedIndexData, 1).setUsage(THREE.DynamicDrawUsage);
    const partMatrices = group.parts.map(() => new THREE.Matrix4());
    const partNormalMatrices = group.parts.map(() => new THREE.Matrix3());
    const partMatricesUniform = { value: partMatrices };
    const partNormalMatricesUniform = { value: partNormalMatrices };

    patchMergedFillMaterial(group.material, group.parts.length, partMatricesUniform, partNormalMatricesUniform);
    const mergedMesh = new THREE.Mesh(geometry, group.material);
    mergedMesh.name = `merged_${group.material.name || batches.length}`;
    mergedMesh.frustumCulled = false;
    mergedMesh.matrixAutoUpdate = false;
    mergedMesh.updateMatrix();
    wrapper.add(mergedMesh);

    let mergedContourMesh: THREE.Mesh | null = null;
    if (group.hasContour) {
      const firstShell = contourByParent.get(group.parts[0]!)!;
      // Clone the contour material if another unmerged shell shares it, so patching only affects this merged shell.
      let sharedOutside = false;
      for (const s of contour) {
        if (s.material === firstShell.material && !group.parts.includes(s.mesh.parent as THREE.Mesh)) {
          sharedOutside = true;
          break;
        }
      }
      const contourMat = sharedOutside ? firstShell.material.clone() : firstShell.material;
      if (sharedOutside) {
        contourMat.onBeforeCompile = firstShell.material.onBeforeCompile;
        contourMat.customProgramCacheKey = firstShell.material.customProgramCacheKey;
      }
      patchMergedContourMaterial(contourMat, group.parts.length, partMatricesUniform, partNormalMatricesUniform);
      mergedContourMesh = new THREE.Mesh(geometry, contourMat);
      mergedContourMesh.name = `${mergedMesh.name}_contour`;
      mergedContourMesh.renderOrder = -1;
      mergedContourMesh.frustumCulled = false;
      mergedContourMesh.matrixAutoUpdate = false;
      mergedContourMesh.updateMatrix();
      mergedContourMesh.raycast = () => {};
      mergedMesh.add(mergedContourMesh);
      contourMeshes.add(mergedContourMesh);
      if (sharedOutside) {
        contour.push({ mesh: mergedContourMesh, material: contourMat, baseColor: firstShell.baseColor.clone() });
      }
      // Remove individual source contour shells from the scene graph so they are never visited or drawn.
      for (const part of group.parts) {
        const shell = contourByParent.get(part);
        if (shell) {
          shell.mesh.removeFromParent();
          shell.mesh.visible = false;
        }
      }
    }

    // Replace each source mesh in `root` with a lightweight Group carrying its exact name, local
    // transform, and non-contour children (e.g. Stickman `face`, Skeleton `socket_sword` /
    // `socket_shield`) so child parts stay visible and animated while source meshes never draw.
    const partRefs: MergedPartRef[] = [];
    for (let pi = 0; pi < group.parts.length; pi++) {
      const part = group.parts[pi]!;
      const range = ranges[pi]!;
      const parent = part.parent;
      const holder = new THREE.Group();
      holder.name = part.name;
      holder.position.copy(part.position);
      holder.quaternion.copy(part.quaternion);
      holder.scale.copy(part.scale);
      holder.matrix.copy(part.matrix);
      holder.matrixAutoUpdate = part.matrixAutoUpdate;
      for (const child of [...part.children]) {
        if (!contourMeshes.has(child)) holder.add(child);
      }
      if (parent) {
        parent.add(holder);
        parent.remove(part);
      }
      partRefs.push({
        node: holder,
        geometry: part.geometry,
        indexStart: range.start,
        indexCount: range.count,
      });
    }

    batches.push({
      parts: partRefs,
      mesh: mergedMesh,
      contourMesh: mergedContourMesh,
      fullIndex,
      fullIndexData,
      clippedIndex,
      clippedIndexData,
      partMatrices,
      partNormalMatrices,
      partMatricesUniform,
      partNormalMatricesUniform,
    });
  }
  return batches;
}

/** Checks whether a part or any ancestor up to `root` is collapsed to zero/tiny scale (hidden). */
function isPartHidden(part: THREE.Object3D, stopAt: THREE.Object3D): boolean {
  for (let o: THREE.Object3D | null = part; o && o !== stopAt; o = o.parent) {
    if (Math.abs(o.scale.x) <= 0.002 && Math.abs(o.scale.y) <= 0.002 && Math.abs(o.scale.z) <= 0.002) {
      return true;
    }
  }
  return false;
}

const TEMP_PART_BOX = new THREE.Box3();

/** Unions the transformed bounding boxes of all non-hidden merged parts into `out`. */
export function unionMergedBounds(batches: MergedBatch[], root: THREE.Object3D, out: THREE.Box3) {
  for (const batch of batches) {
    for (const { node, geometry } of batch.parts) {
      if (isPartHidden(node, root)) continue;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      const gb = geometry.boundingBox;
      if (gb && !gb.isEmpty()) {
        TEMP_PART_BOX.copy(gb).applyMatrix4(node.matrixWorld);
        out.union(TEMP_PART_BOX);
      }
    }
  }
}

/**
 * Snapshots all part matrices in `root`-local space (caller must have `wrapper` at identity and
 * `root.updateMatrixWorld(true)` already called) for caching per stepped keyframe.
 */
export function snapshotMergedBatches(
  batches: MergedBatch[],
  wrapper: THREE.Group,
  root: THREE.Object3D,
): CachedBatchFrame[] {
  TEMP_INV_WRAPPER.copy(wrapper.matrixWorld).invert();
  return batches.map((batch) => {
    const matrices: THREE.Matrix4[] = [];
    const normalMatrices: THREE.Matrix3[] = [];
    const spheres: (THREE.Sphere | null)[] = [];
    let visible = false;
    for (let i = 0; i < batch.parts.length; i++) {
      const { node: part, geometry } = batch.parts[i]!;
      const m = new THREE.Matrix4();
      const n = new THREE.Matrix3();
      let sphere: THREE.Sphere | null = null;
      if (isPartHidden(part, root)) {
        m.copy(ZERO_MAT4);
        n.copy(ZERO_MAT3);
      } else {
        TEMP_PART_MAT.multiplyMatrices(TEMP_INV_WRAPPER, part.matrixWorld);
        TEMP_SCALE.setFromMatrixScale(TEMP_PART_MAT);
        if (TEMP_SCALE.x <= 0.002 && TEMP_SCALE.y <= 0.002 && TEMP_SCALE.z <= 0.002) {
          m.copy(ZERO_MAT4);
          n.copy(ZERO_MAT3);
        } else {
          visible = true;
          m.copy(TEMP_PART_MAT);
          n.getNormalMatrix(m);
          if (!geometry.boundingSphere) geometry.computeBoundingSphere();
          if (geometry.boundingSphere) {
            sphere = geometry.boundingSphere.clone().applyMatrix4(m);
          }
        }
      }
      matrices.push(m);
      normalMatrices.push(n);
      spheres.push(sphere);
    }
    return { visible, spheres, matrices, normalMatrices };
  });
}

const TEMP_WORLD_SPHERE = new THREE.Sphere();

/**
 * Applies a previously snapshotted keyframe's part matrices in O(batches). When the actor straddles
 * a viewport edge (`edgeClipped`), per-part spheres are tested against the orthographic viewport
 * (`[0, logicalWidth] x [-logicalHeight, 0]`) so offscreen limbs are culled just like unmerged meshes.
 */
export function applyMergedFrame(
  batches: MergedBatch[],
  frame: CachedBatchFrame[],
  wrapperMatrixWorld: THREE.Matrix4,
  logicalWidth: number,
  logicalHeight: number,
  edgeClipped: boolean,
) {
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]!;
    const cached = frame[i]!;
    if (!cached.visible) {
      batch.mesh.visible = false;
      continue;
    }
    batch.partMatricesUniform.value = cached.matrices;
    batch.partNormalMatricesUniform.value = cached.normalMatrices;

    const geom = batch.mesh.geometry;
    // Fast path: actor is wholly inside the viewport AND has no individually hidden parts.
    let needCompact = false;
    if (edgeClipped) {
      needCompact = true;
    } else {
      for (let p = 0; p < cached.spheres.length; p++) {
        if (cached.spheres[p] === null) {
          needCompact = true;
          break;
        }
      }
    }

    if (!needCompact) {
      batch.mesh.visible = true;
      if (geom.index !== batch.fullIndex) geom.setIndex(batch.fullIndex);
      geom.setDrawRange(0, batch.fullIndexData.length);
      continue;
    }

    let dst = 0;
    let allIncluded = true;
    for (let p = 0; p < batch.parts.length; p++) {
      const sp = cached.spheres[p];
      if (!sp) {
        allIncluded = false;
        continue;
      }
      if (edgeClipped) {
        TEMP_WORLD_SPHERE.copy(sp).applyMatrix4(wrapperMatrixWorld);
        const cx = TEMP_WORLD_SPHERE.center.x;
        const cy = TEMP_WORLD_SPHERE.center.y;
        const r = TEMP_WORLD_SPHERE.radius;
        if (cx + r < 0 || cx - r > logicalWidth || cy + r < -logicalHeight || cy - r > 0) {
          allIncluded = false;
          continue;
        }
      }
      const part = batch.parts[p]!;
      batch.clippedIndexData.set(
        batch.fullIndexData.subarray(part.indexStart, part.indexStart + part.indexCount),
        dst,
      );
      dst += part.indexCount;
    }

    if (dst === 0) {
      batch.mesh.visible = false;
      continue;
    }
    batch.mesh.visible = true;
    if (allIncluded) {
      if (geom.index !== batch.fullIndex) geom.setIndex(batch.fullIndex);
      geom.setDrawRange(0, batch.fullIndexData.length);
    } else {
      if (geom.index !== batch.clippedIndex) geom.setIndex(batch.clippedIndex);
      batch.clippedIndex.clearUpdateRanges();
      batch.clippedIndex.addUpdateRange(0, dst);
      batch.clippedIndex.needsUpdate = true;
      geom.setDrawRange(0, dst);
    }
  }
}

export function disposeMergedBatches(batches: MergedBatch[]) {
  for (const batch of batches) {
    batch.mesh.geometry.dispose();
  }
}
