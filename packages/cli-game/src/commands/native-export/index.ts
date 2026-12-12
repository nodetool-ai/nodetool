import type { NativeGameDocument } from "@nodetool-ai/protocol/native-game";
import { exportNativeCppGame } from "@nodetool-ai/game-runtime/native";
import { commitStagedExport, type NativeExportTarget } from "./common.js";
import { exportNativeAndroidBundle, type ExportAndroidReport } from "./android.js";
import { exportNativeIosBundle, type ExportIosReport } from "./ios.js";
import { exportNativeServerBundle, type ExportServerReport } from "./server.js";
import { exportNativeWebBundle, type BaseWebExporter } from "./web.js";
import type { ToolchainProbe } from "./toolchain.js";

export {
  assertNoEmbeddedSigningCredentials,
  assertNoOutputCollision,
  commitStagedExport,
  comparePaths,
  resolveAppMetadata,
  validateAndStageContent,
  validateMultiplayerEndpoint,
  verifyAndLoadDependencyLicenses,
  REQUIRED_DEPENDENCY_LICENSES,
  type NativeExportTarget,
  type StagedExportCommitOptions
} from "./common.js";
export {
  assertToolchainReady,
  checkAndroidToolchain,
  checkIosToolchain,
  checkServerToolchain,
  type ToolchainCheckReport,
  type ToolchainProbe
} from "./toolchain.js";
export { exportNativeIosBundle, type ExportIosOptions, type ExportIosReport } from "./ios.js";
export { exportNativeAndroidBundle, type ExportAndroidOptions, type ExportAndroidReport } from "./android.js";
export { exportNativeServerBundle, type ExportServerOptions, type ExportServerReport } from "./server.js";
export { exportNativeWebBundle, type ExportWebOptions, type BaseWebExporter } from "./web.js";

export interface DispatchNativeExportOptions {
  readonly target?: string;
  readonly out: string;
  readonly assetsDir: string;
  readonly buildDir?: string;
  readonly serverBinary?: string;
  readonly multiplayerEndpoint?: string;
  readonly name?: string;
  readonly identifier?: string;
  readonly appVersion?: string;
  readonly force?: boolean;
  readonly requireTools?: boolean;
  readonly noticesPath?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly toolchainProbe?: ToolchainProbe;
  readonly baseWebExporter?: BaseWebExporter;
  readonly baseDesktopExporter?: (
    document: NativeGameDocument,
    options: { readonly assetsDir?: string; readonly buildDir?: string; readonly out: string; readonly target: "desktop" }
  ) => Promise<Readonly<Record<string, unknown>>>;
}

const VALID_TARGETS: readonly NativeExportTarget[] = ["desktop", "web", "ios", "android", "server"];

export function parseNativeExportTarget(raw?: string): NativeExportTarget {
  const value = raw ?? "desktop";
  if ((VALID_TARGETS as readonly string[]).includes(value)) {
    return value as NativeExportTarget;
  }
  throw new Error(`Native export target must be one of: ${VALID_TARGETS.join(", ")} (got "${value}")`);
}

export type NativeExportReport =
  | Awaited<ReturnType<typeof exportNativeCppGame>>
  | Awaited<ReturnType<typeof exportNativeWebBundle>>
  | ExportIosReport
  | ExportAndroidReport
  | ExportServerReport;

export async function runNativeExport(
  document: NativeGameDocument,
  options: DispatchNativeExportOptions
): Promise<NativeExportReport> {
  const target = parseNativeExportTarget(options.target);

  if (target === "desktop") {
    if (options.multiplayerEndpoint !== undefined) {
      throw new Error("--multiplayer-endpoint is not supported for the desktop export target");
    }
    const runBaseDesktop = options.baseDesktopExporter ?? exportNativeCppGame;
    return commitStagedExport(
      options.out,
      options.force === true,
      async (stagedBundleDir, resolvedOut) => {
        const report = await runBaseDesktop(document, {
          assetsDir: options.assetsDir,
          buildDir: options.buildDir,
          target: "desktop",
          out: stagedBundleDir
        });
        return {
          ...report,
          output: resolvedOut
        };
      },
      {
        protectedPaths: [options.assetsDir, options.buildDir],
        createBundleSubdir: true
      }
    );
  }

  if (target === "web") {
    return exportNativeWebBundle(document, {
      assetsDir: options.assetsDir,
      out: options.out,
      force: options.force,
      multiplayerEndpoint: options.multiplayerEndpoint,
      buildDir: options.buildDir,
      baseExporter: options.baseWebExporter
    });
  }

  if (target === "ios") {
    return exportNativeIosBundle(document, {
      assetsDir: options.assetsDir,
      out: options.out,
      force: options.force,
      requireTools: options.requireTools,
      name: options.name,
      identifier: options.identifier,
      appVersion: options.appVersion,
      multiplayerEndpoint: options.multiplayerEndpoint,
      noticesPath: options.noticesPath,
      env: options.env,
      toolchainProbe: options.toolchainProbe
    });
  }

  if (target === "android") {
    return exportNativeAndroidBundle(document, {
      assetsDir: options.assetsDir,
      out: options.out,
      force: options.force,
      requireTools: options.requireTools,
      name: options.name,
      identifier: options.identifier,
      appVersion: options.appVersion,
      multiplayerEndpoint: options.multiplayerEndpoint,
      noticesPath: options.noticesPath,
      env: options.env,
      toolchainProbe: options.toolchainProbe
    });
  }

  return exportNativeServerBundle(document, {
    assetsDir: options.assetsDir,
    out: options.out,
    force: options.force,
    requireTools: options.requireTools,
    buildDir: options.buildDir,
    serverBinary: options.serverBinary,
    noticesPath: options.noticesPath,
    env: options.env,
    toolchainProbe: options.toolchainProbe
  });
}
