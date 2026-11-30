/**
 * The blockout figure: a jointed mannequin made of plain nodes and simple
 * meshes, so every glTF renderer draws it with no skinning and no new code.
 *
 * A figure is one root node with a tree of joint nodes under it. Each joint
 * node sits at its pivot (the shoulder, the knee) and carries the mesh of the
 * limb that hangs from it, so a pose is nothing but a rotation per joint.
 *
 * The joints are the VRM 1.0 humanoid bones (`hips`, `spine`, `chest`,
 * `leftUpperArm`...), with the same parents. The rest pose is a T-pose with
 * every joint rotation at zero: the arms point along +X and -X, the legs hang
 * along -Y. A pose is a rotation per bone from that rest pose, in the parent
 * bone's frame, which is the form retargeting tools and game engines read.
 *
 * Conventions: +Y is up, the figure faces +Z (the glTF front), and its left
 * side is +X. The root's origin is on the ground under the hips, and the
 * lowest point of every pose rests on y = 0. Lengths are meters.
 */

import {
  axisAngleQuaternion,
  composeMatrix,
  eulerDegreesToQuaternion,
  invertAffineMatrix,
  multiplyMatrices,
  multiplyQuaternions,
  quaternionToEulerDegrees,
  rotationBetween,
  transformPoint,
  type Quat,
  type Vec3
} from "./math.js";
import {
  buildShapeGeometry,
  mergeGeometries,
  transformGeometry,
  type Geometry
} from "./primitives.js";

export const FIGURE_BODIES = ["male", "female", "child"] as const;
export type FigureBody = (typeof FIGURE_BODIES)[number];

export const FIGURE_POSES = ["stand", "sit", "walk", "run", "lie"] as const;
export type FigurePose = (typeof FIGURE_POSES)[number];

/** The VRM 1.0 humanoid bones a figure has, each parent before its children. */
export const FIGURE_JOINTS = [
  "hips",
  "spine",
  "chest",
  "neck",
  "head",
  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "leftToes",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
  "rightToes"
] as const;
export type FigureJoint = (typeof FIGURE_JOINTS)[number];

/**
 * The joint names of figures saved before the humanoid bones. A file can
 * still hold them. They are recognized so those joints stay hidden, and the
 * next edit of the figure rebuilds it with the current bones.
 */
export const LEGACY_FIGURE_JOINTS = [
  "pelvis",
  "torso",
  "head",
  "upperArmL",
  "lowerArmL",
  "handL",
  "upperArmR",
  "lowerArmR",
  "handR",
  "upperLegL",
  "lowerLegL",
  "footL",
  "upperLegR",
  "lowerLegR",
  "footR"
] as const;

/** Rotations per bone, in Euler degrees (XYZ order) from the T-pose rest. */
export type FigureBones = Partial<Record<FigureJoint, Vec3>>;

/** One keyed pose of a figure that changes over time. */
export interface FigurePoseKey {
  /** Time from the start of the animation, in milliseconds. */
  atMs: number;
  pose: FigurePose;
  /** Bone rotations that replace the preset's, from the T-pose rest. */
  bones?: FigureBones;
}

export const FIGURE_DEFAULT_BODY: FigureBody = "male";
export const FIGURE_DEFAULT_POSE: FigurePose = "stand";
export const FIGURE_DEFAULT_COLOR = "#b8b8b8";

/** Standing height per body, in meters. */
export const FIGURE_DEFAULT_HEIGHT: Record<FigureBody, number> = {
  male: 1.8,
  female: 1.65,
  child: 1.2
};

export const FIGURE_MIN_HEIGHT = 0.3;
export const FIGURE_MAX_HEIGHT = 3;

/** Root node extras key: `{ body, pose, height, bones?, keys?, entityId?, label? }`. */
export const FIGURE_EXTRA = "nodetool_figure";
/** Joint node extras key: the {@link FigureJoint} the node is. */
export const FIGURE_PART_EXTRA = "nodetool_figure_part";

