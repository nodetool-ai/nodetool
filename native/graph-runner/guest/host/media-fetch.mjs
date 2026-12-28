// Replaces packages/runtime/src/external-media-fetch.ts in the guest
// (guest/build.mjs maps the runtime's own import onto this file), so every
// media fetch in the bundled runtime code goes through the `http` host
// capability and its safeFetch policy (src/host/http.cpp). With fetching off
// (HostOptions::allowHttpFetch) it throws, as an offline fetch does.

function abortReasonOf(signal) {
  if (signal?.reason !== undefined) return signal.reason;
  if (typeof globalThis.DOMException === "function") {
    return new globalThis.DOMException("The operation was aborted", "AbortError");
  }
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}

function normalizeHeaderEntries(headers) {
  if (!headers) return [];
  if (Array.isArray(headers)) {
    return headers.map(([k, v]) => [String(k), String(v)]);
  }
  if (typeof headers.entries === "function") {
    return [...headers.entries()].map(([k, v]) => [String(k), String(v)]);
  }
  if (typeof headers === "object") {
    const out = [];
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined) out.push([String(k), String(v)]);
    }
    return out;
  }
  return [];
}

/** A fetch Response with what media code reads from one. */
function responseOf(r) {
  const body = r.body;
  const headerEntries = Array.isArray(r.headerEntries) ? r.headerEntries : null;
  const lookup = (name) => {
    const lower = String(name).toLowerCase();
    if (headerEntries) {
      const vals = [];
      for (const [k, v] of headerEntries) {
        if (String(k).toLowerCase() === lower) vals.push(String(v));
      }
      return vals.length > 0 ? vals.join(", ") : null;
    }
    return lower === "content-type" ? r.contentType || null : null;
  };
  return {
    ok: r.status >= 200 && r.status < 300,
    status: r.status,
    statusText: r.statusText ?? "",
    url: r.url,
    redirected: r.url !== undefined,
    headerEntries,
    headers: {
      get: lookup,
      has: (name) => lookup(name) !== null,
      entries: () => {
        if (headerEntries) return headerEntries[Symbol.iterator]();
        return (r.contentType ? [["content-type", r.contentType]] : [])[Symbol.iterator]();
      }
    },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    bytes: async () => body,
    text: async () => new TextDecoder().decode(body),
    json: async () => JSON.parse(new TextDecoder().decode(body))
  };
}

export function privateMediaFetchAllowed() {
  return false;
}

const VALID_REDIRECTS = new Set(["follow", "error", "manual"]);

/** GET `uri` under the host's media policy. Other methods and unsupported options are refused. */
export async function fetchExternalMedia(uri, init) {
  const signal = init?.signal;
  if (signal?.aborted) {
    throw abortReasonOf(signal);
  }
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") {
    throw new Error(`fetch failed: the native runner fetches media with GET only, not ${method}`);
  }
  const redirect = init?.redirect ?? "follow";
  if (!VALID_REDIRECTS.has(redirect)) {
    throw new TypeError(`fetch failed: invalid redirect mode "${redirect}"`);
  }
  const headerEntries = normalizeHeaderEntries(init?.headers);
  const http = globalThis.__host?.http;
  if (!http) throw new Error("fetch failed: the http host capability is not installed");

  const useAsync = Boolean(http.bound?.());
  const fn = useAsync ? http.getAsync : http.get;
  const supportsOptions =
    Boolean(http.supportsOptions) ||
    typeof http.cancelToken === "function" ||
    (typeof fn === "function" && fn.length >= 2);

  const hasCustomHeaders = headerEntries.length > 0;
  const hasCustomRedirect = redirect !== "follow";
  if ((hasCustomHeaders || hasCustomRedirect) && !supportsOptions) {
    const unsupported = [
      hasCustomHeaders ? "custom headers" : null,
      hasCustomRedirect ? `redirect "${redirect}"` : null
    ].filter(Boolean).join(" and ");
    throw new TypeError(`fetch failed: the native __host.http fallback does not support ${unsupported}`);
  }

  let cancelToken;
  let onAbort;
  if (signal && useAsync && typeof http.cancelToken === "function" && typeof http.cancel === "function") {
    cancelToken = http.cancelToken();
    onAbort = () => {
      try {
        http.cancel(cancelToken);
      } catch {}
    };
    signal.addEventListener("abort", onAbort, { once: true });
  }

  const nativeOpts = {};
  if (hasCustomHeaders) nativeOpts.headers = headerEntries;
  if (hasCustomRedirect) nativeOpts.redirect = redirect;
  if (cancelToken !== undefined) nativeOpts.cancelToken = cancelToken;
  const hasNativeOpts = Object.keys(nativeOpts).length > 0;

  try {
    const raw = useAsync
      ? await (hasNativeOpts ? http.getAsync(String(uri), nativeOpts) : http.getAsync(String(uri)))
      : (hasNativeOpts ? http.get(String(uri), nativeOpts) : http.get(String(uri)));
    return responseOf(raw);
  } finally {
    if (onAbort && signal) {
      signal.removeEventListener?.("abort", onAbort);
    }
  }
}

export { fetchExternalMedia as safeFetch };
