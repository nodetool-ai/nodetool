import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { encode, decode } from '@msgpack/msgpack';

function parseArgs(argv) {
  let workerPath = null;
  let wasmPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--worker' && i + 1 < argv.length) {
      workerPath = argv[++i];
    } else if (arg === '--wasm' && i + 1 < argv.length) {
      wasmPath = argv[++i];
    } else {
      throw new Error(`Unexpected argument: ${arg}. Usage: luau-wasm-parity.mjs --worker <game-worker> --wasm <native-game.mjs>`);
    }
  }
  if (!workerPath || !wasmPath) {
    throw new Error('Usage: luau-wasm-parity.mjs --worker <game-worker> --wasm <native-game.mjs>');
  }
  return { workerPath: resolve(workerPath), wasmPath: resolve(wasmPath) };
}

function createWorkerClient(workerPath, envOverrides) {
  const child = spawn(workerPath, [], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { ...process.env, ...envOverrides },
  });
  const pending = [];
  let received = Buffer.alloc(0);
  child.stdout.on('data', chunk => {
    received = Buffer.concat([received, chunk]);
    while (received.length >= 4 && received.length >= received.readUInt32BE(0) + 4) {
      const length = received.readUInt32BE(0);
      const value = decode(received.subarray(4, length + 4));
      received = received.subarray(length + 4);
      const next = pending.shift();
      if (next) {
        next.resolve(value);
      }
    }
  });
  const exitPromise = new Promise(resolveExit => child.on('exit', (code, signal) => {
    while (pending.length > 0) {
      pending.shift().reject(new Error(`Worker exited unexpectedly (code=${code}, signal=${signal})`));
    }
    resolveExit({ code, signal });
  }));
  return {
    dispatch(request) {
      return new Promise((resolveResponse, rejectResponse) => {
        pending.push({ resolve: resolveResponse, reject: rejectResponse });
        const bytes = encode(request);
        const header = Buffer.alloc(4);
        header.writeUInt32BE(bytes.length);
        child.stdin.write(Buffer.concat([header, bytes]));
      });
    },
    async close() {
      child.stdin.end();
      const { code, signal } = await exitPromise;
      if (code !== 0) {
        throw new Error(`Native worker exited non-zero: code=${code}, signal=${signal}`);
      }
    },
  };
}

async function createWasmClient(wasmPath) {
  const factory = (await import(pathToFileURL(wasmPath).href)).default;
  const wasmBinary = await readFile(resolve(dirname(wasmPath), 'native-game.wasm'));
  const mod = await factory({ wasmBinary });
  const ctx = mod._ng_create();
  if (!ctx) {
    throw new Error('Failed to create WASM native-game context');
  }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return {
    dispatch(request) {
      const bytes = encoder.encode(JSON.stringify(request));
      const ptr = mod._malloc(bytes.length);
      if (!ptr) {
        throw new Error('WASM request allocation failed');
      }
      try {
        mod.HEAPU8.set(bytes, ptr);
        if (mod._ng_dispatch(ctx, ptr, bytes.length) < 0) {
          throw new Error('WASM dispatch returned error');
        }
        const resPtr = mod._ng_response_pointer(ctx);
        const resLen = mod._ng_response_length(ctx);
        return JSON.parse(decoder.decode(mod.HEAPU8.slice(resPtr, resPtr + resLen)));
      } finally {
        mod._free(ptr);
      }
    },
    close() {
      mod._ng_destroy(ctx);
      if (mod._ng_response_length(ctx) !== 0) {
        throw new Error('WASM context survived destruction');
      }
    },
  };
}

