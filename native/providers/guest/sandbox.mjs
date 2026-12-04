// runInSandbox for CodeAct in the provider guest, passed to
// createChatCodeActSession from @nodetool-ai/agents/guest. The code runs in a
// separate QuickJS runtime that the Host owns (the graph runner's sandbox
// session), reached through the string calls of globalThis.__host.sandbox:
// start(turnId, optionsJson) -> id, step(id) -> json,
// resume(id, token, valueJson, isError), close(id).
// The session offers tool calls and logs. Network, workspace, secrets, WASM
// and host modules are not granted here.
//
// A tool that needs approval: the action first asks through a stream take,
// the one bridge call whose wait the session does not charge to the action
// clock, and then makes the call. The take is answered by the turn's
// approval gate (agent-turn.mjs), which also checks the call itself.
import {
  SANDBOX_CAPABILITY_BRIDGE_SPECIFIER,
  SANDBOX_CAPABILITY_PACK,
  SANDBOX_CAPABILITY_RESULT_HOOK_GLOBAL
} from "@nodetool-ai/protocol/guest";
import { parse } from "acorn";

const CAPABILITY_FACADE_PACK = "__nodetool_capability_facades";
const CAPABILITY_BRIDGE_FILE = "__capability_bridge__.mjs";
export const CAPABILITY_BRIDGE_INIT_SPECIFIER = "nodetool:capability-bridge-init";
const CAPABILITY_BRIDGE_INIT_FILE = "__capability_bridge_init__.mjs";
const CAPABILITY_BRIDGE_PRELOAD_IMPORT = `import ${JSON.stringify(CAPABILITY_BRIDGE_INIT_SPECIFIER)};`;
const CAPABILITY_BRIDGE_IMPORT = `import { __call } from ${JSON.stringify(SANDBOX_CAPABILITY_BRIDGE_SPECIFIER)};`;

function splitImports(source) {
  let code = source;
  const imports = [];
  if (!/\bimport\b/.test(code)) return { code, imports };
  try {
    const ast = parse(code, {
      ecmaVersion: "latest",
      sourceType: "module",
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true
    });
    for (const node of ast.body) {
      if (node.type !== "ImportDeclaration") continue;
      imports.push(code.slice(node.start, node.end));
      code = code.slice(0, node.start) + code.slice(node.start, node.end).replace(/[^\n]/g, " ") + code.slice(node.end);
    }
  } catch {
    /* The sandbox reports the syntax error. */
  }
  return { code, imports };
}

function nativeCapabilityBridgeSource(gatedNames) {
  const gatedHeader = gatedNames.length
    ? `const __gated = new Set(${JSON.stringify(gatedNames)});\n` +
      `const __askApproval = stream.first.bind(stream);\n`
    : "";
  const preApprove = gatedNames.length
    ? `  if (__gated.has(exportName)) {\n` +
      `    const d = await __askApproval({ __approval: { name: exportName, args: args?.[0] ?? {} } });\n` +
      `    if (!d || d.approved !== true) throw new Error("The user denied this " + exportName + " call.");\n` +
      `  }\n`
    : "";
  return (
    `const __dispatch = globalThis.__nativeCapabilityDispatch;\n` +
    `delete globalThis.__nativeCapabilityDispatch;\n` +
    gatedHeader +
    `export const __call = async (moduleKey, exportName, args) => {\n` +
    `  if (typeof __dispatch !== "function") {\n` +
    `    throw new Error("the sandbox capability bridge is unavailable in this run");\n` +
    `  }\n` +
    preApprove +
    `  const result = await __dispatch(moduleKey, exportName, args);\n` +
    `  const settle = globalThis.${SANDBOX_CAPABILITY_RESULT_HOOK_GLOBAL};\n` +
    `  return typeof settle === "function" ? settle(result, moduleKey, exportName) : result;\n` +
    `};\n`
  );
}

export function admittedModules(options, gatedNames = []) {
  const out = [];
  for (const module of options.modules?.modules ?? []) {
    if (module.kind !== "js") throw new Error(`Sandbox module ${module.specifier} is not granted in the provider guest`);
    if (
      module.specifier === SANDBOX_CAPABILITY_BRIDGE_SPECIFIER ||
      module.specifier === CAPABILITY_BRIDGE_INIT_SPECIFIER
    ) {
      throw new Error(
        `"${module.specifier}" is private to the sandbox's generated capability facades and cannot be imported`
      );
    }
    if (module.packName === CAPABILITY_FACADE_PACK) {
      throw new Error(`Sandbox module ${module.specifier} cannot use reserved pack "${CAPABILITY_FACADE_PACK}"`);
    }
    out.push({ ...module, graph: module.graph.filter((file) => file.kind === "js") });
  }
  const facades = options.capabilities?.facades;
  if (facades && facades.size > 0) {
    let facadeIndex = 0;
    let bridgeAttached = false;
    for (const [specifier, source] of facades) {
      if (
        specifier === SANDBOX_CAPABILITY_BRIDGE_SPECIFIER ||
        specifier === CAPABILITY_BRIDGE_INIT_SPECIFIER
      ) {
        throw new Error(
          `"${specifier}" is private to the sandbox's generated capability facades and cannot be imported`
        );
      }
      if (specifier.startsWith(`${SANDBOX_CAPABILITY_PACK}/`)) {
        if (!bridgeAttached) {
          out.push({
            kind: "js",
            packName: CAPABILITY_FACADE_PACK,
            moduleId: CAPABILITY_BRIDGE_INIT_FILE,
            specifier: CAPABILITY_BRIDGE_INIT_SPECIFIER,
            graph: [{ kind: "js", id: CAPABILITY_BRIDGE_FILE, source: nativeCapabilityBridgeSource(gatedNames) }],
            source: `import "./${CAPABILITY_BRIDGE_FILE}";`
          });
          bridgeAttached = true;
        }
        const rewritten = source.startsWith(CAPABILITY_BRIDGE_IMPORT)
          ? `import { __call } from "./${CAPABILITY_BRIDGE_FILE}";${source.slice(CAPABILITY_BRIDGE_IMPORT.length)}`
          : source;
        out.push({
          kind: "js",
          packName: CAPABILITY_FACADE_PACK,
          moduleId: `facade-${facadeIndex++}.mjs`,
          specifier,
          graph: [],
          source: rewritten
        });
      } else {
        out.push({
          kind: "js",
          packName: "native-api",
          moduleId: specifier,
          specifier,
          graph: [],
          source
        });
      }
    }
  }
  return out;
}

