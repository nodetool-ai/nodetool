import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDn } from "builder-util-runtime";
import yaml from "js-yaml";
import { afterEach, describe, expect, it } from "vitest";
import {
  parseAuthenticodeOutput,
  readSignedExePublisher,
  writePublisherNameToAppUpdateYml,
} from "../update-windows-app-update-publisher.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const SCRIPT_PATH = fileURLToPath(new URL("../update-windows-app-update-publisher.mjs", import.meta.url));
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("update-windows-app-update-publisher", () => {
  it("writes publisherName into app-update.yml while preserving existing updater config", () => {
    const dir = mkdtempSync(join(tmpdir(), "app-update-publisher-"));
    tempDirs.push(dir);
    const ymlPath = join(dir, "app-update.yml");
    writeFileSync(
      ymlPath,
      yaml.dump({
        provider: "github",
        owner: "nodetool-ai",
        repo: "nodetool",
        channel: "nightly",
        releaseType: "prerelease",
        updaterCacheDirName: "nodetool-updater",
      }),
      "utf8",
    );

    const dn = "CN=NodeTool GmbH, O=NodeTool GmbH, L=Berlin, C=DE";
    const result = spawnSync(process.execPath, [SCRIPT_PATH, ymlPath, "--subject", dn], {
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);

    const doc = yaml.load(readFileSync(ymlPath, "utf8"));
    expect(doc).toEqual({
      provider: "github",
      owner: "nodetool-ai",
      repo: "nodetool",
      channel: "nightly",
      releaseType: "prerelease",
      updaterCacheDirName: "nodetool-updater",
      publisherName: [dn],
    });
  });

  it("rejects unsigned or invalid Authenticode signatures", () => {
    expect(() =>
      parseAuthenticodeOutput(JSON.stringify({ Status: 1, StatusMessage: "NotSigned", Subject: null })),
    ).toThrow(/not valid/i);
    expect(() =>
      parseAuthenticodeOutput(JSON.stringify({ Status: 0, StatusMessage: "Valid", Subject: "" })),
    ).toThrow(/no Subject DN/i);
    expect(
      parseAuthenticodeOutput(
        JSON.stringify({ Status: 0, StatusMessage: "Valid", Subject: "CN=NodeTool GmbH, C=DE" }),
      ),
    ).toBe("CN=NodeTool GmbH, C=DE");
  });

  it("reads the Authenticode subject via absolute System32 PowerShell with UTF-8 encoding and cleared PSModulePath", () => {
    const dir = mkdtempSync(join(tmpdir(), "app-update-exe-"));
    tempDirs.push(dir);
    const exePath = join(dir, "Nodetool.exe");
    writeFileSync(exePath, "stub", "utf8");

    let calledBin = "";
    let calledArgs = [];
    let calledEnv = {};
    const subject = readSignedExePublisher(exePath, {
      env: {
        SystemRoot: "C:\\Windows",
        PSModulePath: "C:\\Program Files\\WindowsPowerShell\\Modules",
      },
      exec: (bin, args, opts) => {
        calledBin = bin;
        calledArgs = args;
        calledEnv = opts.env;
        return {
          status: 0,
          stdout: JSON.stringify({ Status: 0, Subject: "CN=NodeTool GmbH, O=NodeTool GmbH, C=DE" }),
          stderr: "",
        };
      },
    });
    expect(calledBin).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(calledEnv.NODETOOL_SIGNED_EXE).toBe(exePath);
    expect(calledEnv.PSModulePath).toBe("");
    const commandIndex = calledArgs.indexOf("-Command");
    expect(commandIndex).toBeGreaterThan(-1);
    const psCommand = calledArgs[commandIndex + 1];
    expect(psCommand).toContain("[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);");
    expect(psCommand).toContain("$OutputEncoding = [System.Text.UTF8Encoding]::new($false);");
    expect(psCommand.indexOf("[Console]::OutputEncoding")).toBeLessThan(psCommand.indexOf("ConvertTo-Json"));
    expect(subject).toBe("CN=NodeTool GmbH, O=NodeTool GmbH, C=DE");
  });

  it("round-trips non-ASCII signer DNs through app-update.yml matching electron-updater parseDn comparison", () => {
    const dir = mkdtempSync(join(tmpdir(), "app-update-non-ascii-"));
    tempDirs.push(dir);
    const exePath = join(dir, "Nodetool.exe");
    const ymlPath = join(dir, "app-update.yml");
    writeFileSync(exePath, "stub", "utf8");
    writeFileSync(
      ymlPath,
      yaml.dump({
        provider: "github",
        owner: "nodetool-ai",
        repo: "nodetool",
        channel: "latest",
        updaterCacheDirName: "nodetool-updater",
      }),
      "utf8",
    );

    const dn = "CN=Müller GmbH, O=Müller, L=München, C=DE";
    const subject = readSignedExePublisher(exePath, {
      env: { SystemRoot: "D:\\Windows", PSMODULEPATH: "D:\\CustomModules" },
      exec: (bin, args, opts) => {
        expect(bin).toBe("D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
        expect(opts.env.PSModulePath).toBe("");
        expect(opts.env.PSMODULEPATH).toBeUndefined();
        expect(args[args.indexOf("-Command") + 1]).toContain(
          "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);",
        );
        return {
          status: 0,
          stdout: JSON.stringify({ Status: 0, StatusMessage: "Valid", Subject: dn }),
          stderr: "",
        };
      },
    });
    expect(subject).toBe(dn);

    writePublisherNameToAppUpdateYml(ymlPath, subject);
    const doc = yaml.load(readFileSync(ymlPath, "utf8"));
    expect(doc.publisherName).toEqual([dn]);

    // Mirror electron-updater's windowsExecutableCodeSignatureVerifier.js comparison.
    const runtimeSubject = parseDn(dn);
    const recordedDn = parseDn(doc.publisherName[0]);
    expect(recordedDn.size).toBeGreaterThan(0);
    expect(recordedDn.get("CN")).toBe("Müller GmbH");
    expect(recordedDn.get("O")).toBe("Müller");
    expect(recordedDn.get("L")).toBe("München");
    expect(Array.from(recordedDn.keys()).every((key) => recordedDn.get(key) === runtimeSubject.get(key))).toBe(true);

    const corruptedDn = parseDn("CN=M\uFFFDller GmbH, O=M\uFFFDller, L=M\uFFFDnchen, C=DE");
    expect(Array.from(corruptedDn.keys()).every((key) => corruptedDn.get(key) === runtimeSubject.get(key))).toBe(false);
  });

  it("rejects app-update.yml missing required fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "app-update-missing-"));
    tempDirs.push(dir);
    const ymlPath = join(dir, "app-update.yml");
    writeFileSync(ymlPath, yaml.dump({ provider: "github" }), "utf8");
    expect(() => writePublisherNameToAppUpdateYml(ymlPath, "CN=NodeTool GmbH")).toThrow(/missing required field/i);
  });

  it("checks out and invokes the publisher script from .release-tools for recovery releases", () => {
    const desktopWorkflow = yaml.load(
      readFileSync(join(REPO_ROOT, ".github/workflows/release.yaml"), "utf8"),
    );
    const steps = desktopWorkflow.jobs["release-build"].steps;
    const toolsCheckout = steps.find(
      (step) => step.uses?.startsWith("actions/checkout@") && step.with?.path === ".release-tools",
    );
    expect(toolsCheckout).toBeDefined();
    expect(toolsCheckout.with.ref).toBe("${{ github.sha }}");
    expect(toolsCheckout.with["sparse-checkout-cone-mode"]).toBe(false);
    const sparsePaths = String(toolsCheckout.with["sparse-checkout"] ?? "")
      .trim()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    expect(sparsePaths).toContain("scripts/update-windows-app-update-publisher.mjs");

    const moveSignedIndex = steps.findIndex(
      (step) => step.name === "Move signed app exe back to unpacked directory",
    );
    const recordPublisherIndex = steps.findIndex(
      (step) => step.name === "Record Windows signer publisherName in app-update.yml",
    );
    const buildInstallerIndex = steps.findIndex(
      (step) => step.name === "Build NSIS installer from prepackaged app (Windows)",
    );
    expect(moveSignedIndex).toBeGreaterThan(-1);
    expect(recordPublisherIndex).toBeGreaterThan(moveSignedIndex);
    expect(buildInstallerIndex).toBeGreaterThan(recordPublisherIndex);

    const recordPublisherStep = steps[recordPublisherIndex];
    expect(recordPublisherStep.run).toContain(
      "node .release-tools/scripts/update-windows-app-update-publisher.mjs ",
    );
    expect(recordPublisherStep.run).not.toMatch(/(^|\s)node scripts\/update-windows-app-update-publisher\.mjs/);
  });

  it("keeps non-desktop release workflows from hijacking GitHub Latest", () => {
    const instrumentsWorkflow = yaml.load(
      readFileSync(join(REPO_ROOT, ".github/workflows/release-instruments.yml"), "utf8"),
    );
    const releaseSteps = instrumentsWorkflow.jobs.release.steps;
    const ghReleaseStep = releaseSteps.find(
      (step) => typeof step.uses === "string" && step.uses.startsWith("softprops/action-gh-release@"),
    );
    expect(ghReleaseStep).toBeDefined();
    expect(ghReleaseStep.with.make_latest).toBe(false);
  });
});
