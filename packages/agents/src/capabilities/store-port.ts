/**
 * Store-port bridge for `packages/agents` capability modules (T11).
 *
 * Resolution order for a port method:
 * 1. Explicit `run.store`: strictly respected. When a host supplies `run.store`
 *    (such as `daemon-store` in the sidecar, `chat-turn.ts`, or MCP sessions),
 *    missing methods never fall back to direct SQLite/Drizzle access.
 * 2. Process-wide default installed by `setDefaultModelInterfaces(...)`: also
 *    strictly respected. If the host installed a default store port (e.g.
 *    daemon-backed in local daemon mode), missing optional methods return null
 *    rather than falling through to Drizzle SQLite.
 * 3. Lazy Drizzle fallback (`./drizzle-fallback-store.js`) ONLY when neither
 *    `run.store` nor `getDefaultModelInterfaces()` is installed (standalone
 *    `initTestDb()` unit tests that do not install `serverModelInterfaces`).
 */
import {
  getDefaultModelInterfaces,
  type ProcessingContextModelInterfaces
} from "@nodetool-ai/runtime";
import type { CapabilityRun } from "./types.js";

export type StorePortMethodName = {
  [K in keyof ProcessingContextModelInterfaces]-?: NonNullable<
    ProcessingContextModelInterfaces[K]
  > extends (...args: never[]) => unknown
    ? K
    : never;
}[keyof ProcessingContextModelInterfaces];

export type StorePortMethod<K extends StorePortMethodName> = Extract<
  NonNullable<ProcessingContextModelInterfaces[K]>,
  (...args: never[]) => unknown
>;

let cachedFallback: ProcessingContextModelInterfaces | null = null;

async function loadDrizzleFallback(): Promise<ProcessingContextModelInterfaces> {
  if (!cachedFallback) {
    const { drizzleFallbackStore } = await import("./drizzle-fallback-store.js");
    cachedFallback = drizzleFallbackStore();
  }
  return cachedFallback;
}

/**
 * Resolve one persistence method from the capability run's store port,
 * returning `null` if unavailable (e.g. an explicit `run.store` that intentionally
 * leaves the method unset).
 */
export async function resolveCapabilityMethod<K extends StorePortMethodName>(
  run: CapabilityRun,
  name: K
): Promise<StorePortMethod<K> | null> {
  if (run.store !== undefined) {
    const fn = run.store[name];
    return typeof fn === "function" ? (fn as StorePortMethod<K>) : null;
  }
  const defaults = getDefaultModelInterfaces();
  if (defaults !== null && defaults !== undefined) {
    const fromDefaults = defaults[name];
    return typeof fromDefaults === "function"
      ? (fromDefaults as StorePortMethod<K>)
      : null;
  }
  const fallback = await loadDrizzleFallback();
  const fromFallback = fallback[name];
  return typeof fromFallback === "function"
    ? (fromFallback as StorePortMethod<K>)
    : null;
}

/**
 * Require one persistence method from the capability run's store port.
 * Throws a clear error when an explicit store omits the method.
 */
export async function requireCapabilityMethod<K extends StorePortMethodName>(
  run: CapabilityRun,
  name: K
): Promise<StorePortMethod<K>> {
  const fn = await resolveCapabilityMethod(run, name);
  if (!fn) {
    throw new Error(
      `Store does not implement '${String(name)}' for this capability.`
    );
  }
  return fn;
}
