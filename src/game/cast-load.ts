// Browser-only loader for the 3D Cast models.
//
// Discovers every GLB under blender/models/ via Vite's import.meta.glob (so production builds
// bundle them too), composes each model registered in src/anim/index.ts with its gear on its
// sockets, prepares the rig hierarchy once, and bakes every animation clip once.
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { bakeAnimation, prepareModel, type BakedAnimation } from '../anim/clip';
import { animated } from '../anim/index';
import type { CastLibrary, PreparedModel } from './cast';
import { applyCrateSurface } from './cast-crate';
import { CAST_PROPS, type PropDef } from './cast-props';

const SOCKET_PREFIX = 'socket_';

const glbUrls = import.meta.glob<string>('/blender/models/*/*.glb', {
  query: '?meshopt',
  import: 'default',
  eager: true,
});

interface PartUrl {
  name: string;
  url: string;
}

function partsByModel(): Map<string, PartUrl[]> {
  const grouped = new Map<string, PartUrl[]>();
  for (const [path, url] of Object.entries(glbUrls)) {
    const file = path.replace(/^\//, '');
    const id = file.replace(/^blender\//, '').replace(/\/[^/]+$/, '');
    const leaf = id.split('/').pop()!;
    const stem = file
      .split('/')
      .pop()!
      .replace(/\.glb$/, '');
    const name = stem.startsWith(`${leaf}-`) ? stem.slice(leaf.length + 1) : stem;
    grouped.set(id, [...(grouped.get(id) ?? []), { name, url }]);
  }
  const isBase = (p: PartUrl) => p.name === 'body';
  for (const parts of grouped.values())
    parts.sort((a, b) => Number(isBase(b)) - Number(isBase(a)) || a.name.localeCompare(b.name));
  return grouped;
}

function disposeTemplate(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.geometry) geometries.add(mesh.geometry);
    for (const m of [mesh.material].flat()) if (m) materials.add(m);
  });
  // A material does not dispose its maps; the saw wheel's bar carries an embedded wood texture.
  const textures = new Set<THREE.Texture>();
  for (const m of materials)
    for (const value of Object.values(m)) if ((value as THREE.Texture | null)?.isTexture) textures.add(value);
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
  for (const t of textures) {
    t.dispose();
    // GLTFLoader decodes an embedded image to an ImageBitmap, which holds memory until closed.
    const image = t.image as { close?: () => void } | null;
    image?.close?.();
  }
}

async function loadOne(loader: GLTFLoader, id: string, parts: PartUrl[]): Promise<PreparedModel> {
  const model = animated[id]!;
  const scenes = await Promise.all(parts.map((p) => loader.loadAsync(p.url).then((g) => g.scene)));
  const template = new THREE.Group();
  template.name = id;

  const base = scenes[0]!;
  const sockets: THREE.Object3D[] = [];
  base.traverse((o) => {
    if (o.name.startsWith(SOCKET_PREFIX)) sockets.push(o);
  });
  // Do not overwrite gltf.scene.name with the part name: a part like `tentacle` or `body`
  // can share its name with a mesh or joint inside the GLB that the solver looks up by name.
  parts.forEach((part, i) => {
    const socket = i > 0 ? sockets.find((s) => s.name === SOCKET_PREFIX + part.name) : undefined;
    (socket ?? template).add(scenes[i]!);
  });
  template.updateWorldMatrix(true, true);

  // The game draws the bean's death with BeanInkRenderer, never with the 28 ink spheres the viewer
  // and animation preview play. Skipping `spec.extra` for the bean avoids cloning 56 hidden nodes
  // and baking 85 constant tracks per clip.
  const spec = id === 'models/bean' ? { ...model.spec, extra: undefined } : model.spec;
  const rest = prepareModel(template, spec);
  if (id === 'models/crate') applyCrateSurface(template);
  if (id === 'models/bean')
    template.traverse((o) => {
      if (/^ink(Sphere|\d+)$/.test(o.name)) o.visible = false;
    });
  const clips = new Map<string, BakedAnimation>();
  for (const sprite of Object.keys(model.character.rig.animations))
    clips.set(sprite, bakeAnimation(model.character, rest, sprite, 'flat', { stepped: true }));

  return {
    id,
    template,
    spec,
    clips,
    groundClip: !!spec.extra?.setup?.groundClip,
    matrixNodes: spec.extra?.setup?.matrix ?? [],
  };
}

async function loadProp(loader: GLTFLoader, prop: PropDef, parts: PartUrl[]): Promise<PreparedModel> {
  const scenes = await Promise.all(parts.map((p) => loader.loadAsync(p.url).then((g) => g.scene)));
  const template = new THREE.Group();
  template.name = prop.id;
  for (const scene of scenes) template.add(scene);
  template.updateWorldMatrix(true, true);
  return {
    id: prop.id,
    template,
    spec: null,
    prop,
    clips: new Map(),
    groundClip: false,
    matrixNodes: [],
  };
}

export async function loadCastLibrary(): Promise<CastLibrary> {
  await MeshoptDecoder.ready;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const parts = partsByModel();
  const riggedEntries = Object.keys(animated)
    .filter((id) => parts.has(id))
    .map((id) => loadOne(loader, id, parts.get(id)!));
  const propEntries = CAST_PROPS.filter((p) => parts.has(p.id)).map((p) =>
    loadProp(loader, p, parts.get(p.id)!),
  );

  const prepared = await Promise.all([...riggedEntries, ...propEntries]);
  const models = new Map<string, PreparedModel>();
  const bySprite = new Map<string, { model: PreparedModel; anim: BakedAnimation | null }>();
  for (const model of prepared) {
    models.set(model.id, model);
    if (model.prop) bySprite.set(model.prop.sprite, { model, anim: null });
    for (const [sprite, anim] of model.clips) bySprite.set(sprite, { model, anim });
  }
  return {
    models,
    bySprite,
    dispose() {
      for (const model of models.values()) disposeTemplate(model.template);
      models.clear();
      bySprite.clear();
    },
  };
}
