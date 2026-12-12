import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  computeStats,
  msgpackDecode,
  msgpackEncode,
  runBaselineBenchmark,
  sha256Bytes
} from '../../../scripts/benchmark-multiplayer-baseline.mjs';

const execFileAsync = promisify(execFile);
const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const GAME_DIR = resolve(TEST_DIR, '../../..');
const BENCHMARKS_DIR = join(GAME_DIR, 'benchmarks');
const SCRIPT_PATH = join(GAME_DIR, 'scripts/benchmark-multiplayer-baseline.mjs');

const playgroundPath = join(BENCHMARKS_DIR, 'multiplayer-playground.json');
const arena2dPath = join(BENCHMARKS_DIR, 'multiplayer-2d.json');
const tracesPath = join(BENCHMARKS_DIR, 'multiplayer-traces.json');
const reportPath = join(BENCHMARKS_DIR, 'multiplayer-baseline-report.json');

const [rawPlayground, rawArena2d, rawTraces, rawReport] = await Promise.all([
  readFile(playgroundPath),
  readFile(arena2dPath),
  readFile(tracesPath),
  readFile(reportPath)
]);

const playground = JSON.parse(rawPlayground.toString('utf8'));
const arena2d = JSON.parse(rawArena2d.toString('utf8'));
const traces = JSON.parse(rawTraces.toString('utf8'));
const report = JSON.parse(rawReport.toString('utf8'));

