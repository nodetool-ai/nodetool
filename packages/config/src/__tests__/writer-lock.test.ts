import { ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, win32 } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FLOCK_SH_LOCK_SCRIPT,
  NODE_FLOCK_RPC_SCRIPT,
  PERL_LOCK_SCRIPT,
  ReservedDbPathError,
  SERVER_INSTANCE_FILE,
  SERVER_INSTANCE_LOCK_FILE,
  WRITER_LOCK_FILE,
  WRITER_LOCK_WIN_LENGTH,
  WRITER_LOCK_WIN_OFFSET,
  WriterLockBusyError,
  WriterLockRpcTimeoutError,
  acquireWriterLock,
  assertNotReservedDbControlFile,
  buildFlockLockSpawnSpec,
  buildPythonLockSpawnSpec,
  buildWindowsLockSpawnSpec,
  classifySqliteTarget,
  isPosixProcessZombieOrGoneSync,
  resolveCanonicalDbLocation,
  resolvePathFollowingSymlinks,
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

    // SAFETY: the lock file holds one JSON.stringify(WriterLockMetadata) line; the expectations check each field.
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

    expect(spec.command).toBe(win32.join(
      process.env.SystemRoot || process.env.WINDIR || "C:\\Windows",
      "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
    ));
    expect(spec.args[0]).toBe("-NoProfile");
    expect(spec.args[1]).toBe("-NonInteractive");
    expect(spec.args[2]).toBe("-EncodedCommand");
    expect(spec.args).toHaveLength(4);
    // Windows CreateProcessW hard command-line limit is 32,767 characters.
    expect(spec.args[3]!.length).toBeLessThan(32000);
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
    expect(decoded).toContain("PUBLISH_DISCOVERY");
    expect(decoded).toContain("REMOVE_DISCOVERY");
    expect(decoded).toContain("PING");
    // A1R3-12: exclusive temp creation with randomized hex suffix and $created guard
    expect(decoded).toContain("[System.IO.FileMode]::CreateNew");
    expect(decoded).toContain("RandomNumberGenerator");
    expect(decoded).toContain("$created = $false");
    expect(decoded).toContain("$created = $true");
    expect(decoded).toContain("if ($created)");
    // A1R3-14: tagged RPC request IDs
    expect(decoded).toContain("$reqId");
    // A1R3-16: [NullString]::Value (NOT $null) as backup path in File.Replace
    expect(decoded).toContain("[System.IO.File]::Replace($tmp, $target, [NullString]::Value)");
    expect(decoded).not.toContain("[System.IO.File]::Replace($tmp, $target, $null)");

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
      // SAFETY: a BUSY line carries the incumbent's metadata JSON; the expectations check each field.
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
      const moduleUrl = new URL("../../dist/writer-lock.js", import.meta.url).href;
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

  it("rejects disallowed lockFileName values and path traversal before touching the filesystem (A1R-13)", async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-allowlist-")));
    const missingSubdir = join(dir, "should-not-be-created");
    const badNames = [
      "",
      "other.lock",
      SERVER_INSTANCE_FILE,
      "../writer.lock",
      "sub/writer.lock",
      "sub\\writer.lock",
      "writer.lock/extra"
    ];

    for (const lockFileName of badNames) {
      await expect(
        tryAcquireWriterLockDetailed(missingSubdir, { lockFileName })
      ).rejects.toThrow(/Unsupported lockFileName/i);
      await expect(
        acquireWriterLock(missingSubdir, { lockFileName, timeoutMs: 0 })
      ).rejects.toThrow(/Unsupported lockFileName/i);
    }

    expect(existsSync(missingSubdir)).toBe(false);
  });

  it("preserves unknown holder (null) without re-reading writer.lock on empty or malformed BUSY snapshots (A1R-15)", async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r15-")));
    const lockPath = join(dir, WRITER_LOCK_FILE);

    // 1. WriterLockBusyError with explicit null holder must NOT re-read lockPath on disk
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 88888, appName: "successor-app", instanceId: "succ-1" }) + "\n"
    );
    const errWithNull = new WriterLockBusyError(lockPath, null);
    expect(errWithNull.holder).toBeUndefined();
    expect(errWithNull.message).toBe(
      "Database is already open in another app. Close the other app and try again."
    );

    if (process.platform === "win32") return;

    // 2. External holder with empty and malformed snapshots must return holder: null
    for (const payload of ["", "{not-valid-json"]) {
      const child = spawn(
        "/usr/bin/perl",
        [
          "-e",
          `use Fcntl qw(:DEFAULT :flock); my ($p, $m) = @ARGV; sysopen(my $fh, $p, O_RDWR|O_CREAT, 0600) or die $!; flock($fh, LOCK_EX|LOCK_NB) or die "busy"; truncate($fh, 0); sysseek($fh, 0, 0); syswrite($fh, $m) if length($m); $|=1; print "LOCKED\\n"; <STDIN>; truncate($fh, 0); flock($fh, LOCK_UN); close($fh);`,
          lockPath,
          payload
        ],
        { stdio: ["pipe", "pipe", "pipe"] }
      );
      try {
        await new Promise<void>((res, rej) => {
          let out = "";
          child.stdout?.on("data", (c: Buffer) => {
            out += c.toString("utf8");
            if (out.includes("LOCKED\n")) res();
          });
          child.once("error", rej);
          child.once("exit", (code) => rej(new Error(`helper exited ${code}`)));
        });

        const detailed = await tryAcquireWriterLockDetailed(dir, {
          instanceId: "contender-a1r15",
          appName: "nodetool-cli"
        });
        expect(detailed.status).toBe("busy");
        if (detailed.status === "busy") {
          expect(detailed.holder).toBeNull();
          // Simulate successor writing metadata to lockPath right after BUSY
          writeFileSync(
            lockPath,
            JSON.stringify({ pid: 77777, appName: "successor-after-race" }) + "\n"
          );
          const busyErr = new WriterLockBusyError(detailed.lockPath, detailed.holder);
          expect(busyErr.holder).toBeUndefined();
          expect(busyErr.message).toBe(
            "Database is already open in another app. Close the other app and try again."
          );
        }
      } finally {
        child.kill("SIGKILL");
        await new Promise<void>((res) => child.once("exit", () => res()));
      }
    }
  });

  // Exercises Windows FileStream.Lock at sentinel offset 0x40000000 across two
  // independent OS child processes; skipped on POSIX where the flock(2)
  // cross-process contention test above covers the same contract.
  it.skipIf(process.platform !== "win32")(
    "cross-process Windows contention returns incumbent pid and appName through 0x40000000 sentinel lock (A1R-17)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-win-")));
      const moduleUrl = new URL("../../dist/writer-lock.js", import.meta.url).href;

      const incumbentScript = `
        import { tryAcquireWriterLockDetailed } from ${JSON.stringify(moduleUrl)};
        const res = await tryAcquireWriterLockDetailed(${JSON.stringify(dir)}, {
          instanceId: "win-incumbent-1",
          appName: "nodetool-server"
        });
        if (res.status !== "locked") {
          process.stderr.write("Incumbent failed to lock\\n");
          process.exit(2);
        }
        process.stdout.write("LOCKED\\t" + process.pid + "\\n");
        await new Promise((r) => {
          process.stdin.resume();
          process.stdin.once("end", r);
        });
        await res.handle.release();
      `;

      const contenderScript = `
        import { tryAcquireWriterLockDetailed } from ${JSON.stringify(moduleUrl)};
        const res = await tryAcquireWriterLockDetailed(${JSON.stringify(dir)}, {
          instanceId: "win-contender-2",
          appName: "nodetool-cli"
        });
        process.stdout.write(JSON.stringify(res) + "\\n");
      `;

      const incumbent = spawn(process.execPath, ["--input-type=module", "-e", incumbentScript], {
        stdio: ["pipe", "pipe", "pipe"]
      });

      try {
        const incumbentPid = await new Promise<number>((res, rej) => {
          let stdout = "";
          let stderr = "";
          incumbent.stderr?.on("data", (c: Buffer) => {
            stderr += c.toString("utf8");
          });
          incumbent.stdout?.on("data", (c: Buffer) => {
            stdout += c.toString("utf8");
            const newline = stdout.indexOf("\n");
            if (newline !== -1) {
              const line = stdout.slice(0, newline).trim();
              if (line.startsWith("LOCKED\t")) {
                res(Number(line.slice("LOCKED\t".length)));
              }
            }
          });
          incumbent.once("error", rej);
          incumbent.once("exit", (code) =>
            rej(new Error(`Incumbent exited prematurely (${code}): ${stderr}`))
          );
        });

        const contenderResult = await new Promise<{
          code: number | null;
          stdout: string;
          stderr: string;
        }>((res, rej) => {
          const contender = spawn(
            process.execPath,
            ["--input-type=module", "-e", contenderScript],
            { stdio: ["ignore", "pipe", "pipe"] }
          );
          let stdout = "";
          let stderr = "";
          contender.stdout?.on("data", (c: Buffer) => {
            stdout += c.toString("utf8");
          });
          contender.stderr?.on("data", (c: Buffer) => {
            stderr += c.toString("utf8");
          });
          contender.once("error", rej);
          contender.once("exit", (code) => res({ code, stdout, stderr }));
        });

        expect(contenderResult.code).toBe(0);
        // SAFETY: the contender script prints one JSON.stringify of its TryAcquireDetailedResult.
        const parsed = JSON.parse(contenderResult.stdout.trim()) as {
          status: string;
          lockPath?: string;
          holder?: { pid?: number; appName?: string; instanceId?: string } | null;
        };
        expect(parsed.status).toBe("busy");
        expect(parsed.holder).toMatchObject({
          pid: incumbentPid,
          appName: "nodetool-server",
          instanceId: "win-incumbent-1"
        });
      } finally {
        incumbent.stdin?.end();
        incumbent.kill();
      }
    },
    30_000
  );

  it("rejects reserved control file collisions (direct, symlink, hardlink, dangling symlink, whitespace) and classifies SQLite targets (A1R-1, A1R-3, A1R2-1, A1R2-2, A1R2-9, A1R2-12, A1R2-13)", async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-paths-")));

    for (const reserved of [WRITER_LOCK_FILE, SERVER_INSTANCE_LOCK_FILE, SERVER_INSTANCE_FILE]) {
      await expect(resolveCanonicalDbLocation(join(dir, reserved))).rejects.toBeInstanceOf(
        ReservedDbPathError
      );
      // A1R2-2: trailing/leading whitespace trimmed by better-sqlite3 must be rejected
      await expect(resolveCanonicalDbLocation(join(dir, `${reserved} `))).rejects.toBeInstanceOf(
        ReservedDbPathError
      );
      expect(() => classifySqliteTarget(`${reserved} `)).toThrow(ReservedDbPathError);
      expect(() => classifySqliteTarget(` ${reserved}`)).toThrow(ReservedDbPathError);
    }

    // A1R2-2: non-reserved paths with leading/trailing whitespace must also be rejected
    for (const padded of ["   ", " foo.sqlite3", "foo.sqlite3 ", join(dir, "db.sqlite3 ")]) {
      expect(() => classifySqliteTarget(padded)).toThrow(/leading or trailing whitespace/i);
      await expect(resolveCanonicalDbLocation(padded)).rejects.toThrow(
        /leading or trailing whitespace/i
      );
    }

    if (process.platform !== "win32") {
      // Existing symlink DB -> writer.lock
      const lockFile = join(dir, WRITER_LOCK_FILE);
      writeFileSync(lockFile, "keep-me");
      const aliasToLock = join(dir, "alias.sqlite3");
      symlinkSync(lockFile, aliasToLock);
      await expect(resolveCanonicalDbLocation(aliasToLock)).rejects.toBeInstanceOf(
        ReservedDbPathError
      );

      // A1R2-1 (a): Hard link writer.lock -> existing DB file (same dev/ino)
      const hardlinkDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-hl-")));
      try {
        const hlDb = join(hardlinkDir, "real.sqlite3");
        writeFileSync(hlDb, "db-bytes");
        linkSync(hlDb, join(hardlinkDir, WRITER_LOCK_FILE));
        await expect(resolveCanonicalDbLocation(hlDb)).rejects.toBeInstanceOf(
          ReservedDbPathError
        );
      } finally {
        rmSync(hardlinkDir, { recursive: true, force: true });
      }

      // A1R2-1 (b): Dangling writer.lock symlink pointing to a prospective DB path
      const danglingDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-dl-")));
      try {
        const prospectiveDb = join(danglingDir, "prospective.sqlite3");
        symlinkSync("prospective.sqlite3", join(danglingDir, WRITER_LOCK_FILE));
        expect(existsSync(prospectiveDb)).toBe(false);
        await expect(resolveCanonicalDbLocation(prospectiveDb)).rejects.toBeInstanceOf(
          ReservedDbPathError
        );
      } finally {
        rmSync(danglingDir, { recursive: true, force: true });
      }

      // A1R2-1 (c): Dangling server.instance.json symlink pointing to prospective DB path
      const danglingDiscDir = realpathSync(
        mkdtempSync(join(tmpdir(), "nodetool-writer-lock-dld-"))
      );
      try {
        const prospectiveDb = join(danglingDiscDir, "prospective.sqlite3");
        symlinkSync("prospective.sqlite3", join(danglingDiscDir, SERVER_INSTANCE_FILE));
        await expect(resolveCanonicalDbLocation(prospectiveDb)).rejects.toBeInstanceOf(
          ReservedDbPathError
        );
      } finally {
        rmSync(danglingDiscDir, { recursive: true, force: true });
      }

      // A1R2-1 (d): Dangling DB symlink pointing to prospective writer.lock
      const danglingDbDir = realpathSync(
        mkdtempSync(join(tmpdir(), "nodetool-writer-lock-dldb-"))
      );
      try {
        const danglingAlias = join(danglingDbDir, "alias-to-missing-lock.sqlite3");
        symlinkSync(WRITER_LOCK_FILE, danglingAlias);
        await expect(resolveCanonicalDbLocation(danglingAlias)).rejects.toBeInstanceOf(
          ReservedDbPathError
        );
      } finally {
        rmSync(danglingDbDir, { recursive: true, force: true });
      }
    }

    // Transient SQLite targets
    expect(classifySqliteTarget("")).toEqual({ transient: true, sqlitePath: "" });
    expect(classifySqliteTarget(":memory:")).toEqual({ transient: true, sqlitePath: ":memory:" });
    expect(classifySqliteTarget(join(dir, "plain.sqlite3"))).toEqual({
      transient: false,
      rawDiskPath: resolve(join(dir, "plain.sqlite3"))
    });

    // A1R2-3, A1R2-12, A1R2-13: All file: URIs in DB_PATH are explicitly rejected
    for (const uri of [
      "file:shared.db",
      "file::memory:",
      "file:memdb?mode=memory&cache=shared",
      "file:missing.db?mode=rw",
      "file:shared.db?mode=ro",
      "file://remotehost/shared.db",
      "file:///C:/data/x.db"
    ]) {
      expect(() => classifySqliteTarget(uri)).toThrow(/Unsupported SQLite URI in DB_PATH/i);
    }

    // A1R2-9: Literal file named "file:legacy.db" on disk triggers recovery hint
    const origCwd = process.cwd();
    process.chdir(dir);
    try {
      writeFileSync(join(dir, "file:legacy.db"), "legacy-bytes");
      expect(() => classifySqliteTarget("file:legacy.db")).toThrow(
        /rename or move it to a plain filesystem path/i
      );
    } finally {
      process.chdir(origCwd);
    }
  });

  it.skipIf(process.platform === "win32")(
    "supports helper-owned PING, atomic PUBLISH_DISCOVERY, and conditional REMOVE_DISCOVERY (A1R2-4, A1R2-6)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-rpc-ä ")));
      const instancePath = join(dir, SERVER_INSTANCE_FILE);

      const lockRes = await tryAcquireWriterLockDetailed(dir, {
        lockFileName: SERVER_INSTANCE_LOCK_FILE,
        instanceId: "rpc-1",
        appName: "nodetool-server"
      });
      expect(lockRes.status).toBe("locked");
      if (lockRes.status !== "locked") return;
      held = lockRes.handle;

      expect(held.isAliveSync()).toBe(true);
      expect(await held.verifyAlive()).toBe(true);

      const secret1 = "a".repeat(64);
      const secret2 = "b".repeat(64);

      // Symlink replacement check: publishing replaces a symlink instead of writing through it
      const bystander = join(dir, "bystander.txt");
      writeFileSync(bystander, "untouched");
      symlinkSync(bystander, instancePath);

      await held.publishDiscovery(JSON.stringify({ secret: secret1, instanceId: "rpc-1" }));
      expect(lstatSync(instancePath).isFile()).toBe(true);
      expect(statSync(instancePath).mode & 0o777).toBe(0o600);
      expect(readFileSync(bystander, "utf8")).toBe("untouched");
      expect(JSON.parse(readFileSync(instancePath, "utf8"))).toEqual({
        secret: secret1,
        instanceId: "rpc-1"
      });

      // Conditional remove with non-matching secret must leave the file intact
      await held.removeDiscovery(secret2);
      expect(existsSync(instancePath)).toBe(true);

      // Conditional remove with matching secret unlinks the file
      await held.removeDiscovery(secret1);
      expect(existsSync(instancePath)).toBe(false);

      // Re-publish, kill the helper, and verify verifyAlive() fails immediately and dead helper cannot publish/remove
      await held.publishDiscovery(JSON.stringify({ secret: secret1, instanceId: "rpc-1" }));
      process.kill(held.helperPid!, "SIGKILL");
      expect(await held.verifyAlive()).toBe(false);
      await expect(
        held.publishDiscovery(JSON.stringify({ secret: secret2, instanceId: "late" }))
      ).rejects.toThrow();
      await expect(held.removeDiscovery(secret1)).rejects.toThrow();
      // File remains untouched because dead helper could not remove or overwrite it
      expect(JSON.parse(readFileSync(instancePath, "utf8"))).toEqual({
        secret: secret1,
        instanceId: "rpc-1"
      });
      held = null;
    }
  );

  it.skipIf(process.platform === "win32")(
    "PYTHON_LOCK_SCRIPT supports PING, PUBLISH_DISCOVERY, and conditional REMOVE_DISCOVERY (A1R2-6)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-pyrpc-")));
      const lockPath = join(dir, SERVER_INSTANCE_LOCK_FILE);
      const instancePath = join(dir, SERVER_INSTANCE_FILE);
      const spec = buildPythonLockSpawnSpec(lockPath, JSON.stringify({ pid: process.pid }) + "\n");
      const child = spawn(spec.command, spec.args, { stdio: ["pipe", "pipe", "pipe"] });
      const lines: string[] = [];
      let buf = "";
      const waiters: Array<(line: string) => void> = [];
      child.stdout?.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        while (true) {
          const idx = buf.indexOf("\n");
          if (idx === -1) break;
          const line = buf.slice(0, idx).trimEnd();
          buf = buf.slice(idx + 1);
          const waiter = waiters.shift();
          if (waiter) waiter(line);
          else lines.push(line);
        }
      });
      const nextLine = () =>
        lines.length > 0
          ? Promise.resolve(lines.shift()!)
          : new Promise<string>((res) => waiters.push(res));

      try {
        expect(await nextLine()).toBe("LOCKED");
        child.stdin?.write("1\tPING\n");
        expect(await nextLine()).toBe("1\tPONG");

        const secret1 = "c".repeat(64);
        const secret2 = "d".repeat(64);
        const pathB64 = Buffer.from(instancePath, "utf8").toString("base64");
        const payloadB64 = Buffer.from(
          JSON.stringify({ secret: secret1, instanceId: "py-1" }),
          "utf8"
        ).toString("base64");
        child.stdin?.write(`2\tPUBLISH_DISCOVERY\t${pathB64}\t${payloadB64}\n`);
        expect(await nextLine()).toBe("2\tOK");
        expect(JSON.parse(readFileSync(instancePath, "utf8"))).toEqual({
          secret: secret1,
          instanceId: "py-1"
        });

        // Wrong secret does not remove
        child.stdin?.write(`3\tREMOVE_DISCOVERY\t${pathB64}\t${secret2}\n`);
        expect(await nextLine()).toBe("3\tOK");
        expect(existsSync(instancePath)).toBe(true);

        // Matching secret removes
        child.stdin?.write(`4\tREMOVE_DISCOVERY\t${pathB64}\t${secret1}\n`);
        expect(await nextLine()).toBe("4\tOK");
        expect(existsSync(instancePath)).toBe(false);
      } finally {
        child.stdin?.end();
        child.kill("SIGKILL");
      }
    }
  );

  it("rejects embedded NUL, trailing whitespace via unpadded symlink, and dangling server.instance.json symlinks in any casing (A1R3-8, A1R3-18)", async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r3-8-")));

    // A1R3-8: embedded NUL rejected at start of classifySqliteTarget & resolveCanonicalDbLocation
    expect(() => classifySqliteTarget("foo\0bar.sqlite3")).toThrow(/NUL/i);
    await expect(resolveCanonicalDbLocation(join(dir, "foo\0bar.sqlite3"))).rejects.toThrow(
      /NUL/i
    );

    if (process.platform === "win32") return;

    // A1R3-8: unpadded symlink pointing to a filename with trailing whitespace
    const aliasToReservedSpace = join(dir, "alias-reserved.sqlite3");
    symlinkSync(`${SERVER_INSTANCE_FILE} `, aliasToReservedSpace);
    await expect(resolveCanonicalDbLocation(aliasToReservedSpace)).rejects.toBeInstanceOf(
      ReservedDbPathError
    );

    const aliasToPaddedDb = join(dir, "alias-padded.sqlite3");
    symlinkSync("data.sqlite3 ", aliasToPaddedDb);
    await expect(resolveCanonicalDbLocation(aliasToPaddedDb)).rejects.toThrow(
      /leading or trailing whitespace/i
    );

    // A1R3-18: dangling server.instance.json symlink in different casing (and unrelated target)
    const caseDir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r3-18-")));
    try {
      const prospectiveDb = join(caseDir, "prospective.sqlite3");
      symlinkSync("PROSPECTIVE.SQLITE3", join(caseDir, SERVER_INSTANCE_FILE));
      await expect(resolveCanonicalDbLocation(prospectiveDb)).rejects.toBeInstanceOf(
        ReservedDbPathError
      );
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }

    const unrelatedDir = realpathSync(
      mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r3-18u-"))
    );
    try {
      const normalDb = join(unrelatedDir, "normal.sqlite3");
      symlinkSync("totally-unrelated-missing.json", join(unrelatedDir, SERVER_INSTANCE_FILE));
      await expect(resolveCanonicalDbLocation(normalDb)).rejects.toBeInstanceOf(
        ReservedDbPathError
      );
    } finally {
      rmSync(unrelatedDir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === "win32")(
    "resolves dangling symlink targets component-by-component before collapsing '..' (A1R3-9)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r3-9-")));
      const baseDir = join(dir, "base");
      const otherParent = join(dir, "other");
      const otherSub = join(otherParent, "dir");
      mkdirSync(baseDir, { recursive: true });
      mkdirSync(otherSub, { recursive: true });

      // mount -> /.../other/dir
      symlinkSync(otherSub, join(baseDir, "mount"));
      // alias.db -> mount/../data.db (dangling: /.../other/data.db does not exist yet)
      const aliasDb = join(baseDir, "alias.db");
      symlinkSync("mount/../data.db", aliasDb);

      const resolvedFromAlias = await resolveCanonicalDbLocation(aliasDb);
      expect(resolvedFromAlias).toEqual({
        dbDir: otherParent,
        dbPath: join(otherParent, "data.db")
      });

      // Also verify direct path with uncollapsed mount/../data2.db
      const resolvedDirect = await resolveCanonicalDbLocation(`${baseDir}/mount/../data2.db`);
      expect(resolvedDirect).toEqual({
        dbDir: otherParent,
        dbPath: join(otherParent, "data2.db")
      });
    }
  );

  it.skipIf(process.platform === "win32")(
    "retires helper RPC channel on timeout so delayed replies can never satisfy subsequent requests (A1R3-14)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r3-14-")));
      const lostReasons: string[] = [];
      const lockRes = await tryAcquireWriterLockDetailed(dir, {
        lockFileName: SERVER_INSTANCE_LOCK_FILE,
        instanceId: "timeout-test",
        appName: "nodetool-server",
        rpcTimeoutMs: 120,
        onLost: (reason) => {
          lostReasons.push(reason);
        }
      });
      expect(lockRes.status).toBe("locked");
      if (lockRes.status !== "locked") return;
      held = lockRes.handle;

      expect(await held.ping()).toBe(true);
      expect(held.helperPid).toBeTypeOf("number");

      // Freeze helper so the RPC times out cleanly
      process.kill(held.helperPid!, "SIGSTOP");
      try {
        await expect(
          held.publishDiscovery(JSON.stringify({ secret: "e".repeat(64), instanceId: "timeout" }))
        ).rejects.toThrow(/timed out/i);

        expect(held.isLost).toBe(true);
        expect(lostReasons.length).toBeGreaterThanOrEqual(1);
        expect(held.isAliveSync()).toBe(false);
        // Channel is retired: subsequent RPCs must fail immediately and never reuse it
        expect(await held.ping()).toBe(false);
        await expect(
          held.publishDiscovery(JSON.stringify({ secret: "f".repeat(64), instanceId: "after-timeout" }))
        ).rejects.toThrow(/no longer alive/i);
      } finally {
        try {
          process.kill(held.helperPid!, "SIGCONT");
        } catch {
          // ignore if already killed by timeout handler
        }
        try {
          process.kill(held.helperPid!, "SIGKILL");
        } catch {
          // ignore
        }
        held = null;
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "detects killed/zombie lock helper synchronously and via ping() (A1R3-3)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r3-3-")));
      held = await tryAcquireWriterLock(dir, {
        instanceId: "zombie-check",
        appName: "nodetool-server"
      });
      expect(held).not.toBeNull();
      expect(held!.isAliveSync()).toBe(true);
      expect(await held!.ping()).toBe(true);

      process.kill(held!.helperPid!, "SIGKILL");
      // ping() must fail immediately over the pipe even before waitpid/exit event
      expect(await held!.ping()).toBe(false);
      expect(held!.isAliveSync()).toBe(false);
      expect(held!.isLost).toBe(true);
      held = null;
    }
  );

  it.skipIf(process.platform === "win32")(
    "supports tagged PING, PUBLISH_DISCOVERY, and conditional REMOVE_DISCOVERY in the flock fallback without nested-secret or target-dir bugs (A1R3-15, A1R4-11, A1R4-12)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-flock-ä ")));
      const lockPath = join(dir, SERVER_INSTANCE_LOCK_FILE);
      const instancePath = join(dir, SERVER_INSTANCE_FILE);

      const flockSpec = buildFlockLockSpawnSpec(lockPath, JSON.stringify({ pid: process.pid }) + "\n");
      expect(flockSpec.command).toBe("sh");
      expect(FLOCK_SH_LOCK_SCRIPT).toContain("flock -n -E 75 9");
      expect(FLOCK_SH_LOCK_SCRIPT).toContain('exec "$2" -e "$3"');

      // Run through `sh + flock -n -E 75 9 + exec node` if `flock` is installed on this host,
      // otherwise open fd 9 on lockPath and exec `NODE_FLOCK_RPC_SCRIPT` so fd 9 validation runs (`A1R5-7`).
      const hasFlock = spawnSync("flock", ["--version"], { stdio: "ignore" }).error === undefined;
      const child = hasFlock
        ? spawn(flockSpec.command, flockSpec.args, { stdio: ["pipe", "pipe", "pipe"] })
        : spawn(
            "sh",
            [
              "-c",
              'exec 9<>"$1" || exit 2; NODETOOL_FLOCK_FD=9 exec "$2" -e "$3" "$1" "$4"',
              "_",
              lockPath,
              process.execPath,
              NODE_FLOCK_RPC_SCRIPT,
              JSON.stringify({ pid: process.pid }) + "\n"
            ],
            { stdio: ["pipe", "pipe", "pipe"] }
          );

      const lines: string[] = [];
      let buf = "";
      const waiters: Array<(line: string) => void> = [];
      child.stdout?.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        while (true) {
          const idx = buf.indexOf("\n");
          if (idx === -1) break;
          const line = buf.slice(0, idx).trimEnd();
          buf = buf.slice(idx + 1);
          const waiter = waiters.shift();
          if (waiter) waiter(line);
          else lines.push(line);
        }
      });
      const nextLine = () =>
        lines.length > 0
          ? Promise.resolve(lines.shift()!)
          : new Promise<string>((res) => waiters.push(res));

      try {
        expect(await nextLine()).toBe("LOCKED");
        child.stdin?.write("1\tPING\n");
        expect(await nextLine()).toBe("1\tPONG");

        const secret1 = "a".repeat(64);
        const secret2 = "b".repeat(64);
        const bystander = join(dir, "bystander.txt");
        writeFileSync(bystander, "untouched");
        symlinkSync(bystander, instancePath);

        const pathB64 = Buffer.from(instancePath, "utf8").toString("base64");
        const payloadB64 = Buffer.from(
          JSON.stringify({ secret: secret1, instanceId: "flock-1" }),
          "utf8"
        ).toString("base64");
        child.stdin?.write(`2\tPUBLISH_DISCOVERY\t${pathB64}\t${payloadB64}\n`);
        expect(await nextLine()).toBe("2\tOK");
        expect(lstatSync(instancePath).isFile()).toBe(true);
        expect(statSync(instancePath).mode & 0o777).toBe(0o600);
        expect(readFileSync(bystander, "utf8")).toBe("untouched");
        expect(JSON.parse(readFileSync(instancePath, "utf8"))).toEqual({
          secret: secret1,
          instanceId: "flock-1"
        });

        // Wrong secret leaves file intact
        child.stdin?.write(`3\tREMOVE_DISCOVERY\t${pathB64}\t${secret2}\n`);
        expect(await nextLine()).toBe("3\tOK");
        expect(existsSync(instancePath)).toBe(true);

        // A1R4-12: Nested "secret" JSON field must NEVER trigger conditional unlink
        writeFileSync(
          instancePath,
          JSON.stringify({ nested: { secret: secret1 }, secret: secret2 }),
          { mode: 0o600 }
        );
        child.stdin?.write(`4\tREMOVE_DISCOVERY\t${pathB64}\t${secret1}\n`);
        expect(await nextLine()).toBe("4\tOK");
        expect(existsSync(instancePath)).toBe(true);

        writeFileSync(
          instancePath,
          JSON.stringify({ nested: { secret: secret1 } }),
          { mode: 0o600 }
        );
        child.stdin?.write(`5\tREMOVE_DISCOVERY\t${pathB64}\t${secret1}\n`);
        expect(await nextLine()).toBe("5\tOK");
        expect(existsSync(instancePath)).toBe(true);

        // Matching top-level secret removes file
        writeFileSync(
          instancePath,
          JSON.stringify({ secret: secret1, instanceId: "flock-1" }),
          { mode: 0o600 }
        );
        child.stdin?.write(`6\tREMOVE_DISCOVERY\t${pathB64}\t${secret1}\n`);
        expect(await nextLine()).toBe("6\tOK");
        expect(existsSync(instancePath)).toBe(false);

        // A1R4-12: Target-is-directory must fail PUBLISH_DISCOVERY and NEVER move temp into the directory
        mkdirSync(instancePath);
        child.stdin?.write(`7\tPUBLISH_DISCOVERY\t${pathB64}\t${payloadB64}\n`);
        const dirReply = await nextLine();
        expect(dirReply).toMatch(/^7\tERR\t/);
        expect(lstatSync(instancePath).isDirectory()).toBe(true);
        const dirEntries = await import("node:fs").then((fs) => fs.readdirSync(instancePath));
        expect(dirEntries).toEqual([]);
      } finally {
        child.stdin?.end();
        child.kill("SIGKILL");
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "preserves raw uncollapsed symlink/.. segments through classifySqliteTarget so classifier and resolver agree (A1R4-6)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r4-6-")));
      const cwdDir = join(dir, "work");
      const otherNested = join(dir, "other", "nested");
      const otherLeaf = join(otherNested, "dir");
      mkdirSync(cwdDir, { recursive: true });
      mkdirSync(otherLeaf, { recursive: true });
      symlinkSync(otherLeaf, join(cwdDir, "alias"));

      const origCwd = process.cwd();
      process.chdir(cwdDir);
      try {
        const classified = classifySqliteTarget("alias/../app.db");
        expect(classified.transient).toBe(false);
        if (classified.transient) return;

        const fromClassified = await resolveCanonicalDbLocation(classified.rawDiskPath);
        const fromDirect = await resolveCanonicalDbLocation("alias/../app.db");
        const expected = {
          dbDir: otherNested,
          dbPath: join(otherNested, "app.db")
        };
        expect(fromClassified).toEqual(expected);
        expect(fromDirect).toEqual(expected);
      } finally {
        process.chdir(origCwd);
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "rejects dangling SERVER.INSTANCE.JSON symlink with uppercase spelling on disk (A1R4-15)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r4-15-")));
      const dbPath = join(dir, "app.sqlite3");
      symlinkSync("missing-target.json", join(dir, "SERVER.INSTANCE.JSON"));
      await expect(resolveCanonicalDbLocation(dbPath)).rejects.toBeInstanceOf(
        ReservedDbPathError
      );
    }
  );

  it.skipIf(process.platform === "win32")(
    "keeps writer.lock held by a still-live helper until async onLost finishes closing writers (A1R4-7)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r4-7-")));
      const lockPath = join(dir, WRITER_LOCK_FILE);

      let releaseOnLost!: () => void;
      const onLostGate = new Promise<void>((res) => {
        releaseOnLost = res;
      });
      let onLostStartedResolve!: () => void;
      const onLostStarted = new Promise<void>((res) => {
        onLostStartedResolve = res;
      });

      const lockRes = await tryAcquireWriterLockDetailed(dir, {
        instanceId: "a1r4-7-owner",
        appName: "nodetool-server",
        rpcTimeoutMs: 120,
        onLost: async () => {
          onLostStartedResolve();
          await onLostGate;
        }
      });
      expect(lockRes.status).toBe("locked");
      if (lockRes.status !== "locked") return;
      held = lockRes.handle;

      // Freeze helper so PING times out while the helper STILL holds OS flock(writer.lock).
      process.kill(held.helperPid!, "SIGSTOP");
      try {
        expect(await held.ping()).toBe(false);
        await onLostStarted;

        // RPC channel is retired immediately, but helper MUST still hold writer.lock until onLost finishes!
        expect(held.isLost).toBe(true);
        expect(held.isAliveSync()).toBe(false);
        expect(await tryAcquireWriterLock(dir, "in-process-contender")).toBeNull();

        const externalBusyDuringOnLost = await new Promise<string>((res, rej) => {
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
          probe.once("error", rej);
          probe.once("exit", () => res(out.trim()));
        });
        expect(externalBusyDuringOnLost).toBe("BUSY");

        // Now finish closing writers inside onLost; helper should be terminated and lock released.
        releaseOnLost();
        const reacquired = await acquireWriterLock(dir, {
          instanceId: "successor-after-onlost",
          timeoutMs: 3_000,
          pollMs: 25
        });
        expect(reacquired.lockPath).toBe(lockPath);
        await reacquired.release();
        held = null;
      } finally {
        if (held?.helperPid) {
          try {
            process.kill(held.helperPid, "SIGCONT");
          } catch {
            // ignore
          }
          try {
            process.kill(held.helperPid, "SIGKILL");
          } catch {
            // ignore
          }
        }
      }
    }
  );

  it("distinguishes missing /proc filesystem from missing /proc/<pid>/stat on Linux (A1R4-16)", () => {
    const enoent = Object.assign(new Error("ENOENT"), { code: "ENOENT" });

    // Case 1: /proc is NOT mounted -> falls back to `ps` instead of returning dead!
    // SAFETY: the zombie probe reads only status, stdout and error from a spawnSync result.
    const livePs = () =>
      ({ status: 0, stdout: "S\n", stderr: "", error: undefined }) as ReturnType<typeof spawnSync>;
    expect(
      isPosixProcessZombieOrGoneSync(12345, {
        platform: "linux",
        existsSync: (p) => p === "/bin/ps",
        readFileSync: () => {
          throw enoent;
        },
        // SAFETY: the probe calls spawnSync("ps", ...) once and reads only the fields the double returns.
        spawnSync: livePs as typeof spawnSync
      })
    ).toBe(false);

    // Case 2: /proc is NOT mounted and `ps` itself fails (e.g. procps without /proc) -> returns false so pipe ping() decides
    // SAFETY: the zombie probe reads only status, stdout and error from a spawnSync result.
    const brokenPs = () =>
      ({ status: 1, stdout: "", stderr: "Error, do this: mount -t proc proc /proc\n", error: undefined }) as ReturnType<
        typeof spawnSync
      >;
    expect(
      isPosixProcessZombieOrGoneSync(12345, {
        platform: "linux",
        existsSync: (p) => p === "/bin/ps",
        readFileSync: () => {
          throw enoent;
        },
        // SAFETY: the probe calls spawnSync("ps", ...) once and reads only the fields the double returns.
        spawnSync: brokenPs as typeof spawnSync
      })
    ).toBe(false);

    // Case 3: /proc is NOT mounted, `ps` works and reports zombie "Z" -> returns true
    // SAFETY: the zombie probe reads only status, stdout and error from a spawnSync result.
    const zombiePs = () =>
      ({ status: 0, stdout: "Z+\n", stderr: "", error: undefined }) as ReturnType<typeof spawnSync>;
    expect(
      isPosixProcessZombieOrGoneSync(12345, {
        platform: "linux",
        existsSync: (p) => p === "/bin/ps",
        readFileSync: () => {
          throw enoent;
        },
        // SAFETY: the probe calls spawnSync("ps", ...) once and reads only the fields the double returns.
        spawnSync: zombiePs as typeof spawnSync
      })
    ).toBe(true);

    // Case 4: /proc IS mounted with matching self PID and /proc/<pid>/stat is ENOENT -> genuinely gone (returns true)
    expect(
      isPosixProcessZombieOrGoneSync(12345, {
        platform: "linux",
        currentPid: 4242,
        existsSync: (p) => p === "/proc" || p === "/proc/self/stat",
        readFileSync: (p) => {
          if (p === "/proc/self/stat") return "4242 (node) S 1 4242 4242 0 -1\n";
          throw enoent;
        },
        // SAFETY: the probe calls spawnSync("ps", ...) once and reads only the fields the double returns.
        spawnSync: livePs as typeof spawnSync
      })
    ).toBe(true);

    // Case 5 (A1R5-15): Host procfs mounted into private PID namespace (/proc/self/stat PID != currentPid)
    // -> must NOT trust /proc/<pid>/stat or `ps`; fall back to child handle + signal probe + RPC ping()
    let readTargetStat = false;
    let invokedPs = false;
    expect(
      isPosixProcessZombieOrGoneSync(12345, {
        platform: "linux",
        currentPid: 42,
        existsSync: (p) => p === "/proc" || p === "/proc/self/stat" || p === "/bin/ps",
        readFileSync: (p) => {
          if (p === "/proc/self/stat") return "98765 (node) S 1 98765 98765 0 -1\n";
          readTargetStat = true;
          return "12345 (other) Z 1 1 1 0 -1\n";
        },
        // SAFETY: the probe calls spawnSync("ps", ...) once and reads only the fields the double returns.
        spawnSync: (() => {
          invokedPs = true;
          return zombiePs();
        }) as typeof spawnSync
      })
    ).toBe(false);
    expect(readTargetStat).toBe(false);
    expect(invokedPs).toBe(false);
  });

  it("throws WriterLockRpcTimeoutError with timedOut=true on RPC timeout (A1R4-8)", () => {
    const err = new WriterLockRpcTimeoutError(SERVER_INSTANCE_LOCK_FILE, 7);
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(WriterLockRpcTimeoutError);
    expect(err.timedOut).toBe(true);
    expect(err.message).toMatch(/timed out/i);
  });

  it.skipIf(process.platform === "win32")(
    "rejects missing, invalid, or mismatched inherited fd 9 in NODE_FLOCK_RPC_SCRIPT before writing metadata or printing LOCKED (A1R5-7)",
    () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-flock-fd-check-")));
      const lockPath = join(dir, WRITER_LOCK_FILE);
      const otherPath = join(dir, "other.lock");
      writeFileSync(lockPath, "original-meta\n");
      writeFileSync(otherPath, "other-meta\n");

      // 1. Missing NODETOOL_FLOCK_FD -> must exit non-zero, never write metadata or print LOCKED
      const missingFd = spawnSync(
        process.execPath,
        ["-e", NODE_FLOCK_RPC_SCRIPT, lockPath, '{"pid":1}\n'],
        { encoding: "utf8", env: { ...process.env, NODETOOL_FLOCK_FD: "" } }
      );
      expect(missingFd.status).not.toBe(0);
      expect(missingFd.stdout).not.toContain("LOCKED");
      expect(readFileSync(lockPath, "utf8")).toBe("original-meta\n");

      // 2. Closed/invalid fd 9 -> must exit non-zero, never write metadata or print LOCKED
      const closedFd = spawnSync(
        process.execPath,
        ["-e", NODE_FLOCK_RPC_SCRIPT, lockPath, '{"pid":1}\n'],
        { encoding: "utf8", env: { ...process.env, NODETOOL_FLOCK_FD: "9" } }
      );
      expect(closedFd.status).not.toBe(0);
      expect(closedFd.stdout).not.toContain("LOCKED");
      expect(readFileSync(lockPath, "utf8")).toBe("original-meta\n");

      // 3. fd 9 open on a DIFFERENT file (wrong inode) -> must exit non-zero, never write metadata or print LOCKED
      const wrongInode = spawnSync(
        "sh",
        [
          "-c",
          'exec 9<>"$5" || exit 3; NODETOOL_FLOCK_FD=9 exec "$2" -e "$3" "$1" "$4"',
          "_",
          lockPath,
          process.execPath,
          NODE_FLOCK_RPC_SCRIPT,
          '{"pid":1}\n',
          otherPath
        ],
        { encoding: "utf8" }
      );
      expect(wrongInode.status).not.toBe(0);
      expect(wrongInode.stdout).not.toContain("LOCKED");
      expect(readFileSync(lockPath, "utf8")).toBe("original-meta\n");
      expect(readFileSync(otherPath, "utf8")).toBe("other-meta\n");
    }
  );

  it.skipIf(process.platform === "win32")(
    "distinguishes flock contention (BUSY) from non-contention flock errors (ERR) in FLOCK_SH_LOCK_SCRIPT (A1R5-17)",
    () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-flock-err-check-")));
      const lockPath = join(dir, WRITER_LOCK_FILE);
      writeFileSync(lockPath, '{"pid":999,"appName":"incumbent"}\n');

      const makeFakeFlock = (name: string, body: string): string => {
        const binDir = join(dir!, name);
        mkdirSync(binDir, { recursive: true });
        const scriptPath = join(binDir, "flock");
        writeFileSync(scriptPath, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
        return binDir;
      };

      // 1. Contention exit code 75 -> BUSY + exit 0
      const busyBin = makeFakeFlock("bin-busy", "exit 75");
      const busyRes = spawnSync(
        "sh",
        ["-c", FLOCK_SH_LOCK_SCRIPT, "_", lockPath, process.execPath, NODE_FLOCK_RPC_SCRIPT, '{"pid":1}\n'],
        { encoding: "utf8", env: { ...process.env, PATH: `${busyBin}:${process.env.PATH ?? ""}` } }
      );
      expect(busyRes.status).toBe(0);
      expect(busyRes.stdout).toMatch(/^BUSY\t/);
      expect(busyRes.stdout).toContain("incumbent");

      // 2. Real non-contention flock failure (e.g. ENOLCK / EOPNOTSUPP) -> ERR + non-zero exit (NOT BUSY)
      const errBin = makeFakeFlock("bin-err", 'echo "flock: 9: Operation not supported" >&2; exit 71');
      const errRes = spawnSync(
        "sh",
        ["-c", FLOCK_SH_LOCK_SCRIPT, "_", lockPath, process.execPath, NODE_FLOCK_RPC_SCRIPT, '{"pid":1}\n'],
        { encoding: "utf8", env: { ...process.env, PATH: `${errBin}:${process.env.PATH ?? ""}` } }
      );
      expect(errRes.status).toBe(71);
      expect(errRes.stdout).toMatch(/^ERR\t.*Operation not supported/);
      expect(errRes.stdout).not.toMatch(/^BUSY/);

      // 3. Minimal flock without -E support: clean exit 1 (empty stderr) -> BUSY; stderr error -> ERR
      const noEBusyBin = makeFakeFlock(
        "bin-noe-busy",
        'case "$*" in *-E*) echo "flock: invalid option -- E" >&2; exit 64 ;; *) exit 1 ;; esac'
      );
      const noEBusyRes = spawnSync(
        "sh",
        ["-c", FLOCK_SH_LOCK_SCRIPT, "_", lockPath, process.execPath, NODE_FLOCK_RPC_SCRIPT, '{"pid":1}\n'],
        { encoding: "utf8", env: { ...process.env, PATH: `${noEBusyBin}:${process.env.PATH ?? ""}` } }
      );
      expect(noEBusyRes.status).toBe(0);
      expect(noEBusyRes.stdout).toMatch(/^BUSY\t/);

      const noEErrBin = makeFakeFlock(
        "bin-noe-err",
        'case "$*" in *-E*) echo "flock: invalid option -- E" >&2; exit 64 ;; *) echo "flock: No locks available" >&2; exit 1 ;; esac'
      );
      const noEErrRes = spawnSync(
        "sh",
        ["-c", FLOCK_SH_LOCK_SCRIPT, "_", lockPath, process.execPath, NODE_FLOCK_RPC_SCRIPT, '{"pid":1}\n'],
        { encoding: "utf8", env: { ...process.env, PATH: `${noEErrBin}:${process.env.PATH ?? ""}` } }
      );
      expect(noEErrRes.status).toBe(1);
      expect(noEErrRes.stdout).toMatch(/^ERR\t.*No locks available/);
    }
  );

  it.skipIf(process.platform === "win32")(
    "rejects numeric secret and uppercase SECRET in Perl/Python/PowerShell REMOVE_DISCOVERY and propagates non-ENOENT unlink errors (A1R5-9, A1R5-10)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-discovery-strict-")));
      const instancePath = join(dir, SERVER_INSTANCE_FILE);

      // Verify PowerShell script reads directly without File::Exists (A1R6-11),
      // uses strict JSON readers (JsonDocument + Get-StrictJsonSecret RFC 8259
      // fallback) with exact ordinal property-name matching (A1R7-15, A1R8-9),
      // avoids JsonReaderWriterFactory, ConvertFrom-Json, JavaScriptSerializer,
      // and culture-sensitive -ceq, and compares UTF-8 bytes in constant time (-bxor).
      const psSpec = buildWindowsLockSpawnSpec(join(dir, SERVER_INSTANCE_LOCK_FILE), '{"pid":1}\n');
      const psEncoded = psSpec.args[psSpec.args.indexOf("-EncodedCommand") + 1]!;
      const psScript = Buffer.from(psEncoded, "base64").toString("utf16le");
      const removeSection = psScript.slice(psScript.indexOf('$cmd -eq "REMOVE_DISCOVERY"'));
      expect(removeSection).not.toContain("[System.IO.File]::Exists($target)");
      expect(removeSection).not.toContain("ConvertFrom-Json");
      expect(removeSection).not.toContain("JavaScriptSerializer");
      expect(removeSection).not.toContain("JsonReaderWriterFactory");
      expect(removeSection).not.toContain("-ceq");
      expect(removeSection).toContain("[System.IO.File]::ReadAllText($target");
      expect(removeSection).toContain("[System.IO.FileNotFoundException]");
      expect(removeSection).toContain("[System.IO.DirectoryNotFoundException]");
      expect(removeSection).toContain("[System.Text.Json.JsonDocument]::Parse($raw)");
      expect(removeSection).toContain("[System.Text.Json.JsonValueKind]::String");
      expect(removeSection).toContain("$prop.NameEquals('secret')");
      expect(removeSection).toContain("Get-StrictJsonSecret $raw");
      expect(psScript).toContain("function Get-StrictJsonSecret");
      expect(psScript).toContain("[System.StringComparison]::Ordinal");
      expect(removeSection).toContain("-bxor");

      held = await tryAcquireWriterLock(dir, {
        lockFileName: SERVER_INSTANCE_LOCK_FILE,
        instanceId: "strict-secret-check",
        appName: "nodetool-server"
      });
      expect(held).not.toBeNull();

      // 1. Numeric JSON secret must NOT match string hex expectedSecret
      writeFileSync(instancePath, '{"secret":123456}\n', { mode: 0o600 });
      await held!.removeDiscovery("123456");
      expect(existsSync(instancePath)).toBe(true);

      // 2. Uppercase "SECRET" key must NOT match exact-case "secret"
      const hexSecret = "a".repeat(64);
      writeFileSync(instancePath, JSON.stringify({ SECRET: hexSecret }), { mode: 0o600 });
      await held!.removeDiscovery(hexSecret);
      expect(existsSync(instancePath)).toBe(true);

      // 2b. Embedded NUL in key name ("secret\u0000") must NOT match exact ordinal "secret" (A1R7-15)
      writeFileSync(instancePath, `{"secret\\u0000":"${hexSecret}"}\n`, { mode: 0o600 });
      await held!.removeDiscovery(hexSecret);
      expect(existsSync(instancePath)).toBe(true);

      // 2c. Malformed JSON with unquoted property name, trailing comma, or NaN must NOT match (A1R7-15, A1R8-9)
      writeFileSync(instancePath, `{secret:"${hexSecret}"}\n`, { mode: 0o600 });
      await held!.removeDiscovery(hexSecret);
      expect(existsSync(instancePath)).toBe(true);

      writeFileSync(instancePath, `{"secret":"${hexSecret}",}\n`, { mode: 0o600 });
      await held!.removeDiscovery(hexSecret);
      expect(existsSync(instancePath)).toBe(true);

      writeFileSync(instancePath, `{"x":NaN,"secret":"${hexSecret}"}\n`, { mode: 0o600 });
      await held!.removeDiscovery(hexSecret);
      expect(existsSync(instancePath)).toBe(true);

      // 3. Matching exact-case string secret removes file
      writeFileSync(instancePath, JSON.stringify({ secret: hexSecret }), { mode: 0o600 });
      await held!.removeDiscovery(hexSecret);
      expect(existsSync(instancePath)).toBe(false);

      // 4. Non-ENOENT unlink failure (read-only dir when non-root) must reject instead of returning OK (`A1R5-9`)
      if (process.getuid !== undefined && process.getuid() !== 0) {
        writeFileSync(instancePath, JSON.stringify({ secret: hexSecret }), { mode: 0o600 });
        chmodSync(dir, 0o500);
        try {
          await expect(held!.removeDiscovery(hexSecret)).rejects.toThrow(/Discovery removal failed/i);
          expect(existsSync(instancePath)).toBe(true);
        } finally {
          chmodSync(dir, 0o700);
        }
      }

      await held!.release();
      held = null;
    }
  );

  it.skipIf(process.platform === "win32")(
    "keeps '/' as the only path separator in classifySqliteTarget when POSIX cwd ends with backslash (A1R5-13)",
    () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-posix-backslash-")));
      const cwdWithBackslash = join(dir, "project\\");
      mkdirSync(cwdWithBackslash, { recursive: true });
      const origCwd = process.cwd();
      process.chdir(cwdWithBackslash);
      try {
        const classified = classifySqliteTarget("alias/../app.db");
        expect(classified.transient).toBe(false);
        if (classified.transient) return;
        expect(classified.rawDiskPath).toBe(`${cwdWithBackslash}/alias/../app.db`);
      } finally {
        process.chdir(origCwd);
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "propagates EACCES from readdirSync in assertNotReservedDbControlFile instead of bypassing dangling-link checks (A1R5-14)",
    async () => {
      if (process.getuid !== undefined && process.getuid() === 0) {
        return;
      }
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-unlistable-dir-")));
      const lockedDir = join(dir, "no-read");
      mkdirSync(lockedDir, { recursive: true });
      chmodSync(lockedDir, 0o300);
      try {
        await expect(
          assertNotReservedDbControlFile(join(lockedDir, "app.db"), lockedDir)
        ).rejects.toThrow(/EACCES|permission denied/i);
      } finally {
        chmodSync(lockedDir, 0o700);
      }
    }
  );

  it.skipIf(process.platform === "win32")(
    "rejects unquoted 64-digit integer secret and accepts quoted 64-digit string secret in Perl REMOVE_DISCOVERY (A1R6-12)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-discovery-64digit-")));
      const instancePath = join(dir, SERVER_INSTANCE_FILE);
      const sixtyFourDigits = "1".repeat(64);

      held = await tryAcquireWriterLock(dir, {
        lockFileName: SERVER_INSTANCE_LOCK_FILE,
        instanceId: "a1r6-12-check",
        appName: "nodetool-server"
      });
      expect(held).not.toBeNull();

      // 1. Unquoted 64-digit JSON integer must decode as Math::BigInt (ref) and be REJECTED
      writeFileSync(instancePath, `{"secret":${sixtyFourDigits}}\n`, { mode: 0o600 });
      await held!.removeDiscovery(sixtyFourDigits);
      expect(existsSync(instancePath)).toBe(true);

      // 2. Quoted 64-digit JSON string must match and remove the discovery file
      writeFileSync(instancePath, `{"secret":"${sixtyFourDigits}"}\n`, { mode: 0o600 });
      await held!.removeDiscovery(sixtyFourDigits);
      expect(existsSync(instancePath)).toBe(false);

      await held!.release();
      held = null;
    }
  );

  it("passes { bigint: true } to fstatSync and statSync in NODE_FLOCK_RPC_SCRIPT (A1R6-9)", () => {
    expect(NODE_FLOCK_RPC_SCRIPT).toContain("fs.fstatSync(lockFd, { bigint: true })");
    expect(NODE_FLOCK_RPC_SCRIPT).toContain("fs.statSync(lockPath, { bigint: true })");
  });

  it.skipIf(process.platform === "win32")(
    "emits BUSY only on EAGAIN/EWOULDBLOCK and ERR on ENOLCK/EOPNOTSUPP in PERL_LOCK_SCRIPT (A1R6-17)",
    () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-perl-flock-errno-")));
      const lockPath = join(dir, WRITER_LOCK_FILE);
      writeFileSync(lockPath, '{"pid":777,"appName":"incumbent"}\n');

      const runWithFakeFlockErrno = (errnoName: string) =>
        spawnSync(
          "/usr/bin/perl",
          [
            "-MErrno",
            "-e",
            `BEGIN { *CORE::GLOBAL::flock = sub (*$) { $! = Errno::${errnoName}(); return 0; }; }\n${PERL_LOCK_SCRIPT}`,
            lockPath,
            '{"pid":1}\n'
          ],
          { encoding: "utf8" }
        );

      const eagain = runWithFakeFlockErrno("EAGAIN");
      expect(eagain.status).toBe(0);
      expect(eagain.stdout).toMatch(/^BUSY\t/);
      expect(eagain.stdout).toContain("incumbent");

      const ewouldblock = runWithFakeFlockErrno("EWOULDBLOCK");
      expect(ewouldblock.status).toBe(0);
      expect(ewouldblock.stdout).toMatch(/^BUSY\t/);

      const enolck = runWithFakeFlockErrno("ENOLCK");
      expect(enolck.status).not.toBe(0);
      expect(enolck.stdout).toMatch(/^ERR\t/);
      expect(enolck.stdout).not.toMatch(/^BUSY/);

      const eopnotsupp = runWithFakeFlockErrno("EOPNOTSUPP");
      expect(eopnotsupp.status).not.toBe(0);
      expect(eopnotsupp.stdout).toMatch(/^ERR\t/);
      expect(eopnotsupp.stdout).not.toMatch(/^BUSY/);
    }
  );

  it.skipIf(process.platform === "win32")(
    "clears cached releasePromise on terminateLostHelper rejection so retries await confirmed exit (A1R6-5)",
    async () => {
      dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-a1r6-5-")));
      const lockRes = await tryAcquireWriterLockDetailed(dir, {
        instanceId: "a1r6-5-owner",
        appName: "nodetool-server"
      });
      expect(lockRes.status).toBe("locked");
      if (lockRes.status !== "locked") return;
      held = lockRes.handle;

      const helperPid = held.helperPid!;
      // Suspend the helper before the first terminateLostHelper() attempt so closing
      // stdin inside releaseChild() cannot let the helper exit on EOF before the
      // contention assertion runs (A1R7-17).
      process.kill(helperPid, "SIGSTOP");

      const origKill = ChildProcess.prototype.kill;
      let blockedOnce = false;
      const killSpy = vi.spyOn(ChildProcess.prototype, "kill").mockImplementation(function (
        this: ChildProcess,
        signal?: NodeJS.Signals | number
      ) {
        if (this.pid === helperPid && signal === "SIGKILL" && !blockedOnce) {
          blockedOnce = true;
          throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
        }
        return origKill.call(this, signal);
      });

      try {
        // First attempt rejects with EPERM; handle MUST NOT permanently cache the rejected promise
        await expect(held.terminateLostHelper()).rejects.toThrow(/operation not permitted/i);

        // Helper is still suspended & alive, so in-process and OS locks remain held
        expect(await tryAcquireWriterLock(dir, "premature-contender")).toBeNull();

        // Retry succeeds, sends SIGKILL (which terminates a SIGSTOP'd process),
        // awaits confirmed exit, and releases the lock
        await held.terminateLostHelper();
        held = null;

        // Lock can now be acquired cleanly
        const successor = await acquireWriterLock(dir, {
          instanceId: "a1r6-5-successor",
          timeoutMs: 2_000,
          pollMs: 25
        });
        await successor.release();
      } finally {
        killSpy.mockRestore();
        // A1R8-14: Never signal a raw numeric PID after `held` has already
        // been confirmed exited and cleared (avoids PID-reuse signaling).
        if (held) {
          const activePid = held.helperPid;
          if (activePid !== undefined) {
            try {
              process.kill(activePid, "SIGCONT");
            } catch {
              // Helper already exited
            }
          }
          await held.terminateLostHelper().catch(() => undefined);
          held = null;
        }
      }
    }
  );

  it("maps Windows drive-relative paths against that drive's cwd in classifySqliteTarget and resolvePathFollowingSymlinks (A1R8-8)", () => {
    const enoent = (): never => {
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    };
    const fakeWin32Api = {
      basename: win32.basename,
      dirname: win32.dirname,
      isAbsolute: win32.isAbsolute,
      join: win32.join,
      parse: win32.parse,
      sep: win32.sep,
      resolve: (...segments: string[]) => {
        if (segments.length === 1 && segments[0] === "C:.") {
          return "C:\\drive-c\\work";
        }
        if (segments.length === 1 && segments[0] === "E:.") {
          return "E:\\drive-e\\base";
        }
        return win32.resolve(...segments);
      }
    };

    const classified = classifySqliteTarget("C:sub\\..\\ledger.db", {
      platform: "win32",
      pathApi: fakeWin32Api,
      cwd: () => "D:\\work"
    });
    expect(classified.transient).toBe(false);
    if (!classified.transient) {
      expect(classified.rawDiskPath).toBe("C:\\drive-c\\work\\sub\\..\\ledger.db");
      expect(classified.rawDiskPath).not.toContain("D:\\work");
    }

    const resolvedFromRaw = resolvePathFollowingSymlinks("C:sub\\..\\ledger.db", {
      platform: "win32",
      pathApi: fakeWin32Api,
      cwd: () => "D:\\work",
      realpath: enoent,
      lstat: enoent
    });
    expect(resolvedFromRaw).toBe("C:\\drive-c\\work\\ledger.db");

    // Drive-relative symlink target must also resolve against its target drive's cwd
    const resolvedViaSymlink = resolvePathFollowingSymlinks("C:alias\\..\\ledger.db", {
      platform: "win32",
      pathApi: fakeWin32Api,
      cwd: () => "D:\\work",
      realpath: enoent,
      lstat: (p) => {
        if (p === "C:\\drive-c\\work\\alias") {
          return { isSymbolicLink: () => true, isDirectory: () => false };
        }
        return enoent();
      },
      readlink: () => "E:linked\\nested"
    });
    expect(resolvedViaSymlink).toBe("E:\\drive-e\\base\\linked\\ledger.db");
  });

  it("rejects ENOTDIR traversal through an existing regular file instead of resolving an unrelated DB (A1R8-5)", async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-enotdir-config-")));
    const origCwd = process.cwd();
    const regularFile = join(dir, "package.json");
    writeFileSync(regularFile, "{}\n");
    process.chdir(dir);
    try {
      const badPath = "package.json/x/../../ledger.db";
      const classified = classifySqliteTarget(badPath);
      expect(classified.transient).toBe(false);
      if (classified.transient) return;

      let syncErr: NodeJS.ErrnoException | null = null;
      try {
        resolvePathFollowingSymlinks(classified.rawDiskPath);
      } catch (err) {
        // SAFETY: resolvePathFollowingSymlinks throws only Node system errors, which carry `code`.
        syncErr = err as NodeJS.ErrnoException;
      }
      expect(syncErr?.code).toBe("ENOTDIR");

      await expect(resolveCanonicalDbLocation(classified.rawDiskPath)).rejects.toMatchObject({
        code: "ENOTDIR"
      });
      expect(existsSync(join(dir, "ledger.db"))).toBe(false);

      // Also verify the component-walk branch when realpath throws ENOENT
      const enoent = (): never => {
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      };
      let walkErr: NodeJS.ErrnoException | null = null;
      try {
        resolvePathFollowingSymlinks(badPath, {
          cwd: () => dir!,
          realpath: enoent,
          lstat: (p) => {
            if (p === regularFile) {
              return { isSymbolicLink: () => false, isDirectory: () => false };
            }
            return enoent();
          }
        });
      } catch (err) {
        // SAFETY: resolvePathFollowingSymlinks throws only Node system errors, which carry `code`.
        walkErr = err as NodeJS.ErrnoException;
      }
      expect(walkErr?.code).toBe("ENOTDIR");
    } finally {
      process.chdir(origCwd);
    }
  });

  it("enforces strict RFC 8259 JSON in both PowerShell REMOVE_DISCOVERY paths and Python fallback (A1R8-9)", () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-ps-strict-json-")));
    const psSpec = buildWindowsLockSpawnSpec(join(dir, SERVER_INSTANCE_LOCK_FILE), '{"pid":1}\n');
    const psEncoded = psSpec.args[psSpec.args.indexOf("-EncodedCommand") + 1]!;
    const psScript = Buffer.from(psEncoded, "base64").toString("utf16le");

    // 1. Structural guarantee: JsonReaderWriterFactory is completely removed,
    // and both JsonDocument + Get-StrictJsonSecret strict RFC 8259 paths exist.
    expect(psScript).not.toContain("JsonReaderWriterFactory");
    expect(psScript).not.toContain("ConvertFrom-Json");
    expect(psScript).not.toContain("JavaScriptSerializer");
    expect(psScript).toContain("[System.Text.Json.JsonDocument]::Parse($raw)");
    expect(psScript).toContain("$prop.NameEquals('secret')");
    expect(psScript).toContain("function Get-StrictJsonSecret");
    expect(psScript).toContain("[string]::Equals($key, 'secret', [System.StringComparison]::Ordinal)");

    const cases: Array<{ name: string; payload: string; shouldDelete: boolean }> = [
      { name: "trailing comma", payload: '{"secret":"aa",}', shouldDelete: false },
      { name: "NaN value", payload: '{"x":NaN,"secret":"aa"}', shouldDelete: false },
      { name: "unquoted key", payload: '{secret:"aa"}', shouldDelete: false },
      { name: "embedded NUL key", payload: '{"secret\\u0000":"aa"}', shouldDelete: false },
      { name: "uppercase key", payload: '{"SECRET":"aa"}', shouldDelete: false },
      { name: "numeric secret", payload: '{"secret":123}', shouldDelete: false },
      { name: "trailing tokens", payload: '{"secret":"aa"} extra', shouldDelete: false },
      { name: "valid matching control", payload: '{"secret":"aa"}', shouldDelete: true }
    ];

    // 2. If PowerShell (`pwsh` or `powershell.exe`) is available, run BOTH
    // PowerShell reader paths (JsonDocument AND forced fallback Get-StrictJsonSecret)
    // live against real files!
    const psCandidates = process.platform === "win32" ? ["pwsh.exe", psSpec.command] : ["pwsh"];
    const psBin = psCandidates.find(
      (bin) => spawnSync(bin, ["-NoProfile", "-Command", "exit 0"], { encoding: "utf8" }).status === 0
    );
    if (psBin) {
      const parserDefsEnd = psScript.indexOf("$fs = $null");
      const parserDefs = psScript.slice(psScript.indexOf("function Read-JsonWs"), parserDefsEnd);
      const removeStart = psScript.indexOf('if ($raw -ne $null)');
      const removeEnd = psScript.indexOf('[Console]::Out.WriteLine("$reqId`tOK")', removeStart);
      const removeBody = psScript.slice(removeStart, removeEnd);

      const runPsReader = (mode: "jsonDocument" | "fallback", payload: string): boolean => {
        const target = join(dir!, `ps-${mode}.json`);
        writeFileSync(target, payload, "utf8");
        const modeBody =
          mode === "fallback"
            ? removeBody.replace(
                "([System.Management.Automation.PSTypeName]'System.Text.Json.JsonDocument').Type -ne $null",
                "$false"
              )
            : removeBody;
        // As in the live helper, acknowledge completion after a caught parse error.
        // Ending on the catch itself leaves PowerShell's exit status at 1.
        const harness = `${parserDefs}\n$target = $env:TEST_TARGET\n$expected = 'aa'\n$raw = [System.IO.File]::ReadAllText($target, [System.Text.Encoding]::UTF8)\n${modeBody}\n[Console]::Out.WriteLine("OK")\n`;
        const encoded = Buffer.from(harness, "utf16le").toString("base64");
        const res = spawnSync(psBin, ["-NoProfile", "-EncodedCommand", encoded], {
          encoding: "utf8",
          env: { ...process.env, TEST_TARGET: target }
        });
        expect(res.status, res.error?.message ?? res.stderr).toBe(0);
        expect(res.stdout.trim()).toBe("OK");
        return !existsSync(target);
      };

      for (const tc of cases) {
        expect(runPsReader("jsonDocument", tc.payload), `JsonDocument: ${tc.name}`).toBe(tc.shouldDelete);
        expect(runPsReader("fallback", tc.payload), `Fallback parser: ${tc.name}`).toBe(tc.shouldDelete);
      }
    }

    // 3. Deterministic non-Windows behavioral verification of the exact Python
    // helper script (which also enforces strict RFC 8259 via parse_constant)
    // when python3 is present.
    if (process.platform !== "win32") {
      const pySpec = buildPythonLockSpawnSpec(join(dir, SERVER_INSTANCE_LOCK_FILE), '{"pid":1}\n');
      if (pySpec) {
        const target = join(dir, SERVER_INSTANCE_FILE);
        const targetB64 = Buffer.from(target, "utf8").toString("base64");
        for (const tc of cases) {
          writeFileSync(target, tc.payload, "utf8");
          const res = spawnSync(pySpec.command, pySpec.args, {
            encoding: "utf8",
            input: `1\tREMOVE_DISCOVERY\t${targetB64}\taa\n`
          });
          expect(res.status, `python3 ${tc.name}`).toBe(0);
          expect(res.stdout).toContain("1\tOK");
          expect(!existsSync(target), `python3 ${tc.name}`).toBe(tc.shouldDelete);
        }
      }
    }
  }, 60000);
});
