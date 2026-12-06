// node:crypto for the migrate-only bundle: SHA-256 in JavaScript and random
// bytes from the helper.
import { createHash } from "../../graph-runner/guest/host/crypto.mjs";

export { createHash };
export function randomUUID() {
  const h = globalThis.__host.migrate.randomHex(16).split("");
  h[12] = "4";
  h[16] = "89ab"[parseInt(h[16], 16) & 3];
  const s = h.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}
export default { createHash, randomUUID };
