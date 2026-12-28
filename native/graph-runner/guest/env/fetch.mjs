// Fetch API globals (Headers, Request, Response, fetch) for the QuickJS guest.
// Network requests are backed by the host's `http:request` context callback
// when granted, or the `__host.http` safeFetch capability, honoring AbortSignal
// and refusing cleanly when HTTP capability is not granted.
import { ReadableStream } from "./streams.mjs";
import { fetchExternalMedia } from "../host/media-fetch.mjs";
import { fromJson, fromReply, toBinaryWire, toJson } from "../values.mjs";

const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

function normalizeHeaderName(name) {
  const key = String(name).toLowerCase();
  if (!HEADER_NAME_RE.test(key)) {
    throw new TypeError(`Invalid header name: ${name}`);
  }
  return key;
}

function normalizeHeaderValue(value) {
  return String(value).replace(/^[\t ]+|[\t ]+$/g, "");
}

export class Headers {
  #map = new Map();

  constructor(init) {
    if (init === undefined || init === null) return;
    if (init instanceof Headers) {
      for (const [k, list] of init.#map) {
        this.#map.set(k, list.slice());
      }
      return;
    }
    if (Array.isArray(init)) {
      for (const pair of init) {
        if (!Array.isArray(pair) || pair.length !== 2) {
          throw new TypeError("Headers tuple must have length 2");
        }
        this.append(pair[0], pair[1]);
      }
      return;
    }
    if (typeof init === "object") {
      if (typeof init.entries === "function") {
        for (const [key, value] of init.entries()) {
          this.append(key, value);
        }
        return;
      }
      if (typeof init.forEach === "function" && typeof init.get === "function") {
        init.forEach((value, key) => this.append(key, value));
        return;
      }
      for (const [key, value] of Object.entries(init)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const item of value) this.append(key, item);
        } else {
          this.append(key, value);
        }
      }
      return;
    }
    throw new TypeError("Invalid Headers init");
  }

  append(name, value) {
    const key = normalizeHeaderName(name);
    const val = normalizeHeaderValue(value);
    const list = this.#map.get(key);
    if (list) list.push(val);
    else this.#map.set(key, [val]);
  }

  delete(name) {
    const key = normalizeHeaderName(name);
    this.#map.delete(key);
  }

  get(name) {
    const key = normalizeHeaderName(name);
    const list = this.#map.get(key);
    return list ? list.join(", ") : null;
  }

  getSetCookie() {
    const list = this.#map.get("set-cookie");
    return list ? list.slice() : [];
  }

  has(name) {
    const key = normalizeHeaderName(name);
    return this.#map.has(key);
  }

  set(name, value) {
    const key = normalizeHeaderName(name);
    this.#map.set(key, [normalizeHeaderValue(value)]);
  }

  forEach(callback, thisArg) {
    for (const [key, value] of this.entries()) {
      callback.call(thisArg, value, key, this);
    }
  }

  // Live mutation-aware pair iteration per Fetch/WebIDL spec.
  *entries() {
    let index = 0;
    for (;;) {
      const pairs = [];
      for (const key of [...this.#map.keys()].sort()) {
        const list = this.#map.get(key);
        if (!list || list.length === 0) continue;
        if (key === "set-cookie") {
          for (const v of list) pairs.push([key, v]);
        } else {
          pairs.push([key, list.join(", ")]);
        }
      }
      if (index >= pairs.length) return;
      yield pairs[index];
      index += 1;
    }
  }

  *keys() {
    for (const [key] of this.entries()) yield key;
  }

  *values() {
    for (const [, value] of this.entries()) yield value;
  }

  [Symbol.iterator]() {
    return this.entries();
  }

  get [Symbol.toStringTag]() {
    return "Headers";
  }
}

function isReadableStream(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    typeof value.getReader === "function" &&
    typeof value.tee === "function"
  );
}

const STREAM_DISTURBED = new WeakSet();
const STREAM_TRACKED = new WeakSet();

function markStreamDisturbed(stream) {
  if (stream && typeof stream === "object") {
    STREAM_DISTURBED.add(stream);
  }
}

function isStreamDisturbed(stream) {
  if (!stream) return false;
  return STREAM_DISTURBED.has(stream) || stream._disturbed === true;
}

