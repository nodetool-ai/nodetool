import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DaemonError } from "../src/errors.js";
import {
  caseRuleFor,
  checkEndpointDir,
  endpointFor,
  endpointKey,
  namesDatabase,
  runtimeDir,
  sameFileName,
  socketPath,
  type FolderIdentity
} from "../src/endpoint.js";

const made: string[] = [];

afterEach(async () => {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("endpoint", () => {
  // The reference keys of tst_daemon_wire, from `printf '<input>' | shasum -a 256`.
  it("computes the keys of tst_daemon_wire", () => {
    expect(endpointKey({ volume: 1n, file: 2n })).toBe("b598b3a62a3f7ced");
    expect(endpointKey({ volume: 18446744073709551615n, file: 42n }, "S-1-5-21-3623811015-3361044348-30300820-1013")).toBe("a46c8e2bf8ad1727");
    expect(endpointKey({ volume: 1n, file: 2n }, "S-1-5-21-3623811015-3361044348-30300820-1013-1111111111-2222222222-33")).toBe(
      "e24754f0babc566e"
    );
    expect(endpointKey({ volume: 1n, file: 2n }, "S-1-5-21-3623811015-3361044348-30300820-1013-1111111111")).toBe("bc54bc1752295807");
    expect(endpointKey({ volume: 1n, file: 2n })).not.toBe(endpointKey({ volume: 2n, file: 1n }));
  });

  it("names the socket and refuses one that does not fit sun_path", () => {
    expect(socketPath("/run/user/501", "3fa9c1d2e4b5a697")).toBe("/run/user/501/nodetool-daemon/3fa9c1d2e4b5a697.sock");
    expect(() => socketPath(`/${"a".repeat(120)}`, "3fa9c1d2e4b5a697")).toThrow(/sun_path/);
  });

  it("folds case only under the fold rule", () => {
    expect(sameFileName("nodetool.sqlite3", "Nodetool.sqlite3", "fold")).toBe(true);
    expect(sameFileName("nodetool.sqlite3", "Nodetool.sqlite3", "exact")).toBe(false);
    expect(sameFileName("Ärger.sqlite3", "ärger.sqlite3", "fold")).toBe(true);
    expect(sameFileName("Бaзa.db", "бAЗA.db", "fold")).toBe(true);
    expect(sameFileName("Ärger.sqlite3", "Örger.sqlite3", "fold")).toBe(false);
    expect(sameFileName("a.sqlite3", "a.sqlite", "fold")).toBe(false);
  });

  it.runIf(process.platform === "darwin")("uses the per-user temporary folder of confstr on macOS", () => {
    expect(runtimeDir()).toBe(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim());
  });

  it("creates the data folder and keys the endpoint by its identity", async () => {
    const parent = await mkdtemp(join(tmpdir(), "daemon-client-endpoint-"));
    made.push(parent);
    const dataDir = join(parent, "data");
    const endpoint = await endpointFor(dataDir);
    const info = await stat(dataDir, { bigint: true });
    expect(endpoint.identity).toEqual({ volume: info.dev, file: info.ino });
    expect(endpoint.socket).toBe(join(runtimeDir(), "nodetool-daemon", `${endpointKey(endpoint.identity)}.sock`));
    expect(endpoint.database).toBe(join(endpoint.dbDir, "nodetool.sqlite3"));
    expect((await endpointFor(dataDir)).socket).toBe(endpoint.socket);
    expect(await namesDatabase(endpoint, join(dataDir, "nodetool.sqlite3"))).toBe(true);
    expect(await namesDatabase(endpoint, join(dataDir, "other.sqlite3"))).toBe(false);
    expect(await namesDatabase(endpoint, join(parent, "nodetool.sqlite3"))).toBe(false);
    if (endpoint.caseRule === "fold") {
      expect(await namesDatabase(endpoint, join(dataDir, "Nodetool.sqlite3"))).toBe(true);
    }
  });

  // F1 of the T1 review: Node has no peer uid check, so the folders above the
  // socket must be ones that no other user can rename or replace.
  it.runIf(process.platform !== "win32")("refuses a runtime folder that another user could replace", async () => {
    // Under /tmp, a folder of root, so the folders above the test's own decide nothing.
    const base = await mkdtemp("/tmp/daemon-client-rt-");
    made.push(base);
    async function layout(rt: string, rtMode: number): Promise<string> {
      await mkdir(join(rt, "nodetool-daemon"), { recursive: true });
      await chmod(join(rt, "nodetool-daemon"), 0o700);
      await chmod(rt, rtMode);
      return join(rt, "nodetool-daemon");
    }
    async function refusal(dir: string): Promise<string> {
      try {
        await checkEndpointDir(dir);
      } catch (error) {
        expect(error).toBeInstanceOf(DaemonError);
        expect((error as DaemonError).code).toBe("endpoint_dir");
        return (error as DaemonError).message;
      }
      throw new Error(`${dir} was accepted`);
    }

    await expect(checkEndpointDir(await layout(join(base, "good"), 0o700))).resolves.toBeUndefined();
    expect(await refusal(await layout(join(base, "open"), 0o755))).toMatch(/mode 0700/);
    // A parent of <rt> that others can write lets them rename <rt> away.
    await mkdir(join(base, "shared"));
    const inShared = await layout(join(base, "shared", "rt"), 0o700);
    await chmod(join(base, "shared"), 0o777);
    expect(await refusal(inShared)).toMatch(/writable by other users/);
    await symlink(join(base, "good"), join(base, "link"));
    expect(await refusal(join(base, "link", "nodetool-daemon"))).toMatch(/symlink/);
  });

  // A case-sensitive volume mounted under the case-insensitive /Volumes. The
  // lookup of "cs" in /Volumes ignores case and reaches the mount, so a probe
  // across the mount point would report the rule of /Volumes.
  it("does not probe the case rule across a mount point", async () => {
    const folders: Record<string, FolderIdentity> = {
      "/": { volume: 1n, file: 2n },
      "/Volumes": { volume: 1n, file: 3n },
      "/Volumes/CS": { volume: 2n, file: 2n },
      "/Volumes/cs": { volume: 2n, file: 2n },
      "/Volumes/CS/2024": { volume: 2n, file: 9n },
      "/Volumes/cs/2024": { volume: 2n, file: 9n }
    };
    const lookup = async (path: string): Promise<FolderIdentity | null> => folders[path] ?? null;
    expect(await caseRuleFor("/Volumes/CS/2024", { volume: 2n, file: 9n }, "darwin", lookup)).toBe("exact");
    // The data folder is the mount point itself.
    expect(await caseRuleFor("/Volumes/cs", { volume: 2n, file: 2n }, "darwin", lookup)).toBe("exact");
    // On one volume the probe still decides.
    const flat: Record<string, FolderIdentity> = {
      "/": { volume: 1n, file: 2n },
      "/Users": { volume: 1n, file: 4n },
      "/Users/me": { volume: 1n, file: 5n },
      "/Users/ME": { volume: 1n, file: 5n }
    };
    expect(await caseRuleFor("/Users/me", { volume: 1n, file: 5n }, "darwin", async (path) => flat[path] ?? null)).toBe("fold");
  });
});
