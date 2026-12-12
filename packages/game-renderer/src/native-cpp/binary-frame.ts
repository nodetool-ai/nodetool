import {
  nativeGameJson,
  type NativeFrame,
  type NativeFrame2D,
  type NativeFrame3D,
  type NativeFrameEntity2D,
  type NativeFrameEntity3D,
  type NativeGameCharacterMotor,
  type NativeGameEvent,
  type NativeGamePlayerSpawn,
  type NativeGameReplication,
  type NativeGameReplicationProperty,
  type NativePresentationEvent,
  type NativeSaveRequest
} from "@nodetool-ai/protocol/native-game";
import {
  BinaryFrameBufferPool,
  NATIVE_BINARY_FRAME_HEADER_BYTES,
  NATIVE_BINARY_FRAME_MAGIC,
  NATIVE_BINARY_FRAME_VERSION,
  NATIVE_BINARY_INPUT_HEADER_BYTES,
  NATIVE_BINARY_INPUT_MAGIC,
  NATIVE_BINARY_INPUT_VERSION,
  NATIVE_BINARY_MAX_INPUT_BYTES,
  NATIVE_BINARY_MAX_PACKET_BYTES,
  NATIVE_BINARY_SECTION,
  NATIVE_BINARY_SECTION_COUNT,
  NATIVE_BROWSER_MAX_MESSAGE_BYTES,
  inspectBinaryFrameHeader,
  readCheckedWasmSlice,
  type BinaryFrameHeaderSummary,
  type BinarySectionDescriptor
} from "@nodetool-ai/game-runtime/native-browser";

export {
  BinaryFrameBufferPool,
  NATIVE_BINARY_FRAME_HEADER_BYTES,
  NATIVE_BINARY_FRAME_MAGIC,
  NATIVE_BINARY_FRAME_VERSION,
  NATIVE_BINARY_INPUT_HEADER_BYTES,
  NATIVE_BINARY_INPUT_MAGIC,
  NATIVE_BINARY_INPUT_VERSION,
  NATIVE_BINARY_MAX_INPUT_BYTES,
  NATIVE_BINARY_MAX_PACKET_BYTES,
  NATIVE_BINARY_SECTION,
  NATIVE_BINARY_SECTION_COUNT,
  inspectBinaryFrameHeader,
  readCheckedWasmSlice,
  type BinaryFrameHeaderSummary,
  type BinarySectionDescriptor
};

const NO_STRING = 0xffffffff;

const FRAME_FLAG_HAS_CAMERA = 1 << 0;
const FRAME_FLAG_HAS_ENVIRONMENT = 1 << 1;
const FRAME_FLAG_HAS_PRESENTATION = 1 << 2;
const FRAME_FLAG_HAS_UI = 1 << 3;
const FRAME_FLAG_HAS_LIGHTING_2D = 1 << 4;

const STRIDE_STRING_INDEX = 8;
const STRIDE_AUTHORED_ORDER = 16;
const STRIDE_WORLD_TRANSFORM_3D = 88;
const STRIDE_WORLD_TRANSFORM_2D = 48;
const STRIDE_ENTITY_3D = 184;
const STRIDE_ENTITY_2D = 120;
const STRIDE_PARTICLE_3D = 168;
const STRIDE_HUD = 56;
const STRIDE_EVENT = 40;
const STRIDE_PRESENTATION_EVENT = 80;
const STRIDE_QUERY_RESULT = 72;
const STRIDE_LOG = 24;

const INPUT_FLAG_HAS_MOVE = 1 << 0;
const INPUT_FLAG_MOVE_IS_2D = 1 << 1;
const INPUT_FLAG_JUMP = 1 << 2;
const INPUT_FLAG_HAS_LOOK = 1 << 3;

const MAX_ENTITIES = 20000;
const MAX_PARTICLES = 8192;
const MAX_HUD = 256;
const MAX_EVENTS = 4096;
const MAX_PRESENTATION_EVENTS = 8192;
const MAX_MUSIC = 128;
const MAX_HOST_REQUESTS = 4;
const MAX_QUERY_RESULTS = 8192;
const MAX_LOGS = 256;
const MAX_BACKGROUNDS = 128;
const MAX_UI_NODES = 1024;
const MAX_SUB_ITEMS = 16384;
const MAX_STRINGS = 262144;
const MAX_INPUT_ACTIONS = 256;
const MAX_INPUT_LOADED = 64;
const MAX_INPUT_EXTRAS = 256;
const MAX_INPUT_KEY_BYTES = 128;
const MAX_INPUT_LOADED_SCOPE_BYTES = 64;
const MAX_INPUT_LOADED_SLOT_BYTES = 64;
const MAX_INPUT_LOADED_DATA_BYTES = 16384;
const MAX_INPUT_EXTRA_VALUE_BYTES = 65536;

const ENT3D_HAS_VELOCITY = 1 << 0;
const ENT3D_HAS_GROUNDED = 1 << 1;
const ENT3D_GROUNDED_VAL = 1 << 2;
const ENT3D_HAS_RUNTIME_AGE = 1 << 3;
const ENT3D_HAS_SPAWN_TICK = 1 << 4;
const ENT3D_HAS_VISUAL_OVERRIDE = 1 << 5;
const ENT3D_HAS_VISUAL = 1 << 6;
const ENT3D_HAS_BODY = 1 << 7;
const ENT3D_HAS_COLLIDER = 1 << 8;
const ENT3D_HAS_CHARACTER = 1 << 9;
const ENT3D_HAS_GAMEPLAY = 1 << 10;
const ENT3D_HAS_CAMERA_3D = 1 << 11;
const ENT3D_HAS_ANIMATOR_3D = 1 << 12;
const ENT3D_HAS_LIGHT_3D = 1 << 13;
const ENT3D_HAS_DECAL_3D = 1 << 14;
const ENT3D_HAS_PARTICLES = 1 << 15;
const ENT3D_HAS_PROPS = 1 << 16;
const ENT3D_HAS_ASSET_IDS = 1 << 17;
const ENT3D_HAS_BEHAVIORS = 1 << 18;
const ENT3D_HAS_PREFAB_OVERRIDES = 1 << 19;
const ENT3D_HAS_PLAYER_SPAWN = 1 << 20;
const ENT3D_HAS_REPLICATION = 1 << 21;
const ENT3D_HAS_CHARACTER_MOTOR = 1 << 22;

const ENT2D_HAS_VELOCITY = 1 << 0;
const ENT2D_HAS_TOUCHING = 1 << 1;
const ENT2D_TOUCH_UP = 1 << 2;
const ENT2D_TOUCH_DOWN = 1 << 3;
const ENT2D_TOUCH_LEFT = 1 << 4;
const ENT2D_TOUCH_RIGHT = 1 << 5;
const ENT2D_HAS_GROUNDED = 1 << 6;
const ENT2D_GROUNDED_VAL = 1 << 7;
const ENT2D_HAS_RUNTIME_AGE = 1 << 8;
const ENT2D_HAS_SPAWN_TICK = 1 << 9;
const ENT2D_HAS_ANIMATION = 1 << 10;
const ENT2D_HAS_ANIMATION_TICK = 1 << 11;
const ENT2D_HAS_VISUAL_OVERRIDE = 1 << 12;
const ENT2D_HAS_BODY_2D = 1 << 13;
const ENT2D_HAS_COLLIDER_2D = 1 << 14;
const ENT2D_HAS_SPRITE = 1 << 15;
const ENT2D_HAS_ANIMATOR = 1 << 16;
const ENT2D_HAS_TILEMAP = 1 << 17;
const ENT2D_HAS_CAMERA_2D = 1 << 18;
const ENT2D_HAS_LIGHT_2D = 1 << 19;
const ENT2D_HAS_GAMEPLAY = 1 << 20;
const ENT2D_HAS_PROPS = 1 << 21;
const ENT2D_HAS_ASSET_IDS = 1 << 22;
const ENT2D_HAS_BEHAVIORS = 1 << 23;
const ENT2D_HAS_PREFAB_OVERRIDES = 1 << 24;
const ENT2D_HAS_PLAYER_SPAWN = 1 << 25;
const ENT2D_HAS_REPLICATION = 1 << 26;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

class BinaryReader {
  private readonly view: DataView;
  private pos = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number { return this.bytes.byteLength - this.pos; }

  private ensure(n: number, label: string): void {
    if (n > this.remaining) {
      throw new Error(`Truncated binary payload: ${label}`);
    }
  }

  u8(label: string): number {
    this.ensure(1, label);
    const v = this.view.getUint8(this.pos);
    this.pos += 1;
    return v;
  }

  u16(label: string): number {
    this.ensure(2, label);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }

  u32(label: string): number {
    this.ensure(4, label);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }

  i64(label: string): number {
    this.ensure(8, label);
    const v = this.view.getBigInt64(this.pos, true);
    this.pos += 8;
    if (v < BigInt(Number.MIN_SAFE_INTEGER) || v > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`Binary i64 out of safe integer range: ${label}`);
    }
    return Number(v);
  }

  u64(label: string): number {
    this.ensure(8, label);
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`Binary u64 out of safe integer range: ${label}`);
    }
    return Number(v);
  }

  f64(label: string): number {
    this.ensure(8, label);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    if (!Number.isFinite(v)) {
      throw new Error(`Non-finite binary f64 value: ${label}`);
    }
    return v;
  }

  vec3(label: string): [number, number, number] {
    return [this.f64(label), this.f64(label), this.f64(label)];
  }

  vec4(label: string): [number, number, number, number] {
    return [this.f64(label), this.f64(label), this.f64(label), this.f64(label)];
  }

  subSlice(offset: number, length: number, label: string): BinaryReader {
    if (offset < 0 || length < 0 || offset + length > this.bytes.byteLength) {
      throw new Error(`Binary sub-slice out of bounds: ${label}`);
    }
    return new BinaryReader(this.bytes.subarray(offset, offset + length));
  }
}

class StringTable {
  private readonly entries: Array<{ offset: number; length: number }> = [];
  private readonly cache = new Map<number, string>();

  constructor(indexBytes: Uint8Array, private readonly dataBytes: Uint8Array, count: number) {
    if (count > MAX_STRINGS || count * STRIDE_STRING_INDEX !== indexBytes.byteLength) {
      throw new Error("Invalid binary string table bounds");
    }
    const r = new BinaryReader(indexBytes);
    for (let i = 0; i < count; i += 1) {
      const offset = r.u32("str.offset");
      const length = r.u32("str.length");
      if (offset + length > dataBytes.byteLength) {
        throw new Error("Binary string entry out of string data bounds");
      }
      this.entries.push({ offset, length });
    }
  }

  at(idx: number, label: string): string {
    if (idx >= this.entries.length) {
      throw new Error(`Binary string index out of range: ${label}`);
    }
    const hit = this.cache.get(idx);
    if (hit !== undefined) { return hit; }
    const entry = this.entries[idx]!;
    const decoded = textDecoder.decode(this.dataBytes.subarray(entry.offset, entry.offset + entry.length));
    this.cache.set(idx, decoded);
    return decoded;
  }

  opt(idx: number, label: string): string | undefined {
    return idx === NO_STRING ? undefined : this.at(idx, label);
  }
}

