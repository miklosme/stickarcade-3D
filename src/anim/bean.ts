// How the bean's rig (src/rig/data/bean.json) drives its model (blender/models/bean/).
// MODELS.md describes the model's parts.
//
// The bean is not a chain of bones: its body is two rigid halves hinged on the rig's `belly`
// joint, and the rig describes the body by its outline (crown, base, back, front) and its mouth
// (hinge, upperJaw, lowerJaw). So the bean solves its own poses (`RigSpec.solve`):
//
//   - Body. `lowerBody` sits on `belly` and leans; `upperBody` opens the mouth. The body's
//     meshes are scaled by the drawn height and width (see `bodyOf`).
//   - Limbs are not taken from the rig. The sprite's wire limbs, stretched to their drawn points,
//     made ugly 3D, so by the user's decision (2026-12-03) the arms and legs are animated in 3D
//     from the art direction: model-length limbs on the model's own shoulders and hips, a cartoon
//     run cycle timed to the sprite's footfalls, and keyed poses for the bite (`LIMBS`). The body
//     and every hit frame stay the rig's.
//   - s_bean_die is an ink splash, animated in 3D and not taken from the rig (`solveBurst`).
//   - s_bean_mud (the `splat` rig) is a stain on the ground. The model has nothing to draw
//     it with, so it is left out of the character below and has no clip.
import * as THREE from 'three';
import bean from '../rig/characters/bean';
import type { Game } from '../game/engine';
import type { Character } from '../rig/character';
import type { Pose } from '../rig/rigs';
import {
  frameOf,
  liftPose,
  type BoneSpec,
  type ExtraSpec,
  type Rest,
  type RestBone,
  type RigSpec,
  type SolvedPart,
  type SolvedPose,
} from './solve';

type Joints = Record<string, THREE.Vector3>;
type Side = 'near' | 'far';

const UP = new THREE.Vector3(0, 1, 0);
const CAMERA = new THREE.Vector3(0, 0, 1);
const SIDES: Side[] = ['near', 'far'];
const sign = (side: Side) => (side === 'near' ? 1 : -1);
/** A part that is not drawn on a frame shrinks to nothing; between frames it grows or shrinks. */
const GONE = new THREE.Vector3(1e-3, 1e-3, 1e-3);
const aboutZ = (angle: number) => new THREE.Quaternion().setFromAxisAngle(CAMERA, angle);

// The model, measured on the GLB with `lowerBody` at the origin (model px).
/** From the hinge to the lips. */
const JAW = 11.5;
/** The body's round cross-section, and its height above and below its middle. */
const RADIUS = 12.3;
const HALF_HEIGHT = 19.5;
/** The body's middle is this far above the hinge. */
const MIDDLE = 1;
const THIGH = 3.64;
const SHIN = 4;

// Limbs (model px and degrees). The legs are THIGH + SHIN long; the arms the model's.
/** Height of the foot's origin when it stands on the ground. */
const FOOT_Y = 1.4;
/** How far a planted leg may stretch to keep its foot on the ground. */
const LEG_STRETCH = 1.3;
/** The shoulder sits this far inside the skin, so the 3 px wire comes out of the body. */
const SHOULDER_SINK = 1;
/** Arms are held out from the body by this much, so they clear its round belly. */
const ARM_OUT = 25;

const limbs = (side: Side): BoneSpec[] => {
  // In the T-pose the arms point at and away from the camera with the mitten's thumb up. Lowered
  // into the game plane, the flat of the mitten faces the camera and the thumb points forward.
  const camera: [number, number, number] = [-sign(side), 0, 0];
  return [
    { part: `${side}UpperArm`, from: `${side}Shoulder`, to: `${side}Elbow`, camera },
    { part: `${side}Forearm`, from: `${side}Elbow`, to: `${side}Hand`, camera },
    { part: `${side}Thigh`, from: `${side}Hip`, to: `${side}Knee` },
    { part: `${side}Shin`, from: `${side}Knee`, to: `${side}Foot` },
  ];
};

/** The meshes of each half. GLTFLoader names a mesh with several materials `<node>_<n>`. */
const SHELLS = {
  lower: ['lowerBody_1', 'lowerBody_2', 'lowerBody_3'],
  upper: ['upperBody_1', 'upperBody_2'],
};

/**
 * The body on one frame of the `bean` rig.
 *
 * Mouth closed (the two jaw tips are on one point): both halves lean with the line from `base`
 * to `crown`, measured from the idle frame.
 *
 * Mouth open: the lips follow the drawn mouth. The lower lip runs along hinge → lowerJaw and the
 * upper lip along hinge → upperJaw, so the angle between them is the opening and the lower lip's
 * dip is the lean (bite frame 5: 19 degrees of lean and 56 of opening). The model's mouth is as
 * deep as half the body, the drawn one is sometimes a short notch (bite frame 4); there the
 * opening is cut down until the model's lips are as far apart as the drawn ones.
 *
 * Scale: the halves are rigid but the drawing is not, most of all while the bean chews (bite
 * frames 6 to 8: 0.7 times the height, 1.7 times the width). Both halves are scaled by the drawn
 * height (crown to base) and width (back to front) against the idle frame's, the depth with the
 * width so the body stays round. In idle and run the scale is within a pixel of 1.
 */
export function bodyOf(joints: Joints) {
  const reference = IDLE;
  const p = (id: string) => joints[id]!;
  const axis = p('crown').clone().sub(p('base'));
  const across = p('front').clone().sub(p('back'));
  const height = Math.hypot(axis.x, axis.y);
  const width = Math.hypot(across.x, across.y);
  const sx = reference ? width / reference.width : 1;
  const sy = reference ? height / reference.height : 1;
  const lip = (id: string) => p(id).clone().sub(p('hinge'));
  const gap = Math.hypot(p('upperJaw').x - p('lowerJaw').x, p('upperJaw').y - p('lowerJaw').y);
  let lean: number, open: number;
  if (gap > 0.5) {
    const upper = Math.atan2(lip('upperJaw').y, lip('upperJaw').x);
    const lower = Math.atan2(lip('lowerJaw').y, lip('lowerJaw').x);
    open = Math.min(upper - lower, 2 * Math.asin(Math.min(1, gap / (2 * JAW * sx))));
    lean = (upper + lower) / 2 - open / 2;
  } else {
    open = 0;
    lean = Math.atan2(-axis.x, axis.y) - (reference?.lean ?? 0);
  }
  return { lean, open, sx, sy, height, width };
}

