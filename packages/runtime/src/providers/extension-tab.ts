/**
 * A logged-in tab in the user's own Chrome, reached through the NodeTool
 * extension's native messaging bridge. Browser-driven providers (ChatGPT,
 * Gemini web, Google Flow, Suno and Dreamina) run their requests inside such
 * tabs so the site's own origin, cookies and anti-abuse checks apply.
 */
import { randomUUID } from "node:crypto";
import { createLogger } from "@nodetool-ai/config";

const log = createLogger("nodetool.runtime.providers.extension-tab");

/** The extension keeps the debugger attached between calls, then detaches when idle. */
const IDLE_CLOSE_MS = 30_000;
/** Default limit for one evaluation, so a stalled tab or bridge cannot hang a caller. */
export const TAB_CALL_TIMEOUT_MS = 45_000;
/** Default concurrent tabs for multi-tab browser providers (matches Storyboard batch concurrency). */
export const DEFAULT_MAX_CONCURRENT_TABS = 4;
/**
 * Chrome caps a native-host-to-extension message at 1 MB. A larger script
 * closes the bridge, so bytes for the page are staged in pieces below that.
 */
const STAGE_PIECE_CHARS = 400_000;
/** Bytes per body read on a download. Their base64 form stays below the same 1 MB cap. */
const READ_PIECE_BYTES = 400_000;

/** Runs scripts in one site's tab. */
export interface ExtensionTab {
  /** Release debugger ownership after a turn or idle batch while remembering the tab for reuse. */
  release?(): Promise<void>;
  /** Permanently tear down this tab handle, optionally closing a tab the host opened. */
  close?(options?: { closeTab?: boolean }): Promise<void>;
  /** Chrome tab id currently or last attached by this handle, or null if unknown. */
  tabId?(): number | null;
  /** Whether the connected extension confirmed multi-session concurrent tab support. */
  multiSessionSupported?(): boolean | null;
  /** Run `expression` (a JS expression, may be a promise) in the tab and return its JSON value. */
  evaluate(expression: string, timeoutMs?: number, signal?: AbortSignal): Promise<unknown>;
  /** Navigate the tab and wait for the load event. */
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  /**
   * Load `url` with the browser's cookies for it and return the body. The
   * browser loads it, not the page, so the page's CORS rules do not apply.
   */
  download(url: string, timeoutMs?: number, signal?: AbortSignal): Promise<Uint8Array>;
  /**
   * Send a trusted mouse click at viewport coordinates `(x, y)` through CDP
   * `Input.dispatchMouseEvent`. Needed for controls that ignore synthetic
   * `element.click()` calls (such as Flow's submit button and sliders).
   */
  clickAt?(x: number, y: number, signal?: AbortSignal): Promise<void>;
  /** Bring this tab to the foreground via CDP `Page.bringToFront` when visible focus is required. */
  bringToFront?(signal?: AbortSignal): Promise<void>;
}

/** A tab call that did not answer in time. Its outcome is unknown. */
export class ExtensionTabStallError extends Error {}

/** Options for {@link createExtensionTab}. */
export interface ExtensionTabOptions {
  /** Use an isolated `sessionId` so multiple tabs can attach concurrently on upgraded extensions. */
  multiSession?: boolean;
  /** URL to open in a new background tab when no unexcluded tab matches `host`. */
  createUrl?: string;
  /** Callback returning Chrome tab ids currently owned by sibling tabs to avoid collisions. */
  excludeTabIds?: () => number[];
}

/** Whether `error` indicates a broken, detached, closed or stalled tab/transport handle. */
export function isFatalTabError(error: unknown): boolean {
  if (error instanceof ExtensionTabStallError) return true;
  if (!(error instanceof Error)) return false;
  return /detached|target[ _]closed|no tab with|connection closed|heartbeat timed out|did not answer|does not respond|timed out after|abandoned|extension.*not connected/i.test(
    error.message
  );
}

/**
 * Attach to an open tab whose URL contains `host` (or create one at
 * `options.createUrl` when `options.multiSession` is enabled). One attach
 * serves every operation until its caller releases ownership, with an idle
 * fallback. Fatal transport errors drop the attach so the next call attaches
 * afresh.
 */
