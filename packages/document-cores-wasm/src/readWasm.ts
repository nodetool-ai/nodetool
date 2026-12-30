export async function readWasm(url: URL, coreName: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch ${coreName}.wasm (${response.status} ${response.statusText})`
    );
  }
  return new Uint8Array(await response.arrayBuffer());
}
