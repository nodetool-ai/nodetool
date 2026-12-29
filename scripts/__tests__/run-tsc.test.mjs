import { chmod, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DEFAULT_TSC7_GOGC,
  DEFAULT_TSC7_GOMEMLIMIT
} from "../resolve-tsc.mjs";
import {
  DEFAULT_TSC_HEAP_MB,
  getTscCommand,
  resolveTsc,
  typeScriptBuildEnv,
  validateTscVersion
} from "../run-tsc.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const runner = join(repoRoot, "scripts", "run-tsc.mjs");

const JS_TSC = `import { getHeapStatistics } from "node:v8";
console.log(JSON.stringify({
  heapMb: Math.round(getHeapStatistics().heap_size_limit / 1048576),
  args: process.argv.slice(2),
  cwd: process.cwd(),
  marker: process.env.STUB_TSC_MARKER
}));
if (process.env.STUB_TSC_SIGNAL) {
  process.kill(process.pid, process.env.STUB_TSC_SIGNAL);
}
process.exit(Number(process.env.STUB_TSC_EXIT ?? 0));
`;

const NATIVE_TSC = `#!/usr/bin/env node
console.log(JSON.stringify({
  args: process.argv.slice(2),
  cwd: process.cwd(),
  marker: process.env.STUB_TSC_MARKER,
  nodeOptions: process.env.NODE_OPTIONS ?? "",
  gomemlimit: process.env.GOMEMLIMIT ?? "",
  gogc: process.env.GOGC ?? ""
}));
process.exit(Number(process.env.STUB_TSC_EXIT ?? 0));
`;

let workDir;
let projectDir;

beforeAll(async () => {
  workDir = await mkdtemp(join(tmpdir(), "run-tsc-"));
  projectDir = join(workDir, "project");
  await mkdir(join(projectDir, "node_modules", "typescript", "bin"), { recursive: true });
  await mkdir(join(workDir, "node_modules", "@typescript", "native", "bin"), { recursive: true });
  const nativePlatformPackage = `typescript-${process.platform}-${process.arch}`;
  await mkdir(join(workDir, "node_modules", "@typescript", nativePlatformPackage, "lib"), {
    recursive: true
  });
  await mkdir(join(workDir, "node_modules", "@typescript", "typescript-win32-x64", "lib"), {
    recursive: true
  });
  await mkdir(join(workDir, "src"), { recursive: true });
  await writeFile(
    join(projectDir, "node_modules", "typescript", "package.json"),
    JSON.stringify({ name: "@typescript/typescript6", version: "6.0.2", bin: { tsc6: "bin/tsc" } })
  );
  await writeFile(join(projectDir, "node_modules", "typescript", "bin", "tsc"), JS_TSC);
  await writeFile(
    join(workDir, "node_modules", "@typescript", "native", "package.json"),
    JSON.stringify({ name: "typescript", version: "7.0.2", bin: { tsc: "bin/tsc" } })
  );
  await writeFile(
    join(workDir, "node_modules", "@typescript", nativePlatformPackage, "package.json"),
    JSON.stringify({ name: `@typescript/${nativePlatformPackage}`, version: "7.0.2" })
  );
  await writeFile(
    join(workDir, "node_modules", "@typescript", "typescript-win32-x64", "package.json"),
    JSON.stringify({ name: "@typescript/typescript-win32-x64", version: "7.0.2" })
  );
  const nativeBin = join(
    workDir,
    "node_modules",
    "@typescript",
    nativePlatformPackage,
    "lib",
    process.platform === "win32" ? "tsc.exe" : "tsc"
  );
  if (process.platform === "win32") {
    // A shebang is not executable on Windows. Build a real executable fixture
    // with the C# compiler included in Windows' .NET Framework.
    const source = join(workDir, "CompilerStub.cs");
    await writeFile(source, `using System;
using System.IO;
using System.Web.Script.Serialization;
class CompilerStub {
  static int Main(string[] args) {
    Console.WriteLine(new JavaScriptSerializer().Serialize(new {
      args = args, cwd = Directory.GetCurrentDirectory(),
      marker = Environment.GetEnvironmentVariable("STUB_TSC_MARKER"),
      nodeOptions = Environment.GetEnvironmentVariable("NODE_OPTIONS") ?? "",
      gomemlimit = Environment.GetEnvironmentVariable("GOMEMLIMIT") ?? "",
      gogc = Environment.GetEnvironmentVariable("GOGC") ?? ""
    }));
    return int.Parse(Environment.GetEnvironmentVariable("STUB_TSC_EXIT") ?? "0");
  }
}`);
    const compiler = join(process.env.SystemRoot ?? "C:/Windows", "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
    execFileSync(compiler, ["/nologo", "/reference:System.Web.Extensions.dll", `/out:${nativeBin}`, source], { timeout: 30_000 });
  } else {
    await writeFile(nativeBin, NATIVE_TSC);
    await chmod(nativeBin, 0o755);
  }
  if (process.platform !== "win32" || process.arch !== "x64") {
    await writeFile(join(workDir, "node_modules", "@typescript", "typescript-win32-x64", "lib", "tsc.exe"), "stub");
  }
}, 35_000);
afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

function runRunner(version, env = {}, cwd = projectDir, extraArgs = ["--noEmit", "-p", "x.json"]) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [runner, ...extraArgs], {
      cwd,
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        GOMEMLIMIT: "",
        GOGC: "",
        NODETOOL_TSC_GOMEMLIMIT: "",
        NODETOOL_TSC_GOGC: "",
        NODETOOL_TSC_SINGLE_THREADED: "",
        NODETOOL_TSC_VERSION: version,
        STUB_TSC_MARKER: "forwarded",
        NODETOOL_TSC_HEAP_MB: "",
        ...env
      }
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code, signal) => resolvePromise({ code, signal, stdout, stderr }));
  });
}