export function createExtensionTab(
  host: string,
  options: ExtensionTabOptions = {}
): ExtensionTab {
  type Handle = Awaited<ReturnType<typeof import("@nodetool-ai/browser").createExtensionPage>>;
  let handle: Handle | null = null;
  let opening: Promise<Handle> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let busy = 0;
  let generation = 0;
  let openingAbort: AbortController | null = null;
  let rememberedTabId: number | null = null;
  let multiSessionConfirmed: boolean | null = null;

  const drop = async (closeOptions?: { closeTab?: boolean; forgetTab?: boolean }): Promise<void> => {
    generation += 1;
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    const pendingAbort = opening ? openingAbort : null;
    openingAbort = null;
    opening = null;
    pendingAbort?.abort();
    if (closeOptions?.forgetTab) {
      rememberedTabId = null;
    }
    const current = handle;
    handle = null;
    if (current) {
      await current.close(closeOptions?.closeTab ? { closeTab: true } : undefined).catch(() => undefined);
    }
  };

  const open = async (signal: AbortSignal): Promise<Handle> => {
    const { createExtensionPage } = await import("@nodetool-ai/browser");
    const sessionId = options.multiSession ? randomUUID() : undefined;
    const excludeTabIds = options.excludeTabIds?.().filter((id) => id !== rememberedTabId);
    const pageOptions: NonNullable<Parameters<typeof createExtensionPage>[1]> = { urlMatch: host, signal };
    if (sessionId) pageOptions.sessionId = sessionId;
    if (rememberedTabId !== null) pageOptions.tabId = rememberedTabId;
    if (excludeTabIds && excludeTabIds.length > 0) pageOptions.excludeTabIds = excludeTabIds;
    if (options.createUrl) pageOptions.createUrl = options.createUrl;
    const next = await createExtensionPage(undefined, pageOptions);
    try {
      const attachedHost = await next.page.evaluate<string>("location.hostname");
      if (attachedHost !== host) {
        throw new Error(
          `The attached tab is ${attachedHost || "not a web page"}. Open https://${host}, sign in, and try again`
        );
      }
    } catch (error) {
      await next.close().catch(() => undefined);
      throw error;
    }
    if (typeof next.tabId === "number") {
      rememberedTabId = next.tabId;
    }
    if (typeof next.multiSessionSupported === "boolean") {
      multiSessionConfirmed = next.multiSessionSupported;
    }
    return next;
  };

  const withPage = async <T>(
    what: string,
    timeoutMs: number,
    run: (current: Handle) => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> => {
    signal?.throwIfAborted();
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    busy += 1;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new ExtensionTabStallError(`The ${host} tab did not answer ${what} within ${timeoutMs / 1000}s`)),
        timeoutMs
      );
      timer.unref?.();
    });
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal?.reason ?? new Error("Aborted"));
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    const operationGeneration = generation;
    let expired = false;
    try {
      const work = (async () => {
        if (!handle) {
          if (!opening) {
            const controller = new AbortController();
            openingAbort = controller;
            const pending = open(controller.signal).finally(() => {
              if (opening === pending) {
                opening = null;
                if (openingAbort === controller) openingAbort = null;
              }
            });
            opening = pending;
          }
          const next = await opening;
          if (expired || operationGeneration !== generation) {
            await next.close().catch(() => undefined);
            throw new ExtensionTabStallError("Tab opening was abandoned");
          }
          handle = next;
        }
        signal?.throwIfAborted();
        return run(handle);
      })();
      // Keep a late rejection from surfacing as unhandled after the timeout won.
      work.catch(() => undefined);
      return await Promise.race([work, timeout, aborted]);
    } catch (error) {
      const sharedAlive = busy > 1 && handle !== null && !isFatalTabError(error);
      if (!sharedAlive) {
        expired = true;
        await drop({ forgetTab: isFatalTabError(error) });
      }
      throw error;
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      busy -= 1;
      if (busy === 0) {
        idleTimer = setTimeout(() => void drop(), IDLE_CLOSE_MS);
        idleTimer.unref?.();
      }
    }
  };

  return {
    release: () => drop(),
    close: (closeOptions) => drop({ closeTab: closeOptions?.closeTab, forgetTab: true }),
    tabId: () => rememberedTabId,
    multiSessionSupported: () => multiSessionConfirmed,
    evaluate: (expression, timeoutMs = TAB_CALL_TIMEOUT_MS, signal) =>
      withPage(
        "a script",
        timeoutMs,
        async (current) => {
          // Chrome can freeze a background tab. A frozen page still runs this
          // script but none of its own tasks, so a click or a timer would wait
          // until the user shows the tab. Unfreezing first keeps it working.
          await current.client.Page.setWebLifecycleState({ state: "active" }).catch(() => undefined);
          signal?.throwIfAborted();
          return current.page.evaluate(expression);
        },
        signal
      ),
    navigate: (url, signal) =>
      withPage(
        `loading ${url}`,
        TAB_CALL_TIMEOUT_MS,
        async (current) => {
          log.debug("Navigating tab", { url });
          await current.page.goto(url, { waitUntil: "load", timeout: TAB_CALL_TIMEOUT_MS - 5_000 });
        },
        signal
      ),
    download: (url, timeoutMs = TAB_CALL_TIMEOUT_MS, signal) =>
      withPage("a download", timeoutMs, (current) => downloadWithBrowser(current.client, url), signal),
    bringToFront: (signal) =>
      withPage(
        "focusing the tab",
        TAB_CALL_TIMEOUT_MS,
        async (current) => {
          await current.client.Page.setWebLifecycleState({ state: "active" }).catch(() => undefined);
          signal?.throwIfAborted();
          await current.client.Page.bringToFront();
        },
        signal
      ),
    clickAt: (x, y, signal) =>
      withPage(
        "a click",
        TAB_CALL_TIMEOUT_MS,
        async (current) => {
          await current.client.Page.setWebLifecycleState({ state: "active" }).catch(() => undefined);
          signal?.throwIfAborted();
          // On macOS, occluded or hidden Chrome tabs drop CDP Input.dispatchMouseEvent
          // unless focus emulation is active, preventing isTrusted clicks on controls
          // like Flow's submit button without stealing window focus.
          await current.client.Emulation?.setFocusEmulationEnabled?.({ enabled: true })?.catch(() => undefined);
          signal?.throwIfAborted();
          await current.client.Input.dispatchMouseEvent({ type: "mouseMoved", x, y });
          await current.client.Input.dispatchMouseEvent({
            type: "mousePressed",
            x,
            y,
            button: "left",
            clickCount: 1
          });
          await current.client.Input.dispatchMouseEvent({
            type: "mouseReleased",
            x,
            y,
            button: "left",
            clickCount: 1
          });
        },
        signal
      )
  };
}