/** What the root node's `nodetool_figure` extra holds. */
export interface FigureInfo {
  body: FigureBody;
  pose: FigurePose;
  /** Standing height in meters, whatever the pose. */
  height: number;
  /** Bone rotations that replace the preset's, from the T-pose rest. */
  bones?: FigureBones;
  /** Poses over time, sorted by `atMs`. The file's animation plays them. */
  keys?: FigurePoseKey[];
  /** The cast entity this figure stands in for. */
  entityId?: string;
  /** A free-text label such as a character name. */
  label?: string;
}

const pascal = (joint: string): string => joint[0].toUpperCase() + joint.slice(1);

/** Node names: the bone names in PascalCase, which engines map by name. */
export const FIGURE_JOINT_NAMES = Object.fromEntries(
  FIGURE_JOINTS.map((joint) => [joint, pascal(joint)])
) as Record<FigureJoint, string>;

const FIGURE_PARENTS: Record<FigureJoint, FigureJoint | null> = {
  hips: null,
  spine: "hips",
  chest: "spine",
  neck: "chest",
  head: "neck",
  leftShoulder: "chest",
  leftUpperArm: "leftShoulder",
  leftLowerArm: "leftUpperArm",
  leftHand: "leftLowerArm",
  rightShoulder: "chest",
  rightUpperArm: "rightShoulder",
  rightLowerArm: "rightUpperArm",
  rightHand: "rightLowerArm",
  leftUpperLeg: "hips",
  leftLowerLeg: "leftUpperLeg",
  leftFoot: "leftLowerLeg",
  leftToes: "leftFoot",
  rightUpperLeg: "hips",
  rightLowerLeg: "rightUpperLeg",
  rightFoot: "rightLowerLeg",
  rightToes: "rightFoot"
};

/** The parent of each bone, null for the hips. */
export const figureJointParent = (joint: FigureJoint): FigureJoint | null => FIGURE_PARENTS[joint];

/** Body measures as fractions of the standing height. */
interface Proportions {
  hipY: number;
  hipX: number;
  kneeY: number;
  ankleY: number;
  waistY: number;
  shoulderY: number;
  shoulderX: number;
  neckY: number;
  headRadius: Vec3;
  neckRadius: number;
  /** Half widths of the trunk at the hips, waist and chest. */
  hipHalf: number;
  waistHalf: number;
  chestHalf: number;
  /** Trunk depth as a fraction of its width. */
  trunkDepth: number;
  upperArm: number;
  lowerArm: number;
  hand: number;
  armRadius: number;
  thighRadius: number;
  footLength: number;
}

const PROPORTIONS: Record<FigureBody, Proportions> = {
  male: {
    hipY: 0.52,
    hipX: 0.052,
    kneeY: 0.285,
    ankleY: 0.042,
    waistY: 0.61,
    shoulderY: 0.808,
    shoulderX: 0.122,
    neckY: 0.835,
    headRadius: [0.045, 0.066, 0.053],
    neckRadius: 0.03,
    hipHalf: 0.094,
    waistHalf: 0.082,
    chestHalf: 0.108,
    trunkDepth: 0.6,
    upperArm: 0.172,
    lowerArm: 0.146,
    hand: 0.1,
    armRadius: 0.027,
    thighRadius: 0.052,
    footLength: 0.148
  },
  female: {
    hipY: 0.525,
    hipX: 0.054,
    kneeY: 0.285,
    ankleY: 0.042,
    waistY: 0.625,
    shoulderY: 0.805,
    shoulderX: 0.102,
    neckY: 0.832,
    headRadius: [0.046, 0.067, 0.054],
    neckRadius: 0.026,
    hipHalf: 0.1,
    waistHalf: 0.068,
    chestHalf: 0.09,
    trunkDepth: 0.62,
    upperArm: 0.168,
    lowerArm: 0.143,
    hand: 0.097,
    armRadius: 0.023,
    thighRadius: 0.053,
    footLength: 0.143
  },
  child: {
    hipY: 0.49,
    hipX: 0.052,
    kneeY: 0.27,
    ankleY: 0.045,
    waistY: 0.585,
    shoulderY: 0.768,
    shoulderX: 0.112,
    neckY: 0.795,
    headRadius: [0.06, 0.08, 0.068],
    neckRadius: 0.03,
    hipHalf: 0.09,
    waistHalf: 0.084,
    chestHalf: 0.098,
    trunkDepth: 0.68,
    upperArm: 0.158,
    lowerArm: 0.135,
    hand: 0.092,
    armRadius: 0.026,
    thighRadius: 0.05,
    footLength: 0.15
  }
};

