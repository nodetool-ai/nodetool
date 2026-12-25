import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function copyPluginBundle(src, dst) {
  if (process.platform === 'darwin') {
    try {
      await execFileAsync('cp', ['-cR', src, dst]);
      return;
    } catch {}
  }
  await cp(src, dst, { recursive: true });
}

const [executable, plugin] = process.argv.slice(2);
test('host death during a scan leaves no IPC files', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vst-scan-lifetime-'));
  let host;
  try {
    // Enough real plug-ins to keep discovery running through the parent-death check.
    for (let i = 0; i < 40; ++i) await copyPluginBundle(plugin, join(directory, `Tone${i}.vst3`));
    host = spawn(executable, [], { env: { ...process.env, TMPDIR: directory }, stdio: ['pipe', 'pipe', 'inherit'] });
    const exited = new Promise(resolve => host.once('exit', resolve));
    host.stdin.write(`${JSON.stringify({ id: 1, cmd: 'scan', dirs: [directory], includeEffects: true })}\n`);
    // The helper processes hello after launching its scanner, before scan completion.
    const hello = new Promise(resolve => {
      let buffer = '';
      host.stdout.on('data', data => {
        buffer += data;
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          if (line && JSON.parse(line).id === 2) resolve();
        }
      });
    });
    host.stdin.write(`${JSON.stringify({ id: 2, cmd: 'hello' })}\n`);
    let deadline;
    try {
      await Promise.race([hello, new Promise((_, reject) => {
        deadline = setTimeout(() => reject(new Error('host did not acknowledge scanner launch')), 5000);
      })]);
    } finally {
      clearTimeout(deadline);
    }
    host.kill('SIGKILL');
    await exited;
    await delay(500);
    assert.deepEqual((await readdir(directory)).filter(name => name.startsWith('nodetool-scan-')), [],
      'host death must leave no scanner request/result files');
  } finally {
    host?.kill('SIGKILL');
    await rm(directory, { recursive: true, force: true });
  }
});