/** Factory creating an isolated {@link ExtensionTab} per pool slot. Tests inject this for concurrency tests. */
export type ExtensionTabFactory = (slotIndex: number) => ExtensionTab;

/** Configuration for {@link createExtensionTabPool}. */
export interface ExtensionTabPoolOptions {
  /** Target hostname (e.g. `flow.google.com`). */
  host: string;
  /** URL opened in a new background tab when expanding the pool beyond open tabs. */
  createUrl: string;
  /** Maximum concurrent tabs (default: {@link DEFAULT_MAX_CONCURRENT_TABS}). */
  maxConcurrency?: number;
  /** Optional provider-specific environment variable overriding max concurrency. */
  envVar?: string;
  /** Invoked when the pool resets (e.g. test hook replacement). */
  onReset?: () => void;
  /** Invoked when an unhealthy slot is dropped from the pool. */
  onSlotDrop?: (slotId: number) => void;
}

/** Handle passed to callers executing on one leased tab slot in an {@link ExtensionTabPool}. */
export interface ExtensionTabSlot {
  readonly id: number;
  readonly tab: ExtensionTab;
  /** Mark this slot unhealthy so it is closed and replaced on release instead of reused. */
  invalidate(): void;
  /**
   * Temporarily release the pool's serialized submit lock while running a slow
   * non-interactive wait on this slot (e.g. waiting for a stale Flow pending
   * tile to settle), then re-acquire the submit lock before returning.
   */
  yieldSubmitLock<T>(wait: () => Promise<T>): Promise<T>;
}

/**
 * Pool of isolated browser tabs sharing one short serialized submit lock so
 * interactive composer steps never overlap while generation waits and downloads
 * run in parallel across tabs.
 */
