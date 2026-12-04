import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SERVER_INSTANCE_LOCK_FILE,
  WRITER_LOCK_FILE,
  WRITER_LOCK_WIN_LENGTH,
  WRITER_LOCK_WIN_OFFSET,
  WriterLockBusyError,
  acquireWriterLock,
  buildPythonLockSpawnSpec,
  buildWindowsLockSpawnSpec,
  tryAcquireWriterLock,
  tryAcquireWriterLockDetailed,
  type WriterLockHandle
} from "../writer-lock.js";

describe("writer.lock OS advisory lock", () => {
  let dir: string | null = null;
  let held: WriterLockHandle | null = null;

  afterEach(async () => {
    if (held) {
      await held.release().catch(() => undefined);
      held = null;
    }
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = null;
    }
  });

  it("enforces in-process mutual exclusion and writes holder metadata including appName", async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-")));
    held = await tryAcquireWriterLock(dir, {
      instanceId: "inst-1",
      appName: "nodetool-server"
    });
    expect(held).not.toBeNull();
    expect(held?.lockPath).toBe(join(dir, WRITER_LOCK_FILE));

    const meta = JSON.parse(readFileSync(held!.lockPath, "utf8")) as {
      pid: number;
      instanceId: string;
      appName?: string;
    };
    expect(meta.pid).toBe(process.pid);
    expect(meta.instanceId).toBe("inst-1");
    expect(meta.appName).toBe("nodetool-server");

    // Second in-process attempt must return null / fail with clear WriterLockBusyError
    expect(await tryAcquireWriterLock(dir, { instanceId: "inst-2" })).toBeNull();
    await expect(
      acquireWriterLock(dir, { instanceId: "inst-2", timeoutMs: 0 })
    ).rejects.toThrow(
      `Database is already open in another app (nodetool-server, PID ${process.pid}). Close the other app and try again.`
    );

    await held!.release();
    held = null;

    // After release, re-acquire succeeds
    held = await tryAcquireWriterLock(dir, "inst-3");
    expect(held).not.toBeNull();
  });

  it("formats WriterLockBusyError messages for appName+pid, pid-only, and unknown holder", () => {
    const lockPath = "/tmp/fake-writer.lock";
    expect(
      new WriterLockBusyError(lockPath, { appName: "nodetool-timeline", pid: 4242 }).message
    ).toBe(
      "Database is already open in another app (nodetool-timeline, PID 4242). Close the other app and try again."
    );
    expect(new WriterLockBusyError(lockPath, { pid: 4242 }).message).toBe(
      "Database is already open in another app (PID 4242). Close the other app and try again."
    );
    expect(new WriterLockBusyError(lockPath, {}).message).toBe(
      "Database is already open in another app. Close the other app and try again."
    );
  });

  it.skipIf(process.platform === "win32")(
    "interoperates with external OS flock(2) and recovers on external release",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-ext-")));
      const lockPath = join(dir, WRITER_LOCK_FILE);

      const child = spawn(
        "/usr/bin/perl",
        [
          "-e",
          `use Fcntl qw(:DEFAULT :flock); sysopen(my $fh, $ARGV[0], O_RDWR|O_CREAT, 0600) or die $!; flock($fh, LOCK_EX|LOCK_NB) or die "busy"; $|=1; print "LOCKED\\n"; <STDIN>; flock($fh, LOCK_UN); close($fh);`,
          lockPath
        ],
        { stdio: ["pipe", "pipe", "pipe"] }
      );
      try {
        await new Promise<void>((resolve, reject) => {
          let out = "";
          child.stdout?.on("data", (c: Buffer) => {
            out += c.toString("utf8");
            if (out.includes("LOCKED\n")) resolve();
          });
          child.once("error", reject);
          child.once("exit", (code) => reject(new Error(`helper exited ${code}`)));
        });

        expect(await tryAcquireWriterLock(dir, "node-waiter")).toBeNull();

        // Start bounded wait, then release external lock after 100ms
        const waiting = acquireWriterLock(dir, {
          instanceId: "node-waiter",
          timeoutMs: 3_000,
          pollMs: 25
        });
        setTimeout(() => child.stdin?.end(), 100);
        held = await waiting;
        expect(held.lockPath).toBe(lockPath);
      } finally {
        child.kill("SIGKILL");
      }
    }
  );

  it("builds Windows PowerShell spawn spec with -EncodedCommand and env vars (FD-1)", () => {
    const lockPath = "C:\\Users\\Alice Smith\\AppData\\Roaming\\nodetool\\writer.lock";
    const metadata = JSON.stringify({ pid: 1234, instanceId: "win-1" }) + "\n";
    const spec = buildWindowsLockSpawnSpec(lockPath, metadata);

    expect(spec.command).toBe("powershell.exe");
    expect(spec.args[0]).toBe("-NoProfile");
    expect(spec.args[1]).toBe("-NonInteractive");
    expect(spec.args[2]).toBe("-EncodedCommand");
    expect(spec.args).toHaveLength(4);
    expect(spec.args).not.toContain("-Command");
    expect(spec.args).not.toContain(lockPath);
    expect(spec.args).not.toContain(metadata);

    const decoded = Buffer.from(spec.args[3]!, "base64").toString("utf16le");
    expect(decoded).toContain("$env:NODETOOL_WRITER_LOCK_PATH");
    expect(decoded).toContain("$env:NODETOOL_WRITER_LOCK_META");
    expect(decoded).not.toContain("param(");
    expect(decoded).toContain("LOCKED");
    expect(decoded).toContain("BUSY");
    // A1-23: 1-byte sentinel at offset 0x40000000 (1 GiB) outside metadata region
    expect(WRITER_LOCK_WIN_OFFSET).toBe(0x40000000);
    expect(WRITER_LOCK_WIN_LENGTH).toBe(1);
    expect(decoded).toContain("[Int64]0x40000000");
    expect(decoded).toContain("[Int64]1");
    expect(decoded).toContain("$fs.Lock($LockOffset, $LockLength)");
    expect(decoded).toContain("$fs.Unlock($LockOffset, $LockLength)");
    expect(decoded).not.toContain("[Int64]::MaxValue");
    expect(decoded).toContain("$acquired = $false");
    expect(decoded).toContain("$acquired = $true");
    expect(decoded).toContain("if ($acquired -and $fs -ne $null)");
    expect(decoded).toContain("$fs.Seek(0, [System.IO.SeekOrigin]::Begin)");
    expect(decoded).toContain("New-Object byte[] 4096");
    expect(decoded).toContain("BUSY`t$holder");

    expect(spec.env?.["NODETOOL_WRITER_LOCK_PATH"]).toBe(lockPath);
    expect(spec.env?.["NODETOOL_WRITER_LOCK_META"]).toBe(metadata);
  });

  it.skipIf(process.platform === "win32")(
    "losing PYTHON_LOCK_SCRIPT attempt emits BUSY with incumbent metadata without truncating writer.lock (A1-24)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-py-")));
      held = await tryAcquireWriterLock(dir, {
        instanceId: "incumbent-inst",
        appName: "nodetool-server"
      });
      expect(held).not.toBeNull();
      const lockPath = held!.lockPath;
      const beforeContent = readFileSync(lockPath, "utf8");
      expect(beforeContent.trim().length).toBeGreaterThan(0);

      const contenderMeta = JSON.stringify({
        pid: 999999,
        instanceId: "contender-inst",
        appName: "nodetool-cli"
      });
      const spec = buildPythonLockSpawnSpec(lockPath, `${contenderMeta}\n`);
      const pyResult = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
        (resolve, reject) => {
          const child = spawn(spec.command, spec.args, {
            stdio: ["pipe", "pipe", "pipe"]
          });
          let stdout = "";
          let stderr = "";
          child.stdout?.on("data", (c: Buffer) => {
            stdout += c.toString("utf8");
          });
          child.stderr?.on("data", (c: Buffer) => {
            stderr += c.toString("utf8");
          });
          child.once("error", reject);
          child.once("exit", (code) => resolve({ code, stdout, stderr }));
        }
      );

      expect(pyResult.code).toBe(0);
      expect(pyResult.stdout).toMatch(/^BUSY\t/);
      const reportedMeta = JSON.parse(pyResult.stdout.slice("BUSY\t".length).trim()) as {
        pid: number;
        instanceId: string;
        appName: string;
      };
      expect(reportedMeta.pid).toBe(process.pid);
      expect(reportedMeta.instanceId).toBe("incumbent-inst");
      expect(reportedMeta.appName).toBe("nodetool-server");

      // Incumbent's writer.lock metadata must remain completely intact (not truncated!)
      expect(readFileSync(lockPath, "utf8")).toBe(beforeContent);
    }
  );

  it.skipIf(process.platform === "win32")(
    "tryAcquireWriterLockDetailed captures holder metadata directly on contention (A1-24)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-detailed-")));
      const lockPath = join(dir, WRITER_LOCK_FILE);
      const extMeta = JSON.stringify({
        pid: 54321,
        instanceId: "ext-detailed-1",
        appName: "nodetool-timeline"
      });

      const child = spawn(
        "/usr/bin/perl",
        [
          "-e",
          `use Fcntl qw(:DEFAULT :flock); my ($p, $m) = @ARGV; sysopen(my $fh, $p, O_RDWR|O_CREAT, 0600) or die $!; flock($fh, LOCK_EX|LOCK_NB) or die "busy"; truncate($fh, 0); sysseek($fh, 0, 0); syswrite($fh, $m); $|=1; print "LOCKED\\n"; <STDIN>; truncate($fh, 0); flock($fh, LOCK_UN); close($fh);`,
          lockPath,
          `${extMeta}\n`
        ],
        { stdio: ["pipe", "pipe", "pipe"] }
      );
      try {
        await new Promise<void>((resolve, reject) => {
          let out = "";
          child.stdout?.on("data", (c: Buffer) => {
            out += c.toString("utf8");
            if (out.includes("LOCKED\n")) resolve();
          });
          child.once("error", reject);
          child.once("exit", (code) => reject(new Error(`helper exited ${code}`)));
        });

        const detailed = await tryAcquireWriterLockDetailed(dir, {
          instanceId: "node-contender",
          appName: "nodetool-cli"
        });
        expect(detailed.status).toBe("busy");
        if (detailed.status === "busy") {
          expect(detailed.lockPath).toBe(lockPath);
          expect(detailed.holder).toEqual({
            pid: 54321,
            instanceId: "ext-detailed-1",
            appName: "nodetool-timeline"
          });
        }
      } finally {
        child.kill("SIGKILL");
      }
    }
  );

  it("isolates custom lockFileName (server.instance.lock) from writer.lock", async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-custom-")));
    held = await tryAcquireWriterLock(dir, {
      instanceId: "writer-1",
      appName: "nodetool-server"
    });
    expect(held).not.toBeNull();

    const discoveryRes = await tryAcquireWriterLockDetailed(dir, {
      lockFileName: SERVER_INSTANCE_LOCK_FILE,
      instanceId: "discovery-1",
      appName: "nodetool-server"
    });
    expect(discoveryRes.status).toBe("locked");
    if (discoveryRes.status !== "locked") return;

    try {
      expect(discoveryRes.handle.lockPath).toBe(join(dir, SERVER_INSTANCE_LOCK_FILE));
      const secondDiscovery = await tryAcquireWriterLockDetailed(dir, {
        lockFileName: SERVER_INSTANCE_LOCK_FILE,
        instanceId: "discovery-2",
        appName: "nodetool-server"
      });
      expect(secondDiscovery.status).toBe("busy");
      if (secondDiscovery.status === "busy") {
        expect(secondDiscovery.holder?.instanceId).toBe("discovery-1");
      }
    } finally {
      await discoveryRes.handle.release();
    }
  });

  it.skipIf(process.platform === "win32")(
    "keeps flock held when SIGINT is sent to the helper and fires onLost on SIGKILL (FD-2)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-sig-")));
      const lockPath = join(dir, WRITER_LOCK_FILE);

      let lostReason: string | null = null;
      let resolveLost!: (reason: string) => void;
      const lostPromise = new Promise<string>((resolve) => {
        resolveLost = resolve;
      });

      held = await acquireWriterLock(dir, {
        instanceId: "sig-test",
        timeoutMs: 2_000,
        onLost: (reason) => {
          lostReason = reason;
          resolveLost(reason);
        }
      });

      expect(held.helperPid).toBeTypeOf("number");
      expect(held.isLost).toBe(false);

      // (a) Sending SIGINT to the helper must NOT drop the flock lock
      process.kill(held.helperPid!, "SIGINT");
      await new Promise((r) => setTimeout(r, 150));

      expect(held.isLost).toBe(false);
      expect(lostReason).toBeNull();

      // Verify an external process still observes flock BUSY
      const probeAfterSigint = await new Promise<string>((resolve, reject) => {
        const probe = spawn(
          "/usr/bin/perl",
          [
            "-e",
            `use Fcntl qw(:DEFAULT :flock); sysopen(my $fh, $ARGV[0], O_RDWR|O_CREAT, 0600) or die $!; print flock($fh, LOCK_EX|LOCK_NB) ? "LOCKED\\n" : "BUSY\\n"; close($fh);`,
            lockPath
          ],
          { stdio: ["ignore", "pipe", "pipe"] }
        );
        let out = "";
        probe.stdout?.on("data", (c: Buffer) => {
          out += c.toString("utf8");
        });
        probe.once("error", reject);
        probe.once("exit", () => resolve(out.trim()));
      });
      expect(probeAfterSigint).toBe("BUSY");

      // (b) SIGKILLing the helper must mark the handle lost and fire onLost
      process.kill(held.helperPid!, "SIGKILL");
      const reason = await Promise.race([
        lostPromise,
        new Promise<string>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for onLost")), 3_000)
        )
      ]);
      expect(reason).toContain("SIGKILL");
      expect(held.isLost).toBe(true);

      // Lock can now be re-acquired since the helper died
      held = null;
      const reacquired = await tryAcquireWriterLock(dir, "after-sigkill");
      expect(reacquired).not.toBeNull();
      await reacquired?.release();
    }
  );

  it.skipIf(process.platform === "win32")(
    "exits naturally without hanging when a process holds writer.lock and releases in beforeExit (N1)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-exit-")));
      const moduleUrl = new URL("../writer-lock.ts", import.meta.url).href;
      const script = `
        import { acquireWriterLock } from ${JSON.stringify(moduleUrl)};
        const lock = await acquireWriterLock(${JSON.stringify(dir)}, {
          instanceId: "natural-exit-child",
          timeoutMs: 2000
        });
        process.once("beforeExit", () => {
          process.stdout.write("BEFORE_EXIT\\n");
          void lock.release();
        });
        process.stdout.write("ACQUIRED\\n");
      `;

      const startedAt = Date.now();
      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>(
        (resolve, reject) => {
          const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
            stdio: ["ignore", "pipe", "pipe"]
          });
          let stdout = "";
          let stderr = "";
          child.stdout?.on("data", (c: Buffer) => {
            stdout += c.toString("utf8");
          });
          child.stderr?.on("data", (c: Buffer) => {
            stderr += c.toString("utf8");
          });
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(
              new Error(
                `Child process hung instead of exiting naturally (stdout=${JSON.stringify(stdout)}, stderr=${JSON.stringify(stderr)})`
              )
            );
          }, 3_000);
          child.once("error", (err) => {
            clearTimeout(timer);
            reject(err);
          });
          child.once("exit", (code) => {
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
          });
        }
      );

      expect(result.code).toBe(0);
      expect(Date.now() - startedAt).toBeLessThan(3_000);
      expect(result.stdout).toContain("ACQUIRED");
      expect(result.stdout).toContain("BEFORE_EXIT");

      // Lock must be cleanly released so another writer can acquire it immediately
      const afterExit = await tryAcquireWriterLock(dir, "after-natural-exit");
      expect(afterExit).not.toBeNull();
      await afterExit?.release();
    }
  );
});
