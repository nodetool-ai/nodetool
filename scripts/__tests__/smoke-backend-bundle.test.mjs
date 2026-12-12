import fs from "node:fs";
import fsp, { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  copyBackendBundleForSmoke,
  daemonBinaryName,
  parseArgs,
  resolveDaemonBinary,
  smokeBackendBundle,
} from "../smoke-backend-bundle.mjs";

async function smokeFixture(run, { probe = "", server = "" } = {}) {
  const root = await mkdtemp(join(tmpdir(), "backend-smoke-probe-"));
  const bundle = join(root, "bundle");
  const report = join(root, "probe.jsonl");
  const bunnyDir = join(bundle, "_modules", "mediabunny", "dist", "modules", "src");
  try {
    await mkdir(bunnyDir, { recursive: true });
    await writeFile(join(bunnyDir, "index.js"), `
      import assert from "node:assert/strict";
      import { appendFileSync, existsSync } from "node:fs";
      const report = ${JSON.stringify(report)};
      appendFileSync(report, JSON.stringify({ event: "import", pid: process.pid, execPath: process.execPath }) + "\\n");
      process.once("exit", () => {
        if (existsSync(report)) appendFileSync(report, JSON.stringify({ event: "close", pid: process.pid }) + "\\n");
      });
      ${probe}
      export class BufferSource { constructor(bytes) { this.bytes = bytes; } }
      export const ALL_FORMATS = [];
      export class Input {
        constructor(options) { Object.assign(this, options); }
        async getPrimaryAudioTrack() {
          assert.equal(new TextDecoder().decode(this.source.bytes.slice(0, 4)), "RIFF");
          return { codec: "pcm-s16", sampleRate: 8_000, numberOfChannels: 1 };
        }
        dispose() {}
      }
    `);
    await writeFile(join(bundle, "server.mjs"), server || `
      import http from "node:http";
      http.createServer((request, response) => response.end("healthy"))
        .listen(Number(process.env.PORT), "127.0.0.1");
    `);
    await run({ bundle, report });
  } finally {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  }
}

test("native codec probe uses bundled Node and closes before Windows-style cleanup", async () => {
  await smokeFixture(async ({ bundle, report }) => {
    const runtime = join(bundle, "runtime");
    await mkdir(runtime);
    await copyFile(process.execPath, join(runtime, process.platform === "win32" ? "node.exe" : "node"), fs.constants.COPYFILE_FICLONE);
    const remove = fsp.rm;
    vi.spyOn(fsp, "rm").mockImplementation(async (target, options) => {
      if (String(target).includes("nodetool-bundle-smoke-")) {
        const events = (await readFile(report, "utf8")).trim().split("\n").map(JSON.parse);
        // Windows cannot unlink a native library still loaded in a live process.
        if (events[0].pid === process.pid || !events.some((event) => event.event === "close")) {
          throw Object.assign(new Error("EPERM: native codec is still loaded"), { code: "EPERM" });
        }
      }
      return remove(target, options);
    });
    const result = await smokeBackendBundle(bundle, { timeoutMs: 15_000 });
    const [loaded, closed] = (await readFile(report, "utf8")).trim().split("\n").map(JSON.parse);
    expect(result.healthy).toBe(true);
    expect(loaded.pid).not.toBe(process.pid);
    expect(loaded.execPath).toBe(result.nodeBinary);
    expect(closed).toEqual({ event: "close", pid: loaded.pid });
    expect(fs.existsSync(result.nodeBinary)).toBe(false);
  // A valid slow probe must finish before the test deadline and cleanup.
  }, { probe: 'await new Promise((resolve) => setTimeout(resolve, 5_200));' });
}, 45_000);

test("native probe failure includes child output and exit status", async () => {
  await smokeFixture(async ({ bundle }) => {
    await expect(smokeBackendBundle(bundle)).rejects.toThrow(/code 1[\s\S]*fixture codec failure/);
  }, { probe: 'throw new Error("fixture codec failure");' });
});

