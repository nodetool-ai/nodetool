import { fetchExternalMedia } from "./media-fetch.mjs";
import { fromJson, fromReply, toBinaryWire, toJson } from "../values.mjs";

function normalizeHeaders(raw) {
  if (!raw) return {};
  if (typeof raw.entries === "function") return Object.fromEntries(raw.entries());
  if (Array.isArray(raw)) return Object.fromEntries(raw);
  return { ...raw };
}

function normalizeBody(body) {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  return String(body);
}

export function installFetch() {
  globalThis.fetch ??= async (url, options = {}) => {
    options.signal?.throwIfAborted();
    const host = globalThis.__host?.context;
    if (!host?.has("http:request")) {
      const response = await fetchExternalMedia(url, options);
      response.body = null;
      response.statusText = "";
      response.headers.entries = () =>
        [["content-type", response.headers.get("content-type") ?? ""]][
          Symbol.iterator
        ]();
      return response;
    }
    const req = {
      url: String(url),
      method: options.method ?? "GET",
      headers: normalizeHeaders(options.headers),
      body: normalizeBody(options.body),
      redirect: options.redirect ?? "follow"
    };
    let result;
    if (host.isBinary?.("http:request")) {
      const wire = toBinaryWire(req);
      const reply = await (wire.blobs
        ? host.callAsync("http:request", wire.text, wire.blobs)
        : host.callAsync("http:request", wire.text));
      result = fromReply(reply);
    } else if (host.isAsync?.("http:request")) {
      result = fromReply(await host.callAsync("http:request", toJson(req)));
    } else {
      result = fromJson(host.call("http:request", toJson(req)));
    }
    options.signal?.throwIfAborted();
    return hostResponse(result, String(url));
  };
}

export function hostResponse(result, url = "") {
  const headers = new Map(
    Object.entries(result.headers ?? {}).map(([k, v]) => [
      k.toLowerCase(),
      String(v)
    ])
  );
  const bytes =
    result.body instanceof Uint8Array
      ? result.body
      : new TextEncoder().encode(result.body ?? "");
  return {
    ok: result.status >= 200 && result.status < 300,
    status: result.status,
    statusText: result.statusText ?? "",
    url: result.url ?? url,
    headers: {
      get: (name) => headers.get(name.toLowerCase()) ?? null,
      entries: () => headers.entries()
    },
    body: null,
    bytes: async () => bytes.slice(),
    text: async () => new TextDecoder().decode(bytes),
    json: async () => JSON.parse(new TextDecoder().decode(bytes)),
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  };
}