async function findWorkerBinary() {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    process.env.NATIVE_GAME_WORKER,
    process.env.NATIVE_GAME_BUILD_DIR
      ? join(process.env.NATIVE_GAME_BUILD_DIR, `game-worker${exe}`)
      : null,
    join(GAME_DIR, `build-a1/game-worker${exe}`),
    join(GAME_DIR, `build/game-worker${exe}`),
    join(GAME_DIR, `build-player/game-worker${exe}`)
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return resolve(candidate);
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

test('3D playground fixture conforms to v4 schema and includes required baseline entities', () => {
  assert.equal(playground.schemaVersion, 4);
  assert.equal(playground.engine, 'native-cpp-1');
  assert.equal(playground.dimension, '3d');
  assert.equal(playground.initialSceneId, 'playground');
  assert.ok(Array.isArray(playground.scenes) && playground.scenes.length >= 2);
  assert.ok(playground.scenes.some(s => s.id === 'playground_b'), 'secondary scene required');
  assert.equal(playground.camera?.kind, 'firstPerson');
  assert.ok(Array.isArray(playground.hud) && playground.hud.length >= 2);

  const primary = playground.scenes.find(s => s.id === 'playground');
  const byId = new Map(primary.entities.map(e => [e.id, e]));

  for (const id of [
    'floor',
    'ramp',
    'moving_platform',
    'crate',
    'sphere',
    'door_frame',
    'door_leaf',
    'spawn_p1',
    'spawn_p2',
    'spawn_p3',
    'spawn_p4',
    'player_1',
    'player_2',
    'player_3',
    'player_4'
  ]) {
    assert.ok(byId.has(id), `Missing required 3D entity: ${id}`);
  }

  assert.equal(byId.get('moving_platform').body?.type, 'kinematic');
  assert.ok(byId.get('moving_platform').behaviors?.length >= 1, 'moving_platform needs Luau script');
  assert.equal(byId.get('crate').body?.type, 'dynamic');
  assert.equal(byId.get('crate').collider?.shape, 'box');
  assert.equal(byId.get('sphere').body?.type, 'dynamic');
  assert.equal(byId.get('sphere').collider?.shape, 'sphere');
  assert.equal(byId.get('door_leaf').props?.placeholderFor, 'hinge_joint');
  assert.ok(playground.scripts.every(s => s.language === 'luau'));

  // Ramp quaternion must be normalized
  const rot = byId.get('ramp').transform.rotation;
  const norm = Math.hypot(...rot);
  assert.ok(Math.abs(norm - 1) < 1e-4, `Ramp rotation quaternion not normalized: ${norm}`);
});

test('2D multiplayer baseline fixture conforms to v5 schema with two characters', () => {
  assert.equal(arena2d.schemaVersion, 5);
  assert.equal(arena2d.engine, 'native-cpp-1');
  assert.equal(arena2d.dimension, '2d');
  assert.equal(arena2d.initialSceneId, 'arena');
  assert.ok(Array.isArray(arena2d.scenes) && arena2d.scenes.length >= 2);
  assert.ok(arena2d.scenes.some(s => s.id === 'arena_b'), 'secondary 2D scene required');

  const primary = arena2d.scenes.find(s => s.id === 'arena');
  const byId = new Map(primary.entities.map(e => [e.id, e]));
  for (const id of [
    'floor_2d',
    'moving_platform_2d',
    'spawn_p1',
    'spawn_p2',
    'player_1',
    'player_2'
  ]) {
    assert.ok(byId.has(id), `Missing required 2D entity: ${id}`);
  }
  assert.equal(byId.get('player_1').body2d?.type, 'kinematic');
  assert.equal(byId.get('player_2').body2d?.type, 'kinematic');
  assert.ok(arena2d.scripts.every(s => s.language === 'luau'));
});

test('recorded input traces cover simultaneous movement, opposing turns, jump edges, idle periods, and transitions', () => {
  assert.equal(traces.schemaVersion, 1);
  assert.equal(traces.tickRate, 60);
  const phaseKinds = new Set(traces.phases.map(p => p.kind));
  for (const required of [
    'simultaneous_movement',
    'opposing_turns',
    'jump_edges',
    'idle_periods'
  ]) {
    assert.ok(phaseKinds.has(required), `Missing required phase kind: ${required}`);
  }

  for (const dim of ['3d', '2d']) {
    const entry = traces.traces[dim];
    assert.ok(entry, `Missing trace for ${dim}`);
    assert.equal(entry.dimension, dim);
    assert.ok(entry.ticks.length >= 120, `Expected >=120 trace ticks for ${dim}`);
    assert.ok(entry.sceneTransition.length >= 12, `Expected sceneTransition trace for ${dim}`);

    let jumpRisingEdges = 0;
    let jumpHeldTicks = 0;
    let idleTicks = 0;
    let posTurn = false;
    let negTurn = false;
    let prevJump = false;

    for (let i = 0; i < entry.ticks.length; i++) {
      const item = entry.ticks[i];
      assert.equal(item.tick, i, `Non-monotonic tick index in ${dim} trace`);
      const { move, jump, look } = item.input;
      assert.equal(typeof jump, 'boolean');

      if (jump && !prevJump) {
        jumpRisingEdges++;
      } else if (jump && prevJump) {
        jumpHeldTicks++;
      }
      prevJump = jump;

      if (dim === '3d') {
        assert.ok(Array.isArray(move) && move.length === 3 && move.every(Number.isFinite));
        assert.ok(look && Number.isFinite(look.x) && Number.isFinite(look.y));
        if (move[0] === 0 && move[1] === 0 && move[2] === 0 && !jump && look.x === 0 && look.y === 0) {
          idleTicks++;
        }
        if (item.phase === 'opposing_turns') {
          if (look.x > 0) posTurn = true;
          if (look.x < 0) negTurn = true;
        }
      } else {
        assert.ok(move && !Array.isArray(move) && Number.isFinite(move.x) && Number.isFinite(move.y));
        if (move.x === 0 && move.y === 0 && !jump) {
          idleTicks++;
        }
        if (item.phase === 'opposing_turns') {
          if (move.x > 0) posTurn = true;
          if (move.x < 0) negTurn = true;
        }
      }
    }

    assert.ok(jumpRisingEdges >= 2, `${dim} trace must test multiple jump rising edges`);
    assert.ok(jumpHeldTicks >= 2, `${dim} trace must test held jump suppression`);
    assert.ok(idleTicks >= 20, `${dim} trace must include idle periods`);
    assert.ok(posTurn && negTurn, `${dim} trace must include opposing turns`);
  }
});

test('MsgPack codec and percentile helper round-trip accurately', () => {
  const sample = {
    protocolVersion: 1,
    negative: -42,
    largeNeg: -100000,
    largePos: 1000000,
    floatVal: 3.141592653589793,
    flags: [true, false, null],
    nested: { text: 'hello multiplayer playground', emptyArr: [], emptyObj: {} }
  };
  const encoded = msgpackEncode(sample);
  const decoded = msgpackDecode(encoded);
  assert.deepEqual(decoded, sample);

  const s = computeStats([10, 2, 8, 4, 6, 1, 9, 3, 7, 5]);
  assert.equal(s.samples, 10);
  assert.equal(s.min, 1);
  assert.equal(s.max, 10);
  assert.equal(s.avg, 5.5);
  assert.equal(s.p50, 5);
  assert.equal(s.p95, 10);
  assert.equal(s.p99, 10);
});

test('checked-in baseline report pins exact fixture/trace digests and required metrics', () => {
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.milestone, 'A1');
  assert.equal(report.digests.tracesFileDigest, sha256Bytes(rawTraces));
  assert.equal(report.digests['3d'].documentDigest, sha256Bytes(rawPlayground));
  assert.equal(report.digests['2d'].documentDigest, sha256Bytes(rawArena2d));
  assert.equal(
    report.digests['3d'].inputDigest,
    sha256Bytes(Buffer.from(JSON.stringify(traces.traces['3d'].ticks), 'utf8'))
  );
  assert.equal(
    report.digests['2d'].inputDigest,
    sha256Bytes(Buffer.from(JSON.stringify(traces.traces['2d'].ticks), 'utf8'))
  );

  // Environment and build metadata
  assert.ok(typeof report.environment.os === 'string' && report.environment.os.length > 0);
  assert.ok(typeof report.environment.arch === 'string' && report.environment.arch.length > 0);
  assert.ok(typeof report.environment.nodeVersion === 'string');
  assert.equal(report.environment.gpuBackend, 'headless');
  assert.equal(report.build.engine, 'native-cpp-1');
  assert.ok(typeof report.build.configuration === 'string');

  // Unsupported baseline interactions must explicitly track A4/A8/A9 gaps
  const unsupportedIds = new Set(report.unsupportedInteractions.map(u => u.id));
  for (const id of [
    'independent_4_player_inputs',
    'per_player_cameras_and_hud',
    'reusable_physics_materials_friction_restitution',
    'hinge_constraints_and_angular_limits'
  ]) {
    assert.ok(unsupportedIds.has(id), `Missing unsupported interaction record: ${id}`);
  }

  for (const dim of ['3d', '2d']) {
    const b = report.benchmarks[dim];
    assert.equal(b.verification.deterministicReplayVerified, true);
    assert.equal(b.verification.snapshotRestoreVerified, true);
    assert.equal(b.verification.sceneTransitionVerified, true);
    for (const metric of [
      'simulationTick',
      'workerStepIpc',
      'frameExtractIpc',
      'jsonEncode',
      'jsonDecode'
    ]) {
      const m = b.timingsMs[metric];
      assert.ok(m, `Missing timing metric ${dim}.${metric}`);
      for (const field of ['avg', 'p50', 'p95', 'p99']) {
        assert.ok(Number.isFinite(m[field]) && m[field] >= 0, `Invalid ${dim}.${metric}.${field}`);
      }
    }
    assert.ok(
      Number.isFinite(b.memoryBytes.runnerPeakRssBytes) && b.memoryBytes.runnerPeakRssBytes > 0
    );
  }
});

