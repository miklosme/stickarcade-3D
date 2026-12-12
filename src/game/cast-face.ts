// Moves the eye parts of the stickman's model to a `FacePose` (src/game/face.ts). The parts are
// built by blender/scripts/stickman-face.py: each is a child of `face` with its origin on the centre
// of the ball and, in the GLB, its local +X out through the middle of its eye, +Y up along the ball
// and Z along the ball sideways. So a turn about X tilts a part, a turn about Y or Z slides it over
// the ball, and a scale of Y and Z resizes it where it is. The marks rest shrunk to a speck
// inside the ball.
import * as THREE from 'three';
import type { Eye, FacePose } from './face';

/** Radius of the face ball, game pixels: an arc of this length on it is one radian. */
const BALL = 16;
const REST_LEN = 9,
  REST_THICK = 2;
const RAD = Math.PI / 180;

interface Part {
  node: THREE.Object3D;
  rest: THREE.Quaternion;
}
interface EyeRig {
  /** -1 for the near eye, +1 for the far eye: the far eye's outer corner is toward local -Z. */
  side: number;
  lid: Part;
  pupil: Part;
  cross: Part;
  chevron: Part;
  spiral: Part;
  brow: Part;
  dot: Part;
}
export interface FaceRig {
  face: THREE.Object3D;
  eyes: [near: EyeRig, far: EyeRig];
  /** The face's own turn, kept while the gaze is on it. */
  saved: THREE.Quaternion;
}

/** Find the eye parts under a stickman's root. Null when the model has none (an older GLB). */
export function findFaceRig(root: THREE.Object3D): FaceRig | null {
  const face = root.getObjectByName('face');
  if (!face) return null;
  const eyes = (['near', 'far'] as const).map((name, i): EyeRig | null => {
    const get = (part: string): Part | null => {
      const node = face.getObjectByName(`${name}${part}`);
      return node ? { node, rest: node.quaternion.clone() } : null;
    };
    const lid = get('Lid');
    const pupil = get('Pupil');
    const cross = get('Cross');
    const chevron = get('Chevron');
    const spiral = get('Spiral');
    const brow = get('Brow');
    const dot = get('Dot');
    if (!lid || !pupil || !cross || !chevron || !spiral || !brow || !dot) return null;
    return { side: i === 0 ? -1 : 1, lid, pupil, cross, chevron, spiral, brow, dot };
  });
  if (!eyes[0] || !eyes[1]) return null;
  return { face, eyes: [eyes[0], eyes[1]], saved: new THREE.Quaternion() };
}

const X = new THREE.Vector3(1, 0, 0),
  Y = new THREE.Vector3(0, 1, 0),
  Z = new THREE.Vector3(0, 0, 1);
const q = new THREE.Quaternion();
const turn = (node: THREE.Object3D, axis: THREE.Vector3, angle: number) =>
  node.quaternion.multiply(q.setFromAxisAngle(axis, angle));

function poseEye(rig: EyeRig, eye: Eye, slide: number) {
  const mark = eye.mark;
  // Hide inactive eye parts via `visible = false` (skipping WebGL draw calls) and zero scale.
  rig.cross.node.visible = mark === 'cross';
  rig.cross.node.scale.setScalar(mark === 'cross' ? 1 : 0);
  rig.chevron.node.visible = mark === 'chevron';
  rig.chevron.node.scale.setScalar(mark === 'chevron' ? 1 : 0);
  rig.spiral.node.visible = mark === 'spiral';
  rig.spiral.node.scale.setScalar(mark === 'spiral' ? 1 : 0);
  const isWide = mark === 'wide';
  rig.brow.node.visible = isWide;
  rig.brow.node.scale.setScalar(isWide ? 1 : 0);
  rig.dot.node.visible = isWide;
  rig.dot.node.scale.setScalar(isWide ? 1 : 0);

  if (mark) {
    rig.lid.node.visible = false;
    rig.lid.node.scale.setScalar(0);
    rig.pupil.node.visible = false;
    rig.pupil.node.scale.setScalar(0);
    if (isWide) {
      // the whole pupil of the wide eye follows the gaze too
      rig.dot.node.quaternion.copy(rig.dot.rest);
      turn(rig.dot.node, Y, slide / BALL);
    }
    return;
  }
  // The lid: raised, then tilted about the line out through the eye.
  const lid = rig.lid.node;
  lid.visible = eye.thick > 0 && eye.len > 0;
  lid.quaternion.copy(rig.lid.rest);
  turn(lid, Z, eye.dy / BALL);
  turn(lid, X, rig.side * eye.tilt * RAD);
  lid.scale.set(1, eye.thick / REST_THICK, eye.len / REST_LEN);
  // The pupil hangs from the lid: it slides along it, and sinks behind it.
  const pupil = rig.pupil.node;
  pupil.visible = eye.pupil > 0;
  if (pupil.visible) {
    pupil.quaternion.copy(lid.quaternion);
    turn(pupil, Y, slide / BALL);
    turn(pupil, Z, eye.sink / BALL);
    pupil.scale.set(1, eye.pupil, eye.pupil);
  } else {
    pupil.scale.setScalar(0);
  }
}

/** Pose the face. Call `releaseFace` after the draw: the animation mixer owns the face's turn. */
export function applyFace(rig: FaceRig, pose: FacePose) {
  rig.saved.copy(rig.face.quaternion);
  // toward where he faces, then up
  turn(rig.face, Y, pose.yaw * RAD);
  turn(rig.face, Z, pose.pitch * RAD);
  poseEye(rig.eyes[0], pose.near, pose.slide);
  poseEye(rig.eyes[1], pose.far, pose.slide);
}

export function releaseFace(rig: FaceRig) {
  rig.face.quaternion.copy(rig.saved);
}