type NativeJsonMap = NativeFrameEntity3D["props"];
type NativeJsonValue = NativeJsonMap[string];
type NativeBehavior = NativeFrameEntity3D["behaviors"][number];
type NativeGameplay = NonNullable<NativeFrameEntity3D["gameplay"]>;
type NativeParticlesComponent = NonNullable<NativeFrameEntity3D["particles"]>;
type NativeParticleEmitter = NativeParticlesComponent["emitters"][number];
type NativeParticleRender = NonNullable<NativeParticleEmitter["render"]>;
type NativeParticleShape = NativeParticleEmitter["shape"];
type NativeParticleBurst = NativeParticleEmitter["bursts"][number];
type NativeUiFrame = NonNullable<NativeFrame3D["ui"]>;
type NativeUiNode = NativeUiFrame["nodes"][number];
type NativeUiPanelNode = Extract<NativeUiNode, { kind: "panel" }>;
type NativeUiTextNode = Extract<NativeUiNode, { kind: "text" }>;
type NativeUiBarNode = Extract<NativeUiNode, { kind: "bar" }>;
type NativeUiCommonFields = Omit<NativeUiPanelNode, "kind" | "color" | "cornerRadius">;
type NativeEnvironment3D = NonNullable<NativeFrame3D["environment"]>;
type NativePresentation3D = NonNullable<NativeFrame3D["presentation"]>;
type NativeVisual3D = NonNullable<NativeFrameEntity3D["visual"]>;
type NativePrimitiveVisual3D = Extract<NativeVisual3D, { kind: "primitive" }>;
type NativeModelVisual3D = Extract<NativeVisual3D, { kind: "model" }>;
type NativeMaterial3D = NonNullable<NativePrimitiveVisual3D["material"]>;
type NativeLight3D = NonNullable<NativeFrameEntity3D["light3d"]>;
type NativePrefabOverride3D = NativeFrameEntity3D["prefabOverrides"][number];
type NativeBackground2D = NativeFrame2D["backgrounds"][number];
type NativeVisualOverride2D = NonNullable<NativeFrameEntity2D["visualOverride"]>;
type NativeBody2D = NonNullable<NativeFrameEntity2D["body2d"]>;
type NativeCollider2D = NonNullable<NativeFrameEntity2D["collider2d"]>;
type NativeSprite2D = NonNullable<NativeFrameEntity2D["sprite"]>;
type NativeAnimator2D = NonNullable<NativeFrameEntity2D["animator"]>;
type NativeAnimator2DClips = NonNullable<NativeAnimator2D["clips"]>;
type NativeTilemap2D = NonNullable<NativeFrameEntity2D["tilemap"]>;
type NativeTile2D = NativeTilemap2D["tiles"][number];
type NativeLight2D = NonNullable<NativeFrameEntity2D["light2d"]>;
type NativePrefabOverride2D = NativeFrameEntity2D["prefabOverrides"][number];
type NativeTickInputRecord = Readonly<Record<string, NativeJsonValue | undefined>>;

function readSpriteFrame(r: BinaryReader): { x: number; y: number; width: number; height: number } {
  return { x: r.i64("sf.x"), y: r.i64("sf.y"), width: r.i64("sf.w"), height: r.i64("sf.h") };
}

function readOpaqueMap(r: BinaryReader, strings: StringTable): NativeJsonMap {
  const count = r.u32("opaqueMap.count");
  if (count > MAX_SUB_ITEMS) { throw new Error("Binary opaque map exceeds limit"); }
  const out: NativeJsonMap = {};
  for (let i = 0; i < count; i += 1) {
    const key = strings.at(r.u32("opaqueMap.k"), "opaqueMap.k");
    const raw = strings.at(r.u32("opaqueMap.v"), "opaqueMap.v");
    out[key] = nativeGameJson.parse(JSON.parse(raw));
  }
  return out;
}

function readStringVec(r: BinaryReader, strings: StringTable): string[] {
  const count = r.u32("strVec.count");
  if (count > MAX_SUB_ITEMS) { throw new Error("Binary string vector exceeds limit"); }
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    out.push(strings.at(r.u32("strVec.item"), "strVec.item"));
  }
  return out;
}

function readBehaviors(r: BinaryReader, strings: StringTable): NativeBehavior[] {
  const count = r.u32("behaviors.count");
  if (count > MAX_SUB_ITEMS) { throw new Error("Binary behaviors exceeds limit"); }
  const out: NativeBehavior[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = strings.at(r.u32("beh.id"), "beh.id");
    const scriptId = strings.at(r.u32("beh.scriptId"), "beh.scriptId");
    const maxCommands = r.i64("beh.maxCommands");
    const maxTickMs = r.f64("beh.maxTickMs");
    const maxStateBytes = r.i64("beh.maxStateBytes");
    const maxTimers = r.i64("beh.maxTimers");
    r.u8("beh.omitted");
    const props = readOpaqueMap(r, strings);
    out.push({ id, scriptId, props, maxCommands, maxTickMs, maxStateBytes, maxTimers });
  }
  return out;
}

function readPlayerSpawn(ar: BinaryReader, strings: StringTable): NativeGamePlayerSpawn {
  ar.u8("ps.omit");
  const slot = ar.i64("ps.slot");
  const team = strings.opt(ar.u32("ps.team"), "ps.team");
  const out: NativeGamePlayerSpawn = { slot };
  if (team !== undefined) { out.team = team; }
  return out;
}

function readReplication(ar: BinaryReader, strings: StringTable): NativeGameReplication {
  const rf = ar.u8("rep.flags");
  const out: NativeGameReplication = {};
  if ((rf & (1 << 0)) !== 0) { out.replicated = (rf & (1 << 1)) !== 0; }
  if ((rf & (1 << 2)) !== 0) {
    const om = ar.u8("rep.ownerMode");
    out.ownerMode = om === 0 ? "server" : om === 1 ? "player" : om === 2 ? "none" : (() => { throw new Error("Invalid binary replication ownerMode"); })();
  }
  if ((rf & (1 << 3)) !== 0) { out.priority = ar.f64("rep.priority"); }
  if ((rf & (1 << 4)) !== 0) {
    const pc = ar.u32("rep.propCount");
    if (pc > MAX_SUB_ITEMS) { throw new Error("Replication properties exceed cap"); }
    const props: NativeGameReplicationProperty[] = [];
    for (let j = 0; j < pc; j += 1) {
      const key = strings.at(ar.u32("rep.prop.key"), "rep.prop.key");
      const vt = ar.u8("rep.prop.vt");
      const valueType = vt === 0 ? "bool" : vt === 1 ? "number" : vt === 2 ? "string" : (() => { throw new Error("Invalid binary replication property valueType"); })();
      const aud = ar.u8("rep.prop.aud");
      const audience = aud === 0 ? "all" : aud === 1 ? "owner" : (() => { throw new Error("Invalid binary replication property audience"); })();
      const pf = ar.u8("rep.prop.flags");
      ar.u8("rep.prop.omit");
      const prop: NativeGameReplicationProperty = { key, valueType, audience };
      if ((pf & 1) !== 0) { prop.maxBytes = ar.i64("rep.prop.maxBytes"); }
      props.push(prop);
    }
    out.properties = props;
  }
  return out;
}

function readGameplay(r: BinaryReader): NativeGameplay {
  const flags = r.u8("gp.flags");
  r.u8("gp.omitted");
  const health = r.f64("gp.health");
  const scoreValue = r.f64("gp.scoreValue");
  const out: NativeGameplay = { health, scoreValue, collectible: (flags & 1) !== 0 };
  if ((flags & 2) !== 0) { out.lifetimeTicks = r.i64("gp.lifetimeTicks"); }
  return out;
}

function readScalarOrRange(r: BinaryReader, label: string): number | { min: number; max: number } {
  const kind = r.u8(label);
  if (kind === 0) { return r.f64(label); }
  if (kind === 1) { return { min: r.f64(label), max: r.f64(label) }; }
  throw new Error(`Invalid particle range kind: ${label}`);
}

function readParticleRender(r: BinaryReader, strings: StringTable): NativeParticleRender {
  const kind = r.u8("pr.kind");
  if (kind === 0) { return { kind: "billboard" }; }
  if (kind === 1) { return { kind: "stretched", length: r.f64("pr.len"), speedScale: r.f64("pr.speed") }; }
  if (kind === 2) {
    const shape = strings.at(r.u32("pr.shape"), "pr.shape");
    const align = strings.at(r.u32("pr.align"), "pr.align");
    if (shape !== "tetrahedron" || align !== "world") {
      throw new Error("Unsupported binary particle mesh render shape or align");
    }
    return { kind: "mesh", shape, align };
  }
  throw new Error("Invalid binary particle render kind");
}

function readParticlesComponent(r: BinaryReader, strings: StringTable): NativeParticlesComponent {
  r.u8("particles.omitted");
  const count = r.u32("particles.count");
  if (count > MAX_SUB_ITEMS) { throw new Error("Binary particle emitters exceeds limit"); }
  const emitters: NativeParticleEmitter[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = strings.at(r.u32("em.id"), "em.id");
    const flags = r.u16("em.flags");
    r.u32("em.omitted");
    const duration = r.f64("em.duration");
    const rate = r.f64("em.rate");
    const maxParticles = r.i64("em.maxParticles");
    const color = strings.at(r.u32("em.color"), "em.color");
    const opacity = r.f64("em.opacity");
    const gravity = { x: r.f64("em.gx"), y: r.f64("em.gy"), z: r.f64("em.gz") };
    const drag = r.f64("em.drag");
    const shapeKind = r.u8("em.shapeKind");
    let shape: NativeParticleShape;
    if (shapeKind === 0) { shape = { kind: "point" }; }
    else if (shapeKind === 1) { shape = { kind: "sphere", radius: r.f64("em.sr"), fromSurface: r.u8("em.sfs") !== 0 }; }
    else if (shapeKind === 2) { shape = { kind: "cone", angle: r.f64("em.ca"), radius: r.f64("em.cr") }; }
    else if (shapeKind === 3) { shape = { kind: "box", size: { x: r.f64("em.bx"), y: r.f64("em.by"), z: r.f64("em.bz") } }; }
    else { throw new Error("Invalid binary particle emitter shape"); }
    const lifetime = readScalarOrRange(r, "em.lifetime");
    const speed = readScalarOrRange(r, "em.speed");
    const size = readScalarOrRange(r, "em.size");
    const rotation = readScalarOrRange(r, "em.rotation");
    const angularVelocity = readScalarOrRange(r, "em.angularVelocity");
    const burstCount = r.u32("em.burstCount");
    if (burstCount > MAX_SUB_ITEMS) { throw new Error("Binary particle bursts exceeds limit"); }
    const bursts: NativeParticleBurst[] = [];
    for (let b = 0; b < burstCount; b += 1) {
      bursts.push({ time: r.f64("b.time"), count: r.i64("b.count"), cycles: r.i64("b.cycles"), interval: r.f64("b.interval") });
    }
    const em: NativeParticleEmitter = {
      id,
      playOnStart: (flags & (1 << 0)) !== 0,
      duration,
      loop: (flags & (1 << 1)) !== 0,
      rate,
      bursts,
      maxParticles,
      shape,
      space: (flags & (1 << 2)) !== 0 ? "local" : "world",
      lifetime,
      speed,
      size,
      rotation,
      angularVelocity,
      color,
      opacity,
      gravity,
      drag
    };
    if ((flags & (1 << 3)) !== 0) {
      const n = r.u32("sol.n");
      if (n > MAX_SUB_ITEMS) { throw new Error("Binary sizeOverLifetime exceeds limit"); }
      const list: NonNullable<NativeParticleEmitter["sizeOverLifetime"]> = [];
      for (let j = 0; j < n; j += 1) { list.push({ t: r.f64("sol.t"), value: r.f64("sol.v") }); }
      em.sizeOverLifetime = list;
    }
    if ((flags & (1 << 4)) !== 0) {
      const n = r.u32("ool.n");
      if (n > MAX_SUB_ITEMS) { throw new Error("Binary opacityOverLifetime exceeds limit"); }
      const list: NonNullable<NativeParticleEmitter["opacityOverLifetime"]> = [];
      for (let j = 0; j < n; j += 1) { list.push({ t: r.f64("ool.t"), value: r.f64("ool.v") }); }
      em.opacityOverLifetime = list;
    }
    if ((flags & (1 << 5)) !== 0) {
      const n = r.u32("col.n");
      if (n > MAX_SUB_ITEMS) { throw new Error("Binary colorOverLifetime exceeds limit"); }
      const list: NonNullable<NativeParticleEmitter["colorOverLifetime"]> = [];
      for (let j = 0; j < n; j += 1) { list.push({ t: r.f64("col.t"), color: strings.at(r.u32("col.c"), "col.c") }); }
      em.colorOverLifetime = list;
    }
    if ((flags & (1 << 6)) !== 0) { em.blend = (flags & (1 << 7)) !== 0 ? "additive" : "normal"; }
    if ((flags & (1 << 8)) !== 0) { em.unlit = (flags & (1 << 9)) !== 0; }
    if ((flags & (1 << 10)) !== 0) { em.render = readParticleRender(r, strings); }
    if ((flags & (1 << 11)) !== 0) { em.softness = r.f64("em.softness"); }
    emitters.push(em);
  }
  return { emitters };
}