// The idle frame is the pose the model was built from: there the lean is 0 and the scale 1.
let IDLE: { lean: number; height: number; width: number } | undefined;
{
  const pose = bean.rig.animations.s_bean_stand![0]!;
  const joints: Joints = {};
  // Only differences between points are used, so the sprite origin does not matter here.
  for (const [id, [x, y]] of Object.entries(pose)) joints[id] = new THREE.Vector3(x, -y, 0);
  const body = bodyOf(joints);
  IDLE = { lean: body.lean, height: body.height, width: body.width };
}

/** Collects the solved parts: each is given in model space and stored relative to its parent. */
function poser(rest: Rest) {
  const world: Record<string, { q: THREE.Quaternion; p: THREE.Vector3 }> = {};
  const parts: Record<string, SolvedPart> = {};
  const put = (
    part: string,
    q: THREE.Quaternion,
    p: THREE.Vector3,
    options: { place?: boolean; stretch?: number; scale?: THREE.Vector3 } = {},
  ) => {
    const above = world[rest.parent[part] ?? ''];
    world[part] = { q, p };
    const inverse = above?.q.clone().invert();
    parts[part] = {
      quaternion: inverse ? inverse.clone().multiply(q) : q.clone(),
      stretch: options.stretch ?? 1,
      scale: options.scale?.clone() ?? new THREE.Vector3(1, 1, 1),
    };
    if (options.place && above && inverse)
      parts[part]!.position = p.clone().sub(above.p).applyQuaternion(inverse);
  };
  const boneOf = new Map(rest.bones.map((b) => [b.spec.part, b]));
  /** Runs a bone part from `a` to `b`. `place` when the part does not hang from another bone. */
  const bone = (part: string, a: THREE.Vector3, b: THREE.Vector3, place: boolean) => {
    const { frame, length } = boneOf.get(part) as RestBone;
    const along = b.clone().sub(a);
    const q = frameOf(along, CAMERA, UP).multiply(frame.clone().invert());
    put(part, q, a, { place, stretch: along.length() / length });
    return q;
  };
  /** A limb that is not drawn on this frame. */
  const hide = (names: string[], at: THREE.Vector3) => {
    for (const part of names) {
      const above = world[rest.parent[part] ?? '']!;
      // Only the first part of a limb is placed by this solver; the rest hang from a bone.
      put(part, above.q.clone(), at, { place: !boneOf.has(rest.parent[part] ?? ''), scale: GONE });
    }
  };
  return { parts, world, put, bone, hide };
}

const ARM = (side: Side) => [`${side}UpperArm`, `${side}Forearm`, `${side}Hand`];
const LEG = (side: Side) => [`${side}Thigh`, `${side}Shin`, `${side}Foot`];

/** An arm: the upper arm's angle from hanging straight down (+ forward) and the elbow's bend, in
 * degrees, both in the world, so the arms hang right whichever way the body leans. */
interface ArmPose {
  swing: number;
  bend: number;
  /** How far out from the body; ARM_OUT by default. */
  out?: number;
}
/** A leg: where its foot is, from the hip (x forward, y up), or `planted` on the ground x ahead of it. */
interface LegPose {
  x: number;
  y?: number;
  planted?: boolean;
}
interface LimbPose {
  arm: Record<Side, ArmPose>;
  leg: Record<Side, LegPose>;
}

const both = <T>(pose: T): Record<Side, T> => ({ near: pose, far: pose });
const IDLE_LIMBS: LimbPose = { arm: both({ swing: 4, bend: 20 }), leg: both({ x: 0, planted: true }) };

/**
 * The run: a cartoon cycle. At 6 to 9 px a step the bean covers 170 to 250 px a cycle on 7.6 px
 * legs, so its feet cannot stay planted: each foot goes round a wheel under its hip, down and back
 * along the bottom, up and forward over the top. A foot touches down in front on the sprite's
 * footfalls (near on frame 12, far on frame 5), and the body's bounce stays the rig's, so the
 * leaps of frames 2 to 4 and 9 to 11 lift both feet. Each arm swings against its own leg, the
 * elbow bent more when the arm is forward.
 */
function running(frame: number, count: number): LimbPose {
  const land: Record<Side, number> = { near: 12, far: 5 };
  const arm = {} as Record<Side, ArmPose>,
    leg = {} as Record<Side, LegPose>;
  for (const side of SIDES) {
    const t = ((((frame - land[side]) % count) + count) % count) / count;
    const turn = THREE.MathUtils.degToRad(-20) - 2 * Math.PI * t;
    const ahead = Math.cos(turn);
    leg[side] = { x: 4.5 * ahead, y: -5.4 + 2.6 * Math.sin(turn) };
    arm[side] = { swing: -45 * ahead, bend: 50 + 20 * Math.max(0, -ahead) };
  }
  return { arm, leg };
}

/**
 * The bite, frame by frame. 0: idle. 1 to 3: the bean rears back and the arms come up, the far
 * foot lifted for the spring. 4 and 5: the leap with the mouth open, arms thrown back and legs
 * trailing. 6 to 8: the chomp, feet down under the body that has lunged forward, arms pumping.
 * 9 and 10: back to idle.
 */
const BITE: [swing: number, bend: number, near: LegPose, far: LegPose, out?: number][] = [
  [4, 20, { x: 0, planted: true }, { x: 0, planted: true }],
  [20, 35, { x: 0, planted: true }, { x: 0, planted: true }],
  [40, 60, { x: 0, planted: true }, { x: 3, y: -5 }],
  [50, 70, { x: 0, planted: true }, { x: 3.5, y: -4.5 }],
  [-35, 25, { x: -3, y: -6.8 }, { x: -1, y: -7 }],
  [-65, 15, { x: -4, y: -6.5 }, { x: -2.5, y: -6.8 }],
  // The chewing body is up to 1.7 times as wide: the arms are flung out wide to clear it.
  [25, 70, { x: -1.5, planted: true }, { x: 1.5, planted: true }, 60],
  [45, 80, { x: -1.5, planted: true }, { x: 1.5, planted: true }, 70],
  [15, 60, { x: -1, planted: true }, { x: 1, planted: true }, 55],
  [0, 45, { x: 0, planted: true }, { x: 2, y: -5.5 }],
  [4, 25, { x: 0, planted: true }, { x: 0, planted: true }],
];
const biting = (frame: number): LimbPose => {
  const [swing, bend, near, far, out] = BITE[frame]!;
  // The far arm a little behind the near one, so the two do not move as one.
  return { arm: { near: { swing, bend, out }, far: { swing: swing - 8, bend, out } }, leg: { near, far } };
};

/** The limb pose of each animation frame of the `bean` rig. */
const LIMBS: Record<string, (frame: number, count: number) => LimbPose> = {
  s_bean_stand: () => IDLE_LIMBS,
  s_bean_run: running,
  s_bean_bite: biting,
};

