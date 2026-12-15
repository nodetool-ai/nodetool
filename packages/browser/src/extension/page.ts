/**
 * Builds a {@link CdpPage} backed by the Chrome extension instead of a
 * locally-launched Chrome.
 *
 * The single seam from the design: feed the *existing* `CdpPage.create(client,
 * viewport)` a synthetic `client` whose namespaced methods tunnel CDP over the
 * extension WebSocket. Everything downstream (element indexing, screenshots, the
 * action loop) is reused verbatim.
 */

import { randomUUID } from "node:crypto";
import { createLogger } from "@nodetool-ai/config";
import { CdpPage } from "../cdp-page.js";
import {
  ExtensionCdpClient,
  type ExtensionCdpClientApi,
  type ExtensionChannel,
  type ExtensionCdpClientOptions
} from "./client.js";

const log = createLogger("nodetool.browser.extension");

/** Default viewport for the extension-driven page. */
const DEFAULT_VIEWPORT = { width: 1280, height: 900 };

/** Remember unresponsive tabs briefly so sibling batch calls skip them. */
const UNRESPONSIVE_TAB_TTL_MS = 60_000;

/** Maximum attach attempts when failing over past unresponsive tabs. */
const MAX_HEALTH_FAILOVER_ATTEMPTS = 3;

/** Chrome tab id -> timestamp (ms) when `checkHealth()` timed out on it. */
const unresponsiveTabs = new Map<number, number>();

function getRecentUnresponsiveTabIds(now = Date.now()): number[] {
  const recent: number[] = [];
  for (const [tabId, recordedAt] of unresponsiveTabs) {
    if (now - recordedAt >= UNRESPONSIVE_TAB_TTL_MS) {
      unresponsiveTabs.delete(tabId);
    } else {
      recent.push(tabId);
    }
  }
  return recent;
}

/** Clear remembered unresponsive tab ids (intended for tests). */
export function clearUnresponsiveTabs(): void {
  unresponsiveTabs.clear();
}

function isUnresponsiveTabTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const cause = err.cause;
  return (
    cause instanceof Error &&
    /timed out/i.test(cause.message) &&
    !/heartbeat/i.test(cause.message)
  );
}

export interface ExtensionPageHandle {
  /** The transport-agnostic page driven by the action loop. */
  page: CdpPage;
  /**
   * The synthetic CDP client behind {@link page}. Exposed so capture_media can
   * issue raw `Network.getResponseBody` calls (the in-page-fetch rungs use the
   * page directly and don't need this).
   */
  client: ExtensionCdpClientApi;
  /** Chrome tab id attached by the extension, when known. */
  tabId?: number | null;
  /** Whether the extension acknowledged multi-session concurrent tab support. */
  multiSessionSupported?: boolean;
  /** Detach the debugger and tear down the transport. */
  close(options?: { closeTab?: boolean }): Promise<void>;
}

export interface CreateExtensionPageOptions extends ExtensionCdpClientOptions {
  viewport?: { width: number; height: number };
  signal?: AbortSignal;
  /** Attach a tab whose URL contains this text instead of the active tab. */
  urlMatch?: string;
  /** Attach directly to this Chrome tab id when still open and debuggable. */
  tabId?: number;
  /** Skip these Chrome tab ids when searching for a tab matching `urlMatch`. */
  excludeTabIds?: number[];
  /** Open a new background tab at this URL when no unexcluded tab matches `urlMatch`. */
  createUrl?: string;
  /** Timeout (ms) for the initial `checkHealth()` probe after attaching. */
  healthCheckTimeoutMs?: number;
}

/**
 * Attach to the extension's active tab and return a ready {@link CdpPage}.
 *
 * When `urlMatch` or `createUrl` is provided and an attached tab fails the
 * initial health check with a timeout, the tab is remembered briefly in
 * process so sibling requests skip it, and this call fails over to another
 * matching tab or opens a fresh one via `createUrl`.
 *
 * @param transport A frame channel (or channel factory), or `undefined` to
 *   connect to the active extension bridge.
 */
