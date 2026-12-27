import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getDreaminaManagedBinaryPath,
  getDreaminaPlatform,
  installDreaminaCli,
  parseDownloadBaseFromInstallScript,
  parseSha256ForArtifact
} from "../../src/providers/dreamina-cli-install.js";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "nodetool-dreamina-install-test-"));
  vi.stubEnv("XDG_DATA_HOME", dataDir);
  vi.stubEnv("APPDATA", dataDir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dataDir, { recursive: true, force: true });
});

describe("getDreaminaPlatform", () => {
  it("maps every supported OS and architecture to its artifact name", () => {
    expect(getDreaminaPlatform("darwin", "arm64").artifactName).toBe("dreamina-canvas_darwin_arm64");
    expect(getDreaminaPlatform("darwin", "x64").artifactName).toBe("dreamina-canvas_darwin_amd64");
    expect(getDreaminaPlatform("linux", "arm64").artifactName).toBe("dreamina-canvas_linux_arm64");
    expect(getDreaminaPlatform("linux", "x64").artifactName).toBe("dreamina-canvas_linux_amd64");
    expect(getDreaminaPlatform("win32", "x64").artifactName).toBe("dreamina-canvas_windows_amd64.exe");
  });

  it("rejects unsupported platforms", () => {
    expect(() => getDreaminaPlatform("win32", "arm64")).toThrow(/supports macOS/);
    expect(() => getDreaminaPlatform("freebsd", "x64")).toThrow(/supports macOS/);
  });
});

describe("parseDownloadBaseFromInstallScript", () => {
  it("extracts a valid official Dreamina release base URL", () => {
    const script = `#!/usr/bin/env bash\nDEFAULT_DOWNLOAD_BASE="https://dreamina.capcut.com/canvas-cli/install/1_6_0_625649342"\n`;
    expect(parseDownloadBaseFromInstallScript(script)).toBe(
      "https://dreamina.capcut.com/canvas-cli/install/1_6_0_625649342"
    );
  });

  it.each([
    "no base here",
    'DEFAULT_DOWNLOAD_BASE="http://dreamina.capcut.com/canvas-cli/install/1_6_0"',
    'DEFAULT_DOWNLOAD_BASE="https://evil.example/canvas-cli/install/1_6_0"',
    'DEFAULT_DOWNLOAD_BASE="https://dreamina.capcut.com/other/1_6_0"',
    'DEFAULT_DOWNLOAD_BASE="https://dreamina.capcut.com/canvas-cli/install/../secret"',
    'DEFAULT_DOWNLOAD_BASE="https://dreamina.capcut.com/canvas-cli/install/1_6_0?x=1"'
  ])("refuses untrusted or malformed release metadata: %s", (script) => {
    expect(() => parseDownloadBaseFromInstallScript(script)).toThrow();
  });
});

describe("parseSha256ForArtifact", () => {
  const digest = "a".repeat(64);

  it("reads the exact SHA-256 entry for the requested artifact", () => {
    const manifest = `${"b".repeat(64)}  dreamina-canvas_linux_amd64\n${digest}  dreamina-canvas_darwin_arm64\n`;
    expect(parseSha256ForArtifact(manifest, "dreamina-canvas_darwin_arm64")).toBe(digest);
  });

  it("rejects missing, malformed, or duplicate checksums", () => {
    expect(() => parseSha256ForArtifact("", "dreamina-canvas_darwin_arm64")).toThrow(/Missing SHA-256/);
    expect(() => parseSha256ForArtifact("not-a-hash  dreamina-canvas_darwin_arm64", "dreamina-canvas_darwin_arm64")).toThrow(/Invalid SHA-256/);
    expect(() => parseSha256ForArtifact(`${digest}  a\n${digest}  a`, "a")).toThrow(/Duplicate SHA-256/);
  });
});

