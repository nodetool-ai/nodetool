import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectBinaryFormat,
  executableName,
  expectedBinaryFormatForPlatform,
  getExpectedElectronNativeEntries,
  verifyElectronNativeManifest,
} from "../../electron/scripts/native-binary-manifest.mjs";
import { STAGE_MARKER_FILE, stageDaemon } from "../../electron/scripts/stage-daemon.mjs";

const MAGIC_BYTES = {
  macho: Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00, 0x00, 0x00]),
  elf: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]),
  pe: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]),
};

const tempDirs = [];
function makeTmpDir(prefix = "nt-native-manifest-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeBinary(filePath, format, mode = 0o755) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, MAGIC_BYTES[format]);
  if (process.platform !== "win32") {
    fs.chmodSync(filePath, mode);
  }
}

function writeFile(filePath, content = "{}") {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function populateResources(resourcesDir, { platform = "darwin", includeOptional = false } = {}) {
  const fmt = expectedBinaryFormatForPlatform(platform);
  const exe = (base) => executableName(base, platform);
  writeBinary(path.join(resourcesDir, "daemon", exe("nodetool-daemon")), fmt);
  writeBinary(path.join(resourcesDir, "daemon", exe("nodetool-scheduler")), fmt);
  writeBinary(path.join(resourcesDir, "daemon", exe("nodetool-migrate")), fmt);
  writeFile(path.join(resourcesDir, "daemon", "modules", "descriptors.json"), "{}");
  writeFile(path.join(resourcesDir, "daemon", "modules", "migrate.bin"), "mig");
  writeFile(path.join(resourcesDir, "backend", "server.mjs"), "export {};\n");
  if (includeOptional) {
    writeBinary(path.join(resourcesDir, "daemon", exe("nodetool-realtime")), fmt);
    writeBinary(path.join(resourcesDir, "native-runtime", exe("nodetool-graph-runner")), fmt);
    writeBinary(path.join(resourcesDir, "vst-host", exe("NodeToolVstHost")), fmt);
    writeBinary(path.join(resourcesDir, "account-helper", exe("nodetool-account-helper")), fmt);
  }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("electron native binary manifest", () => {
  it("lists expected entries per platform and excludes retired nodetool-mcp-relay", () => {
    for (const platform of ["darwin", "linux", "win32"]) {
      const entries = getExpectedElectronNativeEntries({ platform, resourcesDir: "/res" });
      const ids = entries.map((e) => e.id);
      expect(ids).toContain("nodetool-daemon");
      expect(ids).toContain("nodetool-scheduler");
      expect(ids).toContain("nodetool-migrate");
      expect(ids).toContain("daemon-descriptors");
      expect(ids).toContain("daemon-migrate-bin");
      expect(ids).toContain("nodetool-realtime");
      expect(ids).toContain("nodetool-graph-runner");
      expect(ids).toContain("vst-host");
      expect(ids).toContain("account-helper");
      expect(ids).toContain("backend");
      expect(ids.some((id) => id.includes("mcp-relay"))).toBe(false);
      expect(entries.some((e) => e.relativePath.includes("mcp-relay"))).toBe(false);

      const rt = entries.find((e) => e.id === "nodetool-realtime");
      const gr = entries.find((e) => e.id === "nodetool-graph-runner");
      expect(rt.required).toBe(false);
      expect(gr.required).toBe(false);
      expect(gr.relativePath.startsWith("native-runtime/")).toBe(true);
      if (platform === "win32") {
        expect(rt.relativePath.endsWith(".exe")).toBe(true);
        expect(gr.relativePath.endsWith(".exe")).toBe(true);
        expect(rt.expectedFormat).toBe("pe");
      } else {
        expect(rt.relativePath.endsWith(".exe")).toBe(false);
        expect(gr.expectedFormat).toBe(platform === "darwin" ? "macho" : "elf");
      }
    }
  });

  it("detects binary magic formats accurately", () => {
    const dir = makeTmpDir();
    for (const [fmt, buf] of Object.entries(MAGIC_BYTES)) {
      const p = path.join(dir, `${fmt}.bin`);
      fs.writeFileSync(p, buf);
      expect(detectBinaryFormat(p)).toBe(fmt);
    }
    const textPath = path.join(dir, "script.sh");
    fs.writeFileSync(textPath, "#!/bin/sh\necho hi\n");
    expect(detectBinaryFormat(textPath)).toBe("unknown");
  });

  it("verifies a complete resources directory and honors require* flags", () => {
    const resourcesDir = makeTmpDir();
    populateResources(resourcesDir, { platform: "linux", includeOptional: false });

    const baseResult = verifyElectronNativeManifest(resourcesDir, { platform: "linux" });
    expect(baseResult.ok).toBe(true);
    expect(baseResult.errors).toEqual([]);
    expect(baseResult.missing.map((m) => m.id)).toEqual([
      "nodetool-realtime",
      "nodetool-graph-runner",
      "vst-host",
      "account-helper",
    ]);

    const strictResult = verifyElectronNativeManifest(resourcesDir, {
      platform: "linux",
      requireRealtime: true,
      requireGraphRunner: true,
    });
    expect(strictResult.ok).toBe(false);
    expect(strictResult.errors).toHaveLength(2);

    populateResources(resourcesDir, { platform: "linux", includeOptional: true });
    const fullResult = verifyElectronNativeManifest(resourcesDir, {
      platform: "linux",
      requireRealtime: true,
      requireGraphRunner: true,
      requireVstHost: true,
      requireAccountHelper: true,
    });
    expect(fullResult.ok).toBe(true);
    expect(fullResult.missing).toEqual([]);
    expect(fullResult.nonExecutable).toEqual([]);
    expect(fullResult.errors).toEqual([]);
  });

  it("flags empty files, wrong binary format, and non-executable binaries", () => {
    const resourcesDir = makeTmpDir();
    populateResources(resourcesDir, { platform: "darwin", includeOptional: true });

    // Empty descriptors.json
    writeFile(path.join(resourcesDir, "daemon", "modules", "descriptors.json"), "");
    // Wrong container format on nodetool-daemon
    writeBinary(path.join(resourcesDir, "daemon", "nodetool-daemon"), "elf");
    // Non-executable nodetool-realtime (POSIX only)
    if (process.platform !== "win32") {
      writeBinary(path.join(resourcesDir, "daemon", "nodetool-realtime"), "macho", 0o644);
    }

    const res = verifyElectronNativeManifest(resourcesDir, {
      platform: "darwin",
      requireRealtime: true,
    });
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("Empty file") && e.includes("descriptors.json"))).toBe(true);
    expect(res.errors.some((e) => e.includes("Unexpected binary format") && e.includes("nodetool-daemon"))).toBe(true);
    if (process.platform !== "win32") {
      expect(res.nonExecutable.map((e) => e.id)).toContain("nodetool-realtime");
      expect(res.errors.some((e) => e.includes("Not executable") && e.includes("nodetool-realtime"))).toBe(true);
    }
  });
});