type PoseRotations = Partial<Record<FigureJoint, Vec3>>;

/**
 * Preset rotations in Euler degrees (XYZ order). The arm bones here are
 * written for an arm that hangs along -Y, where a negative X rotation swings
 * it forward and a positive Z rotation lifts the left arm away from the body.
 * {@link presetRotations} turns them into rotations from the T-pose rest.
 */
const POSES: Record<FigurePose, PoseRotations> = {
  stand: {
    leftUpperArm: [0, 0, 7],
    rightUpperArm: [0, 0, -7],
    leftLowerArm: [-8, 0, 0],
    rightLowerArm: [-8, 0, 0]
  },
  sit: {
    leftUpperLeg: [-90, 0, 0],
    rightUpperLeg: [-90, 0, 0],
    leftLowerLeg: [90, 0, 0],
    rightLowerLeg: [90, 0, 0],
    leftUpperArm: [-15, 0, 6],
    rightUpperArm: [-15, 0, -6],
    leftLowerArm: [-55, 0, 0],
    rightLowerArm: [-55, 0, 0]
  },
  walk: {
    spine: [3, 0, 0],
    leftUpperLeg: [-27, 0, 0],
    leftLowerLeg: [10, 0, 0],
    leftFoot: [-8, 0, 0],
    rightUpperLeg: [20, 0, 0],
    rightLowerLeg: [22, 0, 0],
    rightFoot: [12, 0, 0],
    leftUpperArm: [24, 0, 6],
    leftLowerArm: [-14, 0, 0],
    rightUpperArm: [-26, 0, -6],
    rightLowerArm: [-26, 0, 0]
  },
  run: {
    spine: [14, 0, 0],
    neck: [-10, 0, 0],
    leftUpperLeg: [-62, 0, 0],
    leftLowerLeg: [78, 0, 0],
    rightUpperLeg: [26, 0, 0],
    rightLowerLeg: [70, 0, 0],
    rightFoot: [35, 0, 0],
    leftUpperArm: [48, 0, 8],
    leftLowerArm: [-88, 0, 0],
    rightUpperArm: [-46, 0, -8],
    rightLowerArm: [-95, 0, 0]
  },
  lie: {
    // On the back, face up, head toward -Z.
    hips: [-90, 0, 0],
    leftUpperArm: [0, 0, 10],
    rightUpperArm: [0, 0, -10],
    leftUpperLeg: [0, 0, 3],
    rightUpperLeg: [0, 0, -3]
  }
};

const Z_AXIS: Vec3 = [0, 0, 1];
/** Turns a hanging left arm (-Y) to the T-pose (+X); the right arm mirrors it. */
const HANG_TO_T: Record<"left" | "right", Quat> = {
  left: axisAngleQuaternion(Z_AXIS, 90),
  right: axisAngleQuaternion(Z_AXIS, -90)
};
const conjugate = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

/**
 * A preset's rotation for every bone, from the T-pose rest. An upper arm
 * hangs at rest in a preset, so it takes the turn from T-pose to hanging, and
 * the bones below it take the preset's bend in the T-pose frame.
 */
