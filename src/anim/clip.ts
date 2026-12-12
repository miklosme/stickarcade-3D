// Solved poses → three.js animation clips, and the one change a loaded model needs to play them.
//
// A clip holds one keyframe per original frame, at time = frame number. It is meant to be
// sampled, not played: set `action.time` to the engine's (fractional) frame and call
// `mixer.update(0)`. Between two frames the mixer blends rotations and lengths (`clipTime`, the
// viewer). The game holds each frame's pose instead (`steppedClipTime`).
import * as THREE from 'three';
import type { Character } from '../rig/character';
import { poseOnLoop, type Pose } from '../rig/rigs';
import { assets } from '../game/assets';
import { readRest, solvePose, type DepthMode, type ModelSetup, type Rest, type RigSpec, type SolvedPose } from './solve';

const STRETCH = '_stretch';
const prepared = new WeakMap<THREE.Object3D, Rest>();

/**
 * Makes a loaded model stretchable, once, and returns its rest pose.
 *
 * In the GLB a part is a mesh with the next part as its child, so scaling a part to stretch it
 * would scale and skew everything that hangs from it. Each bone part therefore becomes
 *
 *   <part>            a joint: the clip turns and moves it; the child parts hang here
 *     <part>_stretch  scaled along the part's length by the clip
 *       the mesh
 *
 * At rest the model looks exactly as before.
 */
export function prepareModel(root: THREE.Object3D, spec: RigSpec): Rest {
  const done = prepared.get(root);
  if (done) return done;
  const rest = readRest(root, spec);
  for (const bone of rest.bones) {
    const shape = root.getObjectByName(bone.spec.part)!;
    const joint = new THREE.Group();
    joint.name = shape.name;
    joint.position.copy(shape.position);
    joint.quaternion.copy(shape.quaternion);
    joint.scale.copy(shape.scale);
    shape.parent!.add(joint);
    // The parts that hang from this one move to the joint; the mesh's own pieces stay with it.
    for (const child of [...shape.children]) if (child.name in rest.parent) joint.add(child);
    // The stretch node's +Y is the part's length, so the clip scales one axis.
    const stretch = new THREE.Group();
    stretch.name = shape.name + STRETCH;
    stretch.quaternion.copy(bone.frame);
    joint.add(stretch);
    shape.name += '_shape';
    shape.position.set(0, 0, 0);
    shape.quaternion.copy(bone.frame).invert();
    shape.scale.set(1, 1, 1);
    shape.matrixAutoUpdate = false;
    shape.updateMatrix();
    stretch.add(shape);
  }
  root.updateWorldMatrix(true, true);
  if (spec.extra) {
    applySetup(root, spec.extra.setup ?? {});
    rest.extra = spec.extra.measure(root);
  }
  prepared.set(root, rest);
  return rest;
}

const GROUND = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

/** The changes a spec's `extra` parts need. The renderer must have `localClippingEnabled` for the ground. */
export function applySetup(root: THREE.Object3D, setup: ModelSetup) {
  for (const [name, sources, parent] of setup.clone ?? []) {
    const group = new THREE.Group();
    group.name = name;
    for (const source of sources) group.add(root.getObjectByName(source)!.clone(false));
    (parent ? root.getObjectByName(parent)! : root).add(group);
  }
  for (const name of setup.matrix ?? []) root.getObjectByName(name)!.matrixAutoUpdate = false;
  for (const [name, parent] of setup.flatten ?? [])
    root.getObjectByName(parent)!.attach(root.getObjectByName(name)!);
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    // A skinned mesh is culled by its rest shape, which its bones may have left.
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) o.frustumCulled = false;
    if (setup.groundClip && mesh.isMesh)
      for (const material of [mesh.material].flat()) {
        material.clippingPlanes = [GROUND];
        material.clipShadows = true;
      }
  });
  root.updateWorldMatrix(true, true);
}

export interface BakedAnimation {
  name: string;
  /** Frames in the original sprite. */
  count: number;
  /** Loops the clip covers: 2 when the legs swap on every second loop (`alternate`), else 1. */
  loops: number;
  /** One solved pose per keyframe: `count * loops` of them. */
  poses: SolvedPose[];
  clip: THREE.AnimationClip;
}

/** The clip time that shows `position` (a fractional frame) of loop number `loop`. */
export const clipTime = (a: BakedAnimation, position: number, loop: number) =>
  Math.min(a.clip.duration, (loop % a.loops) * a.count + position);

/**
 * The clip time for the exact sprite frame shown at `position` (`floor(max(0, position)) % count`)
 * on loop number `loop`. Matches `Batch.sprite` so the 3D pose stays on the 2D sprite's pose
 * between whole frames.
 */
