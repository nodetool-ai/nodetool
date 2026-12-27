/**
 * The guest entry of a module. `serveModule` installs `globalThis.__module`
 * for the Host and answers through `globalThis.__host`:
 *
 * - `__module.manifest()`: the manifest as JSON.
 * - `__module.start(callId, procedure, caller, payload)`: starts a call.
 *   `caller` is JSON text or an object. `payload` is a JSON string or UTF-8
 *   bytes.
 * - `__module.cancel(callId)`: aborts the call's signal.
 * - `__host.emit(callId, item)` once per stream item, then
 *   `__host.end(callId, {ok, value} | {ok: false, error}, more)` exactly once.
 *   Both pass the value as JSON text, which `gr::ModuleRuntime` reads.
 *   `more` is true when the call left work for after the reply
 *   (`ctx.afterReply`). The guest then runs that work and calls
 *   `__host.settled(callId)`, and the Host starts no call before it.
 * - `__host.report(callId, step, documentId, message)` once per failure of
 *   that work. The Host hands the reports to its caller when the work has
 *   settled. An empty `callId` names the call that runs or settles.
 */

import { cancelled, runAfterReply, runCall, type CallOptions } from "./run-call.js";
import {
  ServiceModuleError,
  type AnyProcedure,
  type Caller,
  type ModuleErrorShape,
  type ServiceModule
} from "./types.js";

export type EndResult = { ok: true; value: unknown } | { ok: false; error: ModuleErrorShape };

export interface HostGlobal {
  /** `item` is JSON text. */
  emit(callId: string, item: string): void;
  /** `result` is the JSON text of an `EndResult`. `more`: work follows. */
  end(callId: string, result: string, more?: boolean): void;
  /** The work after the reply of a call that ended with `more` is done. */
  settled?(callId: string): void;
  /** One failure of the work after the reply. `callId` can be empty. */
  report?(callId: string, step: string, documentId: string, message: string): void;
  log?(level: string, message: string): void;
}

export interface ModuleGlobal {
  manifest(): string;
  start(
    callId: string,
    procedure: string,
    caller: Caller | string,
    payload: string | Uint8Array
  ): void;
  cancel(callId: string): void;
}

interface Abort {
  signal: AbortSignal;
  abort(): void;
}

/** An abort pair, also where the module env installs no AbortController. */
function abortPair(): Abort {
  if (typeof AbortController === "function") return new AbortController();
  const listeners = new Set<() => void>();
  const signal = {
    aborted: false,
    reason: undefined,
    onabort: null,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    throwIfAborted() {
      if (signal.aborted) throw cancelled();
    }
  };
  return {
    // SAFETY: runCall and the procedures read only `aborted`, the listener
    // methods and `throwIfAborted`, which this object provides.
    signal: signal as unknown as AbortSignal,
    abort() {
      if (signal.aborted) return;
      signal.aborted = true;
      for (const listener of listeners) listener();
    }
  };
}

declare global {
  var __host: HostGlobal | undefined;
  var __module: ModuleGlobal | undefined;
}

function callerOf(caller: Caller | string): Caller {
  // SAFETY: the Host writes the caller from its typed ModuleCaller.
  return typeof caller === "string" ? (JSON.parse(caller) as Caller) : caller;
}

function decode(payload: string | Uint8Array): unknown {
  const text = typeof payload === "string" ? payload : new TextDecoder().decode(payload);
  return text === "" ? null : JSON.parse(text);
}

export function serveModule<Env, P extends Record<string, AnyProcedure<Env>>>(
  module: ServiceModule<Env, P>,
  env: Env,
  options: CallOptions = {}
): ModuleGlobal {
  const open = new Map<string, Abort>();
  const host = (): HostGlobal => {
    if (!globalThis.__host) throw new Error("The Host installed no __host global");
    return globalThis.__host;
  };
  const errorShape = (error: unknown): ModuleErrorShape => {
    if (error instanceof ServiceModuleError) return error.toShape();
    const own = module.errorOf?.(error);
    if (own) return own;
    return {
      code: "Internal",
      message: error instanceof Error ? error.message : String(error)
    };
  };

  const served: ModuleGlobal = {
    manifest: () => JSON.stringify(module.manifest),
    start(callId, name, caller, payload) {
      const abort = abortPair();
      open.set(callId, abort);
      const later: (() => Promise<void>)[] = [];
      const log = (level: string, message: string) =>
        host().log?.(level, `${module.name}.${name} ${callId}: ${message}`);
      const finish = (result: EndResult) => {
        open.delete(callId);
        if (later.length === 0) {
          host().end(callId, JSON.stringify(result));
          return;
        }
        host().end(callId, JSON.stringify(result), true);
        void runAfterReply(later, (message) => {
          log("warn", message);
          host().report?.(callId, "after reply", "", message);
        }).then(() => host().settled?.(callId));
      };
      const procedure: AnyProcedure<Env> | undefined = Object.hasOwn(module.procedures, name)
        ? module.procedures[name]
        : undefined;
      if (!procedure) {
        finish({
          ok: false,
          error: { code: "Unsupported", message: `${module.name} has no procedure ${name}` }
        });
        return;
      }
      void (async () => {
        try {
          const value = await runCall(
            `${module.name}.${name}`,
            procedure,
            decode(payload),
            {
              callId,
              caller: callerOf(caller),
              signal: abort.signal,
              emit: (item) => host().emit(callId, JSON.stringify(item ?? null)),
              afterReply: (work) => later.push(work)
            },
            env,
            { log, ...options }
          );
          if (abort.signal.aborted) throw cancelled();
          finish({ ok: true, value: value ?? null });
        } catch (error) {
          finish({
            ok: false,
            error: abort.signal.aborted ? cancelled().toShape() : errorShape(error)
          });
        }
      })();
    },
    cancel(callId) {
      open.get(callId)?.abort();
    }
  };
  globalThis.__module = served;
  return served;
}