function presetRotations(pose: FigurePose): Record<FigureJoint, Vec3> {
  const table = POSES[pose];
  const out = {} as Record<FigureJoint, Vec3>;
  for (const joint of FIGURE_JOINTS) {
    const hang = table[joint] ?? [0, 0, 0];
    const side = joint.startsWith("left") ? "left" : joint.startsWith("right") ? "right" : null;
    const armBone = side !== null && /(UpperArm|LowerArm|Hand)$/.test(joint);
    if (!side || !armBone) {
      out[joint] = hang;
      continue;
    }
    const a = HANG_TO_T[side];
    const q = eulerDegreesToQuaternion(hang);
    out[joint] = quaternionToEulerDegrees(
      joint.endsWith("UpperArm")
        ? multiplyQuaternions(q, conjugate(a))
        : multiplyQuaternions(a, multiplyQuaternions(q, conjugate(a)))
    );
  }
  return out;
}

/** The rotation of every bone for a preset with `bones` replacing its own. */
export function figureRotations(pose: FigurePose, bones?: FigureBones): Record<FigureJoint, Vec3> {
  const rotations = presetRotations(pose);
  for (const joint of FIGURE_JOINTS) {
    const value = bones?.[joint];
    if (value) {
      rotations[joint] = [...value];
    }
  }
  return rotations;
}

/** One joint node of a built figure. */
export interface FigurePart {
  joint: FigureJoint;
  name: string;
  parent: FigureJoint | null;
  /** Pivot position in the parent joint's frame (the root's, for the hips). */
  translation: Vec3;
  /** Euler degrees, XYZ order, from the T-pose rest. */
  rotation: Vec3;
  /** The limb's mesh in the joint's own frame, pivot at the origin. */
  geometry: Geometry;
}

export interface BuiltFigure {
  parts: FigurePart[];
  triangleCount: number;
}

const RADIAL = 12;
const BALL = { widthSegments: 10, heightSegments: 6 };

const ellipsoid = (radius: Vec3, center: Vec3, segments = BALL): Geometry =>
  transformGeometry(buildShapeGeometry({ shape: "sphere", radius: 1, ...segments }), radius, center);

const ballOf = (radius: number, center: Vec3 = [0, 0, 0]): Geometry =>
  ellipsoid([radius, radius, radius], center);

/** A tapered tube from y = 0 down to y = -length, optionally flattened in Z. */
const limb = (radiusTop: number, radiusBottom: number, length: number, depth = 1): Geometry =>
  transformGeometry(
    buildShapeGeometry({
      shape: "cylinder",
      radiusTop,
      radiusBottom,
      height: length,
      radialSegments: RADIAL
    }),
    [1, 1, depth],
    [0, -length / 2, 0]
  );

/** A tapered tube from y = 0 up to y = height, flattened in Z. */
const trunk = (radiusBottom: number, radiusTop: number, height: number, depth: number, fromY = 0): Geometry =>
  transformGeometry(
    buildShapeGeometry({
      shape: "cylinder",
      radiusTop,
      radiusBottom,
      height,
      radialSegments: RADIAL
    }),
    [1, 1, depth],
    [0, fromY + height / 2, 0]
  );

/**
 * Face and hair on the head, so a figure shows where it looks: eyes, a nose,
 * a brow and ears on the +Z (front) side, and hair on the top and back. The
 * figure has one material, so these read by shape and shading.
 */