// Plain data only: functions in globals become host bridges in the session.
function dataGlobals(globals) {
  const out = {};
  for (const [key, value] of Object.entries(globals ?? {})) {
    if (typeof value !== "function") out[key] = value;
  }
  return out;
}

// One line, so error lines in the action keep their numbers.
function approvalPrelude(names) {
  return `{const __t=globalThis.__callTool,__f=stream.first.bind(stream),__n=new Set(${JSON.stringify(names)});` +
    `globalThis.__callTool=async(n,a)=>{if(__n.has(n)){const d=await __f({__approval:{name:n,args:a}});` +
    `if(!d||d.approved!==true)return{ok:false,error:"The user denied this "+n+" call."};}return __t(n,a);};}`;
}

async function answer(event, options, gate) {
  const { operation, args } = event;
  if (operation === "take") {
    const ask = args?.[0]?.__approval;
    if (!gate || typeof ask?.name !== "string" || !gate.needs(ask.name)) {
      throw new Error("Sandbox bridge 'take' is not granted in the provider guest");
    }
    return { done: false, value: { approved: await gate.preApprove(ask.name, ask.args) } };
  }
  if (operation === "log" || operation === "output" || operation === "emit" || operation === "progress") return null;
  if (operation === "capabilityModule") {
    if (!options.capabilities) {
      throw new Error("No capability modules were declared");
    }
    return options.capabilities.call(...args);
  }
  if (operation === "tool") {
    const call = options.globals?.__callTool;
    if (!options.globals?.__toolNames?.includes(args[0]) || typeof call !== "function") {
      return { ok: false, error: `Tool is not granted: ${args[0]}` };
    }
    return call(...args);
  }
  if (operation === "sleep") {
    const ms = Math.min(Math.max(Number(args?.[0]) || 0, 0), 60000);
    const signal = options.signal;
    signal?.throwIfAborted();
    await new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason ?? new Error("cancelled"));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    return null;
  }
  throw new Error(`Sandbox bridge '${operation}' is not granted in the provider guest`);
}

export function buildSandboxStartOptions(options, gatedNames = []) {
  const split = splitImports(options.code);
  const code = gatedNames.length ? approvalPrelude(gatedNames) + split.code : split.code;
  const modules = admittedModules(options, gatedNames);
  const hasCapabilityBridge = modules.some((m) => m.specifier === CAPABILITY_BRIDGE_INIT_SPECIFIER);
  const imports = hasCapabilityBridge
    ? [CAPABILITY_BRIDGE_PRELOAD_IMPORT, ...split.imports]
    : split.imports;
  const startOptions = {
    code,
    imports,
    modules,
    globals: dataGlobals(options.globals),
    timeoutMs: options.timeoutMs,
    limits: options.limits
  };
  if (!hasCapabilityBridge) {
    startOptions.bootstrap = "delete globalThis.__nativeCapabilityDispatch;";
  }
  return startOptions;
}

export async function runInSandbox(options) {
  const host = globalThis.__host?.sandbox;
  if (!host) throw new Error("the provider guest has no sandbox");
  const signal = options.signal;
  signal?.throwIfAborted();
  const gate = signal ? globalThis.__approvalGateOfSignal?.get(signal) : undefined;
  const gated = gate ? (options.globals?.__toolNames ?? []).filter((name) => gate.needs(name)) : [];
  const id = host.start(
    (signal && globalThis.__turnOfSignal?.get(signal)) ?? 0,
    JSON.stringify(buildSandboxStartOptions(options, gated))
  );
  const tasks = new Map();
  try {
    for (;;) {
      signal?.throwIfAborted();
      const step = JSON.parse(host.step(id));
      if (step.done) return step.result;
      if (step.waiting) {
        if (tasks.size === 0) throw new Error("Sandbox promise did not settle");
        await Promise.race(tasks.values());
        continue;
      }
      const { token } = step.event;
      const task = answer(step.event, options, gate).then(
        (value) => {
          if (!signal?.aborted) host.resume(id, token, JSON.stringify(value ?? null), false);
        },
        (error) => {
          if (!signal?.aborted) host.resume(id, token, JSON.stringify(String(error)), true);
        }
      ).finally(() => tasks.delete(token));
      tasks.set(token, task);
    }
  } finally {
    host.close(id);
  }
}