test('scanner exits after its parent is killed', { timeout: 10000 }, async () => {
  const wrapper = spawn(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    const child = spawn(process.argv[1], ['--scan', JSON.stringify({ dirs: [], includeEffects: true }), String(process.pid)],
      { stdio: 'ignore' });
    console.log(child.pid);
    setInterval(() => {}, 1000);
  `, executable], { stdio: ['ignore', 'pipe', 'inherit'] });
  let scanner;
  try {
    const [data] = await once(wrapper.stdout, 'data');
    scanner = Number(String(data).trim());
    assert.ok(scanner > 0);
    const exited = once(wrapper, 'exit');
    wrapper.kill('SIGKILL');
    await exited;
    const alive = () => {
      try { process.kill(scanner, 0); return true; } catch (error) {
        if (error.code === 'ESRCH') return false;
        throw error;
      }
    };
    for (let i = 0; i < 200 && alive(); ++i) await delay(10);
    assert.equal(alive(), false, 'orphan scanner must terminate without parent cleanup');
  } finally {
    wrapper.kill('SIGKILL');
    if (scanner) {
      try { process.kill(scanner, 'SIGKILL'); } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  }
});

async function waitForPidFile(pidFile, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const pid = Number((await readFile(pidFile, 'utf8')).trim());
      if (Number.isInteger(pid) && pid > 0) return pid;
    } catch {}
    await delay(15);
  }
  return null;
}

function isPidAlive(pid) {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function waitPidDead(pid, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && isPidAlive(pid)) {
    await delay(15);
  }
  return !isPidAlive(pid);
}

test('ASTRA-R3-OTH-27: scan completes and teardown does not hang when plugin descendant holds stdout open', {
  skip: process.platform === 'win32',
  timeout: 25000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vst-scan-desc-'));
  const pluginDir = join(dir, 'plugs');
  await mkdir(pluginDir, { recursive: true });
  const copiedPlugin = join(pluginDir, 'ToneDesc.vst3');
  await copyPluginBundle(plugin, copiedPlugin);
  // Remove VST3 moduleinfo.json so JUCE loads the bundle binary and runs ToneInstrument()
  // during --scan, exercising a real plug-in spawning a stdout-inheriting descendant.
  await rm(join(copiedPlugin, 'Contents', 'Resources', 'moduleinfo.json'), { force: true });
  const spawnedPids = [];

  const readReply = (proc, expectedId, timeoutMs) => new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => {
      proc.stdout.off('data', onData);
      reject(new Error(`timed out waiting for id=${expectedId}`));
    }, timeoutMs);
    const onData = chunk => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === expectedId) {
            clearTimeout(timer);
            proc.stdout.off('data', onData);
            resolve(msg);
            return;
          }
        } catch {}
      }
    };
    proc.stdout.on('data', onData);
  });

  try {
    // 1) Normal scan exit while a plugin-spawned descendant holds stdout open for 30s:
    //    must complete well within 4s (not 30s) and terminate the leaked descendant.
    const pidFile1 = join(dir, 'desc1.pid');
    const host1 = spawn(executable, [], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        QT_QPA_PLATFORM: 'offscreen',
        NT_TONE_SCAN_SPAWN_SLEEP_SEC: '30',
        NT_TONE_SCAN_SPAWN_PID_FILE: pidFile1,
      },
    });
    const exited1 = once(host1, 'exit');
    try {
      const scanPromise = readReply(host1, 1, 5000);
      host1.stdin.write(`${JSON.stringify({ id: 1, cmd: 'scan', dirs: [pluginDir], includeEffects: true })}\n`);
      const reply = await scanPromise;
      assert.equal(reply.ok, true, `expected scan success despite descendant holding stdout: ${JSON.stringify(reply)}`);
      assert.ok(reply.plugins.some(p => p.name === 'NodeTool Test Tone'));
      const descPid1 = await waitForPidFile(pidFile1, 1000);
      assert.ok(descPid1 > 0, 'test fixture must have spawned a descendant');
      spawnedPids.push(descPid1);
      assert.equal(await waitPidDead(descPid1, 2000), true, 'descendant holding stdout must be killed on scan completion');
      host1.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`);
      const [code1, sig1] = await exited1;
      assert.equal(code1, 0);
      assert.equal(sig1, null);
    } finally {
      host1.kill('SIGKILL');
    }

    // 2) Host quit while BOTH scanner and stdout-holding descendant are alive:
    //    ~ScanJob() must not hang waiting for stdout EOF and must reap scanner + kill descendant.
    const pidFile2 = join(dir, 'desc2.pid');
    const host2 = spawn(executable, [], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        QT_QPA_PLATFORM: 'offscreen',
        NT_TONE_SCAN_SPAWN_SLEEP_SEC: '30',
        NT_TONE_SCAN_HANG_MS: '15000',
        NT_TONE_SCAN_SPAWN_PID_FILE: pidFile2,
      },
    });
    const exited2 = once(host2, 'exit');
    try {
      host2.stdin.write(`${JSON.stringify({ id: 1, cmd: 'scan', dirs: [pluginDir], includeEffects: true })}\n`);
      const descPid2 = await waitForPidFile(pidFile2, 4000);
      assert.ok(descPid2 > 0, 'hanging scan fixture must have spawned a descendant');
      spawnedPids.push(descPid2);
      host2.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`);
      const [code2, sig2] = await Promise.race([
        exited2,
        delay(3500).then(() => { throw new Error('host hung in ~ScanJob() while descendant held stdout open'); }),
      ]);
      assert.equal(code2, 0);
      assert.equal(sig2, null);
      assert.equal(await waitPidDead(descPid2, 2000), true, 'descendant must be terminated on host quit');
    } finally {
      host2.kill('SIGKILL');
    }

    // 3) Scan timeout while scanner + stdout-holding descendant are alive:
    //    must fail scan cleanly on timeout, keep host alive, and kill descendant.
    const pidFile3 = join(dir, 'desc3.pid');
    const host3 = spawn(executable, [], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: {
        ...process.env,
        QT_QPA_PLATFORM: 'offscreen',
        NT_VST_SCAN_TIMEOUT_MS: '500',
        NT_TONE_SCAN_SPAWN_SLEEP_SEC: '30',
        NT_TONE_SCAN_HANG_MS: '15000',
        NT_TONE_SCAN_SPAWN_PID_FILE: pidFile3,
      },
    });
    const exited3 = once(host3, 'exit');
    try {
      const scanPromise3 = readReply(host3, 1, 4000);
      host3.stdin.write(`${JSON.stringify({ id: 1, cmd: 'scan', dirs: [pluginDir], includeEffects: true })}\n`);
      const descPid3 = await waitForPidFile(pidFile3, 3000);
      assert.ok(descPid3 > 0, 'timeout scan fixture must have spawned a descendant');
      spawnedPids.push(descPid3);
      const reply3 = await scanPromise3;
      assert.equal(reply3.ok, false, 'timed-out scan must return error');
      assert.match(reply3.error, /timed out/i);
      assert.equal(await waitPidDead(descPid3, 2000), true, 'descendant must be killed on scan timeout');
      const helloPromise3 = readReply(host3, 2, 2000);
      host3.stdin.write(`${JSON.stringify({ id: 2, cmd: 'hello' })}\n`);
      assert.equal((await helloPromise3).ok, true, 'host must stay responsive after scan timeout teardown');
      host3.stdin.end(`${JSON.stringify({ cmd: 'quit' })}\n`);
      const [code3, sig3] = await exited3;
      assert.equal(code3, 0);
      assert.equal(sig3, null);
    } finally {
      host3.kill('SIGKILL');
    }
  } finally {
    for (const pid of spawnedPids) {
      try { process.kill(pid, 'SIGKILL'); } catch {}
    }
    await rm(dir, { recursive: true, force: true });
  }
});