function trackStreamDisturbance(stream) {
  if (!stream || typeof stream !== "object" || STREAM_TRACKED.has(stream)) {
    return stream;
  }
  STREAM_TRACKED.add(stream);

  const origGetReader = stream.getReader;
  if (typeof origGetReader === "function") {
    Object.defineProperty(stream, "getReader", {
      configurable: true,
      writable: true,
      value(...args) {
        const reader = origGetReader.apply(this, args);
        if (reader && typeof reader.read === "function") {
          const origRead = reader.read;
          reader.read = function (...readArgs) {
            markStreamDisturbed(stream);
            return origRead.apply(this, readArgs);
          };
        }
        if (reader && typeof reader.cancel === "function") {
          const origCancel = reader.cancel;
          reader.cancel = function (...cancelArgs) {
            markStreamDisturbed(stream);
            return origCancel.apply(this, cancelArgs);
          };
        }
        return reader;
      }
    });
  }

  for (const method of ["cancel", "pipeTo", "pipeThrough", "values", Symbol.asyncIterator]) {
    const orig = stream[method];
    if (typeof orig === "function") {
      Object.defineProperty(stream, method, {
        configurable: true,
        writable: true,
        value(...args) {
          markStreamDisturbed(stream);
          return orig.apply(this, args);
        }
      });
    }
  }
  return stream;
}

function bytesToStream(bytes) {
  let sent = false;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new ReadableStream({
    pull(controller) {
      if (!sent && copy.byteLength > 0) {
        sent = true;
        controller.enqueue(copy.slice());
      }
      controller.close();
    },
    cancel() {
      markStreamDisturbed(stream);
    }
  });
  return trackStreamDisturbance(stream);
}

function abortReasonOf(signal) {
  if (signal?.reason !== undefined) return signal.reason;
  if (typeof globalThis.DOMException === "function") {
    return new globalThis.DOMException("The operation was aborted", "AbortError");
  }
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}