export const steppedClipTime = (a: BakedAnimation, position: number, loop: number) =>
  clipTime(a, Math.floor(Math.max(0, position)) % a.count, loop);

/**
 * Rig poses on a smooth curve through the drawn ones (`RigSpec.smooth`), `steps` per frame, over
 * the frames the clip covers (and back to the first, for a loop). Each joint follows a Catmull-Rom
 * curve through its drawn points; held frames are not on the curve.
 */
function smoothPoses(
  character: Character,
  name: string,
  loops: number,
  looping: boolean,
  smooth: { steps: number; held?: number[]; settle?: number },
): { time: number; pose: Pose }[] {
  const count = character.rig.animations[name]!.length;
  const total = count * loops;
  const control = Array.from({ length: total }, (_, time) => ({
    time,
    pose: poseOnLoop(character.rig, name, time % count, Math.floor(time / count))!,
  })).filter(({ time }) => !smooth.held?.includes(time % count));
  const n = control.length;
  // Each point eased toward the middle of its neighbours (`settle`), round the loop.
  if (smooth.settle) {
    const drawn = control.map((c) => c.pose);
    const near = (j: number) => drawn[looping ? (j + n) % n : Math.max(0, Math.min(n - 1, j))]!;
    control.forEach((c, j) => {
      const pose: Pose = { ...c.pose };
      for (const [id, [x, y]] of Object.entries(c.pose)) {
        const before = near(j - 1)[id],
          after = near(j + 1)[id];
        if (!before || !after) continue;
        pose[id] = [
          x + smooth.settle! * ((before[0] + after[0]) / 2 - x),
          y + smooth.settle! * ((before[1] + after[1]) / 2 - y),
        ];
      }
      c.pose = pose;
    });
  }
  // A loop runs on past its end into its start; a clip that plays once stops at its ends.
  const node = (j: number) => {
    if (!looping) return control[Math.max(0, Math.min(n - 1, j))]!;
    const c = control[((j % n) + n) % n]!;
    return { time: c.time + Math.floor(j / n) * total, pose: c.pose };
  };
  const out: { time: number; pose: Pose }[] = [];
  const end = looping ? total : total - 1;
  for (let step = 0; step <= end * smooth.steps; step++) {
    const time = step / smooth.steps;
    let j = looping ? -1 : 0;
    while (j + 1 < (looping ? n + 1 : n) && node(j + 1).time <= time) j++;
    const [p0, a, b, p3] = [node(j - 1), node(j), node(j + 1), node(j + 2)];
    const h = b.time - a.time;
    const u = h > 0 ? (time - a.time) / h : 0;
    // Cubic Hermite with Catmull-Rom tangents, for keys that are not evenly spaced in time.
    const [h00, h10, h01, h11] = [
      2 * u ** 3 - 3 * u ** 2 + 1,
      u ** 3 - 2 * u ** 2 + u,
      -2 * u ** 3 + 3 * u ** 2,
      u ** 3 - u ** 2,
    ];
    const slope = (q: Pose, r: Pose, span: number, id: string, k: 0 | 1) =>
      span > 0 ? (r[id]![k] - q[id]![k]) / span : 0;
    const pose: Pose = {};
    for (const id of new Set([...Object.keys(a.pose), ...Object.keys(b.pose)])) {
      const pa = a.pose[id],
        pb = b.pose[id];
      if (!pa || !pb) pose[id] = (pa ?? pb)!;
      else if (!p0.pose[id] || !p3.pose[id])
        pose[id] = [pa[0] + (pb[0] - pa[0]) * u, pa[1] + (pb[1] - pa[1]) * u];
      else {
        const at = (k: 0 | 1) =>
          h00 * pa[k] +
          h10 * h * slope(p0.pose, b.pose, b.time - p0.time, id, k) +
          h01 * pb[k] +
          h11 * h * slope(a.pose, p3.pose, p3.time - a.time, id, k);
        pose[id] = [at(0), at(1)];
      }
    }
    out.push({ time, pose });
  }
  return out;
}

export interface BakeOptions {
  /** Only bake whole-frame keyframes (skips sub-frame `smooth` interpolation not read by `steppedClipTime`). */
  stepped?: boolean;
}