let comparedValues = 0;
function assertExactEqual(a, b, label, path = '') {
  comparedValues += 1;
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Object.is(a, b)) {
      throw new Error(`Exact numeric parity mismatch [${label}] at ${path}: ${a} !== ${b}`);
    }
    return;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    if (!Object.is(a, b)) {
      throw new Error(`Exact discrete parity mismatch [${label}] at ${path}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
    }
    return;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    throw new Error(`Shape parity mismatch (array vs object) [${label}] at ${path}`);
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) {
      throw new Error(`Array length parity mismatch [${label}] at ${path}: ${a.length} !== ${b.length}`);
    }
    for (let i = 0; i < a.length; i += 1) {
      assertExactEqual(a[i], b[i], label, `${path}[${i}]`);
    }
    return;
  }
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length || keysA.some((k, idx) => k !== keysB[idx])) {
    throw new Error(`Object keys parity mismatch [${label}] at ${path}: ${JSON.stringify(keysA)} !== ${JSON.stringify(keysB)}`);
  }
  for (const key of keysA) {
    assertExactEqual(a[key], b[key], label, `${path}/${key}`);
  }
}

function stripSessionEphemera(snapshot) {
  const copy = { ...snapshot };
  delete copy.authentication;
  delete copy.build;
  return copy;
}

const luau3dSource = `
return {
  onStart = function(ctx)
    ctx.state.started = true
    ctx.state.steps = 0
    ctx.state.acc = 0
    ctx.state.pulseCount = 0
    ctx.state.beatCount = 0
    ctx.state.eventsSeen = ctx.array()
    ctx.state.meta = ctx.object()
    ctx.state.nullSlot = ctx.null
    after(3, "pulse")
    every(4, "heartbeat")
    log("start3d:" .. ctx.entityId)
  end,
  pulse = function(ctx)
    ctx.state.pulseCount = (ctx.state.pulseCount or 0) + 1
    command({ kind = "score", amount = 7 })
    command({ kind = "save", scope = "progress", slot = "slot1", data = { stage = 1, ok = true } })
    command({ kind = "load", scope = "settings", slot = "slot1" })
  end,
  heartbeat = function(ctx)
    ctx.state.beatCount = (ctx.state.beatCount or 0) + 1
    if ctx.state.beatCount >= 2 then
      cancelTimer("heartbeat")
    end
  end,
  onEvent = function(ctx)
    if ctx.event and ctx.event.name then
      table.insert(ctx.state.eventsSeen, ctx.event.name .. ":" .. tostring(ctx.tick))
    end
  end,
  onFixedUpdate = function(ctx)
    local beacon = ctx.world.get("beacon")
    local bx = beacon and beacon.transform and beacon.transform.position[1] or 0
    local bz = beacon and beacon.transform and beacon.transform.position[3] or 0
    local sum = 0
    for k = 1, 12 do
      sum += math.sqrt(bx * bx + bz * bz + k * 0.5) + (k / 4)
    end
    local r = math.random()
    local ri = math.random(100)
    local rr = math.random(10, 20)
    ctx.state.steps = (ctx.state.steps or 0) + 1
    ctx.state.acc = (ctx.state.acc or 0) + sum + r
    ctx.state.lastRand = { ri, rr }
    ctx.state.keys = ctx.sortedKeys({ z = 1, a = 2, m = 3 })
    if ctx.input and ctx.input.loaded and #ctx.input.loaded > 0 then
      ctx.state.loadedVolume = ctx.input.loaded[1].data.volume
    end
    command({ kind = "setVelocity", velocity = { 0.25, 0, -0.125 } })
    command({ kind = "score", amount = 1 })
    command({ kind = "query", queryId = "groundRay", origin = { 0, 5, 0 }, direction = { 0, -1, 0 }, maxDistance = 10 })
    if ctx.tick == 2 or ctx.tick == 10 then
      command({ kind = "emit", name = "ping3d", data = { tick = ctx.tick, ri = ri } })
    end
  end,
  onUpdate = function(ctx)
    ctx.state.updates = (ctx.state.updates or 0) + 1
  end,
  onLateUpdate = function(ctx)
    ctx.state.late = (ctx.state.late or 0) + 1
    if ctx.tick == 5 then
      log("late3d:5")
    end
  end,
}
`;

const luau2dSource = `
return {
  onStart = function(ctx)
    ctx.state.started = true
    ctx.state.steps = 0
    ctx.state.acc = 0
    ctx.state.pulseCount = 0
    ctx.state.beatCount = 0
    ctx.state.triggers = 0
    ctx.state.eventsSeen = ctx.array()
    ctx.state.meta = ctx.object()
    ctx.state.nullSlot = ctx.null
    after(2, "pulse")
    every(5, "heartbeat")
    log("start2d:" .. ctx.entityId)
  end,
  pulse = function(ctx)
    ctx.state.pulseCount = (ctx.state.pulseCount or 0) + 1
    command({ kind = "score", amount = 3 })
    command({ kind = "save", scope = "progress", slot = "slot2d", data = { cleared = true, coins = 9 } })
    command({ kind = "load", scope = "settings", slot = "slot2d" })
  end,
  heartbeat = function(ctx)
    ctx.state.beatCount = (ctx.state.beatCount or 0) + 1
    if ctx.state.beatCount >= 2 then
      cancelTimer("heartbeat")
    end
  end,
  onTriggerEnter = function(ctx)
    ctx.state.triggers = (ctx.state.triggers or 0) + 1
  end,
  onEvent = function(ctx)
    if ctx.event and ctx.event.name then
      table.insert(ctx.state.eventsSeen, ctx.event.name .. ":" .. tostring(ctx.tick))
    end
  end,
  onFixedUpdate = function(ctx)
    local goal = ctx.world.get("goal")
    local gx = goal and goal.transform and goal.transform.x or 0
    local gy = goal and goal.transform and goal.transform.y or 0
    local sum = 0
    for k = 1, 12 do
      sum += math.sqrt(gx * gx + gy * gy + k * 0.25) - (k / 8)
    end
    local r = math.random()
    local ri = math.random(50)
    local rr = math.random(5, 15)
    ctx.state.steps = (ctx.state.steps or 0) + 1
    ctx.state.acc = (ctx.state.acc or 0) + sum + r
    ctx.state.lastRand = { ri, rr }
    ctx.state.keys = ctx.sortedKeys({ c = 1, a = 2, b = 3 })
    if ctx.input and ctx.input.loaded and #ctx.input.loaded > 0 then
      ctx.state.loadedMute = ctx.input.loaded[1].data.mute
    end
    command({ kind = "setVelocity", velocity = { x = 0.5, y = 0.125 } })
    command({ kind = "score", amount = 2 })
    if ctx.tick == 3 or ctx.tick == 12 then
      command({ kind = "emit", name = "ping2d", data = { tick = ctx.tick, ri = ri } })
    end
  end,
  onUpdate = function(ctx)
    ctx.state.updates = (ctx.state.updates or 0) + 1
  end,
  onLateUpdate = function(ctx)
    ctx.state.late = (ctx.state.late or 0) + 1
    if ctx.tick == 4 then
      log("late2d:4")
    end
  end,
}
`;

const doc3d = {
  engine: 'native-cpp-1',
  schemaVersion: 4,
  dimension: '3d',
  id: 'luau-parity-3d',
  title: 'Luau 3-way 3D parity',
  initialSceneId: 'main',
  scenes: [{
    id: 'main',
    entities: [
      { id: 'floor', body: { type: 'static' }, transform: { position: [0, -0.5, 0] }, collider: { shape: 'box', halfExtents: [20, 0.5, 20] } },
      { id: 'beacon', transform: { position: [3.5, 1.0, -2.25] } },
      { id: 'hero', transform: { position: [0, 1.0, 0] }, body: { type: 'kinematic' }, collider: { shape: 'box', halfExtents: [0.5, 0.5, 0.5] }, behaviors: [{ id: 'drive3d', scriptId: 'luau3d' }] },
    ],
  }],
  scripts: [{ id: 'luau3d', language: 'luau', source: luau3dSource }],
};

const doc2d = {
  engine: 'native-cpp-1',
  schemaVersion: 5,
  dimension: '2d',
  id: 'luau-parity-2d',
  title: 'Luau 3-way 2D parity',
  initialSceneId: 'main',
  gravity: { x: 0, y: 0 },
  scenes: [{
    id: 'main',
    entities: [
      { id: 'goal', transform: { x: 4.5, y: 1.5 } },
      { id: 'zone', transform: { x: 0, y: 0 }, collider2d: { width: 4, height: 4, sensor: true } },
      { id: 'mover', transform: { x: 0, y: 0 }, body2d: { type: 'kinematic' }, collider2d: { width: 0.5, height: 0.5 }, behaviors: [{ id: 'drive2d', scriptId: 'luau2d' }] },
    ],
  }],
  scripts: [{ id: 'luau2d', language: 'luau', source: luau2dSource }],
};

function makeFaultDoc(id, source) {
  return {
    engine: 'native-cpp-1',
    schemaVersion: 5,
    dimension: '2d',
    id,
    title: id,
    initialSceneId: 'main',
    gravity: { x: 0, y: 0 },
    scenes: [{
      id: 'main',
      entities: [
        { id: 'actor', behaviors: [{ id: 'fault', scriptId: 'fault_script', maxTickMs: 1 }] },
      ],
    }],
    scripts: [{ id: 'fault_script', language: 'luau', source }],
  };
}

const { workerPath, wasmPath } = parseArgs(process.argv.slice(2));
const nativeInterp = createWorkerClient(workerPath, { NODETOOL_LUAU_CODEGEN: '0' });
const nativeCodeGen = createWorkerClient(workerPath, { NODETOOL_LUAU_CODEGEN: '1' });
const wasmInterp = await createWasmClient(wasmPath);

let seq = 0;
const makeReq = (operation, sessionId, fields = {}) => ({
  protocolVersion: 1,
  requestId: `luau-p3-${++seq}`,
  operation,
  ...(sessionId ? { sessionId } : {}),
  ...fields,
});

async function dispatchAll(req, label) {
  const [resInterp, resCodeGen, resWasm] = await Promise.all([
    nativeInterp.dispatch(req),
    nativeCodeGen.dispatch(req),
    Promise.resolve(wasmInterp.dispatch(req)),
  ]);
  assertExactEqual(resInterp, resCodeGen, `${label} (native-interp vs native-codegen)`);
  assertExactEqual(resInterp, resWasm, `${label} (native-interp vs wasm-interp)`);
  return resInterp;
}

async function dispatchOk(req, label) {
  const res = await dispatchAll(req, label);
  if (res.status !== 'ok') {
    throw new Error(`Expected ok for ${label}, got ${JSON.stringify(res)}`);
  }
  return res.result;
}

const summary = {
  hosts: ['native-interp', 'native-codegen', 'wasm-interp'],
  dimensions: ['3d', '2d'],
  numericTolerance: 0,
  coverage: {},
  faultParity: {},
};

try {
  // 1. 3D and 2D 25-tick + snapshot/restore + 5-tick tagged-Luau traces
  for (const doc of [doc3d, doc2d]) {
    const dim = doc.dimension;
    const sid = `parity-${dim}`;
    await dispatchOk(makeReq('open', sid, { document: doc }), `${dim}:open`);
    await dispatchOk(makeReq('start', sid, { seed: 2026 }), `${dim}:start`);

    let totalEvents = 0;
    let totalQueries = 0;
    let totalHostRequests = 0;
    let totalLogs = 0;

    for (let tick = 0; tick < 25; tick += 1) {
      const input = dim === '3d'
        ? {
            move: [tick < 10 ? 0.5 : 0, 0, 0],
            ...(tick === 5 ? { loaded: [{ scope: 'settings', slot: 'slot1', data: { volume: 0.75 } }] } : {}),
          }
        : {
            move: { x: tick < 10 ? 0.5 : 0, y: 0 },
            ...(tick === 5 ? { loaded: [{ scope: 'settings', slot: 'slot2d', data: { mute: false } }] } : {}),
          };
      const frame = await dispatchOk(makeReq('step', sid, { input }), `${dim}:step:${tick}`);
      totalEvents += frame.events.length;
      totalQueries += frame.queryResults.length;
      totalHostRequests += frame.hostRequests.length;
      totalLogs += frame.logs.length;
    }

    // Snapshot comparison across all 3 hosts (excluding per-session HMAC key & build string)
    const [snapInterp, snapCodeGen, snapWasm] = await Promise.all([
      nativeInterp.dispatch(makeReq('snapshot', sid)),
      nativeCodeGen.dispatch(makeReq('snapshot', sid)),
      Promise.resolve(wasmInterp.dispatch(makeReq('snapshot', sid))),
    ]);
    if (snapInterp.status !== 'ok' || snapCodeGen.status !== 'ok' || snapWasm.status !== 'ok') {
      throw new Error(`Snapshot failed for ${dim}`);
    }
    assertExactEqual(stripSessionEphemera(snapInterp.result), stripSessionEphemera(snapCodeGen.result), `${dim}:snapshot (interp vs codegen)`);
    assertExactEqual(stripSessionEphemera(snapInterp.result), stripSessionEphemera(snapWasm.result), `${dim}:snapshot (interp vs wasm)`);

    // Restore each host with its own signed snapshot, then step 5 more ticks and assert exact equality
    const restoreReqId = `luau-p3-${++seq}`;
    const [rstInterp, rstCodeGen, rstWasm] = await Promise.all([
      nativeInterp.dispatch({ protocolVersion: 1, requestId: restoreReqId, operation: 'restore', sessionId: sid, snapshot: snapInterp.result }),
      nativeCodeGen.dispatch({ protocolVersion: 1, requestId: restoreReqId, operation: 'restore', sessionId: sid, snapshot: snapCodeGen.result }),
      Promise.resolve(wasmInterp.dispatch({ protocolVersion: 1, requestId: restoreReqId, operation: 'restore', sessionId: sid, snapshot: snapWasm.result })),
    ]);
    assertExactEqual(rstInterp, rstCodeGen, `${dim}:restore (interp vs codegen)`);
    assertExactEqual(rstInterp, rstWasm, `${dim}:restore (interp vs wasm)`);

    for (let tick = 25; tick < 30; tick += 1) {
      const frame = await dispatchOk(makeReq('step', sid), `${dim}:post-restore-step:${tick}`);
      totalEvents += frame.events.length;
      totalQueries += frame.queryResults.length;
      totalHostRequests += frame.hostRequests.length;
      totalLogs += frame.logs.length;
    }

    // Verify rich semantic coverage actually occurred
    const stateMap = snapInterp.result.states;
    const entityState = Object.values(stateMap)[0];
    if (!entityState || entityState.steps !== 25 || entityState.updates !== 25 || entityState.late !== 25) {
      throw new Error(`Unexpected hook counts for ${dim}: ${JSON.stringify(entityState)}`);
    }
    if (entityState.pulseCount !== 1 || entityState.beatCount !== 2) {
      throw new Error(`Unexpected timer counts for ${dim}: ${JSON.stringify(entityState)}`);
    }
    if (totalEvents === 0 || totalHostRequests !== 2 || totalLogs === 0 || (dim === '3d' && totalQueries === 0)) {
      throw new Error(`Insufficient semantic coverage for ${dim}: events=${totalEvents} queries=${totalQueries} hostRequests=${totalHostRequests} logs=${totalLogs}`);
    }
    if (dim === '3d' && entityState.loadedVolume !== 0.75) {
      throw new Error(`3D loaded replay not retained in Luau state: ${JSON.stringify(entityState)}`);
    }
    if (dim === '2d' && (entityState.loadedMute !== false || entityState.triggers < 1)) {
      throw new Error(`2D loaded/trigger replay missing in Luau state: ${JSON.stringify(entityState)}`);
    }

    summary.coverage[dim] = {
      steps: 30,
      events: totalEvents,
      queries: totalQueries,
      hostRequests: totalHostRequests,
      logs: totalLogs,
      pulseCount: entityState.pulseCount,
      beatCount: entityState.beatCount,
    };

    await dispatchOk(makeReq('close', sid), `${dim}:close`);
  }

  // 2. Fault & security boundary 3-way exact parity
  const faultCases = [
    {
      name: 'script_limit_pcall_loop',
      expectedCode: 'SCRIPT_LIMIT',
      source: 'return function() pcall(function() local x = 0 while true do x += 1 end end) end',
    },
    {
      name: 'resource_limit_pcall_save_size',
      expectedCode: 'resource_limit',
      source: "return function() pcall(function() command({ kind = 'save', slot = 'bad', data = { big = string.rep('x', 17000) } }) end) end",
    },
    {
      name: 'resource_limit_pcall_save_key',
      expectedCode: 'resource_limit',
      source: "return function() pcall(function() command({ kind = 'save', slot = 'bad', data = { constructor = 1 } }) end) end",
    },
    {
      name: 'script_error_runtime',
      expectedCode: 'SCRIPT_ERROR',
      source: "return function() error('parity-boom') end",
    },
  ];

  for (const fc of faultCases) {
    const sid = `fault-${fc.name}`;
    const doc = makeFaultDoc(sid, fc.source);
    await dispatchOk(makeReq('open', sid, { document: doc }), `${fc.name}:open`);
    await dispatchOk(makeReq('start', sid, { seed: 7 }), `${fc.name}:start`);
    const errRes = await dispatchAll(makeReq('step', sid), `${fc.name}:step`);
    if (errRes.status !== 'error' || errRes.error?.code !== fc.expectedCode) {
      throw new Error(`Fault case ${fc.name} expected error code ${fc.expectedCode}, got ${JSON.stringify(errRes)}`);
    }
    summary.faultParity[fc.name] = errRes.error.code;
    await dispatchOk(makeReq('close', sid), `${fc.name}:close`);
  }

  // 3. Post-fault recovery verification across all 3 hosts
  await dispatchOk(makeReq('open', 'recovery-2d', { document: doc2d }), 'recovery:open');
  await dispatchOk(makeReq('start', 'recovery-2d', { seed: 99 }), 'recovery:start');
  await dispatchOk(makeReq('step', 'recovery-2d'), 'recovery:step');
  await dispatchOk(makeReq('close', 'recovery-2d'), 'recovery:close');

  summary.comparedValues = comparedValues;
  console.log(JSON.stringify(summary));
} finally {
  wasmInterp.close();
  await Promise.all([nativeInterp.close(), nativeCodeGen.close()]);
}