/** Which animation frame a pose is. The bean has no `alternate`, so every pose is one frame's. */
const frameOf_ = new Map<Pose, { name: string; frame: number; count: number }>();
for (const [name, frames] of Object.entries(bean.rig.animations))
  frames.forEach((pose, frame) => frameOf_.set(pose, { name, frame, count: frames.length }));

/** A direction `swing` degrees forward of straight down, held `out` degrees out to `side`. */
function hanging(swing: number, out: number, side: Side) {
  const s = THREE.MathUtils.degToRad(swing),
    o = THREE.MathUtils.degToRad(out);
  return new THREE.Vector3(Math.sin(s) * Math.cos(o), -Math.cos(s) * Math.cos(o), sign(side) * Math.sin(o));
}

/**
 * A two-part leg from `hip` to a foot at `target`, the knee bent forward. A foot that cannot be
 * reached is reached for; a planted one is reached by stretching the leg up to LEG_STRETCH.
 */
function legTo(hip: THREE.Vector3, target: THREE.Vector3, planted: boolean) {
  const along = target.clone().sub(hip);
  const d = along.length();
  const stretch = planted ? THREE.MathUtils.clamp(d / (THIGH + SHIN), 1, LEG_STRETCH) : 1;
  const a = THIGH * stretch,
    b = SHIN * stretch;
  const reach = Math.min(d, (a + b) * 0.999);
  const dir = d > 1e-6 ? along.divideScalar(d) : new THREE.Vector3(0, -1, 0);
  const foot = hip.clone().addScaledVector(dir, reach);
  // The knee: on the forward side of the line from hip to foot, in the leg's own plane.
  const cos = THREE.MathUtils.clamp((a * a + reach * reach - b * b) / (2 * a * reach), -1, 1);
  const forward = new THREE.Vector3(-dir.y, dir.x, 0);
  const knee = hip
    .clone()
    .addScaledVector(dir, a * cos)
    .addScaledVector(forward, a * Math.sqrt(1 - cos * cos));
  return { knee, foot };
}

function solveBody(rest: Rest, joints: Joints, pose: Pose): SolvedPose {
  const { parts, put, bone } = poser(rest);
  const body = bodyOf(joints);
  const root = joints.belly!.clone();
  const scale = new THREE.Vector3(body.sx, body.sy, body.sx);
  const lower = aboutZ(body.lean);
  put('lowerBody', lower, root);
  put('upperBody', aboutZ(body.lean + body.open), root, { place: true });
  for (const half of ['lower', 'upper'] as const)
    for (const mesh of SHELLS[half])
      put(mesh, aboutZ(body.lean + (half === 'upper' ? body.open : 0)), root, { scale });
  // The eyes ride on the upper half's skin.
  const upper = aboutZ(body.lean + body.open);
  const eyes = rest.position.eyes!.clone().multiply(scale);
  put('eyes', upper, root.clone().add(eyes.clone().applyQuaternion(upper)), { place: true, scale });

  const at = frameOf_.get(pose);
  const limbs = at ? (LIMBS[at.name]?.(at.frame, at.count) ?? IDLE_LIMBS) : IDLE_LIMBS;
  const level = new THREE.Quaternion();
  for (const side of SIDES) {
    const z = sign(side);
    const joint = (id: string, p: THREE.Vector3) => (joints[`${side}${id}`] = p);
    // The arm hangs from the model's own shoulder, on the side of the upper half.
    const rest_ = rest.position[`${side}UpperArm`]!;
    const shoulder = new THREE.Vector3(rest_.x, rest_.y, rest_.z - z * SHOULDER_SINK)
      .multiply(scale)
      .applyQuaternion(upper)
      .add(root);
    const { swing, bend, out = ARM_OUT } = limbs.arm[side];
    const length = (part: string) => rest.bones.find((b) => b.spec.part === part)!.length;
    const elbow = shoulder.clone().addScaledVector(hanging(swing, out, side), length(`${side}UpperArm`));
    const hand = elbow.clone().addScaledVector(hanging(swing + bend, out, side), length(`${side}Forearm`));
    bone(`${side}UpperArm`, shoulder, elbow, true);
    const forearm = bone(`${side}Forearm`, elbow, hand, false);
    // The mitten carries on in the forearm's line.
    put(`${side}Hand`, forearm, hand);
    joint('Shoulder', shoulder);
    joint('Elbow', elbow);
    joint('Hand', hand);

    // The leg hangs from the model's own hip, under the lower half.
    const hip = rest.position[`${side}Thigh`]!.clone().multiply(scale).applyQuaternion(lower).add(root);
    const { x, y, planted } = limbs.leg[side];
    const target = planted
      ? new THREE.Vector3(hip.x + x, FOOT_Y, hip.z)
      : new THREE.Vector3(hip.x + x, Math.max(FOOT_Y, hip.y + (y ?? 0)), hip.z);
    const leg = legTo(hip, target, !!planted);
    bone(`${side}Thigh`, hip, leg.knee, true);
    bone(`${side}Shin`, leg.knee, leg.foot, false);
    // The foot stays level and points the way the bean faces.
    put(`${side}Foot`, level, leg.foot);
    joint('Hip', hip);
    joint('Knee', leg.knee);
    joint('Foot', leg.foot);
  }
  return { joints, root, rootQuaternion: lower, parts };
}

// ---- The death: two merged ink spheres disintegrating ----
//
// The bean is a living ink splash made of two merged spheres (upper and lower). When killed, it
// loses its hold: the merged body jolts backward (-x), the upper and lower spheres pull apart with
// a stretching concave liquid neck, the neck snaps into beads, and both masses break up into
// progressively smaller round ink drops that arc, splash, settle and vanish by frame 15
// (leaving only the separate mud stain actor, s_bean_mud).
//
// `beanDeathField(frame)` is a pure, deterministic function of the frame (0..17) with fixed
// constants and a seeded hash. It drives both:
//   1. the cloned smooth `inkSphere` meshes (`ink0..ink27`) in the baked AnimationClip (used by
//      the viewer, animation widget and tests), and
//   2. the 3D smooth-union metaball shader (`src/game/cast-bean-ink.ts`) in the game's CastLayer,
//      which renders the same blobs with liquid merging, concave necking and matte rubber shading
//      matching the living bean.

/** Frame by which every ink drop has vanished. */
export const BEAN_DISSOLVED = 15;
/** Number of procedural ink blobs in the death field (fixed for shader uniform packing). */
export const INK_BLOBS = 28;
const INK_NODE = (i: number) => `ink${i}`;