async function readStreamToBytes(stream, signal) {
  markStreamDisturbed(stream);
  if (signal?.aborted) {
    const reason = abortReasonOf(signal);
    try {
      await stream.cancel(reason);
    } catch {}
    throw reason;
  }

  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  let aborted = false;
  let abortReject = null;
  let onAbort = null;

  const abortPromise = signal
    ? new Promise((_, reject) => {
        abortReject = reject;
        onAbort = () => {
          aborted = true;
          const reason = abortReasonOf(signal);
          Promise.resolve(reader.cancel(reason)).catch(() => {});
          reject(reason);
        };
        signal.addEventListener("abort", onAbort, { once: true });
      })
    : null;

  try {
    for (;;) {
      if (aborted || signal?.aborted) {
        throw abortReasonOf(signal);
      }
      const readPromise = reader.read();
      const { done, value } = abortPromise
        ? await Promise.race([readPromise, abortPromise])
        : await readPromise;
      if (done) break;
      const chunk =
        value instanceof Uint8Array
          ? value
          : typeof value === "string"
            ? new TextEncoder().encode(value)
            : value instanceof ArrayBuffer
              ? new Uint8Array(value)
              : ArrayBuffer.isView(value)
                ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
                : new TextEncoder().encode(String(value));
      chunks.push(chunk);
      total += chunk.byteLength;
    }
  } finally {
    if (onAbort && signal) {
      signal.removeEventListener?.("abort", onAbort);
    }
    abortReject = null;
    try {
      reader.releaseLock();
    } catch {}
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

function extractBodyStream(body, headers) {
  if (body === null || body === undefined) {
    return null;
  }
  if (isReadableStream(body)) {
    return trackStreamDisturbance(body);
  }
  if (typeof body === "string") {
    if (!headers.has("content-type")) headers.set("content-type", "text/plain;charset=UTF-8");
    return bytesToStream(new TextEncoder().encode(body));
  }
  if (typeof URLSearchParams === "function" && body instanceof URLSearchParams) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    }
    return bytesToStream(new TextEncoder().encode(body.toString()));
  }
  if (body instanceof ArrayBuffer) {
    return bytesToStream(new Uint8Array(body.slice(0)));
  }
  if (ArrayBuffer.isView(body)) {
    return bytesToStream(new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)));
  }
  if (typeof body.arrayBuffer === "function") {
    const stream = new ReadableStream({
      async start(controller) {
        try {
          const ab = await body.arrayBuffer();
          const u8 = new Uint8Array(ab);
          if (u8.byteLength > 0) controller.enqueue(u8);
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      }
    });
    if (typeof body.type === "string" && body.type && !headers.has("content-type")) {
      headers.set("content-type", body.type);
    }
    return trackStreamDisturbance(stream);
  }
  throw new TypeError("Unsupported body type");
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export class Response {
  #stream;
  #disturbed = false;
  #headers;
  #status;
  #statusText;
  #url;
  #redirected;
  #type;

  constructor(body = null, init = {}) {
    const status = init.status !== undefined ? Number(init.status) : 200;
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      if (init.type !== "error" || status !== 0) {
        throw new RangeError(`The status provided (${init.status}) is outside the range [200, 599].`);
      }
    }
    if (body !== null && body !== undefined && NULL_BODY_STATUSES.has(status)) {
      throw new TypeError(`Response with null body status (${status}) cannot have a body`);
    }
    this.#status = status;
    this.#statusText = init.statusText !== undefined ? String(init.statusText) : "";
    this.#headers = new Headers(init.headers);
    this.#url = init.url !== undefined ? String(init.url) : "";
    this.#redirected = Boolean(init.redirected);
    this.#type = init.type ?? "default";
    this.#stream = extractBodyStream(body, this.#headers);
  }

  get status() {
    return this.#status;
  }

  get statusText() {
    return this.#statusText;
  }

  get ok() {
    return this.#status >= 200 && this.#status < 300;
  }

  get headers() {
    return this.#headers;
  }

  get url() {
    return this.#url;
  }

  get redirected() {
    return this.#redirected;
  }

  get type() {
    return this.#type;
  }

  get bodyUsed() {
    return this.#disturbed || isStreamDisturbed(this.#stream);
  }

  #isBodyUnusable() {
    return this.bodyUsed || Boolean(this.#stream?.locked);
  }

  get body() {
    return this.#stream;
  }

  async #consumeBytes() {
    if (this.#isBodyUnusable()) {
      throw new TypeError("Body has already been used");
    }
    this.#disturbed = true;
    if (!this.#stream) {
      return new Uint8Array(0);
    }
    return readStreamToBytes(this.#stream);
  }

  async bytes() {
    return this.#consumeBytes();
  }

  async arrayBuffer() {
    const data = await this.#consumeBytes();
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  }

  async text() {
    const data = await this.#consumeBytes();
    return new TextDecoder().decode(data);
  }

  async json() {
    return JSON.parse(await this.text());
  }

  clone() {
    if (this.#isBodyUnusable()) {
      throw new TypeError("Response body is already used");
    }
    let body = null;
    if (this.#stream) {
      const [s1, s2] = this.#stream.tee();
      this.#stream = trackStreamDisturbance(s1);
      body = trackStreamDisturbance(s2);
    }
    return new Response(body, {
      status: this.#status,
      statusText: this.#statusText,
      headers: this.#headers,
      url: this.#url,
      redirected: this.#redirected,
      type: this.#type
    });
  }

  static json(data, init = {}) {
    const headers = new Headers(init.headers);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    return new Response(JSON.stringify(data), { ...init, headers });
  }

  static redirect(url, status = 302) {
    if (![301, 302, 303, 307, 308].includes(status)) {
      throw new RangeError(`Invalid redirect status: ${status}`);
    }
    return new Response(null, {
      status,
      headers: { location: String(url) }
    });
  }

  static error() {
    return new Response(null, { status: 0, type: "error" });
  }

  get [Symbol.toStringTag]() {
    return "Response";
  }
}

export class Request {
  #url;
  #method;
  #headers;
  #stream;
  #isTextBody = false;
  #disturbed = false;
  #signal;
  #redirect;
  #mode;
  #credentials;
  #cache;
  #referrer;
  #integrity;

