// Required change 2: real host name and uptime, which the folder lock file
// records. guest/host/os.mjs answers "localhost" and has no uptime.
import * as os from "../../../guest/host/os.mjs";
export * from "../../../guest/host/os.mjs";
export const hostname = () => globalThis.__spike.hostname();
export const uptime = () => globalThis.__spike.uptime();
export const platform = () => "darwin";
export default { ...os.default, hostname, uptime, platform };