/** Solves every frame of one animation and bakes the result into a clip. */
export function bakeAnimation(
  character: Character,
  rest: Rest,
  name: string,
  mode: DepthMode,
  options?: BakeOptions,
): BakedAnimation {
  const sprite = assets.sprites[name]!;
  const frames = character.rig.animations[name]!;
  const count = frames.length;
  const looping = (character.timing[name]?.mode ?? 'loop') === 'loop';
  const loops = looping && character.rig.alternate?.[name] ? 2 : 1;
  const origin = { x: sprite.originX, y: sprite.originY };
  const poses: SolvedPose[] = [];
  for (let loop = 0; loop < loops; loop++)
    for (let frame = 0; frame < count; frame++)
      poses.push(
        solvePose(
          rest,
          poseOnLoop(character.rig, name, frame, loop)!,
          origin,
          mode,
          character.rig.frameMeta?.[name]?.[frame],
        ),
      );
  // A looping clip ends on its first pose again, so the last frame blends into the first.
  let keys = looping ? [...poses, poses[0]!] : poses;
  let times = keys.map((_, i) => i);
  const smooth = rest.spec.smooth?.[name];
  if (smooth) {
    const smoothSpec = options?.stepped ? { ...smooth, steps: 1 } : smooth;
    const curve = smoothPoses(character, name, loops, looping, smoothSpec);
    keys = curve.map(({ time, pose }) =>
      solvePose(rest, pose, origin, mode, character.rig.frameMeta?.[name]?.[Math.floor(time) % count]),
    );
    times = curve.map(({ time }) => time);
    // A whole frame keeps its drawn pose; a held one is the in-between.
    curve.forEach(({ time }, i) => {
      if (Number.isInteger(time) && time < poses.length) poses[time] = keys[i]!;
    });
  }
  const vectors = (pick: (pose: SolvedPose) => THREE.Vector3) => keys.flatMap((pose) => pick(pose).toArray());

  const { spec } = rest;
  const boneOf = new Map(rest.bones.map((b) => [b.spec.part, b]));
  const tracks: THREE.KeyframeTrack[] = [
    new THREE.VectorKeyframeTrack(
      `${spec.root.part}.position`,
      times,
      vectors((pose) => pose.root),
    ),
  ];
  // Only a model whose root turns gets this track.
  if (keys.some((pose) => pose.rootQuaternion))
    tracks.push(
      new THREE.QuaternionKeyframeTrack(
        `${spec.root.part}.quaternion`,
        times,
        keys.flatMap((pose) => (pose.rootQuaternion ?? new THREE.Quaternion()).toArray()),
      ),
    );
  for (const part of Object.keys(rest.parent)) {
    if (part !== spec.root.part)
      tracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${part}.quaternion`,
          times,
          keys.flatMap((pose) => pose.parts[part]!.quaternion.toArray()),
        ),
      );
    const bone = boneOf.get(part);
    if (bone)
      tracks.push(
        new THREE.VectorKeyframeTrack(
          `${part}${STRETCH}.scale`,
          times,
          // A bone's own scale is 1 unless the spec's solver hides the part.
          vectors((pose) =>
            pose.parts[part]!.scale.clone().multiply(new THREE.Vector3(1, pose.parts[part]!.stretch, 1)),
          ),
        ),
      );
    else
      tracks.push(
        new THREE.VectorKeyframeTrack(
          `${part}.scale`,
          times,
          vectors((pose) => pose.parts[part]!.scale),
        ),
      );
    // A part that hangs from a stretched bone moves with the bone's far end.
    const above = boneOf.get(rest.parent[part] ?? '');
    // A part the spec's solver places itself.
    if (keys.some((pose) => pose.parts[part]!.position))
      tracks.push(
        new THREE.VectorKeyframeTrack(
          `${part}.position`,
          times,
          vectors((pose) => pose.parts[part]!.position ?? rest.position[part]!),
        ),
      );
    else if (above) {
      const at = rest.position[part]!;
      const along = at.dot(above.axis);
      tracks.push(
        new THREE.VectorKeyframeTrack(
          `${part}.position`,
          times,
          vectors((pose) =>
            at.clone().addScaledVector(above.axis, along * (pose.parts[above.spec.part]!.stretch - 1)),
          ),
        ),
      );
    }
  }
  // The spec's `extra` parts: whatever tracks its solver names.
  if (rest.extra) {
    const all = poses.map((pose) => pose.joints);
    const solved = poses.map((pose, i) =>
      rest.extra!({
        name,
        frame: i % count,
        joints: pose.joints,
        all: all.slice(i - (i % count), i - (i % count) + count),
        meta: character.rig.frameMeta?.[name]?.[i % count],
      }),
    );
    const extraKeys = looping ? [...solved, solved[0]!] : solved;
    for (const track of Object.keys(solved[0]!)) {
      const Track = track.endsWith('.quaternion') ? THREE.QuaternionKeyframeTrack : THREE.NumberKeyframeTrack;
      tracks.push(
        new Track(
          track,
          extraKeys.map((_, i) => i),
          extraKeys.flatMap((values) => values[track]!),
        ),
      );
    }
  }
  return { name, count, loops, poses, clip: new THREE.AnimationClip(name, times.at(-1)!, tracks) };
}
