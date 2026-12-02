// Required change 5: SHA-256 as a host operation. With the pure JavaScript
// fallback (no __spike.sha256) this is the guest's own module.
import * as base from "../../../guest/host/crypto.mjs";
export * from "../../../guest/host/crypto.mjs";
export function createHash(algorithm) {
  if (algorithm !== "sha256" || !globalThis.__spike?.sha256) return base.createHash(algorithm);
  const parts = [];
  return {
    update(value) {
      parts.push(value);
      return this;
    },
    digest(encoding) {
      if (encoding !== "hex") throw new Error("spike: hex only");
      return globalThis.__spike.sha256(parts.length === 1 ? parts[0] : parts.join(""));
    }
  };
}
export default { ...base.default, createHash };