  constructor(input, init = {}) {
    let base = null;
    if (input instanceof Request) {
      base = input;
      this.#url = input.url;
    } else if (typeof input === "string") {
      this.#url = input;
    } else if (input && typeof input === "object" && typeof input.href === "string") {
      this.#url = input.href;
    } else {
      this.#url = String(input);
    }

    const method = String(init.method ?? base?.method ?? "GET").toUpperCase();
    this.#method = method;
    this.#headers = new Headers(init.headers ?? base?.headers);
    this.#signal = init.signal !== undefined ? init.signal : (base?.signal ?? null);
    this.#redirect = init.redirect ?? base?.redirect ?? "follow";
    this.#mode = init.mode ?? base?.mode ?? "cors";
    this.#credentials = init.credentials ?? base?.credentials ?? "same-origin";
    this.#cache = init.cache ?? base?.cache ?? "default";
    this.#referrer = init.referrer ?? base?.referrer ?? "about:client";
    this.#integrity = init.integrity ?? base?.integrity ?? "";

    const rawBody = init.body !== undefined ? init.body : (base ? base.#cloneRawBody() : null);
    if (rawBody !== null && rawBody !== undefined && (method === "GET" || method === "HEAD")) {
      throw new TypeError("Request with GET/HEAD method cannot have body.");
    }
    this.#isTextBody =
      init.body !== undefined
        ? typeof rawBody === "string" ||
          (typeof URLSearchParams === "function" && rawBody instanceof URLSearchParams)
        : Boolean(base?._isTextBody);
    this.#stream = extractBodyStream(rawBody, this.#headers);
  }

  #cloneRawBody() {
    if (!this.#stream) return null;
    if (this.#isBodyUnusable()) {
      throw new TypeError("Request body is already used");
    }
    const [s1, s2] = this.#stream.tee();
    this.#stream = trackStreamDisturbance(s1);
    return trackStreamDisturbance(s2);
  }

  get url() { return this.#url; }
  get method() { return this.#method; }
  get headers() { return this.#headers; }
  get signal() { return this.#signal; }
  get redirect() { return this.#redirect; }
  get mode() { return this.#mode; }
  get credentials() { return this.#credentials; }
  get cache() { return this.#cache; }
  get referrer() { return this.#referrer; }
  get integrity() { return this.#integrity; }

  get bodyUsed() {
    return this.#disturbed || isStreamDisturbed(this.#stream);
  }

  #isBodyUnusable() {
    return this.bodyUsed || Boolean(this.#stream?.locked);
  }

  get body() {
    return this.#stream;
  }

  async #consumeBytes(signal) {
    if (this.#isBodyUnusable()) {
      throw new TypeError("Body has already been used");
    }
    this.#disturbed = true;
    if (!this.#stream) {
      return new Uint8Array(0);
    }
    return readStreamToBytes(this.#stream, signal);
  }

  /** @internal */
  get _isTextBody() {
    return this.#isTextBody;
  }

  /** @internal */
  _consumeWithSignal(signal) {
    return this.#consumeBytes(signal);
  }

  async bytes() {
    return this.#consumeBytes();
  }

  async arrayBuffer() {
    const data = await this.#consumeBytes();
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  }

  async text() {
    const data = await this.#consumeBytes();
    return new TextDecoder().decode(data);
  }

  async json() {
    return JSON.parse(await this.text());
  }

  clone() {
    if (this.#isBodyUnusable()) {
      throw new TypeError("Request body is already used");
    }
    return new Request(this);
  }

  get [Symbol.toStringTag]() {
    return "Request";
  }
}

function raceWithSignal(promise, signal, onCancel) {
  if (!signal) return promise;
  if (signal.aborted) {
    try {
      onCancel?.();
    } catch {}
    return Promise.reject(abortReasonOf(signal));
  }
  let onAbort;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => {
      try {
        onCancel?.();
      } catch {}
      reject(abortReasonOf(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([promise, abortPromise]).finally(() => {
    signal.removeEventListener?.("abort", onAbort);
  });
}

function normalizeHostBody(body) {
  if (body === undefined || body === null) return null;
  if (typeof body === "string") return body;
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  return String(body);
}

function hostResultToResponse(result, fallbackUrl) {
  const bytes =
    result.body instanceof Uint8Array
      ? result.body
      : result.body === null || result.body === undefined
        ? null
        : new TextEncoder().encode(String(result.body));
  const status = result.status ?? 200;
  const body = NULL_BODY_STATUSES.has(status) ? null : bytes;
  // Prefer ordered headerEntries (preserves separate Set-Cookie headers).
  const headerInit = Array.isArray(result.headerEntries)
    ? result.headerEntries
    : (result.headers ?? {});
  return new Response(body, {
    status,
    statusText: result.statusText ?? "",
    headers: headerInit,
    url: result.url ?? fallbackUrl,
    redirected: Boolean(result.redirected ?? (result.url && result.url !== fallbackUrl))
  });
}

export async function fetch(input, init = {}) {
  const req = input instanceof Request && Object.keys(init).length === 0
    ? input
    : new Request(input, init);
  const signal = req.signal;
  if (signal?.aborted) {
    throw abortReasonOf(signal);
  }

  const hostContext = globalThis.__host?.context;
  if (hostContext?.has?.("http:request")) {
    let bodyPayload = null;
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (req.body !== null) {
        const consumed = await req._consumeWithSignal(signal);
        bodyPayload = req._isTextBody
          ? typeof init.body === "string"
            ? init.body
            : new TextDecoder().decode(consumed)
          : consumed;
      } else {
        bodyPayload = normalizeHostBody(init.body);
      }
    }
    if (signal?.aborted) {
      throw abortReasonOf(signal);
    }
    const wireReq = {
      url: req.url,
      method: req.method,
      headers: Object.fromEntries(req.headers.entries()),
      body: bodyPayload,
      redirect: req.redirect
    };
    const canNativeCancel =
      Boolean(signal) &&
      typeof hostContext.cancelToken === "function" &&
      typeof hostContext.cancel === "function";
    const cancelToken = canNativeCancel ? hostContext.cancelToken() : undefined;
    let cancelRetired = false;
    const cancelNative = () => {
      if (cancelToken !== undefined && !cancelRetired) {
        cancelRetired = true;
        try {
          hostContext.cancel(cancelToken);
        } catch {}
      }
    };
    const execute = async () => {
      let result;
      if (hostContext.isBinary?.("http:request")) {
        const wire = toBinaryWire(wireReq);
        const reply = await (cancelToken !== undefined
          ? hostContext.callAsync("http:request", wire.text, wire.blobs ?? null, cancelToken)
          : wire.blobs
            ? hostContext.callAsync("http:request", wire.text, wire.blobs)
            : hostContext.callAsync("http:request", wire.text));
        result = fromReply(reply);
      } else if (hostContext.isAsync?.("http:request")) {
        const reply = await (cancelToken !== undefined
          ? hostContext.callAsync("http:request", toJson(wireReq), null, cancelToken)
          : hostContext.callAsync("http:request", toJson(wireReq)));
        result = fromReply(reply);
      } else {
        result = fromJson(hostContext.call("http:request", toJson(wireReq)));
      }
      return hostResultToResponse(result, req.url);
    };
    return raceWithSignal(execute(), signal, cancelNative);
  }

  if (globalThis.__host?.http) {
    if (req.body !== null) {
      throw new TypeError("fetch failed: the native __host.http fallback does not support request bodies");
    }
    const execute = async () => {
      const raw = await fetchExternalMedia(req.url, {
        method: req.method,
        headers: [...req.headers.entries()],
        redirect: req.redirect,
        signal
      });
      const data = await raw.bytes();
      let headers;
      if (Array.isArray(raw.headerEntries)) {
        headers = new Headers(raw.headerEntries);
      } else if (raw.headers && typeof raw.headers.entries === "function") {
        headers = new Headers([...raw.headers.entries()]);
      } else {
        headers = new Headers();
        const ct = raw.headers?.get?.("content-type");
        if (ct) headers.set("content-type", ct);
      }
      const status = raw.status ?? 200;
      const body = NULL_BODY_STATUSES.has(status) ? null : data;
      return new Response(body, {
        status,
        statusText: raw.statusText ?? "",
        headers,
        url: raw.url ?? req.url,
        redirected: Boolean(raw.url && raw.url !== req.url)
      });
    };
    return raceWithSignal(execute(), signal);
  }

  throw new Error("fetch failed: the http host capability is not granted");
}

export function installFetchGlobals(target = globalThis) {
  for (const [name, value] of [
    ["Headers", Headers],
    ["Request", Request],
    ["Response", Response],
    ["fetch", fetch]
  ]) {
    Object.defineProperty(target, name, {
      value,
      writable: true,
      configurable: true,
      enumerable: false
    });
  }
}
