import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { exportNativeCppGame } from "@nodetool-ai/game-runtime/native";
import {
  collectDirectoryInventory,
  commitStagedExport,
  pathExists,
  validateMultiplayerEndpoint
} from "./common.js";

export type BaseWebExporter = (
  document: NativeGameDocument,
  options: { readonly assetsDir?: string; readonly out: string; readonly target: "web" }
) => Promise<Readonly<Record<string, unknown>>>;

export interface ExportWebOptions {
  readonly assetsDir?: string;
  readonly out: string;
  readonly force?: boolean;
  readonly multiplayerEndpoint?: string;
  readonly buildDir?: string;
  readonly baseExporter?: BaseWebExporter;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function applyOnlineEndpointToHtml(html: string, endpointUrl: string, origin: string): string {
  let updated = html;
  const connectPattern = /connect-src\s+'self'(?!\s+wss?:\/\/)/;
  if (!connectPattern.test(updated)) {
    throw new Error("Web export index.html is missing expected connect-src 'self' CSP directive");
  }
  updated = updated.replace(connectPattern, () => `connect-src 'self' ${origin}`);
  const metaTag = `<meta name="nodetool-multiplayer-endpoint" content="${escapeHtmlAttr(endpointUrl)}">`;
  if (!updated.includes("</head>")) {
    throw new Error("Web export index.html is missing </head> element");
  }
  updated = updated.replace("</head>", () => `${metaTag}</head>`);
  return updated;
}

/**
 * Exports a native C++ WASM web player bundle.
 * Offline exports remain strictly static and endpoint-free (`connect-src 'self'`, no multiplayer config).
 * Online exports (`--multiplayer-endpoint`) embed a validated `ws://`/`wss://` endpoint in
 * `multiplayer.config.json` and relax only `connect-src` in `index.html` to that exact origin.
 */
export async function exportNativeWebBundle(
  document: NativeGameDocument,
  options: ExportWebOptions
): Promise<Readonly<Record<string, unknown>>> {
  if (options.buildDir) {
    throw new Error(
      "Native --build-dir applies to desktop or server targets. Web export uses the installed browser runtime profile."
    );
  }
  const endpointInfo = options.multiplayerEndpoint !== undefined
    ? validateMultiplayerEndpoint(options.multiplayerEndpoint)
    : undefined;
  const runBaseExport: BaseWebExporter = options.baseExporter ?? exportNativeCppGame;

  return commitStagedExport(
    options.out,
    options.force === true,
    async (stagedBundleDir, resolvedOut) => {
      const baseReport = await runBaseExport(document, {
        assetsDir: options.assetsDir,
        out: stagedBundleDir,
        target: "web"
      });

      if (!endpointInfo) {
        return {
          ...baseReport,
          output: resolvedOut,
          multiplayerMode: "offline"
        };
      }

      const indexPath = join(stagedBundleDir, "index.html");
      const originalHtml = await readFile(indexPath, "utf8");
      const updatedHtml = applyOnlineEndpointToHtml(originalHtml, endpointInfo.url, endpointInfo.origin);
      await writeFile(indexPath, updatedHtml, "utf8");

      const configPayload = {
        schemaVersion: 1,
        mode: "online",
        endpoint: endpointInfo.url,
        origin: endpointInfo.origin
      };
      await writeFile(
        join(stagedBundleDir, "multiplayer.config.json"),
        `${JSON.stringify(configPayload, null, 2)}\n`,
        "utf8"
      );

      // Recompute bundle.json inventory without deleting an existing manifest before replacement is ready.
      const bundlePath = join(stagedBundleDir, "bundle.json");
      let existingBundle: Record<string, unknown> = {};
      if (await pathExists(bundlePath)) {
        existingBundle = JSON.parse(await readFile(bundlePath, "utf8")) as Record<string, unknown>;
      }
      const files = await collectDirectoryInventory(
        stagedBundleDir,
        stagedBundleDir,
        new Set(["bundle.json"])
      );
      const fileCount = files.length;
      const updatedBundle = {
        ...existingBundle,
        target: "web",
        multiplayerMode: "online",
        multiplayerEndpoint: endpointInfo.url,
        files,
        fileCount
      };
      await writeFile(bundlePath, `${JSON.stringify(updatedBundle, null, 2)}\n`, "utf8");

      return {
        ...baseReport,
        output: resolvedOut,
        multiplayerMode: "online",
        multiplayerEndpoint: endpointInfo.url,
        files,
        fileCount
      };
    },
    {
      protectedPaths: [options.assetsDir],
      createBundleSubdir: true
    }
  );
}