describe("installDreaminaCli", () => {
  const base = "https://dreamina.capcut.com/canvas-cli/install/1_6_0_test";
  const script = `DEFAULT_DOWNLOAD_BASE="${base}"\n`;

  function mockFetch(binaryBytes: Uint8Array, checksumOverride?: string) {
    const { artifactName } = getDreaminaPlatform();
    const digest = checksumOverride ?? createHash("sha256").update(binaryBytes).digest("hex");
    const checksums = `${digest}  ${artifactName}\n`;
    return vi.fn<typeof fetch>(async (input, init) => {
      expect(init?.redirect).toBe("manual");
      const url = String(input);
      if (url === "https://dreamina.capcut.com/canvas-cli/install.sh") {
        return new Response(null, { status: 301, headers: { location: "https://dreamina.capcut.com/canvas-cli/install/install.sh" } });
      }
      if (url === "https://dreamina.capcut.com/canvas-cli/install/install.sh") {
        return new Response(script, { status: 200 });
      }
      if (url === `${base}/payload.sha256`) {
        return new Response(null, { status: 302, headers: { location: "https://sf16-web-tos-buz.capcutstatic.com/obj/payload.sha256" } });
      }
      if (url === "https://sf16-web-tos-buz.capcutstatic.com/obj/payload.sha256") {
        return new Response(checksums, { status: 200 });
      }
      if (url === `${base}/${artifactName}`) {
        return new Response(binaryBytes, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    });
  }

  it("downloads, verifies SHA-256 and version, and installs atomically into the managed path", async () => {
    const payload = new Uint8Array(Buffer.from("#!/bin/sh\necho ok\n"));
    const fetchImpl = mockFetch(payload);
    const verifyBinary = vi.fn(async () => "1.6.0");

    const installed = await installDreaminaCli({ fetchImpl, verifyBinary });
    expect(installed).toEqual({ binaryPath: getDreaminaManagedBinaryPath(), version: "1.6.0" });
    expect(Array.from(await readFile(installed.binaryPath))).toEqual(Array.from(payload));
    expect((await stat(installed.binaryPath)).isFile()).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(5);

    // Calling install again reuses the existing managed executable without re-downloading.
    const second = await installDreaminaCli({ fetchImpl, verifyBinary });
    expect(second).toEqual(installed);
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it("refuses redirects to untrusted hosts", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.example/install.sh" } })
    );
    await expect(installDreaminaCli({ fetchImpl })).rejects.toThrow("unexpected host: https://evil.example");
  });

  it("refuses a checksum mismatch and leaves no executable installed", async () => {
    const payload = new Uint8Array(Buffer.from("tampered"));
    const fetchImpl = mockFetch(payload, "0".repeat(64));
    const verifyBinary = vi.fn(async () => "1.6.0");

    await expect(installDreaminaCli({ fetchImpl, verifyBinary })).rejects.toThrow("SHA-256 checksum mismatch");
    expect(verifyBinary).not.toHaveBeenCalled();
    await expect(stat(getDreaminaManagedBinaryPath())).rejects.toThrow();
  });

  it("refuses a binary that fails version verification and leaves nothing installed", async () => {
    const payload = new Uint8Array(Buffer.from("bad-arch-binary"));
    const fetchImpl = mockFetch(payload);
    const verifyBinary = vi.fn(async () => {
      throw new Error("cannot execute binary");
    });

    await expect(installDreaminaCli({ fetchImpl, verifyBinary })).rejects.toThrow("cannot execute binary");
    await expect(stat(getDreaminaManagedBinaryPath())).rejects.toThrow();
  });

  it("re-downloads and replaces an existing managed executable that fails verification", async () => {
    const targetPath = getDreaminaManagedBinaryPath();
    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, Buffer.from("corrupted-binary"));
    await chmod(targetPath, 0o755);

    const freshPayload = new Uint8Array(Buffer.from("#!/bin/sh\necho fresh\n"));
    const fetchImpl = mockFetch(freshPayload);
    const verifyBinary = vi.fn(async (binaryPath: string) => {
      if (binaryPath === targetPath) {
        throw new Error("corrupt executable");
      }
      return "1.6.1";
    });

    const installed = await installDreaminaCli({ fetchImpl, verifyBinary });
    expect(installed).toEqual({ binaryPath: targetPath, version: "1.6.1" });
    expect(Array.from(await readFile(targetPath))).toEqual(Array.from(freshPayload));
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(verifyBinary).toHaveBeenCalledTimes(2);
  });

  it("propagates abort during verification of an existing managed executable", async () => {
    const targetPath = getDreaminaManagedBinaryPath();
    await mkdir(dirname(targetPath), { recursive: true });
    const existingBytes = Buffer.from("#!/bin/sh\necho existing\n");
    await writeFile(targetPath, existingBytes);
    await chmod(targetPath, 0o755);

    const fetchImpl = mockFetch(new Uint8Array(Buffer.from("unused")));
    const abort = new AbortController();
    const verifyBinary = vi.fn(async (_binaryPath: string, signal: AbortSignal) => {
      abort.abort(new Error("user cancelled"));
      throw signal.reason ?? new Error("aborted");
    });

    await expect(
      installDreaminaCli({ fetchImpl, verifyBinary, signal: abort.signal })
    ).rejects.toThrow("user cancelled");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(Array.from(await readFile(targetPath))).toEqual(Array.from(existingBytes));
  });
});