export interface ExtensionTabPool {
  /** Pin the pool to a single injected tab (concurrency = 1). Pass `null` to restore real tabs. */
  setSingleTab(tab: ExtensionTab | null): void;
  /** Inject a factory creating one tab per concurrent slot. Pass `null` to restore real tabs. */
  setTabFactory(factory: ExtensionTabFactory | null): void;
  /** Override maximum concurrent tabs (clamped to >= 1). Pass `null` to restore default/env. */
  setMaxConcurrency(max: number | null): void;
  /** Effective configured concurrency cap (before legacy-extension fallback). */
  getMaxConcurrency(): number;
  /**
   * Lease an isolated tab slot, run `submit` inside the short serialized submit
   * lock, release the submit lock immediately, and run `waitAndDownload` in
   * parallel with other active slots until the generation finishes.
   */
  run<TSubmit, TResult>(options: {
    signal?: AbortSignal;
    submit: (slot: ExtensionTabSlot) => Promise<TSubmit>;
    waitAndDownload: (slot: ExtensionTabSlot, submitted: TSubmit) => Promise<TResult>;
  }): Promise<TResult>;
  /** Lease an isolated tab slot and run a single phase serialized under the submit lock. */
  runSerialized<TResult>(options: {
    signal?: AbortSignal;
    run: (slot: ExtensionTabSlot) => Promise<TResult>;
  }): Promise<TResult>;
}

function parseConcurrencyEnv(envVar?: string): number | null {
  for (const name of [envVar, "NODETOOL_BROWSER_CONCURRENCY"]) {
    if (!name) continue;
    const raw = process.env[name];
    if (!raw) continue;
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.min(parsed, 16);
  }
  return null;
}

/**
 * Create a multi-tab browser provider pool.
 *
 * - Single-tab test hook (`setSingleTab(tab)`) serializes all work on that one
 *   tab and releases it after each turn.
 * - Multi-tab factory (`setTabFactory(factory)`) or real browser tabs with an
 *   upgraded multi-session extension lazily open up to `maxConcurrency` tabs on
 *   demand, serialize only the short interactive submit phase, and run polling
 *   and downloads in parallel.
 * - Older single-session Chrome extensions that do not echo `sessionId` are
 *   detected on the first attach and automatically degrade to concurrency 1
 *   without deadlocking.
 */
