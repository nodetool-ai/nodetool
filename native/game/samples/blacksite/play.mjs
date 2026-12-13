#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    join: { type: "string" },
    lan: { type: "boolean" },
    port: { type: "string", default: "8894" }
  }
});
if (values.join && values.lan) {
  throw new Error("Choose either --join HOST or --lan.");
}
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Choose a port between 1 and 65535.");
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const build = join(root, "build-player");
const buildConfig = "RelWithDebInfo";
const hasCmd = cmd => spawnSync(cmd, ["--version"], { stdio: "ignore" }).status === 0;
const binary = name => {
  const file = name + (process.platform === "win32" ? ".exe" : "");
  const candidates = [
    join(build, file),
    join(build, buildConfig, file),
    join(build, "Release", file),
    join(build, "Debug", file)
  ];
  const resolved = candidates.find(existsSync);
  if (!resolved) {
    throw new Error(`Built executable ${file} not found in ${build}`);
  }
  return resolved;
};
const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} exited with status ${result.status}`);
  }
};
const cache = join(build, "CMakeCache.txt");
const hasCache = existsSync(cache);
const configured = hasCache
  && existsSync(join(build, "cmake_install.cmake"))
  && /^GAME_BUILD_PLAYER:[^=]+=(ON|TRUE|1|YES)\r?$/mi.test(readFileSync(cache, "utf8"));
if (!configured) {
  const configureArgs = [
    "-S", root,
    "-B", build,
    `-DCMAKE_BUILD_TYPE=${buildConfig}`,
    "-DGAME_BUILD_PLAYER=ON"
  ];
  if (!hasCache && hasCmd("ninja")) {
    configureArgs.push("-G", "Ninja");
  }
  const qtPrefix = process.env.NODETOOL_GAME_QT_PREFIX?.trim();
  if (qtPrefix) {
    configureArgs.push(`-DCMAKE_PREFIX_PATH=${qtPrefix}`);
  }
  run("cmake", configureArgs);
}
const targets = values.join ? ["game-player"] : ["game-server", "game-player"];
run("cmake", ["--build", build, "--config", buildConfig, "--target", ...targets, "--parallel", "4"]);

const dir = mkdtempSync(join(tmpdir(), "blacksite-cup-"));
const doc = join(dir, "game.json");
let server;
let player;
const stop = () => {
  player?.kill();
  server?.kill();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
  run(process.execPath, [join(root, "samples/blacksite/build.mjs"), dir]);
  if (!values.join) {
    const host = values.lan ? "0.0.0.0" : "127.0.0.1";
    server = spawn(binary("game-server"), ["--document", doc, "--host", host, "--port", String(port)],
      { stdio: ["ignore", "pipe", "inherit"] });
    const lines = createInterface({ input: server.stdout });
    server.stdout.pipe(process.stdout);
    const [ready] = await Promise.race([
      once(lines, "line"),
      once(server, "exit").then(() => { throw new Error("Server failed to start"); })
    ]);
    if (!ready.startsWith("game-server ready ")) {
      throw new Error(ready);
    }
    server.once("exit", () => player?.kill());
  }
  const endpoint = `ws://${values.join ?? "127.0.0.1"}:${port}`;
  player = spawn(binary("game-player"), [doc, "--server", endpoint, ...positionals], { stdio: "inherit" });
  const [code] = await once(player, "exit");
  process.exitCode = code ?? 1;
} finally {
  stop();
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    await once(server, "exit");
  }
  rmSync(dir, { recursive: true, force: true });
}
