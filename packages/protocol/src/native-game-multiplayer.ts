import { z } from "zod";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,127}$/);
const vector3 = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const quat4 = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
  z.number().finite()
]);
const positiveDimension = z.number().finite().positive().max(10_000);
const TWO_PI = Math.PI * 2;

export const nativeGameMultiplayerConfig = z.strictObject({
  enabled: z.boolean().default(false),
  maxPlayers: z.number().int().min(1).max(16).default(4),
  tickRate: z.literal(60).optional(),
  snapshotRate: z.number().int().min(1).max(60).default(20),
  reconnectGraceSeconds: z.number().finite().min(0).max(300).default(30),
  endpoint: z.string().min(1).max(2048).regex(/^(wss?|https?):\/\/\S+$/).optional()
});
export type NativeGameMultiplayerConfig = z.infer<typeof nativeGameMultiplayerConfig>;

export const nativeGamePhysicsMaterial = z.strictObject({
  id,
  friction: z.number().finite().min(0).max(100).default(0.5),
  restitution: z.number().finite().min(0).max(1).default(0),
  linearDamping: z.number().finite().min(0).max(1).optional(),
  angularDamping: z.number().finite().min(0).max(1).optional()
});
export type NativeGamePhysicsMaterial = z.infer<typeof nativeGamePhysicsMaterial>;

export const nativeGameJoint3D = z
  .strictObject({
    id,
    kind: z.literal("hinge"),
    entityA: id,
    entityB: id.optional(),
    anchorA: vector3.default([0, 0, 0]),
    anchorB: vector3.default([0, 0, 0]),
    axisA: vector3.default([0, 1, 0]),
    axisB: vector3.default([0, 1, 0]),
    minAngle: z.number().finite().min(-TWO_PI).max(TWO_PI).optional(),
    maxAngle: z.number().finite().min(-TWO_PI).max(TWO_PI).optional(),
    motorEnabled: z.boolean().optional(),
    motorTargetVelocity: z.number().finite().min(-1_000).max(1_000).optional(),
    maxMotorTorque: z.number().finite().min(0).max(1_000_000).optional()
  })
  .refine(
    (joint) => joint.entityB === undefined || joint.entityB !== joint.entityA,
    "Hinge joint cannot reference the same entity for entityA and entityB"
  )
  .refine(
    (joint) =>
      joint.minAngle === undefined ||
      joint.maxAngle === undefined ||
      joint.minAngle <= joint.maxAngle,
    "Hinge joint minAngle cannot exceed maxAngle"
  )
  .refine(
    (joint) =>
      joint.axisA[0] * joint.axisA[0] +
        joint.axisA[1] * joint.axisA[1] +
        joint.axisA[2] * joint.axisA[2] >
        1e-12 &&
      joint.axisB[0] * joint.axisB[0] +
        joint.axisB[1] * joint.axisB[1] +
        joint.axisB[2] * joint.axisB[2] >
        1e-12,
    "Hinge joint axes must have non-zero length"
  );
export type NativeGameJoint3D = z.infer<typeof nativeGameJoint3D>;

export const nativeGamePlayerSpawn = z.strictObject({
  slot: z.number().int().min(0).max(255),
  team: z.string().min(1).max(64).optional()
});
export type NativeGamePlayerSpawn = z.infer<typeof nativeGamePlayerSpawn>;

export const nativeGameReplicationProperty = z.strictObject({
  key: z.string().min(1).max(64),
  valueType: z.enum(["bool", "number", "string"]),
  audience: z.enum(["all", "owner"]).default("all"),
  maxBytes: z.number().int().min(1).max(4096).optional()
});
export type NativeGameReplicationProperty = z.infer<typeof nativeGameReplicationProperty>;

export const nativeGameReplication = z.strictObject({
  replicated: z.boolean().optional(),
  ownerMode: z.enum(["server", "player", "none"]).optional(),
  priority: z.number().finite().min(0).max(1_000).optional(),
  properties: z.array(nativeGameReplicationProperty).max(64).optional()
});
export type NativeGameReplication = z.infer<typeof nativeGameReplication>;

export const nativeGameColliderSubShape = z.strictObject({
  shape: z.enum(["box", "sphere", "capsule"]),
  position: vector3.default([0, 0, 0]),
  rotation: quat4.default([0, 0, 0, 1]),
  halfExtents: z.tuple([positiveDimension, positiveDimension, positiveDimension]).default([0.5, 0.5, 0.5]),
  radius: positiveDimension.default(0.5),
  halfHeight: positiveDimension.default(0.5)
});
export type NativeGameColliderSubShape = z.infer<typeof nativeGameColliderSubShape>;

export const nativeGameCharacterMotor = z.strictObject({
  acceleration: z.number().finite().min(0).max(1_000).optional(),
  braking: z.number().finite().min(0).max(1_000).optional(),
  airControl: z.number().finite().min(0).max(1).optional(),
  maxSlopeDegrees: z.number().finite().min(0).max(89).optional(),
  inheritPlatformVelocity: z.boolean().optional()
});
export type NativeGameCharacterMotor = z.infer<typeof nativeGameCharacterMotor>;

export const nativeGameTouchButtonPosition = z.strictObject({
  x: z.number().finite().min(0).max(1),
  y: z.number().finite().min(0).max(1)
});
export type NativeGameTouchButtonPosition = z.infer<typeof nativeGameTouchButtonPosition>;

export const nativeGameTouchButton = z.strictObject({
  action: id,
  label: z.string().min(1).max(64),
  position: nativeGameTouchButtonPosition.optional()
});
export type NativeGameTouchButton = z.infer<typeof nativeGameTouchButton>;

export const nativeGameTouchControls = z.strictObject({
  enabled: z.boolean().optional(),
  layout: z.enum(["twin_stick", "dpad_buttons"]).optional(),
  deadzone: z.number().finite().min(0).max(0.95).optional(),
  lookSensitivity: z.number().finite().positive().max(100).optional(),
  buttons: z.array(nativeGameTouchButton).max(16).optional()
});
export type NativeGameTouchControls = z.infer<typeof nativeGameTouchControls>;
