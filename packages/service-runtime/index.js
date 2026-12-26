import {
  isSupportedNativeRuntimePlatform,
  nativeRuntimePlatformPackageName
} from "@nodetool-ai/native-runtime";

/** Connect to the local `nodetool-daemon` via `@nodetool-ai/daemon-client`. */
export async function connectDaemon(options) {
  const { DaemonClient } = await import("@nodetool-ai/daemon-client");
  return DaemonClient.connect(options);
}

/** Return the `@nodetool-ai/native-runtime-<platform>-<arch>` package name for a supported target. */
export function binaryName(platform = process.platform, arch = process.arch) {
  const name = nativeRuntimePlatformPackageName(platform, arch);
  if (!isSupportedNativeRuntimePlatform(platform, arch)) {
    throw new Error(`Unsupported platform ${name}`);
  }
  return name;
}
