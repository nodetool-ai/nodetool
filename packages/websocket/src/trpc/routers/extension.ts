/**
 * Browser-extension router — status and setup for the install helper UI.
 *
 * `connected` reflects whether a native host is accepting connections, which
 * means the extension is running and reached its host. `hostInstalled` says
 * whether a browser on this machine has the host registered, which Chrome
 * needs before the extension can reach it. `distPath` lets the UI
 * reveal/copy the build location; the cloud profile leaves it empty.
 *
 * `installHost` registers the host from the app, so the user never runs
 * `nodetool extension install`. It writes to this machine's browser profiles,
 * so the cloud profile and any server that enforces sign-in refuse it, as
 * they refuse `pairInfo`.
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router } from "../index.js";
import { protectedProcedure } from "../middleware.js";
import {
  detectExtensionVersionMismatch,
  getBridgeStatus,
  installNativeHost,
  isNativeHostInstalled,
  notifyBridgeUpdate
} from "@nodetool-ai/browser";
import {
  buildExtensionPairInfo,
  isExtensionBridgeAvailable
} from "../../lib/extension-bridge.js";
import { resolveExtensionDist } from "../../lib/extension-dist.js";
import { isCloudProfile } from "../../lib/cloud-profile.js";

const extensionVersionMismatchSchema = z.enum([
  "outdated",
  "ahead",
  "legacy",
  "host_outdated"
]);

const extensionTransportSchema = z.enum(["websocket", "native"]);

export const extensionRouter = router({
  status: protectedProcedure
    .output(
      z.object({
        connected: z.boolean(),
        hostInstalled: z.boolean(),
        distPath: z.string(),
        distExists: z.boolean(),
        connectedVersion: z.string().nullable(),
        bundledVersion: z.string().nullable(),
        updateAvailable: z.boolean(),
        versionMismatch: extensionVersionMismatchSchema.nullable(),
        transport: extensionTransportSchema.nullable()
      })
    )
    .query(async () => {
      const dist = resolveExtensionDist();
      const cloud = isCloudProfile();
      const bridge = cloud
        ? {
            connected: false,
            version: null,
            hostSupportsVersion: false,
            transport: null
          }
        : await getBridgeStatus();
      const bundledVersion = dist.exists ? dist.version : null;
      const versionMismatch = detectExtensionVersionMismatch(
        bridge,
        bundledVersion
      );
      const updateAvailable =
        versionMismatch === "outdated" ||
        versionMismatch === "legacy" ||
        versionMismatch === "host_outdated";
      if (
        bridge.connected &&
        bridge.hostSupportsVersion &&
        bundledVersion !== null
      ) {
        const notifyVersion =
          versionMismatch === "outdated" || versionMismatch === "legacy"
            ? bundledVersion
            : null;
        void notifyBridgeUpdate(notifyVersion).catch(() => undefined);
      }
      return {
        connected: bridge.connected,
        hostInstalled: !cloud && isNativeHostInstalled(),
        // A host path means nothing to a cloud user and names the operator's
        // install layout.
        distPath: cloud ? "" : dist.path,
        distExists: dist.exists,
        connectedVersion: bridge.version,
        bundledVersion,
        updateAvailable,
        versionMismatch,
        transport: bridge.transport
      };
    }),

  pairInfo: protectedProcedure
    .output(
      z.object({
        wsUrl: z.string(),
        token: z.string(),
        extensionId: z.string(),
        pairUrl: z.string()
      })
    )
    .query(() => {
      if (!isExtensionBridgeAvailable()) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "The browser extension pairs only with a local NodeTool server"
        });
      }
      return buildExtensionPairInfo();
    }),

  installHost: protectedProcedure
    .output(z.object({ browsers: z.number().int() }))
    .mutation(() => {
      if (!isExtensionBridgeAvailable()) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "The browser extension connects only to a NodeTool app on your own computer"
        });
      }
      try {
        return { browsers: installNativeHost().manifests.length };
      } catch (error) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: error instanceof Error ? error.message : String(error)
        });
      }
    })
});