function faceGeometry(body: FigureBody, head: Vec3, center: Vec3): Geometry {
  const [rx, ry, rz] = head;
  const at = (x: number, y: number, z: number): Vec3 => [center[0] + x, center[1] + y, center[2] + z];
  const small = { widthSegments: 6, heightSegments: 4 };
  const hair = { widthSegments: 10, heightSegments: 4 };
  const parts = [
    ellipsoid([rx * 0.16, ry * 0.2, rz * 0.3], at(0, -ry * 0.08, rz * 0.92), small),
    ellipsoid([rx * 0.72, ry * 0.09, rz * 0.2], at(0, ry * 0.24, rz * 0.8), small),
    ellipsoid([rx * 0.15, ry * 0.1, rz * 0.12], at(-rx * 0.38, ry * 0.1, rz * 0.86), small),
    ellipsoid([rx * 0.15, ry * 0.1, rz * 0.12], at(rx * 0.38, ry * 0.1, rz * 0.86), small),
    ellipsoid([rx * 0.12, ry * 0.22, rz * 0.2], at(-rx * 0.98, 0, 0), small),
    ellipsoid([rx * 0.12, ry * 0.22, rz * 0.2], at(rx * 0.98, 0, 0), small),
    ellipsoid([rx * 1.07, ry * 0.62, rz * 1.06], at(0, ry * 0.36, -rz * 0.12), hair)
  ];
  if (body === "female") {
    parts.push(ellipsoid([rx * 0.98, ry * 1.05, rz * 0.5], at(0, -ry * 0.55, -rz * 0.7), hair));
  }
  return mergeGeometries(parts);
}

/** Turn a geometry about Z: +90 maps -Y onto +X, -90 maps -Y onto -X. */
function turnZ(geometry: Geometry, sign: 1 | -1): Geometry {
  const turn = (values: Float32Array): Float32Array => {
    const out = new Float32Array(values.length);
    for (let i = 0; i < values.length; i += 3) {
      out[i] = -sign * values[i + 1];
      out[i + 1] = sign * values[i];
      out[i + 2] = values[i + 2];
    }
    return out;
  };
  return { ...geometry, positions: turn(geometry.positions), normals: turn(geometry.normals) };
}

/** Where the spine ends and the chest starts, as a fraction of waist to shoulders. */
const CHEST_SPLIT = 0.45;
/** Where the head pivots, as a fraction of the neck tube's length. */
const HEAD_PIVOT = 0.75;
/** How far from the heel the toes bend, as a fraction of the foot. */
const BALL_OF_FOOT = 0.72;
/** The share of the shoulder width the shoulder bone covers before the arm. */
const CLAVICLE = 0.75;

interface Measures {
  s: (value: number) => number;
  head: Vec3;
  neckLength: number;
  headPivot: number;
  footHeight: number;
  footLength: number;
  ankle: number;
  chestY: number;
}

function measuresOf(p: Proportions, h: number): Measures {
  const s = (value: number): number => value * h;
  const head = p.headRadius.map(s) as Vec3;
  const neckLength = s(1 - p.neckY) - head[1] * 2 + head[1] * 0.35;
  return {
    s,
    head,
    neckLength,
    headPivot: neckLength * HEAD_PIVOT,
    footHeight: s(p.ankleY),
    footLength: s(p.footLength),
    ankle: s(p.thighRadius) * 0.5,
    chestY: p.waistY + (p.shoulderY - p.waistY) * CHEST_SPLIT
  };
}