export async function createExtensionPage(
  transport?: ExtensionChannel | (() => ExtensionChannel),
  options: CreateExtensionPageOptions = {}
): Promise<ExtensionPageHandle> {
  options.signal?.throwIfAborted();
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const needsTargetedSession =
    Boolean(options.urlMatch) ||
    Boolean(options.createUrl) ||
    options.tabId !== undefined ||
    (options.excludeTabIds !== undefined && options.excludeTabIds.length > 0);

  const canFailover = Boolean(options.urlMatch || options.createUrl);
  const canOpenFreshChannel = transport === undefined || typeof transport === "function";
  const maxAttempts =
    canFailover && canOpenFreshChannel ? MAX_HEALTH_FAILOVER_ATTEMPTS : 1;
  const failedTabIds = new Set<number>();

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    options.signal?.throwIfAborted();

    const sessionId =
      options.sessionId ?? (needsTargetedSession ? randomUUID() : undefined);
    const clientOptions: ExtensionCdpClientOptions = { sessionId };
    if (options.commandTimeoutMs !== undefined) {
      clientOptions.commandTimeoutMs = options.commandTimeoutMs;
    }

    const channel = typeof transport === "function" ? transport() : transport;
    const cdp = new ExtensionCdpClient(channel, clientOptions);
    const abort = (): void => {
      cdp.detach("Cancelled");
      void cdp.close();
    };
    options.signal?.addEventListener("abort", abort, { once: true });

    let attached = false;
    let healthCheckStage = false;
    try {
      const excluded = new Set<number>(options.excludeTabIds ?? []);
      if (canFailover) {
        for (const tabId of getRecentUnresponsiveTabIds()) {
          excluded.add(tabId);
        }
        for (const tabId of failedTabIds) {
          excluded.add(tabId);
        }
      }
      const requestedTabId =
        attempt === 0 &&
        options.tabId !== undefined &&
        !excluded.has(options.tabId)
          ? options.tabId
          : undefined;
      const excludeTabIds = excluded.size > 0 ? Array.from(excluded) : undefined;

      await cdp.attach(undefined, {
        urlMatch: options.urlMatch,
        tabId: requestedTabId,
        excludeTabIds,
        createUrl: options.createUrl
      });
      attached = true;

      healthCheckStage = true;
      await cdp.checkHealth(options.healthCheckTimeoutMs);
      healthCheckStage = false;

      const attachedTabId = cdp.getTabId();
      if (attachedTabId !== null) {
        unresponsiveTabs.delete(attachedTabId);
      }

      const page = await CdpPage.create(cdp.client, viewport);
      await cdp.client.Emulation.setDeviceMetricsOverride({
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: false
      });

      return {
        page,
        client: cdp.client,
        tabId: attachedTabId,
        multiSessionSupported: cdp.isMultiSessionSupported(),
        close: async (closeOptions?: { closeTab?: boolean }) => {
          options.signal?.removeEventListener("abort", abort);
          cdp.detach(undefined, closeOptions);
          await cdp.close();
        }
      };
    } catch (err) {
      options.signal?.removeEventListener("abort", abort);
      const failedTabId = cdp.getTabId();
      const timedOutInHealthCheck =
        healthCheckStage &&
        !options.signal?.aborted &&
        isUnresponsiveTabTimeoutError(err);
      const alreadyFailedThisTab =
        failedTabId !== null && failedTabIds.has(failedTabId);

      if (timedOutInHealthCheck && failedTabId !== null) {
        unresponsiveTabs.set(failedTabId, Date.now());
        failedTabIds.add(failedTabId);
      }

      if (attached) {
        cdp.detach(timedOutInHealthCheck ? "Unresponsive tab" : undefined);
      }
      await cdp.close();

      if (
        timedOutInHealthCheck &&
        canFailover &&
        failedTabId !== null &&
        !alreadyFailedThisTab &&
        attempt + 1 < maxAttempts
      ) {
        log.warn("Extension tab failed health check; retrying with another tab", {
          tabId: failedTabId,
          attempt: attempt + 1,
          maxAttempts
        });
        continue;
      }

      throw err instanceof Error ? err : new Error(String(err));
    }
  }

  throw new Error("Failed to attach to a responsive browser tab");
}