function readUiNodeCommon(r: BinaryReader, strings: StringTable): NativeUiCommonFields {
  const out: NativeUiCommonFields = {
    id: strings.at(r.u32("ui.id"), "ui.id")
  };
  const parent = strings.opt(r.u32("ui.parent"), "ui.parent");
  if (parent !== undefined) { out.parent = parent; }
  const flags = r.u16("ui.commonFlags");
  if ((flags & (1 << 0)) !== 0) { out.anchor = { x: r.f64("ui.ax"), y: r.f64("ui.ay") }; }
  if ((flags & (1 << 1)) !== 0) { out.pivot = { x: r.f64("ui.px"), y: r.f64("ui.py") }; }
  if ((flags & (1 << 2)) !== 0) { out.offset = { x: r.f64("ui.ox"), y: r.f64("ui.oy") }; }
  if ((flags & (1 << 3)) !== 0) { out.width = r.f64("ui.w"); }
  if ((flags & (1 << 4)) !== 0) { out.height = r.f64("ui.h"); }
  if ((flags & (1 << 5)) !== 0) { out.visible = (flags & (1 << 6)) !== 0; }
  if ((flags & (1 << 7)) !== 0) { out.opacity = r.f64("ui.opacity"); }
  return out;
}

function decodeCommonSections(
  hudR: BinaryReader, hudCount: number,
  evR: BinaryReader, evCount: number,
  presR: BinaryReader, presCount: number,
  musicR: BinaryReader, musicCount: number,
  hostReqR: BinaryReader, hostReqCount: number,
  queryR: BinaryReader, queryCount: number,
  logsR: BinaryReader, logsCount: number,
  strings: StringTable
) {
  const hud: NativeFrame["hud"] = [];
  for (let i = 0; i < hudCount; i += 1) {
    const kind = hudR.u32("hud.kind");
    const id = strings.at(hudR.u32("hud.id"), "hud.id");
    const text = strings.at(hudR.u32("hud.text"), "hud.text");
    const actionIdx = hudR.u32("hud.action");
    const bounds = hudR.vec4("hud.bounds");
    hudR.u64("hud.reserved");
    if (kind === 0) {
      hud.push({ kind: "text", id, bounds, text });
    } else if (kind === 1) {
      hud.push({ kind: "button", id, bounds, text, action: strings.at(actionIdx, "hud.action") });
    } else {
      throw new Error("Invalid binary HUD widget kind");
    }
  }

  const events: NativeGameEvent[] = [];
  for (let i = 0; i < evCount; i += 1) {
    const kind = evR.u32("ev.kind");
    const flags = evR.u32("ev.flags");
    const s0 = evR.u32("ev.s0");
    const s1 = evR.u32("ev.s1");
    const s2 = evR.u32("ev.s2");
    evR.u32("ev.reserved");
    const nx = evR.f64("ev.nx");
    const ny = evR.f64("ev.ny");
    if (kind === 0) {
      const phaseCode = (flags >>> 4) & 3;
      const phase = phaseCode === 0 ? "enter" : phaseCode === 1 ? "stay" : phaseCode === 2 ? "exit" : null;
      if (!phase) { throw new Error("Invalid binary contact phase"); }
      const item: Extract<NativeGameEvent, { a: string }> = {
        a: strings.at(s0, "ev.a"),
        b: strings.at(s1, "ev.b"),
        sensor: (flags & 1) !== 0,
        phase
      };
      if ((flags & 2) !== 0) { item.normalX = nx; }
      if ((flags & 4) !== 0) { item.normalY = ny; }
      events.push(item);
    } else if (kind === 1) {
      const item: Extract<NativeGameEvent, { kind: "emit" }> = { kind: "emit", name: strings.at(s0, "ev.name") };
      if ((flags & 2) !== 0) { item.entityId = strings.at(s1, "ev.entityId"); }
      if ((flags & 1) !== 0) { item.data = nativeGameJson.parse(JSON.parse(strings.at(s2, "ev.data"))); }
      events.push(item);
    } else if (kind === 2) {
      events.push({ kind: "collected", entityId: strings.at(s0, "ev.entityId") });
    } else if (kind === 3) {
      events.push({ kind: "sceneEnter", sceneId: strings.at(s0, "ev.sceneId") });
    } else {
      throw new Error("Invalid binary game event kind");
    }
  }

  const readPresList = (r: BinaryReader, count: number): NativePresentationEvent[] => {
    const out: NativePresentationEvent[] = [];
    for (let i = 0; i < count; i += 1) {
      const kind = r.u32("pres.kind");
      const flags = r.u32("pres.flags");
      const generation = r.i64("pres.gen");
      const tick = r.i64("pres.tick");
      const id = strings.at(r.u32("pres.id"), "pres.id");
      const entIdx = r.u32("pres.entityId");
      const strA = r.u32("pres.strA");
      const strB = r.u32("pres.strB");
      const countOrStart = r.i64("pres.countOrStart");
      const volume = r.f64("pres.vol");
      const pos = r.vec3("pres.pos");
      const entityId = (flags & (1 << 0)) !== 0 ? strings.at(entIdx, "pres.entityId") : undefined;
      if (kind === 0) {
        const event: Extract<NativePresentationEvent, { presentationType: "emitter" }> = {
          generation, tick, id, presentationType: "emitter", kind: "particles"
        };
        if (entityId !== undefined) { event.entityId = entityId; }
        if ((flags & (1 << 1)) !== 0) { event.emitter = strings.at(strA, "pres.emitter"); }
        if ((flags & (1 << 2)) !== 0) { event.count = countOrStart; }
        out.push(event);
      } else if (kind === 1) {
        const event: Extract<NativePresentationEvent, { presentationType: "audio"; kind: "play" }> = {
          generation, tick, id, presentationType: "audio", kind: "play",
          assetId: strings.at(strA, "pres.assetId"),
          bus: strings.at(strB, "pres.bus"),
          volume,
          loop: (flags & (1 << 3)) !== 0,
          music: (flags & (1 << 4)) !== 0
        };
        if (entityId !== undefined) { event.entityId = entityId; }
        if ((flags & (1 << 5)) !== 0) { event.position = pos; }
        else if ((flags & (1 << 6)) !== 0) { event.position = { x: pos[0], y: pos[1] }; }
        if ((flags & (1 << 7)) !== 0) { event.startTick = countOrStart; }
        out.push(event);
      } else if (kind === 2) {
        const event: Extract<NativePresentationEvent, { presentationType: "audio"; kind: "stop" }> = {
          generation, tick, id, presentationType: "audio", kind: "stop",
          voiceId: strings.at(strA, "pres.voiceId")
        };
        if (entityId !== undefined) { event.entityId = entityId; }
        out.push(event);
      } else if (kind === 3) {
        const event: Extract<NativePresentationEvent, { presentationType: "particles" }> = {
          generation, tick, id, presentationType: "particles", kind: "emit", count: countOrStart
        };
        if (entityId !== undefined) { event.entityId = entityId; }
        if ((flags & (1 << 5)) !== 0) { event.position = pos; }
        else if ((flags & (1 << 6)) !== 0) { event.position = { x: pos[0], y: pos[1] }; }
        out.push(event);
      } else {
        throw new Error("Invalid binary presentation event kind");
      }
    }
    return out;
  };

  const presentationEvents = readPresList(presR, presCount);
  const music = readPresList(musicR, musicCount);

  const hostRequests: NativeSaveRequest[] = [];
  for (let i = 0; i < hostReqCount; i += 1) {
    const kind = hostReqR.u8("hr.kind");
    const scopeCode = hostReqR.u8("hr.scope");
    if (scopeCode > 1) { throw new Error("Invalid binary hostRequest scope"); }
    const scope = scopeCode === 1 ? "settings" : "progress";
    const slot = strings.at(hostReqR.u32("hr.slot"), "hr.slot");
    const generation = hostReqR.i64("hr.gen");
    const tick = hostReqR.i64("hr.tick");
    const sequence = hostReqR.i64("hr.seq");
    if (kind === 0) {
      const data = readOpaqueMap(hostReqR, strings);
      hostRequests.push({ kind: "save", scope, slot, data, generation, tick, sequence });
    } else if (kind === 1) {
      hostRequests.push({ kind: "load", scope, slot, generation, tick, sequence });
    } else {
      throw new Error("Invalid binary hostRequest kind");
    }
  }
  if (hostReqR.remaining !== 0) {
    throw new Error("Trailing bytes in binary hostRequests section");
  }

  const queryResults: NativeFrame["queryResults"] = [];
  for (let i = 0; i < queryCount; i += 1) {
    const queryId = strings.at(queryR.u32("qr.id"), "qr.id");
    const ownerId = strings.at(queryR.u32("qr.ownerId"), "qr.ownerId");
    const entityId = strings.opt(queryR.u32("qr.entityId"), "qr.entityId");
    const flags = queryR.u32("qr.flags");
    const fraction = queryR.f64("qr.fraction");
    const pos = queryR.vec3("qr.pos");
    const normal = queryR.vec3("qr.normal");
    const item: NativeFrame["queryResults"][number] = { queryId, ownerId, hit: (flags & 1) !== 0 };
    if (entityId !== undefined) { item.entityId = entityId; }
    if ((flags & (1 << 1)) !== 0) { item.fraction = fraction; }
    if ((flags & (1 << 2)) !== 0) { item.position = pos; }
    else if ((flags & (1 << 3)) !== 0) { item.position = { x: pos[0], y: pos[1] }; }
    if ((flags & (1 << 4)) !== 0) { item.normal = normal; }
    queryResults.push(item);
  }

  const logs: NativeFrame["logs"] = [];
  for (let i = 0; i < logsCount; i += 1) {
    const entityId = strings.at(logsR.u32("log.entityId"), "log.entityId");
    const behaviorId = strings.at(logsR.u32("log.behaviorId"), "log.behaviorId");
    const message = strings.at(logsR.u32("log.message"), "log.message");
    logsR.u32("log.reserved");
    const tick = logsR.i64("log.tick");
    logs.push({ entityId, behaviorId, tick, message });
  }

  return { hud, events, presentationEvents, music, hostRequests, queryResults, logs };
}