export function createExtensionTabPool(options: ExtensionTabPoolOptions): ExtensionTabPool {
  interface SlotRecord {
    id: number;
    tab: ExtensionTab;
    inUse: boolean;
  }

  interface SlotWaiter {
    resolve: (slot: SlotRecord) => void;
    reject: (error: unknown) => void;
    cleanup: () => void;
  }

  interface LockWaiter {
    grant: () => void;
    cleanup: () => void;
  }

  let singleTab: ExtensionTab | null = null;
  let tabFactory: ExtensionTabFactory | null = null;
  let configuredMax: number | null = null;
  let confirmedMultiSession: boolean | null = null;
  let loggedLegacyFallback = false;
  let generation = 0;
  let nextSlotId = 0;
  let slots: SlotRecord[] = [];
  let submitLocked = false;
  const slotWaiters: SlotWaiter[] = [];
  const submitWaiters: LockWaiter[] = [];

  const configuredLimit = (): number => {
    if (singleTab !== null) return 1;
    const base =
      configuredMax ??
      parseConcurrencyEnv(options.envVar) ??
      options.maxConcurrency ??
      DEFAULT_MAX_CONCURRENT_TABS;
    return Math.max(1, Math.floor(base));
  };

  const effectiveLimit = (): number => {
    const cap = configuredLimit();
    if (cap <= 1) return 1;
    if (tabFactory !== null) return cap;
    // Before the first real-browser tab attaches, cap to 1 so we probe whether
    // the connected extension supports multi-session without queuing on an old
    // single-owner NativeHost. Once confirmed true, wake queued callers right
    // after slot 0 finishes submit.
    return confirmedMultiSession === true ? cap : 1;
  };

  const inUseCount = (): number => {
    let count = 0;
    for (const slot of slots) {
      if (slot.inUse) count += 1;
    }
    return count;
  };

  const createSlot = (): SlotRecord => {
    const id = nextSlotId++;
    const slotIndex = slots.length;
    const record: SlotRecord = {
      id,
      tab: singleTab
        ? singleTab
        : tabFactory
          ? tabFactory(slotIndex)
          : createExtensionTab(options.host, {
              multiSession: true,
              createUrl: options.createUrl,
              excludeTabIds: () =>
                slots
                  .filter((other) => other !== record)
                  .map((other) => other.tab.tabId?.())
                  .filter((tid): tid is number => typeof tid === "number")
            }),
      inUse: true
    };
    slots.push(record);
    return record;
  };

  const tryAllocateSlot = (): SlotRecord | null => {
    const limit = effectiveLimit();
    if (inUseCount() >= limit) return null;
    const idle = slots.find((slot) => !slot.inUse);
    if (idle) {
      idle.inUse = true;
      return idle;
    }
    if (slots.length < limit) {
      return createSlot();
    }
    return null;
  };

  const wakeSlotWaiters = (): void => {
    while (slotWaiters.length > 0) {
      const allocated = tryAllocateSlot();
      if (!allocated) break;
      const next = slotWaiters.shift()!;
      next.cleanup();
      next.resolve(allocated);
    }
  };

  const acquireSlot = (signal?: AbortSignal): Promise<SlotRecord> => {
    signal?.throwIfAborted();
    const immediate = tryAllocateSlot();
    if (immediate) return Promise.resolve(immediate);
    return new Promise<SlotRecord>((resolve, reject) => {
      const onAbort = (): void => {
        const idx = slotWaiters.indexOf(waiter);
        if (idx >= 0) slotWaiters.splice(idx, 1);
        reject(signal?.reason ?? new Error("Aborted"));
      };
      const waiter: SlotWaiter = {
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener("abort", onAbort)
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      slotWaiters.push(waiter);
    });
  };

  const releaseSubmitLock = (): void => {
    const next = submitWaiters.shift();
    if (next) {
      next.grant();
    } else {
      submitLocked = false;
    }
  };

  const acquireSubmitLock = async (signal?: AbortSignal): Promise<() => void> => {
    signal?.throwIfAborted();
    if (!submitLocked) {
      submitLocked = true;
      return releaseSubmitLock;
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        const idx = submitWaiters.indexOf(waiter);
        if (idx >= 0) submitWaiters.splice(idx, 1);
        reject(signal?.reason ?? new Error("Aborted"));
      };
      const waiter: LockWaiter = {
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        cleanup: () => signal?.removeEventListener("abort", onAbort)
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      submitWaiters.push(waiter);
    });
    return releaseSubmitLock;
  };

  const updateMultiSessionState = (slot: SlotRecord, runGeneration: number): void => {
    if (runGeneration !== generation || singleTab !== null || tabFactory !== null) return;
    const supported = slot.tab.multiSessionSupported?.();
    if (supported === true) {
      confirmedMultiSession = true;
    } else if (supported === false) {
      confirmedMultiSession = false;
      if (!loggedLegacyFallback && configuredLimit() > 1) {
        loggedLegacyFallback = true;
        log.info(
          "Connected Chrome extension does not support multi-tab sessions yet; running sequentially. Update and reload the NodeTool extension for concurrent generations",
          { host: options.host }
        );
      }
    }
  };

  const releaseSlot = async (
    slot: SlotRecord,
    invalidated: boolean,
    runGeneration: number
  ): Promise<void> => {
    if (runGeneration !== generation) return;
    const isSingle = singleTab !== null;
    if (invalidated && !isSingle) {
      slots = slots.filter((entry) => entry !== slot);
      options.onSlotDrop?.(slot.id);
      const teardown = slot.tab.close
        ? slot.tab.close({ closeTab: true })
        : slot.tab.release?.();
      await teardown?.catch(() => undefined);
      if (runGeneration === generation) wakeSlotWaiters();
      return;
    }

    if (isSingle) {
      await slot.tab.release?.().catch(() => undefined);
      if (runGeneration !== generation) return;
      slot.inUse = false;
      wakeSlotWaiters();
      return;
    }

    // If no other slots are active and no caller is queued, release debugger
    // ownership across all idle slots so Chrome clears its debugging banner and
    // other providers can use the extension cleanly. Keep remembered tab ids so
    // the next batch reuses the same tabs.
    const othersInUse = slots.some((entry) => entry !== slot && entry.inUse);
    if (!othersInUse && slotWaiters.length === 0) {
      const toRelease = [...slots];
      for (const entry of toRelease) entry.inUse = true;
      await Promise.all(toRelease.map((entry) => entry.tab.release?.().catch(() => undefined)));
      if (runGeneration !== generation) return;
      for (const entry of toRelease) entry.inUse = false;
      wakeSlotWaiters();
      return;
    }

    slot.inUse = false;
    wakeSlotWaiters();
  };

  const reset = (): void => {
    generation += 1;
    confirmedMultiSession = null;
    loggedLegacyFallback = false;
    const oldSlots = slots;
    slots = [];
    for (const waiter of slotWaiters.splice(0)) {
      waiter.cleanup();
      waiter.reject(new Error("Extension tab pool was reset"));
    }
    for (const slot of oldSlots) {
      options.onSlotDrop?.(slot.id);
    }
    options.onReset?.();
  };

  return {
    setSingleTab(next: ExtensionTab | null): void {
      singleTab = next;
      if (next !== null) tabFactory = null;
      reset();
    },
    setTabFactory(factory: ExtensionTabFactory | null): void {
      tabFactory = factory;
      if (factory !== null) singleTab = null;
      reset();
    },
    setMaxConcurrency(max: number | null): void {
      configuredMax = max === null ? null : Math.max(1, Math.floor(max));
      wakeSlotWaiters();
    },
    getMaxConcurrency(): number {
      return configuredLimit();
    },
    async run<TSubmit, TResult>(params: {
      signal?: AbortSignal;
      submit: (slot: ExtensionTabSlot) => Promise<TSubmit>;
      waitAndDownload: (slot: ExtensionTabSlot, submitted: TSubmit) => Promise<TResult>;
    }): Promise<TResult> {
      const { signal, submit, waitAndDownload } = params;
      const runGeneration = generation;
      signal?.throwIfAborted();
      const slot = await acquireSlot(signal);
      let invalidated = false;
      let holdingSubmitLock = false;
      const slotHandle: ExtensionTabSlot = {
        id: slot.id,
        tab: slot.tab,
        invalidate: () => {
          invalidated = true;
        },
        yieldSubmitLock: async <T>(wait: () => Promise<T>): Promise<T> => {
          if (!holdingSubmitLock) {
            return wait();
          }
          holdingSubmitLock = false;
          releaseSubmitLock();
          if (runGeneration === generation) wakeSlotWaiters();
          let result: T;
          try {
            result = await wait();
          } finally {
            // Re-acquire only if we are returning normally; on error, caller exits submit without holding lock.
          }
          await acquireSubmitLock(signal);
          holdingSubmitLock = true;
          return result;
        }
      };

      try {
        let submitted: TSubmit;
        await acquireSubmitLock(signal);
        holdingSubmitLock = true;
        try {
          signal?.throwIfAborted();
          submitted = await submit(slotHandle);
        } catch (error) {
          if (signal?.aborted || isFatalTabError(error)) {
            invalidated = true;
          }
          throw error;
        } finally {
          updateMultiSessionState(slot, runGeneration);
          if (holdingSubmitLock) {
            holdingSubmitLock = false;
            releaseSubmitLock();
          }
          if (runGeneration === generation) wakeSlotWaiters();
        }

        try {
          return await waitAndDownload(slotHandle, submitted);
        } catch (error) {
          if (signal?.aborted || isFatalTabError(error)) {
            invalidated = true;
          }
          throw error;
        }
      } finally {
        await releaseSlot(slot, invalidated, runGeneration);
      }
    },
    async runSerialized<TResult>(params: {
      signal?: AbortSignal;
      run: (slot: ExtensionTabSlot) => Promise<TResult>;
    }): Promise<TResult> {
      return this.run({
        signal: params.signal,
        submit: params.run,
        waitAndDownload: async (_slot, result) => result
      });
    }
  };
}

