// node:os with the host name and boot uptime that the folder lock file records.
import * as os from "../../../host/os.mjs";
export * from "../../../host/os.mjs";
export const hostname = () => globalThis.__host.folders.hostname();
export const uptime = () => globalThis.__host.folders.uptime();
export const platform = () => globalThis.__host.folders.platform();
export default { ...os.default, hostname, uptime, platform };