function validateFixedSection(desc: BinarySectionDescriptor, stride: number, maxCount: number, label: string): void {
  if (desc.stride !== stride) { throw new Error(`Invalid binary section stride: ${label}`); }
  if (desc.count > maxCount) { throw new Error(`Binary section count exceeds cap: ${label}`); }
  if (desc.stride * desc.count !== desc.length) { throw new Error(`Binary section length mismatch: ${label}`); }
}

function validateBlobSection(desc: BinarySectionDescriptor, maxCount: number, label: string): void {
  if (desc.stride !== 0 && desc.stride !== 1) { throw new Error(`Invalid binary blob section stride: ${label}`); }
  if (desc.count > maxCount) { throw new Error(`Binary blob section count exceeds cap: ${label}`); }
}

export interface DecodedBinaryFrame {
  readonly frame: NativeFrame;
  readonly frameSeq: number;
}

/** Decodes and strictly validates an NGBF v1 ArrayBuffer into a typed NativeFrame. */
export function decodeBinaryFrame(buffer: ArrayBuffer | Uint8Array, byteLength?: number): DecodedBinaryFrame {
  const bytes = buffer instanceof Uint8Array
    ? (byteLength !== undefined ? buffer.subarray(0, byteLength) : buffer)
    : new Uint8Array(buffer, 0, byteLength ?? buffer.byteLength);
  const header = inspectBinaryFrameHeader(bytes);
  const s = header.sections;

  validateFixedSection(s[NATIVE_BINARY_SECTION.StringIndex]!, STRIDE_STRING_INDEX, MAX_STRINGS, "stringIndex");
  validateFixedSection(s[NATIVE_BINARY_SECTION.StringData]!, 1, NATIVE_BROWSER_MAX_MESSAGE_BYTES, "stringData");
  validateBlobSection(s[NATIVE_BINARY_SECTION.SceneCamera]!, NATIVE_BROWSER_MAX_MESSAGE_BYTES, "sceneCamera");
  validateFixedSection(s[NATIVE_BINARY_SECTION.AuthoredOrder]!, STRIDE_AUTHORED_ORDER, MAX_ENTITIES, "authoredOrder");
  validateFixedSection(
    s[NATIVE_BINARY_SECTION.WorldTransforms]!,
    header.dimension === 3 ? STRIDE_WORLD_TRANSFORM_3D : STRIDE_WORLD_TRANSFORM_2D,
    MAX_ENTITIES,
    "worldTransforms"
  );
  validateFixedSection(
    s[NATIVE_BINARY_SECTION.Entities]!,
    header.dimension === 3 ? STRIDE_ENTITY_3D : STRIDE_ENTITY_2D,
    MAX_ENTITIES,
    "entities"
  );
  validateBlobSection(s[NATIVE_BINARY_SECTION.EntityAux]!, NATIVE_BROWSER_MAX_MESSAGE_BYTES, "entityAux");
  validateFixedSection(s[NATIVE_BINARY_SECTION.Particles]!, STRIDE_PARTICLE_3D, MAX_PARTICLES, "particles");
  validateFixedSection(s[NATIVE_BINARY_SECTION.Hud]!, STRIDE_HUD, MAX_HUD, "hud");
  validateFixedSection(s[NATIVE_BINARY_SECTION.Events]!, STRIDE_EVENT, MAX_EVENTS, "events");
  validateFixedSection(s[NATIVE_BINARY_SECTION.PresentationEvents]!, STRIDE_PRESENTATION_EVENT, MAX_PRESENTATION_EVENTS, "presentationEvents");
  validateFixedSection(s[NATIVE_BINARY_SECTION.Music]!, STRIDE_PRESENTATION_EVENT, MAX_MUSIC, "music");
  validateBlobSection(s[NATIVE_BINARY_SECTION.HostRequests]!, MAX_HOST_REQUESTS, "hostRequests");
  validateFixedSection(s[NATIVE_BINARY_SECTION.QueryResults]!, STRIDE_QUERY_RESULT, MAX_QUERY_RESULTS, "queryResults");
  validateFixedSection(s[NATIVE_BINARY_SECTION.Logs]!, STRIDE_LOG, MAX_LOGS, "logs");

  const si = s[NATIVE_BINARY_SECTION.StringIndex]!;
  const sd = s[NATIVE_BINARY_SECTION.StringData]!;
  const strings = new StringTable(
    bytes.subarray(si.offset, si.offset + si.length),
    bytes.subarray(sd.offset, sd.offset + sd.length),
    si.count
  );

  const slice = (idx: number): BinaryReader => {
    const desc = s[idx]!;
    return new BinaryReader(bytes.subarray(desc.offset, desc.offset + desc.length));
  };

  const sceneId = strings.at(header.sceneIdStrIdx, "frame.sceneId");
  const sceneR = slice(NATIVE_BINARY_SECTION.SceneCamera);
  const orderR = slice(NATIVE_BINARY_SECTION.AuthoredOrder);
  const wtR = slice(NATIVE_BINARY_SECTION.WorldTransforms);
  const entR = slice(NATIVE_BINARY_SECTION.Entities);
  const auxRoot = slice(NATIVE_BINARY_SECTION.EntityAux);
  const partR = slice(NATIVE_BINARY_SECTION.Particles);

  const authoredOrder: Record<string, number> = {};
  const orderCount = s[NATIVE_BINARY_SECTION.AuthoredOrder]!.count;
  for (let i = 0; i < orderCount; i += 1) {
    const id = strings.at(orderR.u32("ao.id"), "ao.id");
    orderR.u32("ao.pad");
    authoredOrder[id] = orderR.i64("ao.val");
  }

  const common = decodeCommonSections(
    slice(NATIVE_BINARY_SECTION.Hud), s[NATIVE_BINARY_SECTION.Hud]!.count,
    slice(NATIVE_BINARY_SECTION.Events), s[NATIVE_BINARY_SECTION.Events]!.count,
    slice(NATIVE_BINARY_SECTION.PresentationEvents), s[NATIVE_BINARY_SECTION.PresentationEvents]!.count,
    slice(NATIVE_BINARY_SECTION.Music), s[NATIVE_BINARY_SECTION.Music]!.count,
    slice(NATIVE_BINARY_SECTION.HostRequests), s[NATIVE_BINARY_SECTION.HostRequests]!.count,
    slice(NATIVE_BINARY_SECTION.QueryResults), s[NATIVE_BINARY_SECTION.QueryResults]!.count,
    slice(NATIVE_BINARY_SECTION.Logs), s[NATIVE_BINARY_SECTION.Logs]!.count,
    strings
  );

  if (header.dimension === 3) {
    let camera: NativeFrame3D["camera"] = {};
    if ((header.flags & FRAME_FLAG_HAS_CAMERA) !== 0) {
      const position = sceneR.vec3("cam.pos");
      const target = sceneR.vec3("cam.target");
      const fov = sceneR.f64("cam.fov");
      const opt = sceneR.u8("cam.opt");
      sceneR.u8("cam.omitted");
      const fixedCamera: Extract<NativeFrame3D["camera"], { position: [number, number, number] }> = { position, target, fov };
      if ((opt & 1) !== 0) { fixedCamera.up = sceneR.vec3("cam.up"); }
      if ((opt & 2) !== 0) { fixedCamera.near = sceneR.f64("cam.near"); }
      if ((opt & 4) !== 0) { fixedCamera.far = sceneR.f64("cam.far"); }
      camera = fixedCamera;
    }
    let environment: NativeEnvironment3D | undefined;
    if ((header.flags & FRAME_FLAG_HAS_ENVIRONMENT) !== 0) {
      const background = strings.at(sceneR.u32("env.bg"), "env.bg");
      const ambColor = strings.at(sceneR.u32("env.ac"), "env.ac");
      const ambIntensity = sceneR.f64("env.ai");
      const ef = sceneR.u8("env.flags");
      sceneR.u8("env.omitted");
      const rawMapSize = sceneR.i64("env.mapSize");
      if (rawMapSize !== 512 && rawMapSize !== 1024 && rawMapSize !== 2048) {
        throw new Error("Invalid binary environment shadow mapSize");
      }
      const mapSize: 512 | 1024 | 2048 = rawMapSize;
      const extent = sceneR.f64("env.extent");
      const shadows: NativeEnvironment3D["shadows"] = { enabled: (ef & (1 << 1)) !== 0, mapSize, extent };
      if ((ef & (1 << 2)) !== 0) {
        shadows.cascades = { count: sceneR.i64("env.cc"), split: sceneR.f64("env.cs"), maxDistance: sceneR.f64("env.cm") };
      }
      let fog: NativeEnvironment3D["fog"] | undefined;
      if ((ef & (1 << 0)) !== 0) {
        const fogKind = strings.at(sceneR.u32("env.fk"), "env.fk");
        if (fogKind !== "height") {
          throw new Error("Invalid binary environment fog kind");
        }
        fog = {
          kind: fogKind,
          color: strings.at(sceneR.u32("env.fc"), "env.fc"),
          density: sceneR.f64("env.fd"),
          baseHeight: sceneR.f64("env.fbh"),
          heightFalloff: sceneR.f64("env.fhf"),
          maxOpacity: sceneR.f64("env.fmo")
        };
      }
      let sky: NativeEnvironment3D["sky"] | undefined;
      if ((ef & (1 << 3)) !== 0) {
        const sk = sceneR.u8("env.sk");
        if (sk === 0) { sky = { kind: "color" }; }
        else if (sk === 1) {
          const sunEntityId = strings.opt(sceneR.u32("env.sun"), "env.sun");
          const proceduralSky: Extract<NonNullable<NativeEnvironment3D["sky"]>, { kind: "procedural" }> = {
            kind: "procedural",
            turbidity: sceneR.f64("env.turb"),
            rayleigh: sceneR.f64("env.ray"),
            groundColor: strings.at(sceneR.u32("env.gc"), "env.gc"),
            intensity: sceneR.f64("env.si")
          };
          if (sunEntityId !== undefined) { proceduralSky.sunEntityId = sunEntityId; }
          sky = proceduralSky;
        } else {
          throw new Error("Invalid binary environment sky kind");
        }
      }
      const postEnabled = (ef & (1 << 4)) !== 0;
      const exposure = sceneR.f64("env.exp");
      const toneMapping = strings.at(sceneR.u32("env.tm"), "env.tm");
      const antialias = strings.at(sceneR.u32("env.aa"), "env.aa");
      if (!postEnabled || toneMapping !== "agx" || antialias !== "smaa") {
        throw new Error("Unsupported binary environment postProcessing configuration");
      }
      const postProcessing: NativeEnvironment3D["postProcessing"] = {
        enabled: true,
        exposure,
        toneMapping,
        antialias
      };
      if ((ef & (1 << 5)) !== 0) {
        postProcessing.bloom = {
          threshold: sceneR.f64("env.bt"),
          softness: sceneR.f64("env.bs"),
          radius: sceneR.f64("env.br"),
          intensity: sceneR.f64("env.bi")
        };
      }
      if ((ef & (1 << 6)) !== 0) {
        postProcessing.vignette = {
          intensity: sceneR.f64("env.vi"),
          radius: sceneR.f64("env.vr"),
          softness: sceneR.f64("env.vs")
        };
      }
      environment = {
        background,
        ambient: { color: ambColor, intensity: ambIntensity },
        shadows,
        postProcessing
      };
      if (fog !== undefined) { environment.fog = fog; }
      if (sky !== undefined) { environment.sky = sky; }
    }
    let presentation: NativePresentation3D | undefined;
    if ((header.flags & FRAME_FLAG_HAS_PRESENTATION) !== 0) {
      presentation = {
        aspectRatio: sceneR.f64("pres.ar"),
        hudWidth: sceneR.f64("pres.hw"),
        hudHeight: sceneR.f64("pres.hh")
      };
    }
    let ui: NativeUiFrame | undefined;
    if ((header.flags & FRAME_FLAG_HAS_UI) !== 0) {
      const uf = sceneR.u8("ui.flags");
      if ((uf & 2) !== 0) {
        throw new Error("Unsupported binary UI focusNavigation");
      }
      ui = { safeArea: (uf & 1) !== 0, focusNavigation: false, nodes: [] };
      if ((uf & 4) !== 0) { ui.focusId = strings.at(sceneR.u32("ui.focusId"), "ui.focusId"); }
      if ((uf & 8) !== 0) {
        ui.insets = {
          top: sceneR.f64("ui.top"),
          right: sceneR.f64("ui.right"),
          bottom: sceneR.f64("ui.bottom"),
          left: sceneR.f64("ui.left")
        };
      }
      const nodeCount = sceneR.u32("ui.nodeCount");
      if (nodeCount > MAX_UI_NODES) { throw new Error("Binary UI node count exceeds cap"); }
      const nodes: NativeUiNode[] = [];
      for (let i = 0; i < nodeCount; i += 1) {
        const nk = sceneR.u8("ui.nk");
        if (nk === 0) {
          const pn: NativeUiPanelNode = { kind: "panel", ...readUiNodeCommon(sceneR, strings) };
          const pf = sceneR.u8("ui.pf");
          if ((pf & 1) !== 0) { pn.color = strings.at(sceneR.u32("ui.pc"), "ui.pc"); }
          if ((pf & 2) !== 0) { pn.cornerRadius = sceneR.f64("ui.pcr"); }
          nodes.push(pn);
        } else if (nk === 1) {
          const commonNode = readUiNodeCommon(sceneR, strings);
          const tf = sceneR.u8("ui.tf");
          const tx: NativeUiTextNode = {
            kind: "text",
            ...commonNode,
            text: strings.at(sceneR.u32("ui.txt"), "ui.txt")
          };
          if ((tf & 1) !== 0) { tx.size = sceneR.f64("ui.ts"); }
          if ((tf & 2) !== 0) { tx.color = strings.at(sceneR.u32("ui.tc"), "ui.tc"); }
          if ((tf & 4) !== 0) { tx.fontId = strings.at(sceneR.u32("ui.tfid"), "ui.tfid"); }
          if ((tf & 8) !== 0) {
            const a = sceneR.u8("ui.ta");
            tx.align = a === 0 ? "left" : a === 1 ? "center" : a === 2 ? "right" : (() => { throw new Error("Invalid UI align"); })();
          }
          nodes.push(tx);
        } else if (nk === 2) {
          const br: NativeUiBarNode = { kind: "bar", ...readUiNodeCommon(sceneR, strings) };
          const bf = sceneR.u8("ui.bf");
          if ((bf & 1) !== 0) { br.value = sceneR.f64("ui.bv"); }
          if ((bf & 2) !== 0) { br.max = sceneR.f64("ui.bm"); }
          if ((bf & 4) !== 0) { br.color = strings.at(sceneR.u32("ui.bc"), "ui.bc"); }
          if ((bf & 8) !== 0) { br.background = strings.at(sceneR.u32("ui.bb"), "ui.bb"); }
          if ((bf & 16) !== 0) {
            const d = sceneR.u8("ui.bd");
            br.direction = d === 0 ? "leftToRight" : d === 1 ? "rightToLeft" : d === 2 ? "bottomToTop" : d === 3 ? "topToBottom" : (() => { throw new Error("Invalid UI bar direction"); })();
          }
          nodes.push(br);
        } else {
          throw new Error("Invalid binary UI node kind");
        }
      }
      ui.nodes = nodes;
    }
    if (sceneR.remaining !== 0) { throw new Error("Trailing bytes in binary 3D sceneCamera section"); }

    const worldTransforms: Record<string, { position: [number, number, number]; rotation: [number, number, number, number]; scale: [number, number, number] }> = {};
    const wtCount = s[NATIVE_BINARY_SECTION.WorldTransforms]!.count;
    for (let i = 0; i < wtCount; i += 1) {
      const id = strings.at(wtR.u32("wt3d.id"), "wt3d.id");
      wtR.u32("wt3d.omit");
      worldTransforms[id] = { position: wtR.vec3("wt3d.p"), rotation: wtR.vec4("wt3d.r"), scale: wtR.vec3("wt3d.s") };
    }

    const entities: NativeFrameEntity3D[] = [];
    const entCount = s[NATIVE_BINARY_SECTION.Entities]!.count;
    for (let i = 0; i < entCount; i += 1) {
      const id = strings.at(entR.u32("e3.id"), "e3.id");
      const name = strings.at(entR.u32("e3.name"), "e3.name");
      const parentId = strings.opt(entR.u32("e3.parentId"), "e3.parentId");
      const prefabId = strings.opt(entR.u32("e3.prefabId"), "e3.prefabId");
      const flags = entR.u32("e3.flags");
      entR.u32("e3.omitted");
      const transform = { position: entR.vec3("e3.p"), rotation: entR.vec4("e3.r"), scale: entR.vec3("e3.s") };
      const vel = entR.vec3("e3.vel");
      const voRot = entR.vec4("e3.voRot");
      const runtimeAge = entR.i64("e3.runtimeAge");
      const spawnTick = entR.i64("e3.spawnTick");
      const auxOff = entR.u32("e3.auxOff");
      const auxLen = entR.u32("e3.auxLen");

      const entity: NativeFrameEntity3D = {
        id, name, transform, prefabOverrides: [], props: {}, assetIds: [], behaviors: []
      };
      if (parentId !== undefined) { entity.parentId = parentId; }
      if (prefabId !== undefined) { entity.prefabId = prefabId; }
      if ((flags & ENT3D_HAS_VELOCITY) !== 0) { entity.velocity = vel; }
      if ((flags & ENT3D_HAS_GROUNDED) !== 0) { entity.grounded = (flags & ENT3D_GROUNDED_VAL) !== 0; }
      if ((flags & ENT3D_HAS_RUNTIME_AGE) !== 0) { entity.runtimeAge = runtimeAge; }
      if ((flags & ENT3D_HAS_SPAWN_TICK) !== 0) { entity.spawnTick = spawnTick; }
      if ((flags & ENT3D_HAS_VISUAL_OVERRIDE) !== 0) { entity.visualOverride = { rotation: voRot }; }

      const ar = auxRoot.subSlice(auxOff, auxLen, "e3.aux");
      if ((flags & ENT3D_HAS_VISUAL) !== 0) {
        const vk = ar.u8("v3.k");
        if (vk === 0) {
          const sh = ar.u8("v3.sh");
          const shape = sh === 0 ? "box" : sh === 1 ? "sphere" : sh === 2 ? "capsule" : (() => { throw new Error("Invalid primitive shape"); })();
          const opt = ar.u8("v3.opt");
          ar.u8("v3.omitted");
          const color = ar.vec4("v3.col");
          const size = ar.vec3("v3.sz");
          const prim: NativePrimitiveVisual3D = { kind: "primitive", shape, color, size };
          if ((opt & (1 << 1)) !== 0) { prim.castShadow = (opt & (1 << 2)) !== 0; }
          if ((opt & (1 << 3)) !== 0) { prim.receiveShadow = (opt & (1 << 4)) !== 0; }
          if ((opt & (1 << 0)) !== 0) {
            const matColor = strings.at(ar.u32("m.c"), "m.c");
            const metalness = ar.f64("m.m");
            const roughness = ar.f64("m.r");
            const opacity = ar.f64("m.o");
            const emissive = strings.opt(ar.u32("m.e"), "m.e");
            const am = ar.u8("m.am");
            const alphaMode = am === 0 ? "opaque" : am === 1 ? "mask" : am === 2 ? "blend" : (() => { throw new Error("Invalid alphaMode"); })();
            ar.u8("m.omitted");
            const alphaCutoff = ar.f64("m.ac");
            const mat: NativeMaterial3D = { color: matColor, metalness, roughness, opacity, alphaMode, alphaCutoff };
            if (emissive !== undefined) { mat.emissive = emissive; }
            prim.material = mat;
          }
          entity.visual = prim;
        } else if (vk === 1) {
          const assetId = strings.at(ar.u32("vm.id"), "vm.id");
          const opt = ar.u16("vm.opt");
          ar.u8("vm.omitted");
          const mod: NativeModelVisual3D = { kind: "model", assetId };
          if ((opt & (1 << 0)) !== 0) { mod.cameraRelative = (opt & (1 << 1)) !== 0; }
          if ((opt & (1 << 2)) !== 0) { mod.castShadow = (opt & (1 << 3)) !== 0; }
          if ((opt & (1 << 4)) !== 0) { mod.receiveShadow = (opt & (1 << 5)) !== 0; }
          if ((opt & (1 << 6)) !== 0) { mod.animation = ar.i64("vm.anim"); }
          if ((opt & (1 << 7)) !== 0) { mod.animationTime = ar.f64("vm.animTime"); }
          if ((opt & (1 << 8)) !== 0) { mod.animationLoop = (opt & (1 << 9)) !== 0; }
          entity.visual = mod;
        } else {
          throw new Error("Invalid binary 3D visual kind");
        }
      }
      if ((flags & ENT3D_HAS_BODY) !== 0) {
        const bt = ar.u8("b3.t");
        const type = bt === 0 ? "static" : bt === 1 ? "dynamic" : bt === 2 ? "kinematic" : (() => { throw new Error("Invalid 3D body type"); })();
        ar.u8("b3.omit");
        entity.body = { type, mass: ar.f64("b3.mass"), velocity: ar.vec3("b3.vel") };
      }
      if ((flags & ENT3D_HAS_COLLIDER) !== 0) {
        const ck = ar.u8("c3.k");
        if (ck === 0) {
          const sh = ar.u8("c3.sh");
          const shape = sh === 0 ? "box" : sh === 1 ? "sphere" : sh === 2 ? "capsule" : (() => { throw new Error("Invalid collider shape"); })();
          const sensor = ar.u8("c3.sen") !== 0;
          ar.u8("c3.omit");
          entity.collider = {
            shape,
            halfExtents: ar.vec3("c3.he"),
            radius: ar.f64("c3.rad"),
            halfHeight: ar.f64("c3.hh"),
            sensor,
            layer: ar.i64("c3.layer"),
            mask: ar.i64("c3.mask")
          };
        } else if (ck === 1) {
          const sensor = ar.u8("c3.sen") !== 0;
          ar.u8("c3.omit");
          const layer = ar.i64("c3.layer");
          const mask = ar.i64("c3.mask");
          const vc = ar.u32("c3.vc");
          if (vc > 100000) { throw new Error("Collider vertices exceed cap"); }
          const vertices: [number, number, number][] = [];
          for (let j = 0; j < vc; j += 1) { vertices.push(ar.vec3("c3.v")); }
          const ic = ar.u32("c3.ic");
          if (ic > 300000) { throw new Error("Collider indices exceed cap"); }
          const indices: number[] = [];
          for (let j = 0; j < ic; j += 1) { indices.push(ar.i64("c3.i")); }
          entity.collider = { shape: "mesh", vertices, indices, sensor, layer, mask };
        } else {
          throw new Error("Invalid binary 3D collider kind");
        }
      }
      if ((flags & ENT3D_HAS_CHARACTER) !== 0) {
        ar.u8("ch.omit");
        const ch: NonNullable<NativeFrameEntity3D["character"]> = {
          speed: ar.f64("ch.sp"),
          jumpSpeed: ar.f64("ch.js"),
          maxSlopeDegrees: ar.f64("ch.ms"),
          stepHeight: ar.f64("ch.sh")
        };
        if ((flags & ENT3D_HAS_CHARACTER_MOTOR) !== 0) {
          const mf = ar.u8("ch.mf");
          const motor: NativeGameCharacterMotor = {};
          if ((mf & (1 << 0)) !== 0) { motor.acceleration = ar.f64("ch.m.acc"); }
          if ((mf & (1 << 1)) !== 0) { motor.braking = ar.f64("ch.m.brk"); }
          if ((mf & (1 << 2)) !== 0) { motor.airControl = ar.f64("ch.m.air"); }
          if ((mf & (1 << 3)) !== 0) { motor.maxSlopeDegrees = ar.f64("ch.m.ms"); }
          if ((mf & (1 << 4)) !== 0) { motor.inheritPlatformVelocity = (mf & (1 << 5)) !== 0; }
          ch.motor = motor;
        }
        entity.character = ch;
      }
      if ((flags & ENT3D_HAS_GAMEPLAY) !== 0) { entity.gameplay = readGameplay(ar); }
      if ((flags & ENT3D_HAS_CAMERA_3D) !== 0) {
        const pKind = strings.at(ar.u32("c3d.pk"), "c3d.pk");
        const bKind = strings.at(ar.u32("c3d.bk"), "c3d.bk");
        ar.u8("c3d.po"); ar.u8("c3d.bo"); ar.u8("c3d.o");
        if (pKind !== "perspective" || bKind !== "fixed") {
          throw new Error("Unsupported binary 3D camera projection or behavior");
        }
        entity.camera3d = {
          projection: { kind: pKind, fov: ar.f64("c3d.fov"), near: ar.f64("c3d.near"), far: ar.f64("c3d.far") },
          behavior: { kind: bKind }
        };
      }
      if ((flags & ENT3D_HAS_ANIMATOR_3D) !== 0) {
        const initialClip = strings.at(ar.u32("a3.ic"), "a3.ic");
        const loop = ar.u8("a3.lp") !== 0;
        ar.u8("a3.o");
        const playbackRate = ar.f64("a3.pr");
        const cc = ar.u32("a3.cc");
        if (cc > MAX_SUB_ITEMS) { throw new Error("Animator3D clips exceed cap"); }
        const clips: Record<string, string> = {};
        for (let j = 0; j < cc; j += 1) {
          clips[strings.at(ar.u32("a3.k"), "a3.k")] = strings.at(ar.u32("a3.v"), "a3.v");
        }
        entity.animator3d = { clips, initialClip, playbackRate, loop };
      }
      if ((flags & ENT3D_HAS_LIGHT_3D) !== 0) {
        const lk = ar.u8("l3.k");
        const color = strings.at(ar.u32("l3.c"), "l3.c");
        const intensity = ar.f64("l3.i");
        const lf = ar.u8("l3.f");
        ar.u8("l3.o");
        if (lk === 0) {
          const light: Extract<NativeLight3D, { kind: "directional" }> = { kind: "directional", color, intensity, castShadow: (lf & 2) !== 0 };
          if ((lf & 4) !== 0) { light.shadowBias = ar.f64("l3.b"); }
          if ((lf & 8) !== 0) { light.shadowNormalBias = ar.f64("l3.nb"); }
          entity.light3d = light;
        } else if (lk === 1) {
          const light: Extract<NativeLight3D, { kind: "point" }> = {
            kind: "point", color, intensity, range: ar.f64("l3.r"), decay: ar.f64("l3.d")
          };
          if ((lf & 1) !== 0) { light.castShadow = (lf & 2) !== 0; }
          if ((lf & 4) !== 0) { light.shadowBias = ar.f64("l3.b"); }
          if ((lf & 8) !== 0) { light.shadowNormalBias = ar.f64("l3.nb"); }
          entity.light3d = light;
        } else {
          throw new Error("Invalid binary 3D light kind");
        }
      }
      if ((flags & ENT3D_HAS_DECAL_3D) !== 0) {
        const assetId = strings.at(ar.u32("d3.a"), "d3.a");
        const receiverId = strings.at(ar.u32("d3.r"), "d3.r");
        const size = { x: ar.f64("d3.sx"), y: ar.f64("d3.sy"), z: ar.f64("d3.sz") };
        const opacity = ar.f64("d3.op");
        const renderOrder = ar.i64("d3.ro");
        ar.u8("d3.o"); ar.u8("d3.so");
        entity.decal3d = { assetId, receiverId, size, opacity, renderOrder };
      }
      if ((flags & ENT3D_HAS_PARTICLES) !== 0) { entity.particles = readParticlesComponent(ar, strings); }
      if ((flags & ENT3D_HAS_PROPS) !== 0) { entity.props = readOpaqueMap(ar, strings); }
      if ((flags & ENT3D_HAS_ASSET_IDS) !== 0) { entity.assetIds = readStringVec(ar, strings); }
      if ((flags & ENT3D_HAS_BEHAVIORS) !== 0) { entity.behaviors = readBehaviors(ar, strings); }
      if ((flags & ENT3D_HAS_PREFAB_OVERRIDES) !== 0) {
        const oc = ar.u32("ov3.c");
        if (oc > MAX_SUB_ITEMS) { throw new Error("Prefab overrides exceed cap"); }
        const list: NativePrefabOverride3D[] = [];
        for (let j = 0; j < oc; j += 1) {
          const ov: NativePrefabOverride3D = { entityId: strings.at(ar.u32("ov3.id"), "ov3.id") };
          const of = ar.u8("ov3.f");
          if ((of & (1 << 0)) !== 0) { ov.name = strings.at(ar.u32("ov3.n"), "ov3.n"); }
          if ((of & (1 << 1)) !== 0) {
            ar.u8("ov3.to");
            ov.transform = { position: ar.vec3("ov3.p"), rotation: ar.vec4("ov3.r"), scale: ar.vec3("ov3.s") };
          }
          if ((of & (1 << 2)) !== 0) { ov.props = readOpaqueMap(ar, strings); }
          if ((of & (1 << 3)) !== 0) { ov.behaviors = readBehaviors(ar, strings); }
          if ((of & (1 << 4)) !== 0) { ov.assetIds = readStringVec(ar, strings); }
          list.push(ov);
        }
        entity.prefabOverrides = list;
      }
      if ((flags & ENT3D_HAS_PLAYER_SPAWN) !== 0) { entity.playerSpawn = readPlayerSpawn(ar, strings); }
      if ((flags & ENT3D_HAS_REPLICATION) !== 0) { entity.replication = readReplication(ar, strings); }
      if (ar.remaining !== 0) { throw new Error("Trailing bytes in binary 3D entity aux slice"); }
      entities.push(entity);
    }

    const particles: NativeFrame3D["particles"] = [];
    const partCount = s[NATIVE_BINARY_SECTION.Particles]!.count;
    for (let i = 0; i < partCount; i += 1) {
      const entityId = strings.at(partR.u32("p.eid"), "p.eid");
      const emitterId = strings.at(partR.u32("p.emid"), "p.emid");
      const position = partR.vec3("p.pos");
      const velocity = partR.vec3("p.vel");
      const color = partR.vec3("p.col");
      const opacity = partR.f64("p.op");
      const life = partR.f64("p.life");
      const size = partR.f64("p.sz");
      const rotation = partR.f64("p.rot");
      const age = partR.f64("p.age");
      const lifetime = partR.f64("p.lt");
      const softness = partR.f64("p.soft");
      const rLen = partR.f64("p.rLen");
      const rSpeed = partR.f64("p.rSpeed");
      const rShape = partR.u32("p.rShape");
      const rAlign = partR.u32("p.rAlign");
      const blendCode = partR.u8("p.blend");
      const unlit = partR.u8("p.unlit") !== 0;
      const rKind = partR.u8("p.rKind");
      partR.u8("p.pad1");
      partR.u32("p.pad2");
      if (blendCode > 1) { throw new Error("Invalid binary particle blend"); }
      const render: NativeFrame3D["particles"][number]["render"] = rKind === 0
        ? { kind: "billboard" }
        : rKind === 1
          ? { kind: "stretched", length: rLen, speedScale: rSpeed }
          : rKind === 2
            ? (() => {
                const shape = strings.at(rShape, "p.sh");
                const align = strings.at(rAlign, "p.al");
                if (shape !== "tetrahedron" || align !== "world") {
                  throw new Error("Unsupported binary particle mesh render shape or align");
                }
                return { kind: "mesh" as const, shape: "tetrahedron" as const, align: "world" as const };
              })()
            : (() => { throw new Error("Invalid binary particle render kind"); })();
      particles.push({
        entityId, emitterId, position, velocity, color, opacity, life, size, rotation, age, lifetime,
        render, blend: blendCode === 1 ? "additive" : "normal", unlit, softness
      });
    }

    const frame3d: NativeFrame3D = {
      dimension: "3d",
      tick: header.tick,
      generation: header.generation,
      sceneId,
      score: header.score,
      health: header.health,
      ...common,
      particles,
      authoredOrder,
      worldTransforms,
      entities,
      camera,
      lighting: {},
      backgrounds: []
    };
    if (environment !== undefined) { frame3d.environment = environment; }
    if (presentation !== undefined) { frame3d.presentation = presentation; }
    if (ui !== undefined) { frame3d.ui = ui; }
    return { frame: frame3d, frameSeq: header.frameSeq };
  }

  // 2D frame
  const camera = {
    zoom: sceneR.f64("c2.zoom"),
    width: sceneR.f64("c2.w"),
    height: sceneR.f64("c2.h"),
    x: sceneR.f64("c2.x"),
    y: sceneR.f64("c2.y")
  };
  let lighting: NativeFrame2D["lighting"] = {};
  if ((header.flags & FRAME_FLAG_HAS_LIGHTING_2D) !== 0) {
    const lf = sceneR.u8("l2.f");
    const ambient = { color: strings.at(sceneR.u32("l2.ac"), "l2.ac"), intensity: sceneR.f64("l2.ai") };
    const ptCount = sceneR.u32("l2.pc");
    if (ptCount > MAX_SUB_ITEMS) { throw new Error("Binary 2D lighting points exceed cap"); }
    const points: Extract<NativeFrame2D["lighting"], { ambient: unknown }>["points"] = [];
    for (let i = 0; i < ptCount; i += 1) {
      points.push({
        x: sceneR.f64("l2.px"),
        y: sceneR.f64("l2.py"),
        color: strings.at(sceneR.u32("l2.pc2"), "l2.pc2"),
        intensity: sceneR.f64("l2.pi"),
        radius: sceneR.f64("l2.pr"),
        falloff: sceneR.f64("l2.pf")
      });
    }
    const lighting2d: Extract<NativeFrame2D["lighting"], { ambient: unknown }> = { ambient, points };
    if ((lf & 1) !== 0) { lighting2d.required = (lf & 2) !== 0; }
    lighting = lighting2d;
  }
  const bgCount = sceneR.u32("bg.c");
  if (bgCount > MAX_BACKGROUNDS) { throw new Error("Binary 2D backgrounds exceed cap"); }
  const backgrounds: NativeBackground2D[] = [];
  for (let i = 0; i < bgCount; i += 1) {
    const id = strings.at(sceneR.u32("bg.id"), "bg.id");
    const assetId = strings.at(sceneR.u32("bg.aid"), "bg.aid");
    const width = sceneR.f64("bg.w");
    const height = sceneR.f64("bg.h");
    const layer = sceneR.i64("bg.l");
    const origin = { x: sceneR.f64("bg.ox"), y: sceneR.f64("bg.oy") };
    const parallax = { x: sceneR.f64("bg.px"), y: sceneR.f64("bg.py") };
    const scrollRate = { x: sceneR.f64("bg.sx"), y: sceneR.f64("bg.sy") };
    const modeCode = sceneR.u8("bg.m");
    const mode = modeCode === 0 ? "none" : modeCode === 1 ? "repeat" : modeCode === 2 ? "repeatX" : modeCode === 3 ? "mirror" : (() => { throw new Error("Invalid 2D bg mode"); })();
    const opt = sceneR.u8("bg.opt");
    const bg: NativeBackground2D = { id, assetId, width, height, layer, origin, parallax, scrollRate, mode };
    if ((opt & 1) !== 0) { bg.frame = readSpriteFrame(sceneR); }
    if ((opt & 2) !== 0) { bg.sampling = (opt & 4) !== 0 ? "linear" : "nearest"; }
    backgrounds.push(bg);
  }
  if (sceneR.remaining !== 0) { throw new Error("Trailing bytes in binary 2D sceneCamera section"); }

  const worldTransforms: Record<string, { x: number; y: number; rotation: number; scaleX: number; scaleY: number }> = {};
  const wtCount = s[NATIVE_BINARY_SECTION.WorldTransforms]!.count;
  for (let i = 0; i < wtCount; i += 1) {
    const id = strings.at(wtR.u32("wt2.id"), "wt2.id");
    wtR.u32("wt2.omit");
    worldTransforms[id] = {
      x: wtR.f64("wt2.x"), y: wtR.f64("wt2.y"), rotation: wtR.f64("wt2.r"), scaleX: wtR.f64("wt2.sx"), scaleY: wtR.f64("wt2.sy")
    };
  }

  const entities: NativeFrameEntity2D[] = [];
  const entCount = s[NATIVE_BINARY_SECTION.Entities]!.count;
  for (let i = 0; i < entCount; i += 1) {
    const id = strings.at(entR.u32("e2.id"), "e2.id");
    const name = strings.at(entR.u32("e2.name"), "e2.name");
    const parentId = strings.opt(entR.u32("e2.parentId"), "e2.parentId");
    const prefabId = strings.opt(entR.u32("e2.prefabId"), "e2.prefabId");
    const flags = entR.u32("e2.flags");
    entR.u32("e2.omitted");
    const transform = {
      x: entR.f64("e2.x"), y: entR.f64("e2.y"), rotation: entR.f64("e2.r"), scaleX: entR.f64("e2.sx"), scaleY: entR.f64("e2.sy")
    };
    const vx = entR.f64("e2.vx");
    const vy = entR.f64("e2.vy");
    const runtimeAge = entR.i64("e2.ra");
    const spawnTick = entR.i64("e2.st");
    const animationTick = entR.i64("e2.at");
    const animIdx = entR.u32("e2.an");
    const auxOff = entR.u32("e2.auxOff");
    const auxLen = entR.u32("e2.auxLen");
    entR.u32("e2.pad");

    const entity: NativeFrameEntity2D = {
      id, name, transform, prefabOverrides: [], props: {}, assetIds: [], behaviors: []
    };
    if (parentId !== undefined) { entity.parentId = parentId; }
    if (prefabId !== undefined) { entity.prefabId = prefabId; }
    if ((flags & ENT2D_HAS_VELOCITY) !== 0) { entity.velocity = { x: vx, y: vy }; }
    if ((flags & ENT2D_HAS_TOUCHING) !== 0) {
      entity.touching = {
        up: (flags & ENT2D_TOUCH_UP) !== 0,
        down: (flags & ENT2D_TOUCH_DOWN) !== 0,
        left: (flags & ENT2D_TOUCH_LEFT) !== 0,
        right: (flags & ENT2D_TOUCH_RIGHT) !== 0
      };
    }
    if ((flags & ENT2D_HAS_GROUNDED) !== 0) { entity.grounded = (flags & ENT2D_GROUNDED_VAL) !== 0; }
    if ((flags & ENT2D_HAS_RUNTIME_AGE) !== 0) { entity.runtimeAge = runtimeAge; }
    if ((flags & ENT2D_HAS_SPAWN_TICK) !== 0) { entity.spawnTick = spawnTick; }
    if ((flags & ENT2D_HAS_ANIMATION) !== 0) { entity.animation = strings.at(animIdx, "e2.anim"); }
    if ((flags & ENT2D_HAS_ANIMATION_TICK) !== 0) { entity.animationTick = animationTick; }

    const ar = auxRoot.subSlice(auxOff, auxLen, "e2.aux");
    if ((flags & ENT2D_HAS_VISUAL_OVERRIDE) !== 0) {
      const vf = ar.u8("vo2.f");
      const vo: NativeVisualOverride2D = {};
      if ((vf & (1 << 0)) !== 0) { vo.frame = readSpriteFrame(ar); }
      if ((vf & (1 << 1)) !== 0) { vo.tint = strings.at(ar.u32("vo2.t"), "vo2.t"); }
      if ((vf & (1 << 2)) !== 0) { vo.opacity = ar.f64("vo2.op"); }
      if ((vf & (1 << 3)) !== 0) { vo.flipX = (vf & (1 << 4)) !== 0; }
      if ((vf & (1 << 5)) !== 0) { vo.rotation = ar.f64("vo2.r"); }
      if ((vf & (1 << 6)) !== 0) { vo.scaleX = ar.f64("vo2.sx"); }
      if ((vf & (1 << 7)) !== 0) { vo.scaleY = ar.f64("vo2.sy"); }
      entity.visualOverride = vo;
    }
    if ((flags & ENT2D_HAS_BODY_2D) !== 0) {
      const bt = ar.u8("b2.t");
      if (bt > 1) { throw new Error("Invalid 2D body type"); }
      const bf = ar.u8("b2.f");
      ar.u8("b2.o");
      const body: NativeBody2D = { type: bt === 1 ? "kinematic" : "static", velocity: { x: ar.f64("b2.vx"), y: ar.f64("b2.vy") } };
      if ((bf & 1) !== 0) { body.gravityScale = ar.f64("b2.gs"); }
      entity.body2d = body;
    }
    if ((flags & ENT2D_HAS_COLLIDER_2D) !== 0) {
      const width = ar.f64("c2.w");
      const height = ar.f64("c2.h");
      const cf = ar.u8("c2.f");
      ar.u8("c2.o");
      const category = ar.i64("c2.cat");
      const mask = ar.i64("c2.mask");
      const col: NativeCollider2D = { width, height, sensor: (cf & 1) !== 0, category, mask };
      if ((cf & 2) !== 0) { col.oneWay = (cf & 4) !== 0; }
      entity.collider2d = col;
    }
    if ((flags & ENT2D_HAS_SPRITE) !== 0) {
      const assetId = strings.at(ar.u32("sp.aid"), "sp.aid");
      const width = ar.f64("sp.w");
      const height = ar.f64("sp.h");
      const layer = ar.i64("sp.l");
      const sf = ar.u16("sp.f");
      ar.u8("sp.o");
      const sprite: NativeSprite2D = { assetId, width, height, layer };
      if ((sf & (1 << 0)) !== 0) { sprite.frame = readSpriteFrame(ar); }
      if ((sf & (1 << 1)) !== 0) { sprite.tint = strings.at(ar.u32("sp.t"), "sp.t"); }
      if ((sf & (1 << 2)) !== 0) { sprite.opacity = ar.f64("sp.op"); }
      if ((sf & (1 << 3)) !== 0) { sprite.blend = (sf & (1 << 4)) !== 0 ? "additive" : "normal"; }
      if ((sf & (1 << 5)) !== 0) { sprite.unlit = (sf & (1 << 6)) !== 0; }
      if ((sf & (1 << 7)) !== 0) { sprite.flipX = (sf & (1 << 8)) !== 0; }
      if ((sf & (1 << 9)) !== 0) { sprite.faceMotion = (sf & (1 << 10)) !== 0 ? "right" : "left"; }
      entity.sprite = sprite;
    }
    if ((flags & ENT2D_HAS_ANIMATOR) !== 0) {
      const ticksPerFrame = ar.i64("an2.tpf");
      const af = ar.u8("an2.f");
      ar.u8("an2.o");
      const fc = ar.u32("an2.fc");
      if (fc > MAX_SUB_ITEMS) { throw new Error("2D animator frames exceed cap"); }
      const frames: NativeAnimator2D["frames"] = [];
      for (let j = 0; j < fc; j += 1) { frames.push(readSpriteFrame(ar)); }
      const animator: NativeAnimator2D = { frames, ticksPerFrame, loop: (af & 1) !== 0 };
      if ((af & 2) !== 0) {
        const cc = ar.u32("an2.cc");
        if (cc > MAX_SUB_ITEMS) { throw new Error("2D animator clips exceed cap"); }
        const clips: NativeAnimator2DClips = {};
        for (let j = 0; j < cc; j += 1) {
          const cn = strings.at(ar.u32("an2.cn"), "an2.cn");
          const ctpf = ar.i64("an2.ctpf");
          const cloop = ar.u8("an2.clp") !== 0;
          const cfc = ar.u32("an2.cfc");
          if (cfc > MAX_SUB_ITEMS) { throw new Error("2D clip frames exceed cap"); }
          const cframes: NativeAnimator2D["frames"] = [];
          for (let k = 0; k < cfc; k += 1) { cframes.push(readSpriteFrame(ar)); }
          clips[cn] = { frames: cframes, ticksPerFrame: ctpf, loop: cloop };
        }
        animator.clips = clips;
      }
      entity.animator = animator;
    }
    if ((flags & ENT2D_HAS_TILEMAP) !== 0) {
      const assetId = strings.at(ar.u32("tm.aid"), "tm.aid");
      const layer = ar.i64("tm.l");
      const tf = ar.u8("tm.f");
      ar.u8("tm.o");
      const tilemap: NativeTilemap2D = { assetId, layer, tiles: [] };
      if ((tf & 1) !== 0) { tilemap.solid = (tf & 2) !== 0; }
      if ((tf & 4) !== 0) { tilemap.category = ar.i64("tm.cat"); }
      if ((tf & 8) !== 0) { tilemap.mask = ar.i64("tm.mask"); }
      const tc = ar.u32("tm.tc");
      if (tc > MAX_SUB_ITEMS) { throw new Error("Tilemap tiles exceed cap"); }
      const tiles: NativeTile2D[] = [];
      for (let j = 0; j < tc; j += 1) {
        const tile: NativeTile2D = { x: ar.f64("t.x"), y: ar.f64("t.y"), width: ar.f64("t.w"), height: ar.f64("t.h") };
        const itf = ar.u8("t.f");
        if ((itf & 1) !== 0) { tile.frame = readSpriteFrame(ar); }
        if ((itf & 2) !== 0) { tile.solid = (itf & 4) !== 0; }
        if ((itf & 8) !== 0) { tile.oneWay = (itf & 16) !== 0; }
        tiles.push(tile);
      }
      tilemap.tiles = tiles;
      entity.tilemap = tilemap;
    }
    if ((flags & ENT2D_HAS_CAMERA_2D) !== 0) {
      const zoom = ar.f64("cm2.z");
      const width = ar.f64("cm2.w");
      const height = ar.f64("cm2.h");
      ar.u8("cm2.o");
      entity.camera2d = { zoom, width, height };
    }
    if ((flags & ENT2D_HAS_LIGHT_2D) !== 0) {
      const color = strings.at(ar.u32("lt2.c"), "lt2.c");
      const intensity = ar.f64("lt2.i");
      const radius = ar.f64("lt2.r");
      const falloff = ar.f64("lt2.f");
      const lf = ar.u8("lt2.lf");
      ar.u8("lt2.o");
      const light: NativeLight2D = { color, intensity, radius, falloff };
      if ((lf & 1) !== 0) { light.offset = { x: ar.f64("lt2.ox"), y: ar.f64("lt2.oy") }; }
      entity.light2d = light;
    }
    if ((flags & ENT2D_HAS_GAMEPLAY) !== 0) { entity.gameplay = readGameplay(ar); }
    if ((flags & ENT2D_HAS_PROPS) !== 0) { entity.props = readOpaqueMap(ar, strings); }
    if ((flags & ENT2D_HAS_ASSET_IDS) !== 0) { entity.assetIds = readStringVec(ar, strings); }
    if ((flags & ENT2D_HAS_BEHAVIORS) !== 0) { entity.behaviors = readBehaviors(ar, strings); }
    if ((flags & ENT2D_HAS_PREFAB_OVERRIDES) !== 0) {
      const oc = ar.u32("ov2.c");
      if (oc > MAX_SUB_ITEMS) { throw new Error("2D prefab overrides exceed cap"); }
      const list: NativePrefabOverride2D[] = [];
      for (let j = 0; j < oc; j += 1) {
        const ov: NativePrefabOverride2D = { entityId: strings.at(ar.u32("ov2.id"), "ov2.id") };
        const of = ar.u8("ov2.f");
        if ((of & (1 << 0)) !== 0) { ov.name = strings.at(ar.u32("ov2.n"), "ov2.n"); }
        if ((of & (1 << 1)) !== 0) {
          ar.u8("ov2.o");
          ov.transform = { x: ar.f64("ov2.x"), y: ar.f64("ov2.y"), rotation: ar.f64("ov2.r"), scaleX: ar.f64("ov2.sx"), scaleY: ar.f64("ov2.sy") };
        }
        if ((of & (1 << 2)) !== 0) { ov.props = readOpaqueMap(ar, strings); }
        if ((of & (1 << 3)) !== 0) { ov.behaviors = readBehaviors(ar, strings); }
        if ((of & (1 << 4)) !== 0) { ov.assetIds = readStringVec(ar, strings); }
        list.push(ov);
      }
      entity.prefabOverrides = list;
    }
    if ((flags & ENT2D_HAS_PLAYER_SPAWN) !== 0) { entity.playerSpawn = readPlayerSpawn(ar, strings); }
    if ((flags & ENT2D_HAS_REPLICATION) !== 0) { entity.replication = readReplication(ar, strings); }
    if (ar.remaining !== 0) { throw new Error("Trailing bytes in binary 2D entity aux slice"); }
    entities.push(entity);
  }

  const frame2d: NativeFrame2D = {
    dimension: "2d",
    tick: header.tick,
    generation: header.generation,
    sceneId,
    score: header.score,
    health: header.health,
    ...common,
    authoredOrder,
    worldTransforms,
    entities,
    camera,
    lighting,
    backgrounds
  };
  return { frame: frame2d, frameSeq: header.frameSeq };
}

