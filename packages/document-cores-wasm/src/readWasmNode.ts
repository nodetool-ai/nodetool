import { readFile } from "node:fs/promises";
import { readWasm as fetchWasm } from "./readWasm.js";

export async function readWasm(url: URL, coreName: string): Promise<Uint8Array> {
  if (url.protocol !== "file:") {
    return fetchWasm(url, coreName);
  }
  const buffer = await readFile(url);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}
