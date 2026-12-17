// Drives NodeTool Timeline headless through the UI remote control of its MCP
// server (src/mcp/TimelineMcpUi.h). The app runs in the local setup of
// run.mjs on the offscreen platform with NT_UI_CONTROL=1, and each call goes
// through nodetool-mcp-relay, as an MCP client's call does.
//
//   node native/timeline/scripts/ui-drive.mjs start [--data-dir DIR] [--timeline ID] [--size WxH] [-- app arguments]
//   node native/timeline/scripts/ui-drive.mjs call <tool> ['<json arguments>'] [--timeout SECONDS]
//   node native/timeline/scripts/ui-drive.mjs list
//   node native/timeline/scripts/ui-drive.mjs stop
//
// start runs the built app detached, writes its log and its PID to the state
// folder (NT_UI_DRIVE_DIR, default <build>/ui-drive), and waits until the MCP
// endpoint answers. --data-dir sets XDG_DATA_HOME, so the app, the daemon and
// the sidecar use DIR/nodetool. Without it they use the person's real data
// folder. The app's preferences are always the state folder's
// preferences.ini, never the person's. With --data-dir the master key of the
// secrets table is a key of that folder, so the keychain is never read.
// Without --timeline the app shows its Timelines window first.
//
// call prints the text blocks of the result and writes each image block to
// <state>/shots/, printing its path. An error result exits with 1.
// list prints the tools. stop ends only the process that start started. After
// the app exits, stop checks the processes the app started, such as the
// provider sidecar, and exits with 1 when one still runs.
//
// The process serves the MCP app name "timelineui", so the relay of the
// normal app (--app timeline) never reaches it. The app does not build here:
// run `npm run timeline` once, or build the nodetool-timeline target.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { build, nativeEnv, relayBinary, root, sidecarScript, timelineBinary } from "./local-setup.mjs";

const app = "timelineui";
const title = "NodeTool Timeline (UI control)";
const stateDir = resolve(process.env.NT_UI_DRIVE_DIR || join(build, "ui-drive"));
const statePath = join(stateDir, "state.json");
const readOnlyTools = new Set(["ui_tree", "ui_screenshot", "ui_get", "ui_wait"]);
const handoffText = "The app closed before the call finished.";
const usage = `Usage:
  ui-drive.mjs start [--data-dir DIR] [--timeline ID] [--size WxH] [--wait SECONDS] [-- app arguments]
  ui-drive.mjs call <tool> ['<json arguments>'] [--timeout SECONDS]
  ui-drive.mjs list
  ui-drive.mjs stop`;

function readState() {
  try {
    return JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    return undefined;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// True when `pid` still runs nodetool-timeline, so a PID that the system
// gave to another program since is never signalled.
function runsTimeline(pid) {
  if (!alive(pid)) {
    return false;
  }
  if (process.platform === "win32") {
    return true;
  }
  const result = spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim().endsWith("nodetool-timeline");
}

// Speaks MCP to the relay: initialize, then one request. Resolves with the
// request's answer, or rejects after the timeout.
async function relayRequest(method, params, timeoutMs) {
  const relay = relayBinary();
  if (!relay) {
    throw new Error(`No nodetool-mcp-relay in ${build}. Build the nodetool-timeline target first.`);
  }
  const child = spawn(relay, ["--app", app, "--title", title], { stdio: ["pipe", "pipe", "inherit"] });
  const answers = new Map();
  let buffer = "";
  let notify;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        const message = JSON.parse(line);
        if (message.id !== undefined) answers.set(message.id, message);
      } catch {
        // Not a JSON-RPC line.
      }
      notify?.();
    }
  });
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const awaitAnswer = async (id) => {
    const deadline = Date.now() + timeoutMs;
    while (!answers.has(id)) {
      if (Date.now() > deadline) {
        throw new Error(`No answer to ${method} within ${Math.round(timeoutMs / 1000)} s.`);
      }
      await Promise.race([new Promise((wake) => { notify = wake; }), sleep(100), exited]);
      if (child.exitCode !== null && !answers.has(id)) {
        throw new Error(`nodetool-mcp-relay exited (${child.exitCode}) before it answered.`);
      }
    }
    return answers.get(id);
  };
  try {
    send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ui-drive", version: "1" } } });
    await awaitAnswer(1);
    send({ method: "notifications/initialized" });
    send({ id: 2, method, params });
    return await awaitAnswer(2);
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 3000);
    await exited;
    clearTimeout(timer);
  }
}