function partGeometries(p: Proportions, h: number, body: FigureBody): Record<FigureJoint, Geometry> {
  const m = measuresOf(p, h);
  const { s, head, neckLength, headPivot, footHeight, footLength, ankle } = m;
  const upperLeg = s(p.hipY - p.kneeY);
  const lowerLeg = s(p.kneeY - p.ankleY);
  const thigh = s(p.thighRadius);
  const knee = thigh * 0.72;
  const arm = s(p.armRadius);
  const elbow = arm * 0.86;
  const wrist = arm * 0.7;
  const trunkHeight = s(p.shoulderY - p.waistY);
  const spineHeight = trunkHeight * CHEST_SPLIT;
  const chestHeight = trunkHeight - spineHeight;
  const midHalf = s(p.waistHalf + (p.chestHalf - p.waistHalf) * CHEST_SPLIT);
  const pelvisDrop = s(0.045);
  const pelvisRise = s(p.waistY - p.hipY);
  const heel = -ankle * 1.4;
  const ball = heel + footLength * BALL_OF_FOOT;
  const toes = footLength * (1 - BALL_OF_FOOT);
  const headCenter: Vec3 = [0, s(1 - p.neckY) - head[1] - headPivot, head[2] * 0.12];

  const arms = (sign: 1 | -1) => ({
    shoulder: turnZ(limb(arm * 0.9, arm * 1.1, s(p.shoulderX) * CLAVICLE), sign),
    upper: turnZ(mergeGeometries([ballOf(arm * 1.3), limb(arm, elbow, s(p.upperArm))]), sign),
    lower: turnZ(mergeGeometries([ballOf(elbow), limb(elbow, wrist, s(p.lowerArm))]), sign),
    hand: turnZ(ellipsoid([wrist * 0.62, s(p.hand) / 2, wrist * 1.25], [0, -s(p.hand) / 2, 0]), sign)
  });
  const leg = () => ({
    upper: mergeGeometries([ballOf(thigh), limb(thigh, knee, upperLeg)]),
    lower: mergeGeometries([ballOf(knee), limb(knee * 0.95, ankle, lowerLeg)]),
    foot: mergeGeometries([
      ballOf(ankle),
      transformGeometry(
        buildShapeGeometry({ shape: "box", size: [ankle * 2, footHeight, ball - heel] }),
        [1, 1, 1],
        [0, -footHeight / 2, (heel + ball) / 2]
      )
    ]),
    toes: transformGeometry(
      buildShapeGeometry({ shape: "box", size: [ankle * 2, footHeight * 0.8, toes] }),
      [1, 1, 1],
      [0, -footHeight * 0.1, toes / 2]
    )
  });
  const left = arms(1);
  const right = arms(-1);
  const legL = leg();
  const legR = leg();

  return {
    hips: mergeGeometries([
      trunk(s(p.hipHalf), s(p.waistHalf), pelvisRise + pelvisDrop * 0.2, p.trunkDepth, -pelvisDrop * 0.2),
      ellipsoid(
        [s(p.hipHalf), pelvisDrop * 1.5, s(p.hipHalf) * p.trunkDepth * 1.1],
        [0, -pelvisDrop * 0.2, 0]
      )
    ]),
    spine: trunk(s(p.waistHalf), midHalf, spineHeight, p.trunkDepth),
    chest: mergeGeometries([
      trunk(midHalf, s(p.chestHalf), chestHeight, p.trunkDepth),
      // A rounded shoulder line closes the top of the chest.
      ellipsoid(
        [s(p.chestHalf), s(0.03), s(p.chestHalf) * p.trunkDepth],
        [0, chestHeight, 0]
      )
    ]),
    neck: trunk(s(p.neckRadius), s(p.neckRadius) * 0.92, neckLength, 1),
    head: mergeGeometries([
      ellipsoid(head, headCenter, { widthSegments: 14, heightSegments: 10 }),
      faceGeometry(body, head, headCenter)
    ]),
    leftShoulder: left.shoulder,
    leftUpperArm: left.upper,
    leftLowerArm: left.lower,
    leftHand: left.hand,
    rightShoulder: right.shoulder,
    rightUpperArm: right.upper,
    rightLowerArm: right.lower,
    rightHand: right.hand,
    leftUpperLeg: legL.upper,
    leftLowerLeg: legL.lower,
    leftFoot: legL.foot,
    leftToes: legL.toes,
    rightUpperLeg: legR.upper,
    rightLowerLeg: legR.lower,
    rightFoot: legR.foot,
    rightToes: legR.toes
  };
}