test("native probe handles a missing Node executable", async () => {
  await smokeFixture(async ({ bundle }) => {
    await expect(smokeBackendBundle(bundle, { nodePath: join(bundle, "missing-node") }))
      .rejects.toThrow(/Mediabunny.*ENOENT/s);
  });
});

test("native probe timeout terminates the child before cleanup", async () => {
  await smokeFixture(async ({ bundle, report }) => {
    await expect(smokeBackendBundle(bundle, { timeoutMs: 1_500 }))
      .rejects.toThrow(/Mediabunny.*1500ms/s);
    const [{ execPath, pid }] = (await readFile(report, "utf8")).trim().split("\n").map(JSON.parse);
    expect(execPath).toBe(process.execPath);
    expect(() => process.kill(pid, 0)).toThrow();
  }, { probe: 'await new Promise(() => { setInterval(() => {}, 1000); });' });
});

test.skipIf(process.platform === "win32")("native probe reports termination by signal", async () => {
  await smokeFixture(async ({ bundle }) => {
    await expect(smokeBackendBundle(bundle)).rejects.toThrow(/code null, signal SIGTERM/);
  }, { probe: 'process.kill(process.pid, "SIGTERM");' });
});

test("healthy smoke still fails when cleanup fails", async () => {
  await smokeFixture(async ({ bundle }) => {
    const remove = fsp.rm;
    const blocked = [];
    vi.spyOn(fsp, "rm").mockImplementation(async (target, options) => {
      if (String(target).includes("nodetool-bundle-smoke-")) {
        blocked.push(target);
        throw new Error("fixture cleanup failure");
      }
      return remove(target, options);
    });
    try {
      await expect(smokeBackendBundle(bundle)).rejects.toThrow("fixture cleanup failure");
    } finally {
      await Promise.all(blocked.map((target) => remove(target, { recursive: true, force: true })));
    }
  });
});

test.each(["probe", "boot"])("cleanup failure preserves the primary %s error", async (stage) => {
  await smokeFixture(async ({ bundle }) => {
    const remove = fsp.rm;
    const blocked = [];
    vi.spyOn(fsp, "rm").mockImplementation(async (target, options) => {
      if (String(target).includes("nodetool-bundle-smoke-")) {
        blocked.push(target);
        throw new Error("fixture cleanup failure");
      }
      return remove(target, options);
    });
    const warning = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(smokeBackendBundle(bundle, { timeoutMs: 5_000 }))
        .rejects.toThrow(stage === "probe" ? "fixture codec failure" : "fixture boot failure");
      expect(warning).toHaveBeenCalledWith(expect.stringContaining("fixture cleanup failure"));
    } finally {
      await Promise.all(blocked.map((target) => remove(target, { recursive: true, force: true })));
    }
  }, stage === "probe"
    ? { probe: 'throw new Error("fixture codec failure");' }
    : { server: 'console.error("fixture boot failure"); process.exit(7);' });
});