export interface InkBlob {
  /** Center in model space (+X facing, +Y up, +Z toward camera), in game px. */
  position: THREE.Vector3;
  /** Ellipsoid semi-axes (rx, ry, rz) in game px; <= 1e-3 means hidden. */
  radius: THREE.Vector3;
  /** Rotation about Z in radians (tilts stretched blobs along their motion). */
  angle: number;
  /** 0 = primary/neck/sub-mass tier (merges strongly), 1 = spray & splash droplet tier. */
  tier: 0 | 1;
}

export interface BeanDeathField {
  mainBlend: number;
  dropBlend: number;
  budBlend: number;
  blobs: InkBlob[];
}

const smooth = (a: number, b: number, t: number) => {
  const u = THREE.MathUtils.clamp((t - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};

const mix = (a: number, b: number, t: number) => a + (b - a) * THREE.MathUtils.clamp(t, 0, 1);

/** A steady deterministic hash stream per seed, so the disintegration is identical every time. */
function random(seed: number) {
  let a = Math.imul(seed, 0x9e3779b9) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smoothly scales a piece from 1 down to 0 between frames `start` and `end`. */
const fadeOut = (frame: number, start: number, end: number) => 1 - smooth(start, end, frame);

/** Smoothly grows a piece from 0 to 1 between frames `start` and `end`. */
const fadeIn = (frame: number, start: number, end: number) => smooth(start, end, frame);

/** Hidden blob placeholder. */
const hiddenBlob = (tier: 0 | 1): InkBlob => ({
  position: new THREE.Vector3(0, 0, 0),
  radius: GONE.clone(),
  angle: 0,
  tier,
});

/**
 * Visible grass surface height in model space: in the game, the opaque grass lip sits 6 px above
 * GROUND (y = 0) and the grass blades reach ~10 px, where the living bean's lower body rests
 * (y = 7). Resting ink puddles and landed drops sit here so they stay clearly visible on the grass.
 */
const GRASS_Y = 6.2;

/**
 * Ballistic motion of one ink drop starting at `origin` at frame `born` with velocity `vel` and
 * gravity `g`, landing on `GRASS_Y` where it squashes into a low dome and shrinks out by `goneAt`.
 */
function ballisticDrop(
  frame: number,
  born: number,
  origin: THREE.Vector3,
  vel: THREE.Vector3,
  baseR: number,
  g: number,
  drag: number,
  fadeStart: number,
  goneAt: number,
  tier: 0 | 1,
  stretchStrength = 0.28,
): InkBlob {
  if (frame < born || frame >= goneAt) return hiddenBlob(tier);
  const dt = frame - born;
  const fade = fadeOut(frame, fadeStart, goneAt);
  const grow = born > 0 ? fadeIn(frame, born - 0.4, born + 0.7) : 1;
  const r = baseR * fade * grow;
  if (r < 0.35) return hiddenBlob(tier);

  // Solve landing time on GRASS_Y + baseR * 0.45 so drops land right on the grass line.
  const landY = GRASS_Y + Math.max(0.4, baseR * 0.45);
  const disc = vel.y * vel.y + 2 * g * Math.max(0, origin.y - landY);
  const landDt = (vel.y + Math.sqrt(disc)) / g;

  const evalDrag = (u: number) => (drag < 0.999 ? (1 - Math.pow(drag, u)) / (1 - drag) : u);
  if (dt < landDt) {
    const s = evalDrag(dt);
    const px = origin.x + vel.x * s;
    const py = Math.max(GRASS_Y + r * 0.4, origin.y + vel.y * dt - 0.5 * g * dt * dt);
    const pz = origin.z + vel.z * s;
    const vx = vel.x * Math.pow(drag, dt);
    const vy = vel.y - g * dt;
    const spd = Math.hypot(vx, vy);
    const stretch = 1 + Math.min(0.6, spd * 0.03 * stretchStrength * 4);
    const squeeze = 1 / Math.sqrt(stretch);
    return {
      position: new THREE.Vector3(px, py, pz),
      radius: new THREE.Vector3(r * stretch, r * squeeze, r * squeeze),
      angle: Math.atan2(vy, vx),
      tier,
    };
  }

  // Landed: spread gently into an oblate dome sitting on the grass line, then shrink away.
  const after = dt - landDt;
  const sLand = evalDrag(landDt);
  const slide = 0.2 * (1 - Math.exp(-after * 0.75)) * vel.x * Math.pow(drag, landDt);
  const spread = 1 + 0.42 * Math.min(1, after * 0.85);
  const flat = mix(0.68, 0.46, Math.min(1, after * 0.7));
  const rx = r * spread;
  const ry = Math.max(0.4, r * flat);
  return {
    position: new THREE.Vector3(
      origin.x + vel.x * sLand + slide,
      GRASS_Y + ry * 0.52,
      origin.z + vel.z * sLand,
    ),
    radius: new THREE.Vector3(rx, ry, rx),
    angle: 0,
    tier,
  };
}

/** Upper primary sphere trajectory constants (model px, +X facing, -X backward from the hit). */
const UPPER_START_X = -4.2;
const UPPER_DRAG = 0.945;
const UPPER_LAND_T = 6.8;
const UPPER_BASE_SPEED = 10.2;
const UPPER_LAND_S = (1 - Math.pow(UPPER_DRAG, UPPER_LAND_T)) / (1 - UPPER_DRAG);

/** Default horizontal landing distance of the upper ink mass from the bean's origin (game px). */
export const DEFAULT_BEAN_UPPER_FLIGHT = -UPPER_START_X + UPPER_BASE_SPEED * UPPER_LAND_S;
/** Kick/punch fling formula constants (game px): `flight = clamp(K - distance, MIN, MAX)`. */
export const BEAN_KICK_FLIGHT_K = 185;
export const BEAN_KICK_FLIGHT_MIN = 75;
export const BEAN_KICK_FLIGHT_MAX = 185;

/**
 * Dynamic horizontal flight distance (game px) for a Bean's upper ink mass when killed by the
 * stickman's melee attack: `clamp(185 - |dx|, 75, 185)`, so closer hits launch the upper mass further.
 */
export function beanKickFlightDistance(distancePx: number): number {
  return THREE.MathUtils.clamp(
    BEAN_KICK_FLIGHT_K - Math.abs(distancePx),
    BEAN_KICK_FLIGHT_MIN,
    BEAN_KICK_FLIGHT_MAX,
  );
}

const beanDeathFlights = new WeakMap<object, number>();

/**
 * The upper-body flight distance (game px) latched for a dying Bean actor at its kill, or
 * `DEFAULT_BEAN_UPPER_FLIGHT` for deaths that did not come from the stickman's melee hit (saw wheel,
 * rolling crate, sheepball, staged stills).
 */
export function beanDeathFlightOf(actor: object): number {
  return beanDeathFlights.get(actor) ?? DEFAULT_BEAN_UPPER_FLIGHT;
}

/**
 * Render-only: wraps this `Game` instance's `hit` (the stickman's punch and kick; `engine.ts` is
 * untouched) so each Bean it kills gets the dynamic flight `beanKickFlightDistance(bean.x - player.x)`,
 * latched on the kill with the player's position at that moment. `hit` creates the `s_bean_die`
 * actor through `kill` -> `create`, which appends it to `actors`, so the new dead Beans are the
 * actors past the length before the call.
 */
export function latchBeanMeleeDeaths(game: Pick<Game, 'actors' | 'player' | 'hit'>): void {
  const hit = game.hit.bind(game);
  game.hit = (type, position) => {
    const before = game.actors.length;
    hit(type, position);
    for (let i = before; i < game.actors.length; i++) {
      const a = game.actors[i]!;
      if (a.sprite === 's_bean_die') beanDeathFlights.set(a, beanKickFlightDistance(a.x - game.player.x));
    }
  };
}

/** Upper primary sphere trajectory (ballistic arc backward from the hit). */
function upperCorePos(t: number, upperScale = 1): THREE.Vector3 {
  const s = (1 - Math.pow(UPPER_DRAG, t)) / (1 - UPPER_DRAG);
  const x = UPPER_START_X - UPPER_BASE_SPEED * upperScale * s;
  const loft = Math.max(0, upperScale - 1) * 0.85 * t * (UPPER_LAND_T - t);
  const y = 34.0 + 1.8 * t - 0.82 * t * t + loft;
  return new THREE.Vector3(x, y, 0);
}

/** Lower primary sphere trajectory (recoils slightly and slumps visibly onto the grass line). */
function lowerCorePos(t: number): THREE.Vector3 {
  const x = -0.6 - 12.2 * (1 - Math.exp(-0.36 * t));
  // Stays a plump, clearly visible sphere through f0-2, then slumps into a soft mound on f3-5.
  const y = Math.max(GRASS_Y + 2.5, 17.8 - 2.0 * t - 0.14 * t * t);
  return new THREE.Vector3(x, y, 0);
}

/**
 * Pure deterministic procedural ink field for `s_bean_die` at `frame` (0..17).
 * Produces INK_BLOBS (28) blobs with clear Big -> Medium -> Small liquid hierarchy:
 *   0      : Upper primary sphere (starts merged with lower sphere as the living bean's top half)
 *   1      : Lower primary sphere (starts merged with upper sphere as the living bean's bottom half)
 *   2..3   : 2 Upper disintegration daughter teardrops (peel asymmetrically off the upper sphere)
 *   4..5   : 2 Lower puddle lobes (spread along the grass as the lower mass collapses and splits)
 *   6..9   : 4 Liquid necking bridge spheres (concave hourglass neck on f1-2, snaps into beads on f3)
 *   10..11 : 2 Secondary neck/shedding beads bridging upper core to its peeling daughter drops
 *   12..13 : 2 Limb-dissolve beads (subtle back-side shoulder/hip droplets melting off on f0-5)
 *   14..27 : 14 Small spray & splash droplets (impact spray, upper trail, lower & landing splashes)
 */
const fieldCache = new Map<number, BeanDeathField>();
const meleeFieldCache = new Map<string, BeanDeathField>();
const MAX_MELEE_FIELD_CACHE = 64;

/**
 * The ink field of one death frame. The game only asks for whole frames, twice a frame for each
 * dying bean (the ink shader and the contact shadows), so those are computed once and shared:
 * treat the result as read-only.
 */
export function beanDeathField(frame: number, flightDistance = DEFAULT_BEAN_UPPER_FLIGHT): BeanDeathField {
  if (!Number.isInteger(frame)) return computeBeanDeathField(frame, flightDistance);
  const isDefault = Math.abs(flightDistance - DEFAULT_BEAN_UPPER_FLIGHT) < 1e-6;
  if (isDefault) {
    let field = fieldCache.get(frame);
    if (!field) fieldCache.set(frame, (field = computeBeanDeathField(frame, DEFAULT_BEAN_UPPER_FLIGHT)));
    return field;
  }
  const key = `${frame}:${Math.round(flightDistance * 1000)}`;
  let field = meleeFieldCache.get(key);
  if (!field) {
    if (meleeFieldCache.size >= MAX_MELEE_FIELD_CACHE) {
      const oldest = meleeFieldCache.keys().next().value;
      if (oldest !== undefined) meleeFieldCache.delete(oldest);
    }
    field = computeBeanDeathField(frame, flightDistance);
    meleeFieldCache.set(key, field);
  }
  return field;
}

function computeBeanDeathField(frame: number, flightDistance: number): BeanDeathField {
  const blobs: InkBlob[] = [];
  const upperScale = Math.max(0.25, (flightDistance + UPPER_START_X) / (UPPER_BASE_SPEED * UPPER_LAND_S));
  // Strong liquid merging on f0-2 for the bean body & hourglass neck; drops steadily as ink splits.
  const mainBlend = mix(7.8, 1.1, smooth(0.8, 5.4, frame));
  const budBlend = mix(2.6, 0.55, smooth(1.0, 5.5, frame));
  const dropBlend = mix(1.0, 0.45, smooth(2.0, 8.0, frame));

  if (frame >= BEAN_DISSOLVED) {
    for (let i = 0; i < INK_BLOBS; i++) blobs.push(hiddenBlob(i < 14 ? 0 : 1));
    return { mainBlend, dropBlend, budBlend, blobs };
  }

  // ---- 0: Upper primary sphere ----
  // Remains the clearly dominant arcing ink mass through f0..6 before hitting the grass around f6.8
  // and spreading/shrinking visibly on the grass line through f7..10.6.
  const uPos = upperCorePos(frame, upperScale);
  const uLandT = UPPER_LAND_T;
  if (frame < 10.8) {
    const baseR = mix(11.3, 5.4, smooth(1.2, 6.5, frame)) * fadeOut(frame, 7.6, 10.8);
    if (frame < uLandT) {
      const dive = smooth(1.5, 6.2, frame);
      const wobble = 1 + 0.11 * Math.sin(frame * 1.45 + 0.3) * (1 - dive * 0.5);
      const stretch = mix(1.06, 1.34, dive) * wobble;
      const rx = baseR * stretch;
      const ry = baseR / Math.sqrt(stretch);
      const rz = (baseR * 0.94) / Math.sqrt(stretch);
      const vel = upperCorePos(frame + 0.1, upperScale).sub(uPos);
      const angle = Math.atan2(vel.y, vel.x) * mix(0.22, 0.85, smooth(0.5, 4.5, frame));
      blobs.push({
        position: new THREE.Vector3(uPos.x, Math.max(GRASS_Y + ry * 0.55, uPos.y), 0),
        radius: new THREE.Vector3(rx, ry, rz),
        angle,
        tier: 0,
      });
    } else {
      // Hits the grass and spreads into a visible dome right on the grass line.
      const after = frame - uLandT;
      const landPos = upperCorePos(uLandT, upperScale);
      const spread = 1.48 + 0.35 * Math.min(1, after * 0.7);
      const rx = baseR * spread;
      const ry = Math.max(0.5, baseR * mix(0.62, 0.4, Math.min(1, after * 0.65)));
      blobs.push({
        position: new THREE.Vector3(landPos.x - after * 1.5 * upperScale, GRASS_Y + ry * 0.55, 0),
        radius: new THREE.Vector3(rx, ry, rx),
        angle: 0,
        tier: 0,
      });
    }
  } else {
    blobs.push(hiddenBlob(0));
  }

  // ---- 1: Lower primary sphere ----
  // Stays a plump, clearly visible lower ink sphere through f0-3, then slumps into a wide
  // puddle on the grass line through f4-7 and dissolves cleanly by f9.5.
  const lPos = lowerCorePos(frame);
  if (frame < 9.5) {
    const baseR = mix(11.5, 6.2, smooth(2.0, 6.5, frame)) * fadeOut(frame, 6.4, 9.5);
    const slump = smooth(1.6, 5.2, frame);
    const rx = baseR * mix(1.02, 1.68, slump);
    const ry = Math.max(0.5, baseR * mix(0.98, 0.44, slump));
    const rz = baseR * mix(1.02, 1.35, slump);
    const y = Math.max(GRASS_Y + ry * 0.55, mix(lPos.y, GRASS_Y + ry * 0.55, smooth(2.4, 4.8, frame)));
    blobs.push({
      position: new THREE.Vector3(lPos.x, y, 0),
      radius: new THREE.Vector3(rx, ry, rz),
      angle: mix(0.1, 0, smooth(0, 2.5, frame)),
      tier: 0,
    });
  } else {
    blobs.push(hiddenBlob(0));
  }

  // ---- 2..3: 2 Upper disintegration daughter teardrops (asymmetric, directional tear) ----
  // Daughter 0 trails behind/below the upper mass (pulled by inertia on the right/lower edge at f2.2);
  // Daughter 1 spins off the leading upper-back crest slightly later (f3.5) for an organic asymmetric break.
  const upperDaughters: {
    off0: [number, number, number];
    vel: [number, number, number];
    rMax: number;
    peel: number;
    fadeStart: number;
    goneAt: number;
  }[] = [
    { off0: [5.4, -1.8, 1.6], vel: [3.8, 1.4, 0.6], rMax: 4.5, peel: 2.2, fadeStart: 7.8, goneAt: 11.4 },
    { off0: [-4.6, 2.6, -1.8], vel: [-2.8, 2.6, -0.7], rMax: 3.6, peel: 3.5, fadeStart: 8.8, goneAt: 12.4 },
  ];
  for (const d of upperDaughters) {
    if (frame >= d.goneAt) {
      blobs.push(hiddenBlob(0));
      continue;
    }
    if (frame <= d.peel) {
      const k = smooth(1.0, d.peel, frame);
      const r = mix(2.2, d.rMax * 0.86, k);
      blobs.push({
        position: new THREE.Vector3(
          uPos.x + d.off0[0] * (0.2 + 0.8 * k),
          uPos.y + d.off0[1] * (0.2 + 0.8 * k),
          d.off0[2] * k,
        ),
        radius: new THREE.Vector3(r, r, r),
        angle: 0,
        tier: 0,
      });
    } else {
      const p0 = upperCorePos(d.peel, upperScale).add(new THREE.Vector3(...d.off0));
      const coreVel = upperCorePos(d.peel + 0.1, upperScale)
        .sub(upperCorePos(d.peel, upperScale))
        .multiplyScalar(10);
      const v = coreVel.add(new THREE.Vector3(...d.vel));
      blobs.push(ballisticDrop(frame, d.peel, p0, v, d.rMax, 1.85, 0.95, d.fadeStart, d.goneAt, 0, 0.36));
    }
  }

  // ---- 4..5: 2 Lower puddle lobes ----
  // Spread visibly out of the slumping lower mass right along the grass line on f2-6, then pinch
  // off into flat shrinking puddles on f6-10.
  const lowerLobes: { dx: number; dz: number; rMax: number; fadeStart: number; goneAt: number }[] = [
    { dx: -14.0, dz: 1.8, rMax: 5.2, fadeStart: 6.2, goneAt: 10.2 },
    { dx: 11.2, dz: -1.6, rMax: 4.5, fadeStart: 5.6, goneAt: 9.2 },
  ];
  for (const l of lowerLobes) {
    if (frame >= l.goneAt) {
      blobs.push(hiddenBlob(0));
      continue;
    }
    const spread = smooth(1.4, 5.0, frame);
    const fade = fadeOut(frame, l.fadeStart, l.goneAt);
    const r = mix(3.4, l.rMax, smooth(0.8, 3.2, frame)) * fade;
    if (r < 0.35) {
      blobs.push(hiddenBlob(0));
      continue;
    }
    const rx = r * mix(1.0, 1.55, spread);
    const ry = Math.max(0.45, r * mix(0.88, 0.44, spread));
    const y = Math.max(GRASS_Y + ry * 0.55, mix(lPos.y * 0.72, GRASS_Y + ry * 0.55, smooth(1.8, 4.0, frame)));
    blobs.push({
      position: new THREE.Vector3(lPos.x + l.dx * spread, y, l.dz * spread),
      radius: new THREE.Vector3(rx, ry, rx * 0.9),
      angle: 0,
      tier: 0,
    });
  }

  // ---- 6..9: 4 Liquid necking bridge spheres ----
  // Form the concave hourglass neck between upper and lower spheres on f0..2.6, thinning in the
  // middle, then snapping cleanly at t = 2.6 into a beaded strand of 4 falling drops.
  const NECK_SNAP = 2.6;
  const neckUs = [0.22, 0.42, 0.6, 0.78];
  const neckBaseR = [6.5, 5.2, 5.0, 6.0];
  const neckSnapR = [2.9, 2.1, 2.0, 2.6];
  const neckAt = (t: number, idx: number) => {
    const u = neckUs[idx]!;
    const a = lowerCorePos(t);
    const b = upperCorePos(t, upperScale);
    const sag = Math.sin(Math.PI * u) * mix(0, 2.0, smooth(0.6, NECK_SNAP, t));
    return a
      .clone()
      .lerp(b, u)
      .add(new THREE.Vector3(-sag * 0.35, -sag * 0.85, idx % 2 === 0 ? 0.6 : -0.6));
  };
  for (let i = 0; i < 4; i++) {
    const goneAt = 7.8 + i * 0.65;
    if (frame <= NECK_SNAP) {
      const p = neckAt(frame, i);
      const a = lowerCorePos(frame);
      const b = upperCorePos(frame, upperScale);
      const dir = b.clone().sub(a);
      const ang = Math.atan2(dir.y, dir.x);
      const thin = smooth(0.3, NECK_SNAP, frame);
      const r = mix(neckBaseR[i]!, neckSnapR[i]!, thin);
      const stretch = mix(1.0, i === 1 || i === 2 ? 1.55 : 1.28, smooth(0.5, 2.2, frame));
      const squeeze = 1 / Math.sqrt(stretch);
      blobs.push({
        position: p,
        radius: new THREE.Vector3(r * stretch, r * squeeze, r * squeeze),
        angle: ang,
        tier: 0,
      });
    } else {
      const snapPos = neckAt(NECK_SNAP, i);
      const snapVel = neckAt(NECK_SNAP, i)
        .sub(neckAt(NECK_SNAP - 0.1, i))
        .multiplyScalar(5.8)
        .add(new THREE.Vector3((i - 1.5) * -0.7, 1.0 + (i % 2) * 0.5, i % 2 === 0 ? 0.5 : -0.5));
      blobs.push(
        ballisticDrop(
          frame,
          NECK_SNAP,
          snapPos,
          snapVel,
          neckSnapR[i]!,
          1.95,
          0.95,
          goneAt - 2.2,
          goneAt,
          0,
          0.34,
        ),
      );
    }
  }

  // ---- 10..11: 2 Secondary shedding beads ----
  // Pinch off between the upper core and its daughter drops on f2.8..4.5, creating short liquid
  // tails before turning into small trailing drops.
  for (let i = 0; i < 2; i++) {
    const born = 2.8 + i * 1.1;
    const origin = upperCorePos(born, upperScale).add(
      new THREE.Vector3(i === 0 ? 4.8 : -3.8, i === 0 ? -0.6 : 1.8, i === 0 ? 1.0 : -1.0),
    );
    const coreVel = upperCorePos(born + 0.1, upperScale)
      .sub(upperCorePos(born, upperScale))
      .multiplyScalar(10);
    const vel = coreVel.add(new THREE.Vector3(i === 0 ? 2.6 : -2.0, 2.0 + i * 0.8, 0));
    blobs.push(
      ballisticDrop(
        frame,
        born,
        origin,
        vel,
        2.0 - i * 0.25,
        1.85,
        0.95,
        7.8 + i * 0.9,
        10.6 + i * 1.1,
        0,
        0.36,
      ),
    );
  }

  // ---- 12..13: 2 Subtle limb-dissolve beads (kept on the back silhouette edges, never front belly) ----
  const limbDrops: {
    origin: [number, number, number];
    vel: [number, number, number];
    r: number;
    fadeStart: number;
    goneAt: number;
  }[] = [
    // Back arm stub dissolving backward-outward from the upper back edge
    { origin: [-9.2, 29.0, 2.2], vel: [-7.2, 2.0, 0.9], r: 2.3, fadeStart: 4.5, goneAt: 7.4 },
    // Lower back foot stub melting down on the back-bottom edge
    { origin: [-6.5, 9.2, 1.8], vel: [-3.8, 2.8, 0.8], r: 2.2, fadeStart: 3.8, goneAt: 6.8 },
  ];
  for (const l of limbDrops) {
    blobs.push(
      ballisticDrop(
        frame,
        0.2,
        new THREE.Vector3(...l.origin),
        new THREE.Vector3(...l.vel),
        l.r,
        2.0,
        0.94,
        l.fadeStart,
        l.goneAt,
        0,
        0.32,
      ),
    );
  }

  // ---- 14..27: 14 Small spray & splash droplets (Tier 1) ----
  // Varied fan angles & speeds so spray arcs organically rather than lining up straight.

  // Group A (14..17): 4 impact spray droplets fanning out backward on f0-1
  const spraySpecs: [
    born: number,
    ox: number,
    oy: number,
    vx: number,
    vy: number,
    r: number,
    gone: number,
  ][] = [
    [0.5, -10, 34, -13.4, 3.6, 1.75, 8.2],
    [0.7, -11, 29, -11.2, 1.2, 1.95, 8.8],
    [1.1, -9, 34, -9.2, 4.2, 1.45, 9.4],
    [1.3, -12, 25, -14.2, -0.4, 1.6, 7.6],
  ];
  for (let i = 0; i < spraySpecs.length; i++) {
    const [born, ox, oy, vx, vy, baseR, goneAt] = spraySpecs[i]!;
    const z = (i % 2 === 0 ? 1 : -1) * (1.8 + i * 0.6);
    blobs.push(
      ballisticDrop(
        frame,
        born,
        new THREE.Vector3(ox, oy, z),
        new THREE.Vector3(vx, vy, z * 0.25),
        baseR,
        1.85,
        0.94,
        goneAt - 2.4,
        goneAt,
        1,
        0.4,
      ),
    );
  }

  // Group B (18..21): 4 upper-arc wake droplets shed on f3-5 along the falling ink curve
  for (let i = 0; i < 4; i++) {
    const r = random(229 + i * 23);
    const born = 2.8 + i * 0.65;
    const base = upperCorePos(born, upperScale);
    const origin = base.clone().add(new THREE.Vector3((r() - 0.3) * 6, 1.5 + 3.5 * r(), (r() - 0.5) * 6));
    const coreVel = upperCorePos(born + 0.1, upperScale)
      .sub(base)
      .multiplyScalar(10);
    const vel = coreVel.add(new THREE.Vector3((r() - 0.4) * 3.8, 1.8 + 2.4 * r(), (r() - 0.5) * 1.8));
    const baseR = 1.25 + 0.75 * r();
    const goneAt = 10.2 + 2.6 * r();
    blobs.push(ballisticDrop(frame, born, origin, vel, baseR, 1.8, 0.95, goneAt - 2.6, goneAt, 1, 0.34));
  }

  // Group C (22..24): 3 lower-puddle splash drops popped up on f2.8-3.8 (visible above grass)
  for (let i = 0; i < 3; i++) {
    const r = random(311 + i * 29);
    const born = 2.8 + i * 0.45;
    const origin = new THREE.Vector3(-12 + (i - 1) * 7.5, GRASS_Y + 3.5 + r() * 2.0, (i - 1) * 2.5);
    const vel = new THREE.Vector3(-2.0 + (i - 1) * 2.8, 5.4 + 2.0 * r(), (r() - 0.5) * 1.6);
    const baseR = 1.5 + 0.65 * r();
    const goneAt = 10.4 + 2.2 * r();
    blobs.push(ballisticDrop(frame, born, origin, vel, baseR, 1.75, 0.96, goneAt - 2.4, goneAt, 1, 0.3));
  }

  // Group D (25..27): 3 upper-impact bounce drops popped up when the upper mass hits the grass
  // around f6.6, arcing visibly above the grass and vanishing through f11-14 (all gone by frame 15).
  const upperImpactX = upperCorePos(uLandT, upperScale).x + (DEFAULT_BEAN_UPPER_FLIGHT - 62);
  for (let i = 0; i < 3; i++) {
    const r = random(419 + i * 31);
    const born = 6.5 + i * 0.35;
    const origin = new THREE.Vector3(upperImpactX + (i - 1) * 7.5, GRASS_Y + 2.0, (i - 1) * 2.2);
    const vel = new THREE.Vector3(-2.2 * upperScale + (i - 1) * 2.8, 4.8 + 1.8 * r(), (r() - 0.5) * 1.4);
    const baseR = 1.55 + 0.55 * r();
    const goneAt = 13.0 + i * 0.9; // last droplet vanishes cleanly before frame 15
    blobs.push(ballisticDrop(frame, born, origin, vel, baseR, 1.7, 0.95, goneAt - 2.6, goneAt, 1, 0.28));
  }

  return { mainBlend, dropBlend, budBlend, blobs };
}

/** s_bean_die, procedural: hides the rigid body/limbs and drives the 28 ink blobs. */
function solveBurst(rest: Rest, joints: Joints, frame: number): SolvedPose {
  const { parts, put, hide } = poser(rest);
  const field = beanDeathField(frame);
  const upper = field.blobs[0]!;
  const lower = field.blobs[1]!;
  const origin = new THREE.Vector3(0, 0, 0);
  const idQ = new THREE.Quaternion();

  // Hide both rigid halves, mouth hollow, eyes and limbs: the ink blobs replace the whole body.
  put('lowerBody', idQ, origin);
  put('upperBody', idQ, origin, { place: true });
  for (const mesh of SHELLS.lower) put(mesh, idQ, origin, { scale: GONE });
  for (const mesh of SHELLS.upper) put(mesh, idQ, origin, { scale: GONE });
  put('eyes', idQ, origin, { place: true, scale: GONE });
  for (const side of SIDES) {
    hide(ARM(side), origin);
    hide(LEG(side), origin);
  }

  // Expose blob centers as solved joints so the viewer/widget frames the splash and ShadowRenderer
  // can cast contact shadows under the disintegrating ink masses.
  for (const id of Object.keys(joints)) delete joints[id];
  if (upper.radius.x > 0.1) joints.upperMass = upper.position.clone();
  if (lower.radius.x > 0.1) joints.lowerMass = lower.position.clone();
  for (let i = 0; i < field.blobs.length; i++) {
    const b = field.blobs[i]!;
    if (b.radius.x > 0.1) joints[INK_NODE(i)] = b.position.clone();
  }
  return { joints, root: origin, rootQuaternion: idQ, parts };
}

/** The ink blobs' tracks: driven in s_bean_die, hidden (along with source `inkSphere`) elsewhere. */
const ink: ExtraSpec = {
  setup: {
    clone: Array.from({ length: INK_BLOBS }, (_, i): [string, string[]] => [INK_NODE(i), ['inkSphere']]),
  },
  measure: () => (at) => {
    const tracks: Record<string, number[]> = {
      // Source mesh sits inside the closed belly at rest; keep hidden during all animations.
      'inkSphere.scale': GONE.toArray(),
    };
    const field = at.name === 's_bean_die' ? beanDeathField(at.frame) : null;
    const idQ = new THREE.Quaternion();
    for (let i = 0; i < INK_BLOBS; i++) {
      const blob = field ? field.blobs[i]! : null;
      const shown = blob && blob.radius.x > 0.05;
      tracks[`${INK_NODE(i)}.position`] = shown ? blob.position.toArray() : [0, 0, 0];
      tracks[`${INK_NODE(i)}.quaternion`] = shown ? aboutZ(blob.angle).toArray() : idQ.toArray();
      tracks[`${INK_NODE(i)}.scale`] = shown ? blob.radius.toArray() : GONE.toArray();
    }
    return tracks;
  },
};

const solve: NonNullable<RigSpec['solve']> = (rest, pose, origin) => {
  // The lift gives every joint its drawn x and y. The body lies in the game plane; the limbs are
  // animated in 3D (`LIMBS`), so the depth mode does not apply to the bean.
  const joints = liftPose(rest, pose as Pose, origin, 'flat');
  for (const at of Object.values(joints)) at.z = 0;
  if ('upperCentre' in pose) return solveBurst(rest, joints, frameOf_.get(pose as Pose)?.frame ?? 0);
  return solveBody(rest, joints, pose as Pose);
};

const part = (name: string, joint: string) => ({ part: name, joint, yaw: 0 });

export const spec: RigSpec = {
  root: { part: 'lowerBody', joint: 'belly' },
  bones: [...limbs('near'), ...limbs('far')],
  // The parts that are not bones. `solve` poses them itself, so `yaw` is not used.
  attach: [
    part('upperBody', 'belly'),
    ...[...SHELLS.lower, ...SHELLS.upper].map((mesh) => part(mesh, 'belly')),
    part('eyes', 'eyes'),
    ...SIDES.flatMap((side) => [part(`${side}Hand`, `${side}Hand`), part(`${side}Foot`, `${side}Foot`)]),
  ],
  depth: {},
  solve,
  extra: ink,
};

// The animations the model can play: every one but the mud stain.
const { s_bean_mud: _mud, ...animations } = bean.rig.animations;
const character: Character = { ...bean, rig: { ...bean.rig, animations } };

// The limbs are animated in 3D, not on the rig's points (`LIMBS`). In a solved pose these joints
// are where the model's limbs are.
const offRig = SIDES.flatMap((side) =>
  ['Shoulder', 'Elbow', 'Hand', 'Hip', 'Knee', 'Foot'].map((joint) => `${side}${joint}`),
);
export default { character, spec, offRig };