function restTranslations(p: Proportions, h: number): Record<FigureJoint, Vec3> {
  const m = measuresOf(p, h);
  const { s } = m;
  const arm = (side: 1 | -1) => ({
    shoulder: [side * s(p.shoulderX) * (1 - CLAVICLE), s(p.shoulderY - m.chestY), 0] as Vec3,
    upper: [side * s(p.shoulderX) * CLAVICLE, 0, 0] as Vec3,
    lower: [side * s(p.upperArm), 0, 0] as Vec3,
    hand: [side * s(p.lowerArm), 0, 0] as Vec3
  });
  const ball = -m.ankle * 1.4 + m.footLength * BALL_OF_FOOT;
  const leg = (side: 1 | -1) => ({
    upper: [side * s(p.hipX), 0, 0] as Vec3,
    lower: [0, -s(p.hipY - p.kneeY), 0] as Vec3,
    foot: [0, -s(p.kneeY - p.ankleY), 0] as Vec3,
    toes: [0, -m.footHeight / 2, ball] as Vec3
  });
  const armL = arm(1);
  const armR = arm(-1);
  const legL = leg(1);
  const legR = leg(-1);
  return {
    hips: [0, s(p.hipY), 0],
    spine: [0, s(p.waistY - p.hipY), 0],
    chest: [0, s(m.chestY - p.waistY), 0],
    neck: [0, s(p.neckY - m.chestY), 0],
    head: [0, m.headPivot, 0],
    leftShoulder: armL.shoulder,
    leftUpperArm: armL.upper,
    leftLowerArm: armL.lower,
    leftHand: armL.hand,
    rightShoulder: armR.shoulder,
    rightUpperArm: armR.upper,
    rightLowerArm: armR.lower,
    rightHand: armR.hand,
    leftUpperLeg: legL.upper,
    leftLowerLeg: legL.lower,
    leftFoot: legL.foot,
    leftToes: legL.toes,
    rightUpperLeg: legR.upper,
    rightLowerLeg: legR.lower,
    rightFoot: legR.foot,
    rightToes: legR.toes
  };
}

/** Each part's matrix in the figure root's frame. */
export function figureWorldMatrices(parts: readonly FigurePart[]): Map<FigureJoint, number[]> {
  const world = new Map<FigureJoint, number[]>();
  // FIGURE_JOINTS lists every parent before its children.
  for (const part of parts) {
    const local = composeMatrix(
      part.translation,
      eulerDegreesToQuaternion(part.rotation),
      [1, 1, 1]
    );
    const parent = part.parent ? world.get(part.parent) : undefined;
    world.set(part.joint, parent ? multiplyMatrices(parent, local) : local);
  }
  return world;
}

/** The figure's bounds in its root's frame. */
export function figureBounds(parts: readonly FigurePart[]): { min: Vec3; max: Vec3 } {
  const world = figureWorldMatrices(parts);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const matrix = world.get(part.joint) as number[];
    const positions = part.geometry.positions;
    for (let i = 0; i < positions.length; i += 3) {
      const point = transformPoint(matrix, [positions[i], positions[i + 1], positions[i + 2]]);
      for (let axis = 0; axis < 3; axis += 1) {
        min[axis] = Math.min(min[axis], point[axis]);
        max[axis] = Math.max(max[axis], point[axis]);
      }
    }
  }
  return { min, max };
}

export const isFigureBody = (value: unknown): value is FigureBody =>
  typeof value === "string" && (FIGURE_BODIES as readonly string[]).includes(value);

export const isFigurePose = (value: unknown): value is FigurePose =>
  typeof value === "string" && (FIGURE_POSES as readonly string[]).includes(value);


export const isFigureJoint = (value: unknown): value is FigureJoint =>
  typeof value === "string" && (FIGURE_JOINTS as readonly string[]).includes(value);

/** True for a joint name of the current bones or of the earlier joint set. */
export const isAnyFigureJoint = (value: unknown): value is string =>
  isFigureJoint(value) ||
  (typeof value === "string" && (LEGACY_FIGURE_JOINTS as readonly string[]).includes(value));

/**
 * Build a figure's joint tree. `height` is the standing height in meters and
 * defaults to the body's own. `bones` replaces the preset's rotation of the
 * bones it names. The hips are lifted or lowered so the lowest point of the
 * pose rests on y = 0.
 */
