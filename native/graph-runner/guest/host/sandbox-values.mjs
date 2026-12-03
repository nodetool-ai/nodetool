import { toGuestBytesDeep } from '../../../../packages/sandbox-runtime/src/sandbox-bytes.ts';

export const encodeSandboxValue = toGuestBytesDeep;

// Revives legacy `{ __nodetool_sandbox_bytes__: base64 }` wrappers returned by
// shared WASM-oriented sandbox helpers without JSON round-trips.
export function decodeSandboxValue(value) {
  if (!value || typeof value !== 'object' || value instanceof Uint8Array || value instanceof ArrayBuffer) {
    return value;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = new Array(value.length);
    for (let i = 0; i < value.length; ++i) {
      const item = value[i];
      const next = decodeSandboxValue(item);
      if (next !== item) changed = true;
      out[i] = next;
    }
    return changed ? out : value;
  }
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === '__nodetool_sandbox_bytes__' && typeof value.__nodetool_sandbox_bytes__ === 'string') {
    return Uint8Array.fromBase64(value.__nodetool_sandbox_bytes__);
  }
  let changed = false;
  const out = {};
  for (const key of keys) {
    const prop = value[key];
    const next = decodeSandboxValue(prop);
    if (next !== prop) changed = true;
    out[key] = next;
  }
  return changed ? out : value;
}