/**
 * Serialize async operations sharing the same key (e.g. a resumed conversation
 * id) while allowing operations on distinct keys to run in parallel. Supports
 * immediate cancellation via `signal` while queued.
 */
export function createKeyedLock(): <T>(
  key: string,
  run: () => Promise<T>,
  signal?: AbortSignal
) => Promise<T> {
  interface KeyState {
    locked: boolean;
    waiters: Array<{ grant: () => void; cleanup: () => void }>;
  }
  const states = new Map<string, KeyState>();

  return async <T>(key: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    signal?.throwIfAborted();
    let state = states.get(key);
    if (!state) {
      state = { locked: false, waiters: [] };
      states.set(key, state);
    }

    if (!state.locked) {
      state.locked = true;
    } else {
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          const idx = state!.waiters.indexOf(waiter);
          if (idx >= 0) state!.waiters.splice(idx, 1);
          if (!state!.locked && state!.waiters.length === 0 && states.get(key) === state) {
            states.delete(key);
          }
          reject(signal?.reason ?? new Error("Aborted"));
        };
        const waiter = {
          grant: () => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
          },
          cleanup: () => signal?.removeEventListener("abort", onAbort)
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        state!.waiters.push(waiter);
      });
    }

    try {
      signal?.throwIfAborted();
      return await run();
    } finally {
      const next = state.waiters.shift();
      if (next) {
        next.grant();
      } else {
        state.locked = false;
        if (states.get(key) === state) {
          states.delete(key);
        }
      }
    }
  };
}