export function buildFigure(
  body: FigureBody = FIGURE_DEFAULT_BODY,
  pose: FigurePose = FIGURE_DEFAULT_POSE,
  height: number = FIGURE_DEFAULT_HEIGHT[body],
  bones?: FigureBones
): BuiltFigure {
  const proportions = PROPORTIONS[body];
  const geometries = partGeometries(proportions, height, body);
  const translations = restTranslations(proportions, height);
  const rotations = figureRotations(pose, bones);
  const parts: FigurePart[] = FIGURE_JOINTS.map((joint) => ({
    joint,
    name: FIGURE_JOINT_NAMES[joint],
    parent: FIGURE_PARENTS[joint],
    translation: translations[joint],
    rotation: rotations[joint],
    geometry: geometries[joint]
  }));
  const { min } = figureBounds(parts);
  const hips = parts[0];
  hips.translation = [0, hips.translation[1] - min[1], 0];
  const triangleCount = parts.reduce((sum, part) => sum + part.geometry.indices.length / 3, 0);
  return { parts, triangleCount };
}

/** Points, in the figure root's frame, that the head and the arms turn toward. */
export interface FigureAim {
  /** The head turns toward this point: the neck takes 40% of the turn. */
  lookAt?: Vec3;
  /** The left arm points straight at this point. */
  leftArm?: Vec3;
  /** The right arm points straight at this point. */
  rightArm?: Vec3;
}

/** How far the head turns, in degrees, before it stops. */
const HEAD_YAW_LIMIT = 85;
const HEAD_PITCH_LIMIT = 60;
const Y_AXIS: Vec3 = [0, 1, 0];
const X_AXIS: Vec3 = [1, 0, 0];

const clampDeg = (value: number, limit: number): number => Math.max(-limit, Math.min(limit, value));

const pointIn = (frame: readonly number[], point: Vec3, pivot: Vec3): Vec3 => {
  const local = transformPoint(invertAffineMatrix(frame), point);
  return [local[0] - pivot[0], local[1] - pivot[1], local[2] - pivot[2]];
};

/**
 * Bone rotations that turn a built figure's head and arms toward the points
 * in `aim`. The result names only the bones it sets: the neck and head for
 * `lookAt`, and the upper arm, lower arm and hand of each aimed arm.
 */
export function solveFigureAim(parts: readonly FigurePart[], aim: FigureAim): FigureBones {
  const world = figureWorldMatrices(parts);
  const partOf = (joint: FigureJoint) => parts.find((part) => part.joint === joint) as FigurePart;
  const bones: FigureBones = {};
  if (aim.lookAt) {
    const d = pointIn(world.get("chest") as number[], aim.lookAt, partOf("neck").translation);
    const yaw = clampDeg((Math.atan2(d[0], d[2]) * 180) / Math.PI, HEAD_YAW_LIMIT);
    const pitch = clampDeg((-Math.atan2(d[1], Math.hypot(d[0], d[2])) * 180) / Math.PI, HEAD_PITCH_LIMIT);
    bones.neck = quaternionToEulerDegrees(axisAngleQuaternion(Y_AXIS, yaw * 0.4));
    bones.head = quaternionToEulerDegrees(
      multiplyQuaternions(axisAngleQuaternion(Y_AXIS, yaw * 0.6), axisAngleQuaternion(X_AXIS, pitch))
    );
  }
  for (const side of ["left", "right"] as const) {
    const target = side === "left" ? aim.leftArm : aim.rightArm;
    if (!target) {
      continue;
    }
    const d = pointIn(world.get(`${side}Shoulder`) as number[], target, partOf(`${side}UpperArm`).translation);
    const length = Math.hypot(...d);
    if (length < 1e-6) {
      continue;
    }
    const rest: Vec3 = side === "left" ? [1, 0, 0] : [-1, 0, 0];
    bones[`${side}UpperArm`] = quaternionToEulerDegrees(
      rotationBetween(rest, [d[0] / length, d[1] / length, d[2] / length])
    );
    bones[`${side}LowerArm`] = [0, 0, 0];
    bones[`${side}Hand`] = [0, 0, 0];
  }
  return bones;
}
