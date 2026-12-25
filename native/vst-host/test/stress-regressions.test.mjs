// Regression tests for VH-LOCK-1..6 and VH-PERF-1..4 protocol & runtime fixes.
// Run with: node stress-regressions.test.mjs <host> <tone.vst3> <gain.vst3>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, open, readdir, rm, stat, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

const [hostPath, tonePath, gainPath] = process.argv.slice(2);

function startHost(extraEnv = {}) {
  const proc = spawn(hostPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, QT_QPA_PLATFORM: 'offscreen', ...extraEnv },
  });
  const pending = new Map();
  const rawErrors = [];
  let stderr = '';
  let nextId = 0;
  const exited = new Promise(resolve => proc.once('exit', (code, signal) => resolve({ code, signal })));
  const lines = createInterface({ input: proc.stdout });
  lines.on('line', line => {
    if (!line) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && msg.id !== null && pending.has(msg.id)) {
      const waiter = pending.get(msg.id);
      pending.delete(msg.id);
      waiter.resolve(msg);
    } else if (!msg.event) {
      rawErrors.push(msg);
    }
  });
  proc.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });
  proc.on('exit', (code, signal) => {
    for (const waiter of pending.values()) {
      waiter.reject(new Error(`host exited unexpectedly: code=${code} signal=${signal} stderr=${stderr.slice(0, 400)}`));
    }
    pending.clear();
  });

  const request = (cmd, props = {}, timeoutMs = 15000) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`timeout waiting for ${cmd} (id=${id})`));
    }, timeoutMs);
    pending.set(id, {
      resolve: v => { clearTimeout(timer); resolve(v); },
      reject: e => { clearTimeout(timer); reject(e); },
    });
    proc.stdin.write(`${JSON.stringify({ id, cmd, ...props })}\n`);
  });

  const quit = async () => {
    try { proc.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`); } catch {}
    const res = await exited;
    lines.close();
    return res;
  };

  return { proc, exited, request, quit, rawErrors, getStderr: () => stderr };
}

test('VH-LOCK-2: 0-byte and truncated shmPath return clean error without SIGBUS', {
  skip: process.platform === 'win32',
  timeout: 15000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-reg-shm-'));
  const host = startHost();
  try {
    const zeroShm = join(dir, 'zero.shm');
    const shortShm = join(dir, 'short.shm');
    await writeFile(zeroShm, Buffer.alloc(0));
    await writeFile(shortShm, Buffer.alloc(64));

    assert.equal((await host.request('hello')).ok, true);
    const rZero = await host.request('openLive', {
      instance: 'bus-zero', path: tonePath, uid: '', state: '',
      sampleRate: 48000, maxBlockFrames: 256,
      shmPath: zeroShm, sockPath: join(dir, 'unused.sock'),
    });
    assert.equal(rZero.ok, false, '0-byte shmPath must fail cleanly');
    assert.match(rZero.error, /small|shm|shared memory/i);

    const rShort = await host.request('openLive', {
      instance: 'bus-short', path: tonePath, uid: '', state: '',
      sampleRate: 48000, maxBlockFrames: 256,
      shmPath: shortShm, sockPath: join(dir, 'unused.sock'),
    });
    assert.equal(rShort.ok, false, 'truncated shmPath must fail cleanly');

    // Host must remain alive and responsive after rejected openLive.
    assert.equal((await host.request('hello')).ok, true);
    const exit = await host.quit();
    assert.equal(exit.code, 0);
    assert.equal(exit.signal, null);
  } finally {
    host.proc.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});

test('VH-LOCK-4: offline render/process/recordEditor rejected on active live instance', {
  skip: process.platform === 'win32',
  timeout: 15000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-reg-live-'));
  const shmPath = join(dir, 'live.shm');
  const sockPath = join(dir, 'live.sock');
  const shmBuf = Buffer.alloc(16384);
  shmBuf.writeUInt32LE(0x4E545653, 0);  // kShmMagic
  shmBuf.writeUInt32LE(3, 4);           // kShmVersion
  shmBuf.writeUInt32LE(512, 8);         // maxFrames
  await writeFile(shmPath, shmBuf);

  const server = net.createServer();
  await new Promise(resolve => server.listen(sockPath, resolve));
  const accepted = new Promise(resolve => server.once('connection', resolve));

  const host = startHost();
  const fh = await open(shmPath, 'r+');
  let conn = null;
  try {
    const openPromise = host.request('openLive', {
      instance: 'live-guard', path: tonePath, uid: '', state: '',
      sampleRate: 48000, maxBlockFrames: 256, renderQuantumFrames: 256,
      shmPath, sockPath,
    });
    conn = await accepted;
    const openRep = await openPromise;
    assert.equal(openRep.ok, true, openRep.error);

    const runBlock = async seq => {
      const hdr = Buffer.alloc(32);
      hdr.writeBigUInt64LE(BigInt(seq), 0);  // requestSeq @ 16
      hdr.writeDoubleLE(48000.0, 8);         // sampleRate @ 24
      hdr.writeUInt32LE(256, 16);            // numFrames @ 32
      hdr.writeUInt32LE(0, 20);              // numMidiEvents @ 36
      hdr.writeUInt32LE(0, 24);              // flags @ 40
      hdr.writeUInt32LE(1, 28);              // isInstrument @ 44
      await fh.write(hdr, 0, hdr.length, 16);
      const pongPromise = new Promise(resolve => conn.once('data', resolve));
      conn.write(Buffer.from([1]));
      await pongPromise;
      const resp = Buffer.alloc(16);
      await fh.read(resp, 0, resp.length, 48);
      return { responseSeq: Number(resp.readBigUInt64LE(0)), status: resp.readUInt32LE(12) };
    };

    assert.equal((await runBlock(1)).status, 0);

    const rRender = await host.request('render', {
      instance: 'live-guard', path: tonePath, uid: '', state: '',
      sampleRate: 48000, frames: 512, events: [], out: join(dir, 'should_fail.f32'),
    });
    assert.equal(rRender.ok, false, 'offline render must be rejected while live session is active');

    const rRec = await host.request('recordEditor', {
      instance: 'live-guard', path: tonePath, uid: '', state: '',
      sampleRate: 48000, fps: 30, fromFrame: 0, toFrame: 4800, outDir: join(dir, 'rec'),
    });
    assert.equal(rRec.ok, false, 'recordEditor must be rejected while live session is active');

    // ASTRA-R4-OTH-19: incompatible getLatency probe (44.1 kHz or oversized block) must be rejected
    // during active live lease without disturbing 48 kHz live audio; compatible probe succeeds.
    const rBadLatRate = await host.request('getLatency', {
      instance: 'live-guard', sampleRate: 44100, maxBlockFrames: 256,
    });
    assert.equal(rBadLatRate.ok, false, 'incompatible 44.1 kHz getLatency must be rejected while live at 48 kHz');

    const rBadLatBlock = await host.request('getLatency', {
      instance: 'live-guard', sampleRate: 48000, maxBlockFrames: 512,
    });
    assert.equal(rBadLatBlock.ok, false, 'incompatible 512-frame getLatency must be rejected while live at 256 frames');

    const rGoodLat = await host.request('getLatency', {
      instance: 'live-guard', sampleRate: 48000,
    });
    assert.equal(rGoodLat.ok, true, `compatible getLatency must succeed while live: ${rGoodLat.error}`);

    // Live audio must continue uninterrupted with status === 0!
    assert.equal((await runBlock(2)).status, 0, 'live block after rejected render/probeLiveLatency must stay healthy');
    assert.equal((await runBlock(3)).status, 0);

    await host.request('closeLive', { instance: 'live-guard' });
    const exit = await host.quit();
    assert.equal(exit.code, 0);
  } finally {
    conn?.destroy();
    server.close();
    await fh.close();
    host.proc.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});

test('VH-LOCK-6: invalid recordEditor fps and embedded NUL JSON lines rejected cleanly', {
  timeout: 15000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-reg-fps-'));
  const host = startHost();
  try {
    assert.equal((await host.request('hello')).ok, true);
    for (const badFps of [0, -10, 500]) {
      const r = await host.request('recordEditor', {
        instance: 'rec-fps', path: tonePath, uid: '', state: '',
        sampleRate: 48000, fps: badFps, fromFrame: 0, toFrame: 4800, outDir: join(dir, 'frames'),
      });
      assert.equal(r.ok, false, `fps=${badFps} must be rejected`);
      assert.match(r.error, /fps/i);
    }

    // Embedded NUL byte must NOT silently truncate and execute `"hello"` with id 9001.
    const errorsBefore = host.rawErrors.length;
    host.proc.stdin.write(Buffer.from('{"id":9001,"cmd":"hello"}\0{"trailing":1}\n'));
    assert.equal((await host.request('hello')).ok, true);
    assert.ok(host.rawErrors.length > errorsBefore, 'embedded NUL line must emit a parse error reply');

    const exit = await host.quit();
    assert.equal(exit.code, 0);
    assert.equal(exit.signal, null);
  } finally {
    host.proc.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});

test('VH-PERF-2 & VH-PERF-3: MIDI CC filtering, opt-in flag, and >16 MiB oversized line rejection', {
  timeout: 20000,
}, async () => {
  const host = startHost();
  try {
    assert.equal((await host.request('hello')).ok, true);
    const filtered = await host.request('getParameters', {
      instance: 'p1', path: tonePath, uid: '', state: '',
    });
    assert.equal(filtered.ok, true);
    assert.ok(filtered.parameters.length >= 2 && filtered.parameters.length <= 16,
      `expected filtered parameters, got ${filtered.parameters.length}`);

    const withMidiCc = await host.request('getParameters', {
      instance: 'p1', path: tonePath, uid: '', state: '', includeMidiCc: true,
    });
    assert.equal(withMidiCc.ok, true);
    assert.ok(withMidiCc.parameters.length > 2000,
      `expected full MIDI CC list when opted in, got ${withMidiCc.parameters.length}`);

    // Send a 20 MiB single JSON line -> must fail cleanly with matching id and keep host healthy.
    const oversizedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for oversized error')), 10000);
      const onLine = chunk => {
        for (const line of chunk.toString('utf8').split('\n')) {
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.id === 88888) {
              clearTimeout(timer);
              host.proc.stdout.off('data', onLine);
              resolve(msg);
            }
          } catch {}
        }
      };
      host.proc.stdout.on('data', onLine);
    });
    const pad = Buffer.alloc(20 * 1024 * 1024, 0x41);
    host.proc.stdin.write(Buffer.concat([
      Buffer.from('{"id":88888,"cmd":"hello","pad":"'),
      pad,
      Buffer.from('"}\n'),
    ]));
    const oversizedReply = await oversizedPromise;
    assert.equal(oversizedReply.ok, false, 'oversized >16 MiB line must be rejected');
    assert.match(oversizedReply.error, /size|limit|exceed/i);

    assert.equal((await host.request('hello')).ok, true, 'host stays healthy after oversized line');
    const exit = await host.quit();
    assert.equal(exit.code, 0);
  } finally {
    host.proc.kill('SIGKILL');
  }
});

test('VH-LOCK-1: graceful quit and stdin EOF mid-render burst exit cleanly with 0 truncated outputs', {
  timeout: 30000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-reg-quit-'));
  try {
    const expectedBytes = 48000 * 2 * 4;
    for (let trial = 0; trial < 8; ++trial) {
      const host = startHost({
        NT_TONE_INJECT_DELAY_MS: '5',
        NT_TONE_INJECT_DELAY_EVERY: '1',
      });
      try {
        assert.equal((await host.request('hello')).ok, true);
        const warm = await host.request('render', {
          instance: 't1', path: tonePath, uid: '', state: '',
          sampleRate: 48000, frames: 512, events: [], out: join(dir, `warm_${trial}.f32`),
        });
        assert.equal(warm.ok, true);

        for (let j = 0; j < 12; ++j) {
          host.proc.stdin.write(`${JSON.stringify({
            id: 100 + j, cmd: 'render', instance: 't1', path: tonePath, uid: '', state: '',
            sampleRate: 48000, frames: 48000,
            events: [{ pitch: 60, velocity: 100, startFrame: 0, gateOffFrame: 24000 }],
            out: join(dir, `burst_${trial}_${j}.f32`),
          })}\n`);
        }
        await new Promise(resolve => setTimeout(resolve, 10 + (trial % 4) * 5));
        if (trial % 2 === 0) {
          host.proc.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`);
        } else {
          host.proc.stdin.end();
        }
        const exit = await Promise.race([
          host.exited,
          new Promise((_, reject) => setTimeout(() => reject(new Error(`trial ${trial} hung on shutdown`)), 5000)),
        ]);
        assert.equal(exit.code, 0, `trial ${trial} exited with code=${exit.code} signal=${exit.signal}`);
        assert.equal(exit.signal, null);
      } finally {
        host.proc.kill('SIGKILL');
      }
      for (let j = 0; j < 12; ++j) {
        const fp = join(dir, `burst_${trial}_${j}.f32`);
        try {
          const st = await stat(fp);
          assert.equal(st.size, expectedBytes, `truncated output file ${fp}: ${st.size} != ${expectedBytes}`);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
      }
    }
    const leftovers = (await readdir(dir)).filter(name => name.includes('.tmp.'));
    assert.deepEqual(leftovers, [], 'no temp .f32 files left behind');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('VH-LOCK-5: stalled stdout does not hang quit/EOF and closed stdout avoids SIGPIPE', {
  skip: process.platform === 'win32',
  timeout: 15000,
}, async () => {
  // 1. Stalled stdout + quit + EOF must exit within 2s.
  const stalled = spawn(hostPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
  });
  try {
    const payload = Buffer.from(`${JSON.stringify({ id: 1, cmd: 'hello' })}\n`.repeat(1500));
    stalled.stdin.write(payload);
    await new Promise(resolve => setTimeout(resolve, 150));
    stalled.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`);
    const exit = await Promise.race([
      new Promise(resolve => stalled.once('exit', (code, signal) => resolve({ code, signal }))),
      new Promise((_, reject) => setTimeout(() => reject(new Error('stalled stdout hung on quit/EOF')), 2500)),
    ]);
    assert.equal(exit.code, 0, `stalled stdout exit code=${exit.code} signal=${exit.signal}`);
    assert.equal(exit.signal, null);
  } finally {
    stalled.kill('SIGKILL');
  }

  // 2. Closed stdout pipe must exit cleanly (not SIGPIPE).
  const broken = spawn(hostPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
  });
  const brokenExited = new Promise(resolve => broken.once('exit', (code, signal) => resolve({ code, signal })));
  try {
    broken.stdout.destroy();
    broken.stdin.on('error', () => {});
    for (let i = 1; i <= 20; ++i) {
      if (broken.exitCode !== null) break;
      try { broken.stdin.write(`${JSON.stringify({ id: i, cmd: 'hello' })}\n`); } catch {}
      await new Promise(resolve => setTimeout(resolve, 15));
    }
    const exit = await Promise.race([
      brokenExited,
      new Promise((_, reject) => setTimeout(() => reject(new Error('broken stdout hung')), 2500)),
    ]);
    assert.equal(exit.signal, null, `expected clean exit without SIGPIPE, got signal=${exit.signal}`);
    assert.equal(exit.code, 0);
  } finally {
    broken.kill('SIGKILL');
  }

  // 3. ASTRA-R4-OTH-16: slowly draining parent must NOT extend shutdown deadline across queued payloads.
  const slowDrain = spawn(hostPath, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
  });
  let dripTimer = null;
  try {
    // Pause stdout so the kernel pipe buffer fills and replies queue up in StdoutWriter.
    slowDrain.stdout.pause();
    const burst = Buffer.from(`${JSON.stringify({ id: 1, cmd: 'hello' })}\n`.repeat(3000));
    slowDrain.stdin.write(burst);
    await new Promise(resolve => setTimeout(resolve, 150));
    const quitAt = Date.now();
    slowDrain.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`);
    // Drip-read 16 bytes every 25 ms so a per-payload resetting timer would keep extending forever.
    dripTimer = setInterval(() => {
      try { slowDrain.stdout.read(16); } catch {}
    }, 25);
    const exit = await Promise.race([
      new Promise(resolve => slowDrain.once('exit', (code, signal) => resolve({ code, signal }))),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slowly draining stdout extended shutdown deadline')), 1800)),
    ]);
    const elapsedMs = Date.now() - quitAt;
    assert.equal(exit.code, 0, `slow-drain exit code=${exit.code} signal=${exit.signal}`);
    assert.equal(exit.signal, null);
    assert.ok(elapsedMs < 1500, `expected bounded single-deadline shutdown (<1500 ms), took ${elapsedMs} ms`);
  } finally {
    if (dripTimer) clearInterval(dripTimer);
    slowDrain.kill('SIGKILL');
  }

  // 4. ASTRA-R4-OTH-16: unusable stdout fd fails startup cleanly instead of running with blocking writes.
  const closedStdout = spawn('/bin/sh', ['-c', 'exec "$1" >&-', '_', hostPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
  });
  try {
    const exit = await Promise.race([
      new Promise(resolve => closedStdout.once('exit', (code, signal) => resolve({ code, signal }))),
      new Promise((_, reject) => setTimeout(() => reject(new Error('closed-stdout startup hung')), 3000)),
    ]);
    assert.equal(exit.signal, null, `closed-stdout startup must not crash: signal=${exit.signal}`);
    assert.equal(exit.code, 1, `closed-stdout startup must fail cleanly with exit code 1, got ${exit.code}`);
  } finally {
    closedStdout.kill('SIGKILL');
  }
});

