#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, readFile, stat, writeFile } from 'node:fs/promises';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const GAME_DIR = resolve(SCRIPT_DIR, '..');
const BENCHMARKS_DIR = join(GAME_DIR, 'benchmarks');

// ---------------------------------------------------------------------------
// Zero-dependency RFC-compliant MsgPack encoder/decoder
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function msgpackEncode(value) {
  const chunks = [];
  const pushByte = b => chunks.push(Uint8Array.of(b));
  const pushBuf = buf => chunks.push(buf);

  function writeValue(v) {
    if (v === null || v === undefined) {
      pushByte(0xc0);
      return;
    }
    if (typeof v === 'boolean') {
      pushByte(v ? 0xc3 : 0xc2);
      return;
    }
    if (typeof v === 'number') {
      if (Number.isInteger(v) && Number.isSafeInteger(v)) {
        if (v >= 0) {
          if (v <= 0x7f) {
            pushByte(v);
          } else if (v <= 0xff) {
            pushBuf(Uint8Array.of(0xcc, v));
          } else if (v <= 0xffff) {
            const b = new Uint8Array(3);
            b[0] = 0xcd;
            new DataView(b.buffer).setUint16(1, v, false);
            pushBuf(b);
          } else if (v <= 0xffffffff) {
            const b = new Uint8Array(5);
            b[0] = 0xce;
            new DataView(b.buffer).setUint32(1, v, false);
            pushBuf(b);
          } else {
            const b = new Uint8Array(9);
            b[0] = 0xcf;
            new DataView(b.buffer).setBigUint64(1, BigInt(v), false);
            pushBuf(b);
          }
          return;
        }
        if (v >= -32) {
          pushByte(v & 0xff);
        } else if (v >= -128) {
          const b = new Uint8Array(2);
          b[0] = 0xd0;
          new DataView(b.buffer).setInt8(1, v);
          pushBuf(b);
        } else if (v >= -32768) {
          const b = new Uint8Array(3);
          b[0] = 0xd1;
          new DataView(b.buffer).setInt16(1, v, false);
          pushBuf(b);
        } else if (v >= -2147483648) {
          const b = new Uint8Array(5);
          b[0] = 0xd2;
          new DataView(b.buffer).setInt32(1, v, false);
          pushBuf(b);
        } else {
          const b = new Uint8Array(9);
          b[0] = 0xd3;
          new DataView(b.buffer).setBigInt64(1, BigInt(v), false);
          pushBuf(b);
        }
        return;
      }
      const b = new Uint8Array(9);
      b[0] = 0xcb;
      new DataView(b.buffer).setFloat64(1, v, false);
      pushBuf(b);
      return;
    }
    if (typeof v === 'string') {
      const bytes = textEncoder.encode(v);
      const len = bytes.length;
      if (len <= 31) {
        pushByte(0xa0 | len);
      } else if (len <= 0xff) {
        pushBuf(Uint8Array.of(0xd9, len));
      } else if (len <= 0xffff) {
        const b = new Uint8Array(3);
        b[0] = 0xda;
        new DataView(b.buffer).setUint16(1, len, false);
        pushBuf(b);
      } else {
        const b = new Uint8Array(5);
        b[0] = 0xdb;
        new DataView(b.buffer).setUint32(1, len, false);
        pushBuf(b);
      }
      pushBuf(bytes);
      return;
    }
    if (v instanceof Uint8Array) {
      const len = v.length;
      if (len <= 0xff) {
        pushBuf(Uint8Array.of(0xc4, len));
      } else if (len <= 0xffff) {
        const b = new Uint8Array(3);
        b[0] = 0xc5;
        new DataView(b.buffer).setUint16(1, len, false);
        pushBuf(b);
      } else {
        const b = new Uint8Array(5);
        b[0] = 0xc6;
        new DataView(b.buffer).setUint32(1, len, false);
        pushBuf(b);
      }
      pushBuf(v);
      return;
    }
    if (Array.isArray(v)) {
      const len = v.length;
      if (len <= 15) {
        pushByte(0x90 | len);
      } else if (len <= 0xffff) {
        const b = new Uint8Array(3);
        b[0] = 0xdc;
        new DataView(b.buffer).setUint16(1, len, false);
        pushBuf(b);
      } else {
        const b = new Uint8Array(5);
        b[0] = 0xdd;
        new DataView(b.buffer).setUint32(1, len, false);
        pushBuf(b);
      }
      for (let i = 0; i < len; i++) {
        writeValue(v[i]);
      }
      return;
    }
    if (typeof v === 'object') {
      const entries = Object.entries(v).filter(([, val]) => val !== undefined);
      const len = entries.length;
      if (len <= 15) {
        pushByte(0x80 | len);
      } else if (len <= 0xffff) {
        const b = new Uint8Array(3);
        b[0] = 0xde;
        new DataView(b.buffer).setUint16(1, len, false);
        pushBuf(b);
      } else {
        const b = new Uint8Array(5);
        b[0] = 0xdf;
        new DataView(b.buffer).setUint32(1, len, false);
        pushBuf(b);
      }
      for (let i = 0; i < len; i++) {
        writeValue(entries[i][0]);
        writeValue(entries[i][1]);
      }
      return;
    }
    throw new TypeError(`Unsupported MsgPack value type: ${typeof v}`);
  }

  writeValue(value);
  let total = 0;
  for (const c of chunks) {
    total += c.length;
  }
  const out = Buffer.allocUnsafe(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export function msgpackDecode(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  function readValue() {
    if (offset >= bytes.length) {
      throw new RangeError('Unexpected end of MsgPack buffer');
    }
    const code = bytes[offset++];
    if (code <= 0x7f) {
      return code;
    }
    if (code >= 0xe0) {
      return code - 256;
    }
    if (code >= 0xa0 && code <= 0xbf) {
      const len = code & 0x1f;
      const str = textDecoder.decode(bytes.subarray(offset, offset + len));
      offset += len;
      return str;
    }
    if (code >= 0x90 && code <= 0x9f) {
      return readArray(code & 0x0f);
    }
    if (code >= 0x80 && code <= 0x8f) {
      return readMap(code & 0x0f);
    }
    switch (code) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: {
        const len = bytes[offset++];
        const bin = bytes.slice(offset, offset + len);
        offset += len;
        return bin;
      }
      case 0xc5: {
        const len = view.getUint16(offset, false);
        offset += 2;
        const bin = bytes.slice(offset, offset + len);
        offset += len;
        return bin;
      }
      case 0xc6: {
        const len = view.getUint32(offset, false);
        offset += 4;
        const bin = bytes.slice(offset, offset + len);
        offset += len;
        return bin;
      }
      case 0xca: {
        const val = view.getFloat32(offset, false);
        offset += 4;
        return val;
      }
      case 0xcb: {
        const val = view.getFloat64(offset, false);
        offset += 8;
        return val;
      }
      case 0xcc: return bytes[offset++];
      case 0xcd: {
        const val = view.getUint16(offset, false);
        offset += 2;
        return val;
      }
      case 0xce: {
        const val = view.getUint32(offset, false);
        offset += 4;
        return val;
      }
      case 0xcf: {
        const val = view.getBigUint64(offset, false);
        offset += 8;
        return Number(val);
      }
      case 0xd0: {
        const val = view.getInt8(offset);
        offset += 1;
        return val;
      }
      case 0xd1: {
        const val = view.getInt16(offset, false);
        offset += 2;
        return val;
      }
      case 0xd2: {
        const val = view.getInt32(offset, false);
        offset += 4;
        return val;
      }
      case 0xd3: {
        const val = view.getBigInt64(offset, false);
        offset += 8;
        return Number(val);
      }
      case 0xd9: {
        const len = bytes[offset++];
        const str = textDecoder.decode(bytes.subarray(offset, offset + len));
        offset += len;
        return str;
      }
      case 0xda: {
        const len = view.getUint16(offset, false);
        offset += 2;
        const str = textDecoder.decode(bytes.subarray(offset, offset + len));
        offset += len;
        return str;
      }
      case 0xdb: {
        const len = view.getUint32(offset, false);
        offset += 4;
        const str = textDecoder.decode(bytes.subarray(offset, offset + len));
        offset += len;
        return str;
      }
      case 0xdc: {
        const len = view.getUint16(offset, false);
        offset += 2;
        return readArray(len);
      }
      case 0xdd: {
        const len = view.getUint32(offset, false);
        offset += 4;
        return readArray(len);
      }
      case 0xde: {
        const len = view.getUint16(offset, false);
        offset += 2;
        return readMap(len);
      }
      case 0xdf: {
        const len = view.getUint32(offset, false);
        offset += 4;
        return readMap(len);
      }
      default:
        throw new Error(`Unsupported MsgPack type byte: 0x${code.toString(16)}`);
    }
  }

  function readArray(len) {
    const arr = new Array(len);
    for (let i = 0; i < len; i++) {
      arr[i] = readValue();
    }
    return arr;
  }

  function readMap(len) {
    const obj = {};
    for (let i = 0; i < len; i++) {
      const k = readValue();
      obj[k] = readValue();
    }
    return obj;
  }

  const result = readValue();
  if (offset !== bytes.length) {
    throw new Error(`Trailing MsgPack bytes: consumed ${offset} of ${bytes.length}`);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Hashing & Statistics helpers
// ---------------------------------------------------------------------------

export function sha256Bytes(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function computeStats(values) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('computeStats requires a non-empty array');
  }
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const rank = p => sorted[Math.min(n - 1, Math.max(0, Math.ceil(n * p) - 1))];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += sorted[i];
  }
  return {
    samples: n,
    avg: sum / n,
    p50: rank(0.5),
    p95: rank(0.95),
    p99: rank(0.99),
    min: sorted[0],
    max: sorted[n - 1]
  };
}

function canonicalFrameForDigest(frame) {
  const clone = structuredClone(frame);
  clone.generation = 0;
  return clone;
}

// ---------------------------------------------------------------------------
// Worker IPC client (length-prefixed MsgPack over stdio)
// ---------------------------------------------------------------------------

export function createWorkerClient(workerPath, options = {}) {
  const { measureRss = false } = options;
  let command = resolve(workerPath);
  let args = [];
  if (measureRss && process.platform === 'darwin') {
    command = '/usr/bin/time';
    args = ['-l', resolve(workerPath)];
  } else if (measureRss && process.platform === 'linux') {
    command = '/usr/bin/time';
    args = ['-v', resolve(workerPath)];
  }

  const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  const pending = [];
  let received = Buffer.alloc(0);
  let stderrOutput = '';
  let sequence = 0;
  let closed = false;

  const exitPromise = new Promise((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('close', code => {
      closed = true;
      while (pending.length > 0) {
        const entry = pending.shift();
        entry.reject(new Error(`game-worker exited unexpectedly with code ${code}: ${stderrOutput}`));
      }
      resolveExit({ code, stderr: stderrOutput });
    });
  });

  child.stderr.on('data', chunk => {
    stderrOutput += chunk.toString('utf8');
  });

  child.stdout.on('data', chunk => {
    received = Buffer.concat([received, chunk]);
    while (received.length >= 4) {
      const length = received.readUInt32BE(0);
      if (received.length < length + 4) {
        break;
      }
      const payload = Buffer.from(received.subarray(4, length + 4));
      received = received.subarray(length + 4);
      const entry = pending.shift();
      if (!entry) {
        continue;
      }
      const decodeStart = performance.now();
      let decoded;
      try {
        decoded = msgpackDecode(payload);
      } catch (err) {
        entry.reject(err);
        continue;
      }
      const decodeMs = performance.now() - decodeStart;
      const roundTripMs = performance.now() - entry.startTime;
      entry.resolve({
        response: decoded,
        metrics: {
          roundTripMs,
          msgpackEncodeMs: entry.encodeMs,
          msgpackDecodeMs: decodeMs,
          requestBytes: entry.requestBytes,
          responseBytes: payload.length
        }
      });
    }
  });

  function send(operation, sessionId, fields = {}) {
    if (closed) {
      return Promise.reject(new Error('Worker already closed'));
    }
    const req = {
      protocolVersion: 1,
      requestId: `a1-${++sequence}`,
      operation,
      ...(sessionId ? { sessionId } : {}),
      ...fields
    };
    return new Promise((resolveReq, rejectReq) => {
      const encodeStart = performance.now();
      const payload = msgpackEncode(req);
      const encodeMs = performance.now() - encodeStart;
      const header = Buffer.allocUnsafe(4);
      header.writeUInt32BE(payload.length, 0);
      const startTime = performance.now();
      pending.push({
        resolve: resolveReq,
        reject: rejectReq,
        startTime,
        encodeMs,
        requestBytes: payload.length
      });
      child.stdin.write(Buffer.concat([header, payload]));
    });
  }

  async function close() {
    if (!closed) {
      child.stdin.end();
    }
    const { code, stderr } = await exitPromise;
    let peakRssBytes = null;
    if (measureRss && process.platform === 'darwin') {
      const m = stderr.match(/(\d+)\s+maximum resident set size/i);
      if (m) {
        peakRssBytes = Number(m[1]);
      }
    } else if (measureRss && process.platform === 'linux') {
      const m = stderr.match(/Maximum resident set size \(kbytes\):\s*(\d+)/i);
      if (m) {
        peakRssBytes = Number(m[1]) * 1024;
      }
    }
    if (code !== 0) {
      throw new Error(`game-worker exited with code ${code}: ${stderr}`);
    }
    return { exitCode: code, peakRssBytes, stderr };
  }

  return { send, close };
}

// ---------------------------------------------------------------------------
// Helpers: CMake metadata, game-bench runner, unsupported interaction registry
// ---------------------------------------------------------------------------

async function fileExists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

async function readBuildMetadata(buildDir) {
  if (!buildDir) {
    return {
      configuration: 'unknown',
      compiler: 'unknown',
      cxxFlags: null,
      sanitizers: null,
      buildPlayer: null,
      buildEditor: null
    };
  }
  const cachePath = join(buildDir, 'CMakeCache.txt');
  if (!(await fileExists(cachePath))) {
    return {
      configuration: 'unknown',
      compiler: 'unknown',
      cxxFlags: null,
      sanitizers: null,
      buildPlayer: null,
      buildEditor: null
    };
  }
  const text = await readFile(cachePath, 'utf8');
  const readKey = key => {
    const match = text.match(new RegExp(`^${key}:[^=]*=(.*)$`, 'm'));
    return match ? match[1].trim() : null;
  };
  return {
    configuration: readKey('CMAKE_BUILD_TYPE') || 'unknown',
    compiler: readKey('CMAKE_CXX_COMPILER') || 'unknown',
    cxxFlags: readKey('CMAKE_CXX_FLAGS_RELWITHDEBINFO') || readKey('CMAKE_CXX_FLAGS') || '',
    sanitizers: readKey('GAME_SANITIZERS') || 'OFF',
    buildPlayer: readKey('GAME_BUILD_PLAYER') || 'OFF',
    buildEditor: readKey('GAME_BUILD_EDITOR') || 'OFF'
  };
}

function runGameBench(benchPath, documentPath, ticks, warmup) {
  return new Promise((resolveBench, rejectBench) => {
    const child = spawn(
      resolve(benchPath),
      [resolve(documentPath), '--ticks', String(ticks), '--warmup', String(warmup)],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.once('error', rejectBench);
    child.once('close', code => {
      if (code !== 0) {
        rejectBench(new Error(`game-bench exited ${code}: ${stderr}`));
        return;
      }
      try {
        resolveBench(JSON.parse(stdout));
      } catch (err) {
        rejectBench(new Error(`Failed to parse game-bench JSON: ${err.message}`));
      }
    });
  });
}

export const UNSUPPORTED_BASELINE_INTERACTIONS = [
  {
    id: 'independent_4_player_inputs',
    dimension: '3d',
    targetMilestone: 'A4',
    currentBehavior: 'Session::stepTyped accepts one TickInput and broadcasts move/jump edges identically to all 4 character entities (player_1..player_4).',
    requiredContract: 'Per-player roster keyed by PlayerId with independent movement, look, jump edge, and action edge histories.'
  },
  {
    id: 'independent_2d_player_inputs',
    dimension: '2d',
    targetMilestone: 'A4',
    currentBehavior: 'Session::stepTyped broadcasts a single 2D input.move to every body2d entity unless overridden by a script move command.',
    requiredContract: 'Independent per-player 2D character movement routing by player ownership.'
  },
  {
    id: 'per_player_cameras_and_hud',
    dimension: 'both',
    targetMilestone: 'A4',
    currentBehavior: 'Only one firstPerson camera (player_1) and one shared HUD array exist per Session.',
    requiredContract: 'Per-viewer camera state and private per-player HUD separated from shared simulation state.'
  },
  {
    id: 'multiplayer_roster_and_spawn_slots',
    dimension: 'both',
    targetMilestone: 'A4',
    currentBehavior: 'Spawn markers (spawn_p1..spawn_p4) are non-colliding entities with ad-hoc props metadata; no schema-validated playerSpawn slot or reconnect grace window exists.',
    requiredContract: 'Schema-validated playerSpawn slots, match roster, join/leave/resume lifecycle, and 30s reconnect grace window.'
  },
  {
    id: 'reusable_physics_materials_friction_restitution',
    dimension: '3d',
    targetMilestone: 'A8',
    currentBehavior: 'Bodies use Jolt defaults; v4 schema has no document-level physicsMaterials or per-body friction/restitution fields.',
    requiredContract: 'Document-level reusable physicsMaterials with validated friction, restitution, and damping referenced by bodies.'
  },
  {
    id: 'per_body_damping_angular_velocity_ccd',
    dimension: '3d',
    targetMilestone: 'A8',
    currentBehavior: 'v4 nativeGameBody exposes only type, mass, and linear velocity.',
    requiredContract: 'Per-body linearDamping, angularDamping, density, angularVelocity, and opt-in CCD.'
  },
  {
    id: 'hinge_constraints_and_angular_limits',
    dimension: '3d',
    targetMilestone: 'A8',
    currentBehavior: 'door_leaf is a kinematic placeholder box annotated via props; no Jolt hinge constraint or angular limits exist in v4.',
    requiredContract: 'Scene-level hinge joints with body-local anchors/axes, angular limits, and rollback-safe constraint lifecycle.'
  },
  {
    id: 'character_motor_and_platform_velocity_inheritance',
    dimension: '3d',
    targetMilestone: 'A8',
    currentBehavior: 'CharacterVirtual applies instant horizontal velocity with no acceleration/braking/airControl or moving platform velocity carry.',
    requiredContract: 'Opt-in shared character motor with acceleration, braking, airControl, slope limits, and platform velocity inheritance.'
  },
  {
    id: 'authoritative_server_network_transport',
    dimension: 'both',
    targetMilestone: 'A5/A6',
    currentBehavior: 'Simulation runs strictly locally via stdio MsgPack worker or in-process Session.',
    requiredContract: 'Headless authoritative C++ match server with versioned binary WebSocket packets, baseline snapshots, and entity deltas.'
  },
  {
    id: 'client_prediction_and_reconciliation',
    dimension: 'both',
    targetMilestone: 'A7',
    currentBehavior: 'No local prediction buffer, server acknowledgement replay, or remote entity interpolation exists.',
    requiredContract: 'Shared movement prediction, bounded replay history, error smoothing, and snapshot interpolation.'
  },
  {
    id: 'binary_browser_frame_transfer',
    dimension: 'both',
    targetMilestone: 'A3',
    currentBehavior: 'Browser WASM bridge serializes and parses full JSON frames every tick.',
    requiredContract: 'Versioned binary frame layout copied into pooled transferable ArrayBuffers.'
  },
  {
    id: 'native_mobile_hosts_ios_android',
    dimension: 'both',
    targetMilestone: 'A2/A9',
    currentBehavior: 'Desktop and headless Linux/macOS targets only; no native ARM64 iOS/Android QRhi host.',
    requiredContract: 'Native ARM64 iOS/iPadOS (Metal) and Android (Vulkan/GLES) hosts sharing portable C++ simulation.'
  }
];

// ---------------------------------------------------------------------------
// Dimension trace runner
// ---------------------------------------------------------------------------

async function measureDimension({
  dimension,
  fixturePath,
  traceEntry,
  workerPath,
  benchPath,
  maxTicks
}) {
  const rawDocBytes = await readFile(fixturePath);
  const document = JSON.parse(rawDocBytes.toString('utf8'));
  const documentDigest = sha256Bytes(rawDocBytes);
  const assetManifestJson = JSON.stringify(document.assets ?? []);
  const assetManifestDigest = sha256Bytes(Buffer.from(assetManifestJson, 'utf8'));

  const ticks = maxTicks ? traceEntry.ticks.slice(0, maxTicks) : traceEntry.ticks;
  const inputDigest = sha256Bytes(Buffer.from(JSON.stringify(ticks), 'utf8'));
  const seed = traceEntry.seed ?? 42;

  const worker = createWorkerClient(workerPath, { measureRss: true });
  const workerStepIpcMs = [];
  const frameExtractIpcMs = [];
  const simulationDerivedMs = [];
  const msgpackEncodeMs = [];
  const msgpackDecodeMs = [];
  const jsonEncodeMs = [];
  const jsonDecodeMs = [];
  const msgpackRequestBytes = [];
  const msgpackResponseBytes = [];
  const jsonRequestBytes = [];
  const jsonFrameBytes = [];

  let helloResult;
  let finalFrame;
  let midSnapshot;
  const midTickIndex = Math.floor(ticks.length / 2);

  // Physics witness tracking
  let initialSnapshotEntities = null;
  let maxPlayer1Y = -Infinity;
  let minCrateX = Infinity;
  let maxCrateX = -Infinity;
  let minPlatformX = Infinity;
  let maxPlatformX = -Infinity;
  let minSphereX = Infinity;
  let maxSphereX = -Infinity;
  let cameraTargetsSeen = new Set();
  let player2FinalPos = null;
  let player1FinalPos = null;

  try {
    const hello = await worker.send('hello');
    if (hello.response.status !== 'ok') {
      throw new Error(`hello failed: ${JSON.stringify(hello.response)}`);
    }
    helloResult = hello.response.result;

    // Warmup session (10 idle ticks) so Luau/Jolt caches are warm
    const warmupId = `warmup-${dimension}`;
    const openWarmup = await worker.send('open', warmupId, { document });
    if (openWarmup.response.status !== 'ok') {
      throw new Error(`open warmup failed: ${JSON.stringify(openWarmup.response)}`);
    }
    const startWarmup = await worker.send('start', warmupId, { seed });
    if (startWarmup.response.status !== 'ok') {
      throw new Error(`start warmup failed: ${JSON.stringify(startWarmup.response)}`);
    }
    for (let i = 0; i < 10; i++) {
      const r = await worker.send('step', warmupId, { input: ticks[0].input });
      if (r.response.status !== 'ok') {
        throw new Error(`warmup step failed: ${JSON.stringify(r.response)}`);
      }
    }
    await worker.send('close', warmupId);

    // Primary measured session
    const sessionId = `baseline-${dimension}`;
    const opened = await worker.send('open', sessionId, { document });
    if (opened.response.status !== 'ok') {
      throw new Error(`open failed (${dimension}): ${JSON.stringify(opened.response)}`);
    }
    const started = await worker.send('start', sessionId, { seed });
    if (started.response.status !== 'ok') {
      throw new Error(`start failed (${dimension}): ${JSON.stringify(started.response)}`);
    }

    const startFrame = started.response.result;
    initialSnapshotEntities = new Map(startFrame.entities.map(e => [e.id, e]));

    for (let i = 0; i < ticks.length; i++) {
      const tickSpec = ticks[i];
      const stepInput = tickSpec.input;

      // Measure JSON encode cost of the step request
      const stepReqShape = {
        protocolVersion: 1,
        requestId: `json-step-${i}`,
        operation: 'step',
        sessionId,
        input: stepInput
      };
      const jsonEncStart = performance.now();
      const jsonReqStr = JSON.stringify(stepReqShape);
      const reqJsonEncMs = performance.now() - jsonEncStart;

      // Execute actual worker step
      const stepCall = await worker.send('step', sessionId, { input: stepInput });
      if (stepCall.response.status !== 'ok') {
        throw new Error(`step ${i} failed (${dimension}): ${JSON.stringify(stepCall.response)}`);
      }
      const frame = stepCall.response.result;
      finalFrame = frame;

      // Isolate frame extraction + MsgPack IPC cost via read-only `frame` RPC
      const frameCall = await worker.send('frame', sessionId);
      if (frameCall.response.status !== 'ok') {
        throw new Error(`frame ${i} failed (${dimension}): ${JSON.stringify(frameCall.response)}`);
      }

      // Measure JSON encode + decode cost of the returned frame payload
      const frameJsonEncStart = performance.now();
      const jsonFrameStr = JSON.stringify(frame);
      const frameJsonEncMs = performance.now() - frameJsonEncStart;

      const frameJsonDecStart = performance.now();
      JSON.parse(jsonFrameStr);
      const frameJsonDecMs = performance.now() - frameJsonDecStart;

      workerStepIpcMs.push(stepCall.metrics.roundTripMs);
      frameExtractIpcMs.push(frameCall.metrics.roundTripMs);
      simulationDerivedMs.push(Math.max(0, stepCall.metrics.roundTripMs - frameCall.metrics.roundTripMs));
      msgpackEncodeMs.push(stepCall.metrics.msgpackEncodeMs);
      msgpackDecodeMs.push(stepCall.metrics.msgpackDecodeMs);
      jsonEncodeMs.push(reqJsonEncMs + frameJsonEncMs);
      jsonDecodeMs.push(frameJsonDecMs);
      msgpackRequestBytes.push(stepCall.metrics.requestBytes);
      msgpackResponseBytes.push(stepCall.metrics.responseBytes);
      jsonRequestBytes.push(Buffer.byteLength(jsonReqStr, 'utf8'));
      jsonFrameBytes.push(Buffer.byteLength(jsonFrameStr, 'utf8'));

      // Track physics witnesses
      for (const entity of frame.entities) {
        if (dimension === '3d') {
          const pos = entity.transform?.position;
          if (!pos) continue;
          if (entity.id === 'player_1') {
            maxPlayer1Y = Math.max(maxPlayer1Y, pos[1]);
            player1FinalPos = pos;
          } else if (entity.id === 'player_2') {
            player2FinalPos = pos;
          } else if (entity.id === 'crate') {
            minCrateX = Math.min(minCrateX, pos[0]);
            maxCrateX = Math.max(maxCrateX, pos[0]);
          } else if (entity.id === 'moving_platform') {
            minPlatformX = Math.min(minPlatformX, pos[0]);
            maxPlatformX = Math.max(maxPlatformX, pos[0]);
          } else if (entity.id === 'sphere') {
            minSphereX = Math.min(minSphereX, pos[0]);
            maxSphereX = Math.max(maxSphereX, pos[0]);
          }
        } else {
          const t = entity.transform;
          if (!t) continue;
          if (entity.id === 'player_1') {
            maxPlayer1Y = Math.max(maxPlayer1Y, t.y);
            player1FinalPos = { x: t.x, y: t.y };
          } else if (entity.id === 'player_2') {
            player2FinalPos = { x: t.x, y: t.y };
          } else if (entity.id === 'moving_platform_2d') {
            minPlatformX = Math.min(minPlatformX, t.x);
            maxPlatformX = Math.max(maxPlatformX, t.x);
          }
        }
      }
      if (dimension === '3d' && frame.camera?.target) {
        cameraTargetsSeen.add(frame.camera.target.map(n => Number(n.toFixed(3))).join(','));
      }

      if (i === midTickIndex) {
        const snap = await worker.send('snapshot', sessionId);
        if (snap.response.status !== 'ok') {
          throw new Error(`snapshot failed (${dimension}): ${JSON.stringify(snap.response)}`);
        }
        midSnapshot = snap.response.result;
      }
    }

    const primaryFinalDigest = sha256Bytes(
      Buffer.from(JSON.stringify(canonicalFrameForDigest(finalFrame)), 'utf8')
    );

    // Snapshot restore continuation verification
    const restored = await worker.send('restore', sessionId, { snapshot: midSnapshot });
    if (restored.response.status !== 'ok') {
      throw new Error(`restore failed (${dimension}): ${JSON.stringify(restored.response)}`);
    }
    let resumedFrame = restored.response.result;
    for (let i = midTickIndex + 1; i < ticks.length; i++) {
      const stepCall = await worker.send('step', sessionId, { input: ticks[i].input });
      if (stepCall.response.status !== 'ok') {
        throw new Error(`resumed step ${i} failed (${dimension}): ${JSON.stringify(stepCall.response)}`);
      }
      resumedFrame = stepCall.response.result;
    }
    const resumedFinalDigest = sha256Bytes(
      Buffer.from(JSON.stringify(canonicalFrameForDigest(resumedFrame)), 'utf8')
    );
    const snapshotRestoreVerified = resumedFinalDigest === primaryFinalDigest;
    await worker.send('close', sessionId);

    // Independent fresh-session deterministic replay check
    const replayId = `replay-${dimension}`;
    await worker.send('open', replayId, { document });
    await worker.send('start', replayId, { seed });
    let replayFrame = null;
    for (let i = 0; i < ticks.length; i++) {
      const stepCall = await worker.send('step', replayId, { input: ticks[i].input });
      if (stepCall.response.status !== 'ok') {
        throw new Error(`replay step ${i} failed (${dimension}): ${JSON.stringify(stepCall.response)}`);
      }
      replayFrame = stepCall.response.result;
    }
    const replayFinalDigest = sha256Bytes(
      Buffer.from(JSON.stringify(canonicalFrameForDigest(replayFrame)), 'utf8')
    );
    const deterministicReplayVerified = replayFinalDigest === primaryFinalDigest;
    await worker.send('close', replayId);

    // Scene transition verification trace
    const transitionId = `transition-${dimension}`;
    await worker.send('open', transitionId, { document });
    const transStart = await worker.send('start', transitionId, { seed });
    const scenesVisited = [transStart.response.result.sceneId];
    for (const stepSpec of traceEntry.sceneTransition ?? []) {
      const stepCall = await worker.send('step', transitionId, { input: stepSpec.input });
      if (stepCall.response.status !== 'ok') {
        throw new Error(`transition step failed (${dimension}): ${JSON.stringify(stepCall.response)}`);
      }
      const sc = stepCall.response.result.sceneId;
      if (scenesVisited[scenesVisited.length - 1] !== sc) {
        scenesVisited.push(sc);
      }
    }
    await worker.send('close', transitionId);

    const workerExit = await worker.close();

    // Optional native in-process game-bench sub-phase breakdown
    let nativeBench = null;
    if (benchPath && (await fileExists(benchPath))) {
      nativeBench = await runGameBench(benchPath, fixturePath, ticks.length, 30);
    }

    const initP1 = initialSnapshotEntities.get('player_1');
    const initP2 = initialSnapshotEntities.get('player_2');
    const physicsWitnesses = dimension === '3d'
      ? {
          entityCount: finalFrame.entities.length,
          movingPlatformDeltaX: Number((maxPlatformX - minPlatformX).toFixed(4)),
          crateDeltaX: Number((maxCrateX - minCrateX).toFixed(4)),
          sphereDeltaX: Number((maxSphereX - minSphereX).toFixed(4)),
          player1MaxJumpRiseY: Number((maxPlayer1Y - initP1.transform.position[1]).toFixed(4)),
          cameraTargetsChanged: cameraTargetsSeen.size > 1,
          distinctCameraTargets: cameraTargetsSeen.size,
          player1FinalPosition: player1FinalPos,
          player2FinalPosition: player2FinalPos,
          scenesVisited
        }
      : {
          entityCount: finalFrame.entities.length,
          movingPlatformDeltaX: Number((maxPlatformX - minPlatformX).toFixed(4)),
          player1MaxJumpRiseY: Number((maxPlayer1Y - initP1.transform.y).toFixed(4)),
          player1DisplacementX: Number((player1FinalPos.x - initP1.transform.x).toFixed(4)),
          player2DisplacementX: Number((player2FinalPos.x - initP2.transform.x).toFixed(4)),
          sharedInputBroadcastObserved:
            Math.abs(
              (player1FinalPos.x - initP1.transform.x) -
              (player2FinalPos.x - initP2.transform.x)
            ) < 1e-3,
          scenesVisited
        };

    return {
      dimension,
      fixture: traceEntry.fixture,
      schemaVersion: document.schemaVersion,
      seed,
      measuredTicks: ticks.length,
      digests: {
        documentDigest,
        documentBytes: rawDocBytes.length,
        assetCount: (document.assets ?? []).length,
        assetManifestDigest,
        inputDigest,
        finalFrameDigest: primaryFinalDigest
      },
      verification: {
        deterministicReplayVerified,
        snapshotRestoreVerified,
        sceneTransitionVerified: scenesVisited.length >= 3 && scenesVisited[0] === scenesVisited[scenesVisited.length - 1],
        physicsWitnesses
      },
      timingsMs: {
        simulationTick: nativeBench
          ? {
              source: 'game-bench-in-process',
              note: 'Exact C++ Session::stepTyped wall time from game-bench (serial ticks, no IPC). game-bench emits p50/p95/max/mean; p99 is conservatively bounded by maxMs.',
              samples: nativeBench.timings.totalMs.samples,
              avg: nativeBench.timings.totalMs.meanMs,
              p50: nativeBench.timings.totalMs.p50Ms,
              p95: nativeBench.timings.totalMs.p95Ms,
              p99: nativeBench.timings.totalMs.maxMs,
              max: nativeBench.timings.totalMs.maxMs,
              subPhases: {
                physicsMs: nativeBench.timings.physicsMs,
                scriptsMs: nativeBench.timings.scriptsMs,
                commandsMs: nativeBench.timings.commandsMs,
                spatialSyncMs: nativeBench.timings.spatialSyncMs,
                presentationMs: nativeBench.timings.presentationMs,
                checkpointMs: nativeBench.timings.checkpointMs,
                inputMs: nativeBench.timings.inputMs
              }
            }
          : {
              source: 'worker-ipc-derived',
              note: 'Estimated as max(0, workerStepIpcMs - frameExtractIpcMs) because game-bench binary was not provided.',
              ...computeStats(simulationDerivedMs)
            },
        workerStepIpc: computeStats(workerStepIpcMs),
        workerDerivedSimulation: computeStats(simulationDerivedMs),
        frameExtractIpc: computeStats(frameExtractIpcMs),
        jsonEncode: computeStats(jsonEncodeMs),
        jsonDecode: computeStats(jsonDecodeMs),
        msgpackEncode: computeStats(msgpackEncodeMs),
        msgpackDecode: computeStats(msgpackDecodeMs),
        nativeMsgpackEncode: nativeBench ? nativeBench.timings.msgpackEncodeMs : null
      },
      payloadBytes: {
        msgpackRequest: computeStats(msgpackRequestBytes),
        msgpackResponse: computeStats(msgpackResponseBytes),
        jsonRequest: computeStats(jsonRequestBytes),
        jsonFrame: computeStats(jsonFrameBytes)
      },
      memoryBytes: {
        workerPeakRssBytes: workerExit.peakRssBytes,
        nativeBenchPeakRssBytes: nativeBench ? nativeBench.peakRssBytes : null,
        runnerPeakRssBytes: process.resourceUsage().maxRSS * 1024
      },
      hello: helloResult,
      nativeBenchMeta: nativeBench
        ? {
            configuration: nativeBench.configuration,
            openMs: nativeBench.openMs,
            restoreMs: nativeBench.restoreMs,
            reloadRestoreMs: nativeBench.reloadRestoreMs,
            luauExecutionMode: nativeBench.luauExecutionMode,
            replayVerified: nativeBench.replayVerified
          }
        : null
    };
  } catch (err) {
    try {
      await worker.close();
    } catch {
      // Ignore secondary cleanup error.
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Public benchmark entry point
// ---------------------------------------------------------------------------

export async function runBaselineBenchmark(options = {}) {
  const {
    buildDir = null,
    workerPath: explicitWorkerPath = null,
    benchPath: explicitBenchPath = null,
    benchmarksDir = BENCHMARKS_DIR,
    maxTicks = null
  } = options;

  const exe = process.platform === 'win32' ? '.exe' : '';
  const resolvedBuildDir = buildDir ? resolve(buildDir) : null;
  const workerPath = explicitWorkerPath
    ? resolve(explicitWorkerPath)
    : resolvedBuildDir
      ? join(resolvedBuildDir, `game-worker${exe}`)
      : null;

  if (!workerPath || !(await fileExists(workerPath))) {
    throw new Error(`game-worker binary not found: ${workerPath ?? '(none specified)'}`);
  }

  let benchPath = explicitBenchPath ? resolve(explicitBenchPath) : null;
  if (!benchPath && resolvedBuildDir) {
    const candidate = join(resolvedBuildDir, `game-bench${exe}`);
    if (await fileExists(candidate)) {
      benchPath = candidate;
    }
  } else if (!benchPath) {
    const sibling = join(dirname(workerPath), `game-bench${exe}`);
    if (await fileExists(sibling)) {
      benchPath = sibling;
    }
  }

  const tracesPath = join(benchmarksDir, 'multiplayer-traces.json');
  const rawTracesBytes = await readFile(tracesPath);
  const tracesDoc = JSON.parse(rawTracesBytes.toString('utf8'));
  const tracesFileDigest = sha256Bytes(rawTracesBytes);

  const workerBytes = await readFile(workerPath);
  const workerStat = await stat(workerPath);
  const workerBinaryDigest = sha256Bytes(workerBytes);

  let benchBinaryDigest = null;
  let benchBinaryBytes = null;
  if (benchPath && (await fileExists(benchPath))) {
    const benchBytes = await readFile(benchPath);
    benchBinaryDigest = sha256Bytes(benchBytes);
    benchBinaryBytes = benchBytes.length;
  }

  const buildMeta = await readBuildMetadata(resolvedBuildDir ?? dirname(workerPath));

  const results = {};
  for (const dim of ['3d', '2d']) {
    const entry = tracesDoc.traces[dim];
    const fixturePath = join(benchmarksDir, entry.fixture);
    results[dim] = await measureDimension({
      dimension: dim,
      fixturePath,
      traceEntry: entry,
      workerPath,
      benchPath,
      maxTicks
    });
  }

  const hello = results['3d'].hello;
  const peakRssCandidates = [
    results['3d'].memoryBytes.workerPeakRssBytes,
    results['2d'].memoryBytes.workerPeakRssBytes,
    results['3d'].memoryBytes.nativeBenchPeakRssBytes,
    results['2d'].memoryBytes.nativeBenchPeakRssBytes
  ].filter(v => typeof v === 'number' && Number.isFinite(v));

  return {
    schemaVersion: 1,
    milestone: 'A1',
    scope: 'Headless native C++ multiplayer baseline measurements (v4 3D playground and v5 2D arena) using deterministic recorded single-input traces. Establishes pre-multiplayer simulation, frame extraction/IPC, JSON/MsgPack codec, and peak RSS baselines for A2-A11 progression.',
    methodology: {
      referencePriorReport: 'docs/plans/native-game-cpp-browser-bench.json',
      digestMethod: 'SHA-256 of exact UTF-8 fixture/trace bytes; inputDigest hashes UTF-8 JSON.stringify(trace.ticks); assetManifestDigest hashes UTF-8 JSON.stringify(document.assets).',
      percentileMethod: 'Nearest-rank p50/p95/p99 over serial trace ticks after a 10-tick warmup session.',
      simulationTimingMethod: benchPath
        ? 'Primary simulationTick from in-process C++ game-bench (Session::stepTyped steady_clock); workerStepIpc, frameExtractIpc, workerDerivedSimulation, jsonEncode/jsonDecode, and msgpackEncode/msgpackDecode measured per trace tick against game-worker.'
        : 'workerStepIpc, frameExtractIpc, workerDerivedSimulation, jsonEncode/jsonDecode, and msgpackEncode/msgpackDecode measured per trace tick against game-worker.',
      memoryMethod: 'Kernel ru_maxrss of game-worker child process (/usr/bin/time) and game-bench process (getrusage RUSAGE_SELF), plus Node runner process.resourceUsage().maxRSS * 1024.'
    },
    environment: {
      os: platform(),
      osRelease: release(),
      arch: arch(),
      cpuModel: cpus()[0]?.model ?? 'unknown',
      logicalCpus: cpus().length,
      totalMemoryBytes: totalmem(),
      nodeVersion: process.version,
      gpuBackend: 'headless',
      rendererClaim: 'headless simulation only (no GPU rendering budget claimed)'
    },
    build: {
      engine: hello.engine,
      buildIdentity: hello.build,
      schemaVersions: hello.schemaVersions,
      configuration: results['3d'].nativeBenchMeta?.configuration ?? buildMeta.configuration,
      compiler: buildMeta.compiler,
      cxxFlags: buildMeta.cxxFlags,
      sanitizers: buildMeta.sanitizers,
      buildPlayer: buildMeta.buildPlayer,
      buildEditor: buildMeta.buildEditor,
      luauExecutionMode: results['3d'].nativeBenchMeta?.luauExecutionMode ?? 'unknown',
      workerBinaryBytes: workerStat.size,
      workerBinaryDigest,
      benchBinaryBytes,
      benchBinaryDigest
    },
    digests: {
      tracesFile: 'multiplayer-traces.json',
      tracesFileDigest,
      '3d': results['3d'].digests,
      '2d': results['2d'].digests
    },
    summaryPeakRssBytes: {
      maxNativeProcessPeakRssBytes: peakRssCandidates.length > 0 ? Math.max(...peakRssCandidates) : null,
      runnerPeakRssBytes: process.resourceUsage().maxRSS * 1024
    },
    benchmarks: {
      '3d': {
        fixture: results['3d'].fixture,
        schemaVersion: results['3d'].schemaVersion,
        seed: results['3d'].seed,
        measuredTicks: results['3d'].measuredTicks,
        verification: results['3d'].verification,
        timingsMs: results['3d'].timingsMs,
        payloadBytes: results['3d'].payloadBytes,
        memoryBytes: results['3d'].memoryBytes,
        nativeBenchMeta: results['3d'].nativeBenchMeta
      },
      '2d': {
        fixture: results['2d'].fixture,
        schemaVersion: results['2d'].schemaVersion,
        seed: results['2d'].seed,
        measuredTicks: results['2d'].measuredTicks,
        verification: results['2d'].verification,
        timingsMs: results['2d'].timingsMs,
        payloadBytes: results['2d'].payloadBytes,
        memoryBytes: results['2d'].memoryBytes,
        nativeBenchMeta: results['2d'].nativeBenchMeta
      }
    },
    unsupportedInteractions: UNSUPPORTED_BASELINE_INTERACTIONS,
    limitations: [
      'Headless CPU simulation only; GPU rendering and browser WebGL2 transfer are measured in separate browser/device runs.',
      'All 4 3D characters and both 2D characters currently receive the same broadcast TickInput until Milestone A4 separates per-player input state.',
      'Peak RSS is a process high-water mark and does not measure live heap or freed allocations.'
    ]
  };
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--build-dir') {
      opts.buildDir = argv[++i];
    } else if (arg === '--worker') {
      opts.workerPath = argv[++i];
    } else if (arg === '--bench') {
      opts.benchPath = argv[++i];
    } else if (arg === '--out') {
      opts.outPath = argv[++i];
    } else if (arg === '--ticks') {
      opts.maxTicks = Number(argv[++i]);
      if (!Number.isInteger(opts.maxTicks) || opts.maxTicks < 1) {
        throw new Error('--ticks must be a positive integer');
      }
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help || (!opts.buildDir && !opts.workerPath)) {
      console.error(
        'Usage: node native/game/scripts/benchmark-multiplayer-baseline.mjs (--build-dir <dir> | --worker <path>) [--bench <path>] [--ticks <n>] [--out <report.json>]'
      );
      process.exit(opts.help ? 0 : 2);
    }
    const report = await runBaselineBenchmark(opts);
    const serialized = JSON.stringify(report, null, 2) + '\n';
    if (opts.outPath) {
      await writeFile(resolve(opts.outPath), serialized, 'utf8');
      console.error(`Wrote baseline report to ${resolve(opts.outPath)}`);
    } else {
      process.stdout.write(serialized);
    }
  } catch (err) {
    console.error(err instanceof Error ? err.stack || err.message : String(err));
    process.exit(1);
  }
}