describe("stageDaemon realtime and isolated graph-runner staging", () => {
  it("stages nodetool-realtime into daemon/ and nodetool-graph-runner into sibling native-runtime/", () => {
    const root = makeTmpDir("nt-stage-companions-");
    const fmt = expectedBinaryFormatForPlatform(process.platform);
    const exe = (base) => executableName(base, process.platform);

    const daemonSrc = path.join(root, "daemon-build");
    writeBinary(path.join(daemonSrc, exe("nodetool-daemon")), fmt);
    writeBinary(path.join(daemonSrc, exe("nodetool-scheduler")), fmt);
    writeBinary(path.join(daemonSrc, exe("nodetool-migrate")), fmt);
    writeFile(path.join(daemonSrc, "modules", "descriptors.json"), "{}");
    writeFile(path.join(daemonSrc, "modules", "migrate.bin"), "mig");

    const realtimeSrc = path.join(root, "native", "realtime", "build-release");
    writeBinary(path.join(realtimeSrc, exe("nodetool-realtime")), fmt);

    const grSrc = path.join(root, "native", "graph-runner", "build-release");
    writeBinary(path.join(grSrc, exe("nodetool-graph-runner")), fmt);

    const stageDaemonDir = path.join(root, "electron", "daemon");
    const result = stageDaemon({
      sourceDir: daemonSrc,
      stageDir: stageDaemonDir,
      repoRoot: root,
      bundleLibs: false,
      stageRealtime: true,
      requireRealtime: true,
      stageGraphRunner: true,
      requireGraphRunner: true,
    });

    expect(fs.existsSync(path.join(stageDaemonDir, exe("nodetool-realtime")))).toBe(true);
    expect(fs.existsSync(path.join(stageDaemonDir, exe("nodetool-graph-runner")))).toBe(false);
    expect(fs.existsSync(path.join(stageDaemonDir, STAGE_MARKER_FILE))).toBe(true);

    const grStageDir = path.join(root, "electron", "native-runtime");
    expect(result.graphRunner?.stageDir).toBe(grStageDir);
    expect(fs.existsSync(path.join(grStageDir, exe("nodetool-graph-runner")))).toBe(true);
    expect(fs.existsSync(path.join(grStageDir, STAGE_MARKER_FILE))).toBe(true);
  });

  it("fails cleanly when requireRealtime or requireGraphRunner is set and binary is absent", () => {
    const root = makeTmpDir("nt-stage-missing-");
    const fmt = expectedBinaryFormatForPlatform(process.platform);
    const exe = (base) => executableName(base, process.platform);

    const daemonSrc = path.join(root, "daemon-build");
    writeBinary(path.join(daemonSrc, exe("nodetool-daemon")), fmt);
    writeFile(path.join(daemonSrc, "modules", "descriptors.json"), "{}");
    writeFile(path.join(daemonSrc, "modules", "migrate.bin"), "mig");

    const stageDaemonDir = path.join(root, "electron", "daemon");
    expect(() =>
      stageDaemon({
        sourceDir: daemonSrc,
        stageDir: stageDaemonDir,
        repoRoot: root,
        bundleLibs: false,
        requireRealtime: true,
      })
    ).toThrow(/Required nodetool-realtime binary was not found/);

    expect(() =>
      stageDaemon({
        sourceDir: daemonSrc,
        stageDir: stageDaemonDir,
        repoRoot: root,
        bundleLibs: false,
        requireGraphRunner: true,
      })
    ).toThrow(/Required nodetool-graph-runner binary was not found/);
  });
});