/** Encodes a sessionId + runtime input object into a little-endian NGBI v1 transferable ArrayBuffer. */
export function encodeBinaryTickInput(
  sessionId: string,
  input: NativeTickInputRecord,
  dimension: "2d" | "3d"
): { readonly buffer: ArrayBuffer; readonly byteLength: number } {
  const sidBytes = textEncoder.encode(sessionId);
  if (sidBytes.byteLength < 1 || sidBytes.byteLength > 128) {
    throw new Error("Invalid binary input session ID");
  }
  let flags = 0;
  let mx = 0, my = 0, mz = 0;
  let lx = 0, ly = 0;
  const actions: Array<{ key: Uint8Array; pressed: boolean }> = [];
  const loaded: Array<{ scope: Uint8Array; slot: Uint8Array; data: Uint8Array }> = [];
  const extras: Array<{ key: Uint8Array; raw: Uint8Array }> = [];

  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) { continue; }
    if (key === "move") {
      flags |= INPUT_FLAG_HAS_MOVE;
      if (dimension === "2d") {
        flags |= INPUT_FLAG_MOVE_IS_2D;
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          throw new Error("2D move must be an {x,y} object");
        }
        const mxVal = value.x;
        const myVal = value.y;
        if (typeof mxVal !== "number" || typeof myVal !== "number" || !Number.isFinite(mxVal) || !Number.isFinite(myVal)) {
          throw new Error("2D move coordinates must be finite numbers");
        }
        mx = mxVal; my = myVal; mz = 0;
      } else {
        if (!Array.isArray(value) || value.length !== 3 || value.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
          throw new Error("3D move must be a 3-number tuple of finite numbers");
        }
        mx = value[0] as number; my = value[1] as number; mz = value[2] as number;
      }
    } else if (key === "jump") {
      if (typeof value !== "boolean") { throw new Error("input.jump must be boolean"); }
      if (value) { flags |= INPUT_FLAG_JUMP; }
    } else if (key === "look") {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("input.look must be an {x,y} object");
      }
      const lxVal = value.x;
      const lyVal = value.y;
      if (typeof lxVal !== "number" || typeof lyVal !== "number" || !Number.isFinite(lxVal) || !Number.isFinite(lyVal)) {
        throw new Error("input.look must contain finite numbers");
      }
      flags |= INPUT_FLAG_HAS_LOOK;
      lx = lxVal; ly = lyVal;
    } else if (key === "actions") {
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        let allBooleans = true;
        for (const [ak, av] of Object.entries(value)) {
          if (typeof av === "boolean") {
            const keyBytes = textEncoder.encode(ak);
            if (keyBytes.byteLength < 1 || keyBytes.byteLength > MAX_INPUT_KEY_BYTES) {
              throw new Error(`Invalid binary input action key length: ${keyBytes.byteLength}`);
            }
            actions.push({ key: keyBytes, pressed: av });
            if (actions.length > MAX_INPUT_ACTIONS) {
              throw new Error(`Binary input actions exceed ${MAX_INPUT_ACTIONS} entry limit`);
            }
          } else {
            allBooleans = false;
          }
        }
        if (!allBooleans) {
          const extraKey = textEncoder.encode(key);
          const extraRaw = textEncoder.encode(JSON.stringify(value));
          if (extraKey.byteLength < 1 || extraKey.byteLength > MAX_INPUT_KEY_BYTES || extraRaw.byteLength > MAX_INPUT_EXTRA_VALUE_BYTES) {
            throw new Error("Binary input extra length exceeds bounds");
          }
          extras.push({ key: extraKey, raw: extraRaw });
          if (extras.length > MAX_INPUT_EXTRAS) {
            throw new Error(`Binary input extras exceed ${MAX_INPUT_EXTRAS} entry limit`);
          }
        }
      }
    } else if (key === "loaded") {
      if (!Array.isArray(value)) { throw new Error("input.loaded must be an array"); }
      for (const item of value) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) { continue; }
        const scope = textEncoder.encode(typeof item.scope === "string" ? item.scope : "");
        const slot = textEncoder.encode(typeof item.slot === "string" ? item.slot : "");
        const data = textEncoder.encode(JSON.stringify(item.data ?? null));
        if (
          scope.byteLength > MAX_INPUT_LOADED_SCOPE_BYTES ||
          slot.byteLength > MAX_INPUT_LOADED_SLOT_BYTES ||
          data.byteLength > MAX_INPUT_LOADED_DATA_BYTES
        ) {
          throw new Error("Binary input loaded entry length exceeds bounds");
        }
        loaded.push({ scope, slot, data });
        if (loaded.length > MAX_INPUT_LOADED) {
          throw new Error(`Binary input loaded saves exceed ${MAX_INPUT_LOADED} entry limit`);
        }
      }
    } else {
      const extraKey = textEncoder.encode(key);
      const extraRaw = textEncoder.encode(JSON.stringify(value));
      if (extraKey.byteLength < 1 || extraKey.byteLength > MAX_INPUT_KEY_BYTES || extraRaw.byteLength > MAX_INPUT_EXTRA_VALUE_BYTES) {
        throw new Error("Binary input extra length exceeds bounds");
      }
      extras.push({ key: extraKey, raw: extraRaw });
      if (extras.length > MAX_INPUT_EXTRAS) {
        throw new Error(`Binary input extras exceed ${MAX_INPUT_EXTRAS} entry limit`);
      }
    }
  }

  let totalBytes = NATIVE_BINARY_INPUT_HEADER_BYTES + sidBytes.byteLength;
  for (const a of actions) { totalBytes += 5 + a.key.byteLength; }
  for (const l of loaded) { totalBytes += 12 + l.scope.byteLength + l.slot.byteLength + l.data.byteLength; }
  for (const e of extras) { totalBytes += 8 + e.key.byteLength + e.raw.byteLength; }
  if (totalBytes > NATIVE_BINARY_MAX_INPUT_BYTES) {
    throw new Error("Encoded binary input exceeds 65536 byte budget");
  }

  const buffer = new ArrayBuffer(totalBytes);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  view.setUint32(0, NATIVE_BINARY_INPUT_MAGIC, true);
  view.setUint32(4, NATIVE_BINARY_INPUT_VERSION, true);
  view.setUint32(8, totalBytes, true);
  view.setUint32(12, flags, true);
  view.setFloat64(16, mx, true);
  view.setFloat64(24, my, true);
  view.setFloat64(32, mz, true);
  view.setFloat64(40, lx, true);
  view.setFloat64(48, ly, true);
  view.setUint32(56, sidBytes.byteLength, true);
  view.setUint32(60, actions.length, true);
  view.setUint32(64, loaded.length, true);
  view.setUint32(68, extras.length, true);

  let pos = NATIVE_BINARY_INPUT_HEADER_BYTES;
  bytes.set(sidBytes, pos);
  pos += sidBytes.byteLength;
  for (const a of actions) {
    view.setUint32(pos, a.key.byteLength, true); pos += 4;
    view.setUint8(pos, a.pressed ? 1 : 0); pos += 1;
    bytes.set(a.key, pos); pos += a.key.byteLength;
  }
  for (const l of loaded) {
    view.setUint32(pos, l.scope.byteLength, true); pos += 4;
    view.setUint32(pos, l.slot.byteLength, true); pos += 4;
    view.setUint32(pos, l.data.byteLength, true); pos += 4;
    bytes.set(l.scope, pos); pos += l.scope.byteLength;
    bytes.set(l.slot, pos); pos += l.slot.byteLength;
    bytes.set(l.data, pos); pos += l.data.byteLength;
  }
  for (const e of extras) {
    view.setUint32(pos, e.key.byteLength, true); pos += 4;
    view.setUint32(pos, e.raw.byteLength, true); pos += 4;
    bytes.set(e.key, pos); pos += e.key.byteLength;
    bytes.set(e.raw, pos); pos += e.raw.byteLength;
  }
  return { buffer, byteLength: totalBytes };
}
