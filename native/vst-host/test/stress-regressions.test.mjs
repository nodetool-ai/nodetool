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

    // Live audio must continue uninterrupted with status === 0!
    assert.equal((await runBlock(2)).status, 0, 'live block after rejected render must stay healthy');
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
