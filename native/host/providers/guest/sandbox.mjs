// runInSandbox for CodeAct in the provider guest. guest/build.mjs puts this
// file in place of packages/agents/src/js-sandbox.ts. The code runs in a
// separate QuickJS runtime that the Host owns (the graph runner's sandbox
// session), reached through the string calls of globalThis.__host.sandbox:
// start(turnId, optionsJson) -> id, step(id) -> json,
// resume(id, token, valueJson, isError), close(id).
// The session offers tool calls and logs. Network, workspace, secrets, WASM
// and host modules are not granted here.
import { parse } from "acorn";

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

function admittedModules(options) {
  const out = [];
  for (const module of options.modules?.modules ?? []) {
    if (module.kind !== "js") throw new Error(`Sandbox module ${module.specifier} is not granted in the provider guest`);
    out.push({ ...module, graph: module.graph.filter((file) => file.kind === "js") });
  }
  for (const [specifier, source] of options.capabilities?.facades ?? []) {
    out.push({
      kind: "js",
      packName: "native-capabilities",
      moduleId: specifier,
      specifier,
      graph: [],
      source: source.replace(/import \{ __call \} from "[^"]+";/, "const __call=(...args)=>__nativeCapabilityDispatch(...args);")
    });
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

async function answer(event, options) {
  const { operation, args } = event;
  if (operation === "log" || operation === "output" || operation === "emit" || operation === "progress") return null;
  if (operation === "tool") {
    const call = options.globals?.__callTool;
    if (!options.globals?.__toolNames?.includes(args[0]) || typeof call !== "function") {
      return { ok: false, error: `Tool is not granted: ${args[0]}` };
    }
    return call(...args);
  }
  if (operation === "sleep") {
    const ms = Math.min(Math.max(Number(args?.[0]) || 0, 0), 60000);
    await new Promise((resolve) => setTimeout(resolve, ms));
    return null;
  }
  throw new Error(`Sandbox bridge '${operation}' is not granted in the provider guest`);
}

export async function runInSandbox(options) {
  const host = globalThis.__host?.sandbox;
  if (!host) throw new Error("the provider guest has no sandbox");
  const signal = options.signal;
  signal?.throwIfAborted();
  const { code, imports } = splitImports(options.code);
  const id = host.start(
    (signal && globalThis.__turnOfSignal?.get(signal)) ?? 0,
    JSON.stringify({
      code,
      imports,
      modules: admittedModules(options),
      globals: dataGlobals(options.globals),
      timeoutMs: options.timeoutMs,
      limits: options.limits
    })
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
      const task = answer(step.event, options).then(
        (value) => host.resume(id, token, JSON.stringify(value ?? null), false),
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
