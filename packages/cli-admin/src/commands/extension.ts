/**
 * `nodetool extension` — set up and check the browser bridge.
 *
 *   nodetool extension install   register the native host with your browsers
 *   nodetool extension status    say whether the extension is connected
 *
 * The bridge needs no server: Chrome starts the native host when the NodeTool
 * extension connects, and local clients reach it over a unix socket.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import { z } from "zod";
import type { ExtensionVersionMismatch } from "@nodetool-ai/browser";

const manifestVersionSchema = z.object({
  version: z.string().trim().min(1)
});

function readManifestVersionFromDir(dir: string): string | null {
  const manifestPath = path.join(dir, "manifest.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const parsed = manifestVersionSchema.safeParse(
      JSON.parse(readFileSync(manifestPath, "utf8"))
    );
    return parsed.success ? parsed.data.version : null;
  } catch {
    return null;
  }
}

function findExtensionDistDir(start: string): string | null {
  let dir = start;
  for (let i = 0; i < 10; i++) {
    const candidate = path.join(dir, "chrome-extension", "dist");
    if (existsSync(path.join(candidate, "manifest.json"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

export function resolveBundledExtensionVersion(): string | null {
  const envDir = process.env.NODETOOL_EXTENSION_DIST;
  if (envDir) {
    const fromEnv = readManifestVersionFromDir(envDir);
    if (fromEnv !== null) return fromEnv;
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  const distDir = findExtensionDistDir(here) ?? findExtensionDistDir(process.cwd());
  return distDir ? readManifestVersionFromDir(distDir) : null;
}

export function formatExtensionMismatchWarning(
  mismatch: Exclude<ExtensionVersionMismatch, null>,
  connectedVersion: string | null,
  bundledVersion: string | null
): string {
  switch (mismatch) {
    case "outdated":
      return (
        `warning: extension version mismatch (outdated: connected v${connectedVersion ?? "unknown"}, bundled v${bundledVersion ?? "unknown"}). ` +
        "Reload chrome-extension/dist in chrome://extensions."
      );
    case "ahead":
      return (
        `warning: extension version mismatch (ahead: connected v${connectedVersion ?? "unknown"}, bundled v${bundledVersion ?? "unknown"}). ` +
        "Update NodeTool or load the matching bundled chrome-extension/dist in chrome://extensions."
      );
    case "legacy":
      return (
        `warning: extension version mismatch (legacy: connected extension did not report a version, bundled v${bundledVersion ?? "unknown"}). ` +
        "Reload chrome-extension/dist in chrome://extensions."
      );
    case "host_outdated":
      return (
        "warning: extension version mismatch (host_outdated: native host process is older than this NodeTool build). " +
        "Run `nodetool extension install` and reload the extension in chrome://extensions."
      );
  }
}

export function registerExtensionCommands(program: Command): void {
  const extension = program
    .command("extension")
    .description("Set up the NodeTool Chrome extension bridge (no server needed)");

  extension
    .command("install")
    .description("Register the native messaging host with Chrome, Chromium, Brave, Edge and Arc")
    .action(async () => {
      const { installNativeHost, EXTENSION_ID } = await import("@nodetool-ai/browser");
      const result = installNativeHost();
      console.log(`Wrapper: ${result.wrapperPath}`);
      for (const manifest of result.manifests) console.log(`Registered: ${manifest}`);
      console.log(`\nExtension ID: ${EXTENSION_ID}`);
      console.log("Next: open chrome://extensions, enable Developer mode, load the unpacked `chrome-extension/dist` folder (or reload it), then run `nodetool extension status`.");
    });

  extension
    .command("status")
    .description("Check whether the extension is connected to the bridge")
    .action(async () => {
      const {
        detectExtensionVersionMismatch,
        getBridgeStatus,
        listBridgeSockets
      } = await import("@nodetool-ai/browser");
      const bridge = await getBridgeStatus();
      const bundledVersion = resolveBundledExtensionVersion();
      const mismatch = detectExtensionVersionMismatch(bridge, bundledVersion);
      console.log(bridge.connected ? "connected" : "not connected");
      console.log(`transport: ${bridge.transport ?? "none"}`);
      console.log(`connectedVersion: ${bridge.version ?? "none"}`);
      console.log(`bundledVersion: ${bundledVersion ?? "none"}`);
      if (mismatch !== null) {
        console.log(
          formatExtensionMismatchWarning(mismatch, bridge.version, bundledVersion)
        );
      }
      for (const socket of listBridgeSockets()) console.log(`socket: ${socket}`);
      if (!bridge.connected) process.exitCode = 1;
    });
}