describe("compiler selection", () => {
  it("validates only TypeScript 6 and 7", () => {
    expect(validateTscVersion("6")).toBe("6");
    expect(validateTscVersion("7")).toBe("7");
    expect(() => validateTscVersion("5")).toThrow(/expected 6 or 7/);
  });

  it("prefers a standalone project's local package", () => {
    expect(resolveTsc({ version: "6", startDir: join(projectDir, "src"), rootDir: workDir }).packageRoot).toBe(
      join(projectDir, "node_modules", "typescript")
    );
    expect(resolveTsc({ version: "7", startDir: projectDir, rootDir: workDir }).packageRoot).toBe(
      join(workDir, "node_modules", "@typescript", "native")
    );
  });

  it("resolves the declared tsc6 bin without assuming bin/tsc", () => {
    const compiler = resolveTsc({ version: "6", startDir: projectDir, rootDir: workDir });
    expect(compiler.binPath).toBe(join(projectDir, "node_modules", "typescript", "bin", "tsc"));
    expect(compiler.isJavaScript).toBe(true);
  });

  it("resolves the TypeScript 7 native executable for the host platform", () => {
    const compiler = resolveTsc({ version: "7", startDir: projectDir, rootDir: workDir });
    expect(compiler.binPath).toBe(
      join(
        workDir,
        "node_modules",
        "@typescript",
        `typescript-${process.platform}-${process.arch}`,
        "lib",
        process.platform === "win32" ? "tsc.exe" : "tsc"
      )
    );
    expect(compiler.isJavaScript).toBe(false);
  });

  it("selects the .exe native binary for Windows", () => {
    const command = getTscCommand({
      version: "7",
      startDir: projectDir,
      rootDir: workDir,
      platform: "win32",
      arch: "x64",
      env: {},
      args: ["--noEmit"]
    });
    expect(command.compiler.binPath).toBe(
      join(
        workDir,
        "node_modules",
        "@typescript",
        "typescript-win32-x64",
        "lib",
        "tsc.exe"
      )
    );
    expect(command.command).toBe(command.compiler.binPath);
    expect(command.args).toEqual(["--noEmit", "--singleThreaded"]);
  });

  it("reports a corrective error when the selected package is absent", () => {
    expect(() => resolveTsc({ version: "7", startDir: projectDir, rootDir: projectDir })).toThrow(
      /TypeScript 7 package @typescript\/native was not found.*npm install.*@typescript\/native/
    );
  });

});

