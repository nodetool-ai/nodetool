import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  WRITER_LOCK_FILE,
  WriterLockBusyError,
  acquireWriterLock,
  tryAcquireWriterLock,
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

  it("enforces in-process mutual exclusion and writes holder metadata", async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "nodetool-writer-lock-")));
    held = await tryAcquireWriterLock(dir, "inst-1");
    expect(held).not.toBeNull();
    expect(held?.lockPath).toBe(join(dir, WRITER_LOCK_FILE));

    const meta = JSON.parse(readFileSync(held!.lockPath, "utf8")) as {
      pid: number;
      instanceId: string;
    };
    expect(meta.pid).toBe(process.pid);
    expect(meta.instanceId).toBe("inst-1");

    // Second in-process attempt must return null / time out with WriterLockBusyError
    expect(await tryAcquireWriterLock(dir, "inst-2")).toBeNull();
    await expect(
      acquireWriterLock(dir, { instanceId: "inst-2", timeoutMs: 80, pollMs: 20 })
    ).rejects.toBeInstanceOf(WriterLockBusyError);

    await held!.release();
    held = null;

    // After release, re-acquire succeeds
    held = await tryAcquireWriterLock(dir, "inst-3");
    expect(held).not.toBeNull();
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
});