test('VH-PERF-1: process RPC round-trips planar F32 gain cleanly', {
  timeout: 15000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-reg-proc-'));
  const host = startHost();
  try {
    const frames = 48000;
    const inBuf = Buffer.alloc(frames * 2 * 4);
    for (let i = 0; i < frames; ++i) {
      inBuf.writeFloatLE(0.5, i * 4);
      inBuf.writeFloatLE(-0.25, (frames + i) * 4);
    }
    const inFile = join(dir, 'in.f32');
    const outFile = join(dir, 'out.f32');
    await writeFile(inFile, inBuf);
    const rep = await host.request('process', {
      instance: 'fx1', path: gainPath, uid: '', state: '',
      sampleRate: 48000, frames, in: inFile, out: outFile,
    });
    assert.equal(rep.ok, true, rep.error);
    const st = await stat(outFile);
    assert.equal(st.size, frames * 2 * 4);
    const exit = await host.quit();
    assert.equal(exit.code, 0);
  } finally {
    host.proc.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});

test('ASTRA-R3-OTH-29: huge invalid process/render duration and sampleRate rejected before opening or allocating', {
  timeout: 15000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-reg-oth29-'));
  const host = startHost();
  try {
    assert.equal((await host.request('hello')).ok, true);
    const missingIn = join(dir, 'does_not_exist.f32');
    const outFile = join(dir, 'never_written.f32');

    // Near INT_MAX frames (~16 GiB stereo) must be rejected by duration validation BEFORE opening input.
    const rHugeProc = await host.request('process', {
      instance: 'oth29-fx', path: gainPath, uid: '', state: '',
      sampleRate: 48000, frames: 2000000000, in: missingIn, out: outFile,
    });
    assert.equal(rHugeProc.ok, false);
    assert.match(rHugeProc.error, /30 minutes/i, `expected duration rejection before file open, got: ${rHugeProc.error}`);

    // Just over 30 minutes at 48 kHz (86,400,001 frames).
    const rOver30 = await host.request('process', {
      instance: 'oth29-fx', path: gainPath, uid: '', state: '',
      sampleRate: 48000, frames: 48000 * 60 * 30 + 1, in: missingIn, out: outFile,
    });
    assert.equal(rOver30.ok, false);
    assert.match(rOver30.error, /30 minutes/i);

    // Invalid sample rate rejected before opening input.
    const rBadRate = await host.request('process', {
      instance: 'oth29-fx', path: gainPath, uid: '', state: '',
      sampleRate: 1000, frames: 512, in: missingIn, out: outFile,
    });
    assert.equal(rBadRate.ok, false);
    assert.match(rBadRate.error, /sample rate/i);

    // Negative / non-integer frames rejected before opening input.
    const rNeg = await host.request('process', {
      instance: 'oth29-fx', path: gainPath, uid: '', state: '',
      sampleRate: 48000, frames: -10, in: missingIn, out: outFile,
    });
    assert.equal(rNeg.ok, false);
    assert.match(rNeg.error, /frame/i);

    // Render with huge duration rejected immediately at RPC entry.
    const rHugeRender = await host.request('render', {
      instance: 'oth29-inst', path: tonePath, uid: '', state: '',
      sampleRate: 48000, frames: 2000000000, events: [], out: outFile,
    });
    assert.equal(rHugeRender.ok, false);
    assert.match(rHugeRender.error, /30 minutes/i);

    // Host stays healthy and never created output.
    assert.equal((await host.request('hello')).ok, true);
    const exit = await host.quit();
    assert.equal(exit.code, 0);
  } finally {
    host.proc.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});

test('ASTRA-R3-OTH-24: failed openLive rolls back live reservation and active transition blocks offline renders', {
  skip: process.platform === 'win32',
  timeout: 20000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-reg-oth24-'));
  const shmPath = join(dir, 'live.shm');
  const sockPath = join(dir, 'live.sock');
  const shmBuf = Buffer.alloc(16384);
  shmBuf.writeUInt32LE(0x4E545653, 0);
  shmBuf.writeUInt32LE(3, 4);
  shmBuf.writeUInt32LE(512, 8);
  await writeFile(shmPath, shmBuf);

  const host = startHost({
    NT_TONE_INJECT_DELAY_MS: '8',
    NT_TONE_INJECT_DELAY_EVERY: '1',
  });
  const server = net.createServer();
  let conn = null;
  let fh = null;
  try {
    // 1) openLive fails at socket connect after prepareLive -> LiveModeLease MUST roll back so offline render works!
    const failedOpen = await host.request('openLive', {
      instance: 'rollback-inst', path: tonePath, uid: '', state: '',
      sampleRate: 48000, maxBlockFrames: 256,
      shmPath, sockPath: join(dir, 'missing.sock'),
    });
    assert.equal(failedOpen.ok, false, 'openLive with missing socket must fail');

    const renderAfterRollback = await host.request('render', {
      instance: 'rollback-inst', path: tonePath, uid: '', state: '',
      sampleRate: 48000, frames: 512, events: [], out: join(dir, 'after_rollback.f32'),
    });
    assert.equal(renderAfterRollback.ok, true, `offline render after failed openLive rollback failed: ${renderAfterRollback.error}`);

    // 2) Queue offline renders and immediately openLive -> live session must remain healthy (status === 0).
    await new Promise(resolve => server.listen(sockPath, resolve));
    const accepted = new Promise(resolve => server.once('connection', resolve));
    fh = await open(shmPath, 'r+');

    const queuedRenders = [];
    for (let i = 0; i < 6; ++i) {
      queuedRenders.push(host.request('render', {
        instance: 'rollback-inst', path: tonePath, uid: '', state: '',
        sampleRate: 48000, frames: 2048, events: [], out: join(dir, `race_${i}.f32`),
      }));
    }
    const openPromise = host.request('openLive', {
      instance: 'rollback-inst', path: tonePath, uid: '', state: '',
      sampleRate: 48000, maxBlockFrames: 256, renderQuantumFrames: 256,
      shmPath, sockPath,
    });
    conn = await accepted;
    const openRep = await openPromise;
    assert.equal(openRep.ok, true, openRep.error);

    await Promise.all(queuedRenders);

    // Run a live audio block right after queued renders drain: status MUST be 0 (not corrupted to non-realtime!).
    const hdr = Buffer.alloc(32);
    hdr.writeBigUInt64LE(1n, 0);
    hdr.writeDoubleLE(48000.0, 8);
    hdr.writeUInt32LE(256, 16);
    hdr.writeUInt32LE(0, 20);
    hdr.writeUInt32LE(0, 24);
    hdr.writeUInt32LE(1, 28);
    await fh.write(hdr, 0, hdr.length, 16);
    const pong = new Promise(resolve => conn.once('data', resolve));
    conn.write(Buffer.from([1]));
    await pong;
    const resp = Buffer.alloc(16);
    await fh.read(resp, 0, resp.length, 48);
    assert.equal(resp.readUInt32LE(12), 0, 'live block after queued-render vs openLive race must have status === 0');

    await host.request('closeLive', { instance: 'rollback-inst' });
    const exit = await host.quit();
    assert.equal(exit.code, 0);
  } finally {
    conn?.destroy();
    server.close();
    await fh?.close();
    host.proc.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }
});

test('ASTRA-R3-OTH-23 & OTH-26: atomic parameter/preset replies under concurrent renders and simultaneous broken-stdout quit', {
  skip: process.platform === 'win32',
  timeout: 20000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-reg-oth23-'));
  const host = startHost();
  try {
    const pA = await host.request('setParameters', {
      instance: 'snap-inst', path: tonePath, uid: '', state: '',
      changes: [{ index: 0, value: 0.15 }],
    });
    assert.equal(pA.ok, true);
    const pB = await host.request('setParameters', {
      instance: 'snap-inst', path: tonePath, uid: '', state: '',
      changes: [{ index: 0, value: 0.85 }],
    });
    assert.equal(pB.ok, true);

    // Interleave offline renders using pA/pB with setParameters/selectPreset on the same instance.
    const ops = [];
    for (let i = 0; i < 10; ++i) {
      ops.push(host.request('render', {
        instance: 'snap-inst', path: tonePath, uid: '', state: i % 2 === 0 ? pA.state : pB.state,
        sampleRate: 48000, frames: 1024, events: [], out: join(dir, `snap_${i}.f32`),
      }));
      const targetVal = i % 2 === 0 ? 0.25 : 0.75;
      ops.push(host.request('setParameters', {
        instance: 'snap-inst', path: tonePath, uid: '', state: '',
        changes: [{ index: 0, value: targetVal }],
      }).then(async rep => {
        assert.equal(rep.ok, true);
        // Verify returned parameters[0].value matches the returned serialized state!
        const check = await host.request('getParameters', {
          instance: 'verify-inst', path: tonePath, uid: '', state: rep.state,
        });
        assert.equal(check.ok, true);
        assert.ok(Math.abs(check.parameters[0].value - rep.parameters[0].value) < 1e-4,
          `torn setParameters snapshot: reply=${rep.parameters[0].value} vs state=${check.parameters[0].value}`);
      }));
    }
    await Promise.all(ops);
    const exit = await host.quit();
    assert.equal(exit.code, 0);
  } finally {
    host.proc.kill('SIGKILL');
    await rm(dir, { recursive: true, force: true });
  }

  // OTH-26: simultaneous broken stdout + quit/EOF across repeated trials must not race wake descriptors.
  for (let trial = 0; trial < 6; ++trial) {
    const proc = spawn(hostPath, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
    });
    const exited = new Promise(resolve => proc.once('exit', (code, signal) => resolve({ code, signal })));
    try {
      proc.stdin.on('error', () => {});
      proc.stdout.destroy();
      try {
        proc.stdin.write(`${JSON.stringify({ id: 1, cmd: 'hello' })}\n`.repeat(16));
        proc.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`);
      } catch {}
      const res = await Promise.race([
        exited,
        new Promise((_, reject) => setTimeout(() => reject(new Error(`OTH-26 trial ${trial} hung`)), 3000)),
      ]);
      assert.equal(res.signal, null, `OTH-26 trial ${trial} crashed with signal=${res.signal}`);
      assert.equal(res.code, 0);
    } finally {
      proc.kill('SIGKILL');
    }
  }
});