function callTool(name, args, timeoutMs) {
  return relayRequest("tools/call", { name, arguments: args }, timeoutMs);
}

// True when the app answered, not the relay's own "is not open" answer.
function appAnswered(answer) {
  const text = answer?.result?.content?.[0]?.text ?? "";
  return Boolean(answer?.result) && !text.startsWith(`No ${title} is open`);
}

function parseOptions(argv, names) {
  const options = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--") {
      options.appArgs = argv.slice(i + 1);
      break;
    }
    const name = argv[i].startsWith("--") ? argv[i].slice(2) : undefined;
    if (name && names.includes(name)) {
      if (i + 1 >= argv.length) {
        throw new Error(`--${name} needs a value.\n${usage}`);
      }
      options[name] = argv[++i];
    } else if (name) {
      throw new Error(`Unknown option ${argv[i]}.\n${usage}`);
    } else {
      rest.push(argv[i]);
    }
  }
  return { options, rest };
}

// A master key of the data folder, so the daemon of a scratch folder never
// reads or writes the keychain.
function folderMasterKey(dataHome) {
  const keyPath = join(dataHome, "ui-drive-master-key");
  if (!existsSync(keyPath)) {
    writeFileSync(keyPath, randomBytes(32).toString("base64"), { mode: 0o600 });
  }
  return readFileSync(keyPath, "utf8").trim();
}

function logTail(path, lines = 30) {
  try {
    return readFileSync(path, "utf8").split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

async function start(argv) {
  const { options, rest } = parseOptions(argv, ["data-dir", "timeline", "size", "wait"]);
  if (rest.length > 0) {
    throw new Error(`Unexpected argument ${rest[0]}.\n${usage}`);
  }
  const running = readState();
  if (running && runsTimeline(running.pid)) {
    throw new Error(`The app already runs (PID ${running.pid}, log ${running.log}). Run stop first.`);
  }
  const binary = timelineBinary();
  if (!binary || !relayBinary()) {
    throw new Error(`No built nodetool-timeline and nodetool-mcp-relay in ${build}. Run npm run timeline once, or build the nodetool-timeline target.`);
  }
  if (!existsSync(sidecarScript)) {
    console.warn(`No sidecar bundle at ${sidecarScript}: generations will not run. Build the nodetool_sidecar_bundle target.`);
  }
  mkdirSync(stateDir, { recursive: true });
  const env = {
    ...nativeEnv(),
    // Never a window on the screen.
    QT_QPA_PLATFORM: "offscreen",
    NT_UI_CONTROL: "1",
    NODETOOL_TIMELINE_PREFERENCES: join(stateDir, "preferences.ini")
  };
  let dataFolder = join(process.env.XDG_DATA_HOME || join(process.env.HOME ?? "", ".local", "share"), "nodetool");
  if (options["data-dir"]) {
    const dataHome = resolve(options["data-dir"]);
    mkdirSync(dataHome, { recursive: true });
    env.XDG_DATA_HOME = dataHome;
    env.NODETOOL_TIMELINE_CACHE_DIR = join(dataHome, "timeline-cache");
    env.SECRETS_MASTER_KEY = process.env.SECRETS_MASTER_KEY || folderMasterKey(dataHome);
    dataFolder = join(dataHome, "nodetool");
  }
  const appArgs = ["--audio", "null", "--size", options.size || "1600x1000"];
  if (options.timeline) {
    appArgs.push("--timeline", options.timeline);
  }
  appArgs.push(...(options.appArgs ?? []));
  const log = join(stateDir, "app.log");
  const logFd = openSync(log, "w");
  const child = spawn(binary, appArgs, { cwd: root, env, detached: true, stdio: ["ignore", logFd, logFd] });
  closeSync(logFd);
  child.unref();
  let exited = false;
  child.once("exit", () => { exited = true; });
  const state = { pid: child.pid, log, dataFolder, args: appArgs, startedAt: new Date().toISOString() };
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  console.log(`Started nodetool-timeline (PID ${child.pid}), offscreen, data folder ${dataFolder}${options["data-dir"] ? "" : " (the real one)"}.`);
  console.log(`Log: ${log}`);
  const deadline = Date.now() + Number(options.wait || 90) * 1000;
  while (Date.now() < deadline) {
    if (exited) {
      rmSync(statePath, { force: true });
      throw new Error(`The app exited before its MCP server answered. Log tail:\n${logTail(log)}`);
    }
    const answer = await callTool("ui_tree", { limit: 1 }, 10000).catch(() => undefined);
    if (appAnswered(answer)) {
      console.log(`The MCP server answers. Next: node native/timeline/scripts/ui-drive.mjs call ui_tree '{}'`);
      return;
    }
    await sleep(500);
  }
  throw new Error(`The MCP server did not answer within ${options.wait || 90} s. The app still runs (PID ${child.pid}). Log tail:\n${logTail(log)}`);
}

async function call(argv) {
  const { options, rest } = parseOptions(argv, ["timeout"]);
  const [name, json] = rest;
  if (!name) {
    throw new Error(usage);
  }
  let args = {};
  if (json) {
    try {
      args = JSON.parse(json);
    } catch (error) {
      throw new Error(`The arguments are not JSON: ${error.message}`, { cause: error });
    }
  }
  const waitMs = typeof args.timeoutMs === "number" ? args.timeoutMs : 0;
  const timeoutMs = options.timeout ? Number(options.timeout) * 1000 : Math.max(60000, waitMs + 15000);
  let answer = await callTool(name, args, timeoutMs);
  // When the editor opens, its MCP host takes the endpoint over from the
  // startup server, and a call in flight ends. A read is safe to send again.
  // Input may have happened, so it is not.
  if (readOnlyTools.has(name) && answer.result?.isError && answer.result.content?.[0]?.text?.startsWith(handoffText)) {
    await sleep(1000);
    answer = await callTool(name, args, timeoutMs);
  }
  if (answer.error) {
    console.error(`MCP error ${answer.error.code}: ${answer.error.message}`);
    process.exitCode = 2;
    return;
  }
  const shots = join(stateDir, "shots");
  let index = 0;
  for (const block of answer.result?.content ?? []) {
    if (block.type === "image") {
      mkdirSync(shots, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const extension = block.mimeType === "image/jpeg" ? "jpg" : "png";
      const file = join(shots, `${name}-${stamp}${index++ ? `-${index}` : ""}.${extension}`);
      writeFileSync(file, Buffer.from(block.data, "base64"));
      console.log(`image: ${file}`);
    } else if (block.type === "text") {
      (answer.result.isError ? console.error : console.log)(block.text);
    }
  }
  if (answer.result?.isError) {
    process.exitCode = 1;
  }
}

async function list() {
  const answer = await relayRequest("tools/list", {}, 15000);
  for (const tool of answer.result?.tools ?? []) {
    console.log(`${tool.name}: ${tool.description}`);
    console.log(`  arguments: ${JSON.stringify(tool.inputSchema?.properties ?? {})}`);
  }
}

// The direct children of `pid` with their command lines. The daemon is not
// one of them: it starts in its own session. Empty on Windows, which has no ps.
function childrenOf(pid) {
  if (process.platform === "win32") {
    return [];
  }
  const result = spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], { encoding: "utf8" });
  if (result.status !== 0) {
    return [];
  }
  return result.stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return match && Number(match[2]) === pid ? [{ pid: Number(match[1]), command: match[3] }] : [];
  });
}