type CdpClient = Awaited<ReturnType<typeof import("@nodetool-ai/browser").createExtensionPage>>["client"];

/** Load `url` through `Network.loadNetworkResource` and read its body stream in pieces. */
async function downloadWithBrowser(client: CdpClient, url: string): Promise<Uint8Array> {
  const tree = (await client.Page.getFrameTree()) as { frameTree: { frame: { id: string } } };
  const { resource } = (await client.Network.loadNetworkResource({
    frameId: tree.frameTree.frame.id,
    url,
    options: { disableCache: false, includeCredentials: true }
  })) as { resource: { success: boolean; httpStatusCode?: number; netErrorName?: string; stream?: string } };
  if (!resource.success || !resource.stream) {
    throw new Error(
      `Download failed: ${resource.httpStatusCode ? `HTTP ${resource.httpStatusCode}` : resource.netErrorName ?? "no response"}`
    );
  }
  const chunks: Buffer[] = [];
  try {
    for (;;) {
      const piece = (await client.IO.read({ handle: resource.stream, size: READ_PIECE_BYTES })) as {
        data: string;
        base64Encoded?: boolean;
        eof: boolean;
      };
      chunks.push(Buffer.from(piece.data, piece.base64Encoded ? "base64" : "utf8"));
      if (piece.eof) break;
    }
  } finally {
    await client.IO.close({ handle: resource.stream }).catch(() => undefined);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** How often {@link pollTab} asks the page again. */
const POLL_TAB_INTERVAL_MS = 250;

/** Sleep for `ms`, rejecting immediately if `signal` aborts. */
export function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error("Aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Evaluate `expression` until it returns a truthy value and return that value,
 * or null when `timeoutMs` passes first.
 *
 * The waiting runs here, never in the page. Chrome throttles the chained
 * timers of a page hidden for five minutes to one wake-up a minute, so a
 * `setTimeout` loop inside the page can take minutes per step, while each
 * evaluation from here runs at once. Page scripts therefore do one step each
 * and leave every wait to this loop.
 */
export async function pollTab<T>(
  tab: ExtensionTab,
  expression: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const value = (await tab.evaluate(expression, undefined, signal)) as T;
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleepWithSignal(POLL_TAB_INTERVAL_MS, signal);
  }
}

/**
 * Put `bytes` into the page as `window.__ntStage[id]` (a base64 string) and
 * return the id. A page script reads and deletes it. Cleans up any partially
 * staged entry on abort or error before rethrowing.
 */
export async function stageBytesInTab(
  tab: ExtensionTab,
  bytes: Uint8Array,
  signal?: AbortSignal
): Promise<string> {
  signal?.throwIfAborted();
  const id = randomUUID();
  const key = JSON.stringify(id);
  const base64 = Buffer.from(bytes).toString("base64");
  try {
    await tab.evaluate(
      `(() => { window.__ntStage ??= {}; window.__ntStage[${key}] = ""; return true; })()`,
      undefined,
      signal
    );
    for (let at = 0; at < base64.length; at += STAGE_PIECE_CHARS) {
      signal?.throwIfAborted();
      const piece = JSON.stringify(base64.slice(at, at + STAGE_PIECE_CHARS));
      await tab.evaluate(`(() => { window.__ntStage[${key}] += ${piece}; return true; })()`, undefined, signal);
    }
    return id;
  } catch (err) {
    try {
      await tab.evaluate(
        `(() => { if (window.__ntStage && ${key} in window.__ntStage) delete window.__ntStage[${key}]; return true; })()`,
        5_000
      );
    } catch {
      // Best-effort cleanup if the tab closed or detached.
    }
    throw err;
  }
}
