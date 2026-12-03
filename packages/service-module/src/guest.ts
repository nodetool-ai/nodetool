/**
 * The guest entry of a module. `serveModule` installs `globalThis.__module`
 * for the Host and answers through `globalThis.__host`:
 *
 * - `__module.manifest()`: the manifest as JSON.
 * - `__module.start(callId, procedure, caller, payload)`: starts a call.
 *   `payload` is a JSON string or UTF-8 bytes.
 * - `__module.cancel(callId)`: aborts the call's signal.
 * - `__host.emit(callId, item)` once per stream item, then
 *   `__host.end(callId, {ok, value} | {ok: false, error})` exactly once.
 */

import { cancelled, runCall, type CallOptions } from "./run-call.js";
import {
  ServiceModuleError,
  type AnyProcedure,
  type Caller,
  type ModuleErrorShape,
  type ServiceModule
} from "./types.js";

export type EndResult = { ok: true; value: unknown } | { ok: false; error: ModuleErrorShape };

export interface HostGlobal {
  emit(callId: string, item: unknown): void;
  end(callId: string, result: EndResult): void;
}

export interface ModuleGlobal {
  manifest(): string;
  start(callId: string, procedure: string, caller: Caller, payload: string | Uint8Array): void;
  cancel(callId: string): void;
}

declare global {
  var __host: HostGlobal | undefined;
  var __module: ModuleGlobal | undefined;
}

function decode(payload: string | Uint8Array): unknown {
  const text = typeof payload === "string" ? payload : new TextDecoder().decode(payload);
  return JSON.parse(text);
}

export function serveModule<Env, P extends Record<string, AnyProcedure<Env>>>(
  module: ServiceModule<Env, P>,
  env: Env,
  options: CallOptions = {}
): ModuleGlobal {
  const open = new Map<string, AbortController>();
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
      const abort = new AbortController();
      open.set(callId, abort);
      const finish = (result: EndResult) => {
        open.delete(callId);
        host().end(callId, result);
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
              caller,
              signal: abort.signal,
              emit: (item) => host().emit(callId, item)
            },
            env,
            options
          );
          if (abort.signal.aborted) throw cancelled();
          finish({ ok: true, value });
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