test('live game-worker deterministic replay, physics witnesses, and benchmark CLI output', async t => {
  const workerPath = await findWorkerBinary();
  if (!workerPath) {
    t.skip('No compiled game-worker binary found (set NATIVE_GAME_WORKER or NATIVE_GAME_BUILD_DIR to run live replay test)');
    return;
  }

  // Run full 180-tick replay via library API and verify exact finalFrameDigest parity with report
  const liveReport = await runBaselineBenchmark({ workerPath });
  assert.equal(liveReport.digests['3d'].documentDigest, report.digests['3d'].documentDigest);
  assert.equal(liveReport.digests['2d'].documentDigest, report.digests['2d'].documentDigest);
  assert.equal(liveReport.digests['3d'].finalFrameDigest, report.digests['3d'].finalFrameDigest);
  assert.equal(liveReport.digests['2d'].finalFrameDigest, report.digests['2d'].finalFrameDigest);

  // Verify 3D physics witnesses
  const w3 = liveReport.benchmarks['3d'].verification;
  assert.equal(w3.deterministicReplayVerified, true);
  assert.equal(w3.snapshotRestoreVerified, true);
  assert.equal(w3.sceneTransitionVerified, true);
  assert.ok(w3.physicsWitnesses.movingPlatformDeltaX > 0.5, 'Moving platform should oscillate');
  assert.ok(w3.physicsWitnesses.crateDeltaX > 0.2, 'Pushable dynamic crate should move');
  assert.ok(w3.physicsWitnesses.sphereDeltaX > 0.5, 'Rolling sphere should roll down ramp');
  assert.ok(w3.physicsWitnesses.player1MaxJumpRiseY > 0.5, 'Player should jump on rising edge');
  assert.equal(w3.physicsWitnesses.cameraTargetsChanged, true);
  assert.deepEqual(w3.physicsWitnesses.scenesVisited, ['playground', 'playground_b', 'playground']);

  // Verify 2D witnesses
  const w2 = liveReport.benchmarks['2d'].verification;
  assert.equal(w2.deterministicReplayVerified, true);
  assert.equal(w2.snapshotRestoreVerified, true);
  assert.equal(w2.sceneTransitionVerified, true);
  assert.ok(w2.physicsWitnesses.movingPlatformDeltaX > 0.5, '2D moving platform should oscillate');
  assert.ok(w2.physicsWitnesses.player1MaxJumpRiseY > 0.2, '2D player should rise during jump');
  assert.equal(w2.physicsWitnesses.sharedInputBroadcastObserved, true);
  assert.deepEqual(w2.physicsWitnesses.scenesVisited, ['arena', 'arena_b', 'arena']);

  // Verify CLI execution writes valid JSON report to disk
  const stage = await mkdtemp(join(tmpdir(), 'a1-baseline-cli-'));
  try {
    const outPath = join(stage, 'out-report.json');
    await execFileAsync(process.execPath, [
      SCRIPT_PATH,
      '--worker',
      workerPath,
      '--ticks',
      '20',
      '--out',
      outPath
    ]);
    const cliReport = JSON.parse(await readFile(outPath, 'utf8'));
    assert.equal(cliReport.milestone, 'A1');
    assert.equal(cliReport.benchmarks['3d'].measuredTicks, 20);
    assert.equal(cliReport.benchmarks['2d'].measuredTicks, 20);
    assert.equal(cliReport.benchmarks['3d'].verification.deterministicReplayVerified, true);
    assert.equal(cliReport.benchmarks['2d'].verification.deterministicReplayVerified, true);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
});