test("backend smoke cannot resolve an unstaged dependency from the checkout", async () => {
  const root = await mkdtemp(join(tmpdir(), "backend-smoke-resolution-"));
  try {
    const project = join(root, "checkout");
    const dependency = join(project, "node_modules", "fixture-ancestor");
    const bundle = join(project, "backend-bundle");
    const temporary = join(root, "isolated");
    await Promise.all([mkdir(dependency, { recursive: true }), mkdir(bundle, { recursive: true }), mkdir(temporary)]);
    await writeFile(join(dependency, "package.json"), JSON.stringify({ name: "fixture-ancestor", main: "index.cjs" }));
    await writeFile(join(dependency, "index.cjs"), "module.exports = 7;");
    await writeFile(join(bundle, "server.cjs"), 'module.exports = require("fixture-ancestor");');
    expect(createRequire(join(bundle, "entry.cjs"))("./server.cjs")).toBe(7);

    const isolated = await copyBackendBundleForSmoke(bundle, temporary);
    expect(() => createRequire(join(isolated, "entry.cjs"))("./server.cjs")).toThrow("Cannot find module 'fixture-ancestor'");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("fails when a pack-backed route cannot load its pack from the bundle", async () => {
  await smokeFixture(async ({ bundle }) => {
    await expect(smokeBackendBundle(bundle, { timeoutMs: 5_000 })).rejects.toThrow(
      /resolve-workflow returned HTTP 503: .*integration, kie is not installed/
    );
  }, {
    server: `
      import http from "node:http";
      http.createServer((request, response) => {
        if (request.url === "/api/comfy/resolve-workflow") {
          response.statusCode = 503;
          response.end(JSON.stringify({ detail: "Node pack integration, kie is not installed." }));
          return;
        }
        response.end("healthy");
      }).listen(Number(process.env.PORT), "127.0.0.1");
    `
  });
});

test("parseArgs parses --daemon and --no-daemon and rejects conflicts", () => {
  const withDaemon = parseArgs(["node", "smoke-backend-bundle.mjs", "resources/backend", "--daemon", "resources/daemon/nodetool-daemon"]);
  expect(withDaemon.daemonPath).toContain(join("resources", "daemon", "nodetool-daemon"));
  expect(withDaemon.noDaemon).toBe(false);

  const withoutDaemon = parseArgs(["node", "smoke-backend-bundle.mjs", "resources/backend", "--no-daemon"]);
  expect(withoutDaemon.daemonPath).toBeUndefined();
  expect(withoutDaemon.noDaemon).toBe(true);

  expect(() =>
    parseArgs(["node", "smoke-backend-bundle.mjs", "--daemon", "/tmp/d", "--no-daemon"])
  ).toThrow(/cannot be combined/);
  expect(() =>
    parseArgs(["node", "smoke-backend-bundle.mjs", "--daemon"])
  ).toThrow(/--daemon requires a path/);
});

test("resolveDaemonBinary auto-detects sibling daemon and enforces required modules for explicit --daemon", async () => {
  const root = await mkdtemp(join(tmpdir(), "backend-smoke-daemon-resolve-"));
  try {
    const backendDir = join(root, "resources", "backend");
    const daemonDir = join(root, "resources", "daemon");
    const modulesDir = join(daemonDir, "modules");
    const daemonExe = join(daemonDir, daemonBinaryName());
    await mkdir(backendDir, { recursive: true });
    await mkdir(modulesDir, { recursive: true });

    // No binary yet -> auto-detect returns null, explicit --daemon throws.
    expect(resolveDaemonBinary(backendDir)).toBeNull();
    expect(() => resolveDaemonBinary(backendDir, { daemonPath: daemonExe })).toThrow(
      /missing or not executable/
    );

    // Binary without modules -> auto-detect skips, explicit --daemon throws.
    await writeFile(daemonExe, "#!/bin/sh\nexit 0\n");
    if (process.platform !== "win32") await chmod(daemonExe, 0o755);
    expect(resolveDaemonBinary(backendDir)).toBeNull();
    expect(() => resolveDaemonBinary(backendDir, { daemonPath: daemonExe })).toThrow(
      /modules\/descriptors\.json/
    );

    // Complete daemon bundle -> auto-detects sibling and honors --no-daemon.
    await writeFile(join(modulesDir, "descriptors.json"), "{}");
    await writeFile(join(modulesDir, "migrate.bin"), "bin");
    expect(resolveDaemonBinary(backendDir)).toBe(daemonExe);
    expect(resolveDaemonBinary(backendDir, { daemonPath: daemonExe })).toBe(daemonExe);
    expect(resolveDaemonBinary(backendDir, { noDaemon: true })).toBeNull();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function writeFakeDaemonBundle(
  daemonDir,
  { refuseStop = false, pidFile = "", serveDelayMs = 0, writeLockFirst = false } = {}
) {
  const modulesDir = join(daemonDir, "modules");
  await mkdir(modulesDir, { recursive: true });
  await writeFile(join(modulesDir, "descriptors.json"), "{}");
  await writeFile(join(modulesDir, "migrate.bin"), "bin");
  const scriptPath = join(daemonDir, "fake-daemon.mjs");
  const daemonExe = join(daemonDir, daemonBinaryName());
  await writeFile(scriptPath, `
    import fs from "node:fs";
    import path from "node:path";

    const [command, ...rest] = process.argv.slice(2);
    const dbIndex = rest.indexOf("--database");
    const dbPath = dbIndex >= 0 ? rest[dbIndex + 1] : "";
    const dbDir = path.dirname(dbPath);
    const recordPath = path.join(dbDir, "daemon.json");
    const lockPath = path.join(dbDir, "writer.lock");
    const statePath = path.join(dbDir, "fake-daemon-state.json");
    const externalPidFile = ${JSON.stringify(pidFile)};

    if (command === "serve") {
      fs.mkdirSync(dbDir, { recursive: true });
      if (externalPidFile) {
        fs.writeFileSync(externalPidFile, String(process.pid));
      }
      if (${JSON.stringify(writeLockFirst)}) {
        fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, instanceId: "fake-daemon-1" }));
      }
      const writeReady = () => {
        const payload = {
          pid: process.pid,
          database: dbPath,
          dataDir: dbDir,
          instanceId: "fake-daemon-1"
        };
        fs.writeFileSync(statePath, JSON.stringify(payload));
        fs.writeFileSync(recordPath, JSON.stringify(payload));
      };
      if (${JSON.stringify(serveDelayMs)} > 0) {
        setTimeout(writeReady, ${JSON.stringify(serveDelayMs)});
      } else {
        writeReady();
      }
      const keepAlive = setInterval(() => {}, 1000);
      const cleanup = () => {
        clearInterval(keepAlive);
        fs.rmSync(recordPath, { force: true });
        fs.rmSync(statePath, { force: true });
        fs.rmSync(lockPath, { force: true });
        process.exit(0);
      };
      process.on("SIGTERM", cleanup);
      process.on("SIGINT", cleanup);
    } else if (command === "status") {
      if (!fs.existsSync(statePath)) {
        console.error("no daemon listening");
        process.exit(1);
      }
      const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
      try {
        process.kill(state.pid, 0);
      } catch {
        console.error("no daemon listening");
        process.exit(1);
      }
      console.log(JSON.stringify(state));
      process.exit(0);
    } else if (command === "stop") {
      if (${JSON.stringify(refuseStop)}) {
        console.error("refusing stop in fixture");
        process.exit(1);
      }
      if (fs.existsSync(statePath)) {
        const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
        try {
          process.kill(state.pid, "SIGTERM");
        } catch {}
        fs.rmSync(recordPath, { force: true });
        fs.rmSync(statePath, { force: true });
        fs.rmSync(lockPath, { force: true });
      }
      process.exit(0);
    } else {
      console.error("usage: nodetool-daemon serve|status|stop --database <path>");
      process.exit(2);
    }
  `);
  await writeFile(daemonExe, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$(dirname "$0")/fake-daemon.mjs" "$@"\n`);
  await chmod(daemonExe, 0o755);
  return daemonExe;
}

const FAKE_DAEMON_SERVER_SCRIPT = `
  import { spawn } from "node:child_process";
  import http from "node:http";
  import path from "node:path";

  const dbPath = path.join(process.env.XDG_DATA_HOME, "nodetool", "nodetool.sqlite3");
  const envError =
    process.env.NODETOOL_DAEMON !== "1"
      ? "expected NODETOOL_DAEMON=1"
      : !process.env.NODETOOL_DAEMON_PATH
        ? "expected NODETOOL_DAEMON_PATH"
        : process.env.NODETOOL_DAEMON_TEST_KEY_STORE !== "none"
          ? "expected NODETOOL_DAEMON_TEST_KEY_STORE=none"
          : process.env.NODETOOL_TRUST_LOCALHOST !== "true"
            ? "expected NODETOOL_TRUST_LOCALHOST=true"
            : process.env.DATABASE_URL
              ? "expected DATABASE_URL cleared"
              : !process.env.ASSET_FOLDER || !process.env.ASSET_FOLDER.startsWith(process.env.XDG_DATA_HOME)
                ? "expected ASSET_FOLDER inside throwaway dataDir"
                : "";
  if (envError) {
    console.error(envError);
    process.exit(2);
  }
  const daemon = spawn(process.env.NODETOOL_DAEMON_PATH, ["serve", "--database", dbPath], {
    detached: true,
    stdio: "ignore"
  });
  daemon.unref();

  const projects = new Map();
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    if (url.pathname === "/health") {
      response.end("healthy");
      return;
    }
    if (url.pathname === "/api/comfy/resolve-workflow") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === "/trpc/projects.create" && request.method === "POST") {
      const chunks = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const project = { id: "proj-smoke-1", name: body.name };
        projects.set(project.id, project);
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ result: { data: project } }));
      });
      return;
    }
    if (url.pathname === "/trpc/projects.get" && request.method === "GET") {
      const input = JSON.parse(url.searchParams.get("input") || "{}");
      const project = projects.get(input.id);
      if (!project) {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: { message: "not found" } }));
        return;
      }
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ result: { data: { project } } }));
      return;
    }
    response.statusCode = 404;
    response.end("not found");
  });
  server.listen(Number(process.env.PORT), "127.0.0.1");
`;

test.skipIf(process.platform === "win32")(
  "exercises daemon E2E round-trip and clean daemon stop when sibling daemon exists (ignoring conflicting env)",
  async () => {
    const saved = {
      NODETOOL_TRUST_LOCALHOST: process.env.NODETOOL_TRUST_LOCALHOST,
      ASSET_FOLDER: process.env.ASSET_FOLDER,
      DATABASE_URL: process.env.DATABASE_URL,
    };
    process.env.NODETOOL_TRUST_LOCALHOST = "false";
    process.env.ASSET_FOLDER = "/outside/assets";
    process.env.DATABASE_URL = "postgres://should-be-cleared";
    try {
      await smokeFixture(async ({ bundle }) => {
        const daemonDir = join(dirname(bundle), "daemon");
        const pidFile = join(dirname(bundle), "daemon-pid.txt");
        const daemonExe = await writeFakeDaemonBundle(daemonDir, { pidFile });
        const result = await smokeBackendBundle(bundle, { timeoutMs: 15_000 });
        expect(result.healthy).toBe(true);
        expect(result.daemonVerified).toBe(true);
        expect(result.daemonBinary).not.toBe(daemonExe);
        expect(fs.existsSync(result.daemonBinary)).toBe(false);
        const daemonPid = Number(await readFile(pidFile, "utf8"));
        expect(() => process.kill(daemonPid, 0)).toThrow();
      }, { server: FAKE_DAEMON_SERVER_SCRIPT });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  },
  30_000
);

test.skipIf(process.platform === "win32")(
  "fails when daemon mode is enabled but server does not start nodetool-daemon",
  async () => {
    await smokeFixture(async ({ bundle }) => {
      const daemonDir = join(dirname(bundle), "daemon");
      const daemonExe = await writeFakeDaemonBundle(daemonDir);
      await expect(
        smokeBackendBundle(bundle, { timeoutMs: 10_000, daemonPath: daemonExe })
      ).rejects.toThrow(/daemon\.json was not created/);
    });
  },
  30_000
);

test.skipIf(process.platform === "win32")(
  "never kills an unrelated live PID written to a spoofed daemon.json",
  async () => {
    await smokeFixture(async ({ bundle }) => {
      const daemonDir = join(dirname(bundle), "daemon");
      const daemonExe = await writeFakeDaemonBundle(daemonDir, { refuseStop: true });
      await expect(
        smokeBackendBundle(bundle, { timeoutMs: 10_000, daemonPath: daemonExe })
      ).rejects.toThrow(/nodetool-daemon status did not verify daemon\.json pid/);
      // Current test process PID was written into daemon.json and must still be alive.
      expect(() => process.kill(process.pid, 0)).not.toThrow();
    }, {
      server: `
        import fs from "node:fs";
        import http from "node:http";
        import path from "node:path";
        const dbDir = path.join(process.env.XDG_DATA_HOME, "nodetool");
        fs.mkdirSync(dbDir, { recursive: true });
        fs.writeFileSync(path.join(dbDir, "daemon.json"), JSON.stringify({
          pid: ${process.pid},
          database: path.join(dbDir, "nodetool.sqlite3"),
          instanceId: "spoofed"
        }));
        http.createServer((req, res) => res.end("healthy")).listen(Number(process.env.PORT), "127.0.0.1");
      `
    });
  },
  30_000
);

test.skipIf(process.platform === "win32")(
  "fails and force-kills the authenticated daemon PID when nodetool-daemon stop fails",
  async () => {
    await smokeFixture(async ({ bundle }) => {
      const daemonDir = join(dirname(bundle), "daemon");
      const pidFile = join(dirname(bundle), "daemon-pid.txt");
      const daemonExe = await writeFakeDaemonBundle(daemonDir, { refuseStop: true, pidFile });
      await expect(
        smokeBackendBundle(bundle, { timeoutMs: 15_000, daemonPath: daemonExe })
      ).rejects.toThrow(/nodetool-daemon stop exited with code 1/);
      const daemonPid = Number(await readFile(pidFile, "utf8"));
      expect(daemonPid).toBeGreaterThan(0);
      expect(() => process.kill(daemonPid, 0)).toThrow();
    }, { server: FAKE_DAEMON_SERVER_SCRIPT });
  },
  30_000
);

test.skipIf(process.platform === "win32")(
  "cleans up a detached daemon that finishes starting after server.mjs crashes",
  async () => {
    await smokeFixture(async ({ bundle }) => {
      const daemonDir = join(dirname(bundle), "daemon");
      const pidFile = join(dirname(bundle), "delayed-daemon-pid.txt");
      const daemonExe = await writeFakeDaemonBundle(daemonDir, {
        pidFile,
        serveDelayMs: 400,
        writeLockFirst: true,
      });
      await expect(
        smokeBackendBundle(bundle, { timeoutMs: 10_000, daemonPath: daemonExe })
      ).rejects.toThrow(/server\.mjs exited \(code 9/);
      const daemonPid = Number(await readFile(pidFile, "utf8"));
      expect(daemonPid).toBeGreaterThan(0);
      expect(() => process.kill(daemonPid, 0)).toThrow();
    }, {
      server: `
        import { spawn } from "node:child_process";
        import path from "node:path";
        const dbPath = path.join(process.env.XDG_DATA_HOME, "nodetool", "nodetool.sqlite3");
        const daemon = spawn(process.env.NODETOOL_DAEMON_PATH, ["serve", "--database", dbPath], {
          detached: true,
          stdio: "ignore"
        });
        daemon.unref();
        setTimeout(() => process.exit(9), 150);
      `
    });
  },
  30_000
);

test.skipIf(process.platform === "win32")(
  "bounds unresponsive tRPC daemon probes by timeoutMs and cleans up",
  async () => {
    await smokeFixture(async ({ bundle }) => {
      const daemonDir = join(dirname(bundle), "daemon");
      const pidFile = join(dirname(bundle), "hang-daemon-pid.txt");
      const daemonExe = await writeFakeDaemonBundle(daemonDir, { pidFile });
      await expect(
        smokeBackendBundle(bundle, { timeoutMs: 2_000, daemonPath: daemonExe })
      ).rejects.toThrow(/timed out|aborted|deadline/i);
      const daemonPid = Number(await readFile(pidFile, "utf8"));
      expect(daemonPid).toBeGreaterThan(0);
      expect(() => process.kill(daemonPid, 0)).toThrow();
    }, {
      server: FAKE_DAEMON_SERVER_SCRIPT.replace(
        'if (url.pathname === "/trpc/projects.create" && request.method === "POST") {',
        'if (url.pathname === "/trpc/projects.create" && request.method === "POST") { return;'
      )
    });
  },
  30_000
);
