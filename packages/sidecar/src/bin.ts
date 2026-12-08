/** The entry of `dist/sidecar.mjs`. */
import { main } from "./main.js";

void main({
  argv: process.argv.slice(2),
  env: process.env,
  on: (signal, handler) => process.on(signal, handler),
  exit: (status) => process.exit(status),
  stdin: () => process.stdin,
  stdout: process.stdout,
  stderr: process.stderr
});
