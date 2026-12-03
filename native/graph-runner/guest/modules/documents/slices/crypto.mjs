// node:crypto with randomUUID and SHA-256 from the host.
import * as base from "../../../host/crypto.mjs";
export { createHmac, randomBytes } from "../../../host/crypto.mjs";
export const randomUUID = () => globalThis.__host.folders.randomUUID();
export function createHash(algorithm) {
  if (algorithm !== "sha256") return base.createHash(algorithm);
  const parts = [];
  return {
    update(value) {
      parts.push(value);
      return this;
    },
    digest(encoding) {
      const hex = globalThis.__host.folders.sha256(parts.length === 1 ? parts[0] : parts.map((p) => (typeof p === "string" ? p : new TextDecoder().decode(p))).join(""));
      if (encoding === "hex") return hex;
      if (encoding === undefined) return Buffer.from(hex, "hex");
      throw new Error(`Hash encoding '${encoding}' is not implemented`);
    }
  };
}
export default { ...base.default, randomUUID, createHash };