// True while `child` runs the same command, so a reused PID never counts.
function stillRuns(child) {
  if (!alive(child.pid)) {
    return false;
  }
  const result = spawnSync("ps", ["-ww", "-p", String(child.pid), "-o", "command="], { encoding: "utf8" });
  return result.status === 0 && result.stdout.trim() === child.command;
}

async function stop() {
  const state = readState();
  if (!state) {
    console.log("No app was started from this state folder.");
    return;
  }
  if (runsTimeline(state.pid)) {
    const children = childrenOf(state.pid);
    process.kill(state.pid, "SIGTERM");
    const deadline = Date.now() + 10000;
    while (runsTimeline(state.pid) && Date.now() < deadline) {
      await sleep(200);
    }
    if (runsTimeline(state.pid)) {
      process.kill(state.pid, "SIGKILL");
    }
    console.log(`Stopped nodetool-timeline (PID ${state.pid}).`);
    // A sidecar exits within 5 s of the end of its stdin, which closes with the app.
    const childDeadline = Date.now() + 6000;
    while (children.some(stillRuns) && Date.now() < childDeadline) {
      await sleep(200);
    }
    for (const child of children.filter(stillRuns)) {
      console.error(`Still running after the app exited: PID ${child.pid}: ${child.command}`);
      process.exitCode = 1;
    }
  } else {
    console.log(`nodetool-timeline (PID ${state.pid}) was not running.`);
  }
  rmSync(statePath, { force: true });
}

const [command, ...rest] = process.argv.slice(2);
const commands = { start, call, list, stop };
try {
  if (!commands[command]) {
    throw new Error(usage);
  }
  await commands[command](rest);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