describe("run-tsc subprocess behavior", () => {
  it("launches JavaScript TypeScript 6 through Node, forwards args/env/cwd, and applies heap", async () => {
    const result = await runRunner("6", { NODETOOL_TSC_HEAP_MB: "3072" });
    const output = JSON.parse(result.stdout);
    expect(result.code).toBe(0);
    expect(output.args).toEqual(["--noEmit", "-p", "x.json"]);
    expect(output.cwd).toBe(realpathSync(projectDir));
    expect(output.marker).toBe("forwarded");
    expect(output.heapMb).toBeGreaterThan(3072 * 0.9);
  });

  it("launches a native-style TypeScript 7 executable directly with Go memory limits and --singleThreaded", async () => {
    const result = await runRunner("7");
    const output = JSON.parse(result.stdout);
    expect(result.code).toBe(0);
    expect(output.args).toEqual(["--noEmit", "-p", "x.json", "--singleThreaded"]);
    expect(output.cwd).toBe(realpathSync(projectDir));
    expect(output.marker).toBe("forwarded");
    expect(output.nodeOptions).toBe("");
    expect(output.gomemlimit).toBe(DEFAULT_TSC7_GOMEMLIMIT);
    expect(output.gogc).toBe(DEFAULT_TSC7_GOGC);
  });

  it("preserves a non-zero compiler exit at the npm command boundary", async () => {
    await expect(runRunner("6", { STUB_TSC_EXIT: "23" })).resolves.toMatchObject({ code: 23 });
    await expect(runRunner("7", { STUB_TSC_EXIT: "24" })).resolves.toMatchObject({ code: 24 });
  });

  it("preserves a compiler signal as a non-zero command result", async () => {
    // Windows reports forced termination as exit 1, without a POSIX signal.
    await expect(runRunner("6", { STUB_TSC_SIGNAL: "SIGTERM" }))
      .resolves.toMatchObject({ code: process.platform === "win32" ? 1 : 143 });
  });

  it("only adds the heap override for TypeScript 6", () => {
    expect(typeScriptBuildEnv({ NODE_OPTIONS: "" }, "6").NODE_OPTIONS).toContain(
      `--max-old-space-size=${DEFAULT_TSC_HEAP_MB}`
    );
    expect(typeScriptBuildEnv({ NODE_OPTIONS: "" }, "6").GOMEMLIMIT).toBeUndefined();
    expect(typeScriptBuildEnv({ NODE_OPTIONS: "" }, "6").GOGC).toBeUndefined();
    expect(typeScriptBuildEnv({ NODE_OPTIONS: "" }, "7").NODE_OPTIONS).toBe("");
  });
});

describe("TypeScript 7 memory capping", () => {
  it("applies default GOMEMLIMIT and GOGC for TypeScript 7", () => {
    const env = typeScriptBuildEnv({}, "7");
    expect(env.GOMEMLIMIT).toBe(DEFAULT_TSC7_GOMEMLIMIT);
    expect(env.GOGC).toBe(DEFAULT_TSC7_GOGC);
  });

  it("supports NODETOOL_TSC_GOMEMLIMIT and NODETOOL_TSC_GOGC overrides", () => {
    const env = typeScriptBuildEnv(
      { NODETOOL_TSC_GOMEMLIMIT: "2GiB", NODETOOL_TSC_GOGC: "50" },
      "7"
    );
    expect(env.GOMEMLIMIT).toBe("2GiB");
    expect(env.GOGC).toBe("50");
  });

  it("preserves explicit GOMEMLIMIT and GOGC already in baseEnv", () => {
    const env = typeScriptBuildEnv(
      {
        GOMEMLIMIT: "512MiB",
        GOGC: "100",
        NODETOOL_TSC_GOMEMLIMIT: "2GiB",
        NODETOOL_TSC_GOGC: "50"
      },
      "7"
    );
    expect(env.GOMEMLIMIT).toBe("512MiB");
    expect(env.GOGC).toBe("100");
  });

  it("appends --singleThreaded after --build and --noEmit without mutating caller args", () => {
    const buildArgs = ["--build", "--force"];
    const buildCmd = getTscCommand({
      version: "7",
      startDir: projectDir,
      rootDir: workDir,
      env: {},
      args: buildArgs
    });
    expect(buildCmd.args).toEqual(["--build", "--force", "--singleThreaded"]);
    expect(buildArgs).toEqual(["--build", "--force"]);

    const noEmitCmd = getTscCommand({
      version: "7",
      startDir: projectDir,
      rootDir: workDir,
      env: {},
      args: ["--noEmit", "-p", "tsconfig.json"]
    });
    expect(noEmitCmd.args).toEqual(["--noEmit", "-p", "tsconfig.json", "--singleThreaded"]);
  });

  it("does not inject --singleThreaded for version/help, duplicates, opt-out, or TypeScript 6", () => {
    for (const args of [
      ["--version"],
      ["-v"],
      ["--help"],
      ["-h"],
      ["--noEmit", "--singleThreaded"],
      ["--noEmit", "--singlethreaded"]
    ]) {
      const cmd = getTscCommand({
        version: "7",
        startDir: projectDir,
        rootDir: workDir,
        env: {},
        args
      });
      expect(cmd.args).toEqual(args);
    }

    const optOut = getTscCommand({
      version: "7",
      startDir: projectDir,
      rootDir: workDir,
      env: { NODETOOL_TSC_SINGLE_THREADED: "0" },
      args: ["--noEmit"]
    });
    expect(optOut.args).toEqual(["--noEmit"]);

    const ts6 = getTscCommand({
      version: "6",
      startDir: projectDir,
      rootDir: workDir,
      env: {},
      args: ["--noEmit"]
    });
    expect(ts6.args).not.toContain("--singleThreaded");
  });
});
