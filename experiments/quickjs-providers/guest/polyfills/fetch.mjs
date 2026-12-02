// Fetch API (Headers, Request, Response, fetch) built solely on top of the
// host's streaming __hostFetch capability ({ open, next, cancel }).

export class Headers {
  #map = new Map();

  constructor(init) {
    if (!init) return;
    if (init instanceof Headers) {
      for (const [k, v] of init.entries()) this.append(k, v);
    } else if (Array.isArray(init)) {
      for (const pair of init) {
        if (!Array.isArray(pair) || pair.length !== 2) {
          throw new TypeError("Invalid header entry");
        }
        this.append(pair[0], pair[1]);
      }
    } else if (typeof init === "object") {
      for (const [k, v] of Object.entries(init)) {
        if (v === undefined) continue;
        this.append(k, v);
      }
    }
  }

  #norm(name) {
    return String(name).toLowerCase();
  }

  append(name, value) {
    const key = this.#norm(name);
    const val = String(value);
    const prev = this.#map.get(key);
    this.#map.set(key, prev === undefined ? val : `${prev}, ${val}`);
  }

  delete(name) {
    this.#map.delete(this.#norm(name));
  }

  get(name) {
    const v = this.#map.get(this.#norm(name));
    return v === undefined ? null : v;
  }

  has(name) {
    return this.#map.has(this.#norm(name));
  }

  set(name, value) {
    this.#map.set(this.#norm(name), String(value));
  }

  forEach(cb, thisArg) {
    for (const [k, v] of this.#map.entries()) cb.call(thisArg, v, k, this);
  }

  *entries() {
    for (const [k, v] of this.#map.entries()) yield [k, v];
  }

  *keys() {
    for (const k of this.#map.keys()) yield k;
  }

  *values() {
    for (const v of this.#map.values()) yield v;
  }

  [Symbol.iterator]() {
    return this.entries();
  }

  getSetCookie() {
    const v = this.#map.get("set-cookie");
    return v === undefined ? [] : [v];
  }
}

export class Request {
  constructor(input, init = {}) {
    if (input instanceof Request) {
      this.url = input.url;
      this.method = (init.method ?? input.method ?? "GET").toUpperCase();
      this.headers = new Headers(init.headers ?? input.headers);
      this.body = init.body !== undefined ? init.body : input.body;
      this.signal = init.signal ?? input.signal ?? null;
    } else {
      this.url = String(input);
      this.method = (init.method ?? "GET").toUpperCase();
      this.headers = new Headers(init.headers);
      this.body = init.body !== undefined ? init.body : null;
      this.signal = init.signal ?? null;
    }
  }

  clone() {
    return new Request(this);
  }
}

function concatUint8Arrays(chunks) {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export class Response {
  #bodyUsed = false;

  constructor(body = null, init = {}) {
    this.status = init.status ?? 200;
    this.statusText = init.statusText ?? "";
    this.headers = new Headers(init.headers);
    this.url = init.url ?? "";
    this.redirected = Boolean(init.redirected);
    this.type = "basic";

    if (body === null || body === undefined) {
      this.body = null;
    } else if (body instanceof ReadableStream) {
      this.body = body;
    } else if (typeof body === "string") {
      const encoded = new TextEncoder().encode(body);
      this.body = new ReadableStream({
        start(c) {
          c.enqueue(encoded);
          c.close();
        }
      });
    } else if (body instanceof Uint8Array) {
      this.body = new ReadableStream({
        start(c) {
          c.enqueue(body);
          c.close();
        }
      });
    } else if (body instanceof ArrayBuffer) {
      const view = new Uint8Array(body);
      this.body = new ReadableStream({
        start(c) {
          c.enqueue(view);
          c.close();
        }
      });
    } else {
      throw new TypeError("Unsupported Response body type");
    }
  }

  get ok() {
    return this.status >= 200 && this.status < 300;
  }

  get bodyUsed() {
    return this.#bodyUsed;
  }

  async bytes() {
    if (this.#bodyUsed) throw new TypeError("Body has already been consumed");
    this.#bodyUsed = true;
    if (!this.body) return new Uint8Array(0);
    const reader = this.body.getReader();
    const chunks = [];
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return concatUint8Arrays(chunks);
  }

  async arrayBuffer() {
    const b = await this.bytes();
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  }

  async text() {
    const b = await this.bytes();
    return new TextDecoder("utf-8").decode(b);
  }

  async json() {
    const t = await this.text();
    return JSON.parse(t);
  }

  clone() {
    if (this.#bodyUsed) throw new TypeError("Cannot clone a consumed Response");
    if (!this.body) {
      return new Response(null, {
        status: this.status,
        statusText: this.statusText,
        headers: this.headers,
        url: this.url
      });
    }
    const [b1, b2] = this.body.tee();
    this.body = b1;
    return new Response(b2, {
      status: this.status,
      statusText: this.statusText,
      headers: this.headers,
      url: this.url
    });
  }
}

function serializeBody(body, headers) {
  if (body === null || body === undefined) return null;
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (typeof URLSearchParams === "function" && body instanceof URLSearchParams) {
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
    }
    return new TextEncoder().encode(body.toString());
  }
  return new TextEncoder().encode(String(body));
}

function abortReason(signal) {
  return signal?.reason !== undefined
    ? signal.reason
    : new DOMException("The operation was aborted.", "AbortError");
}

export async function fetch(input, init = {}) {
  if (typeof globalThis.__hostFetch?.open !== "function") {
    throw new Error("Host __hostFetch capability is not installed");
  }

  const req = input instanceof Request ? new Request(input, init) : new Request(input, init);
  const signal = req.signal;

  if (signal?.aborted) {
    throw abortReason(signal);
  }

  const bodyBytes = serializeBody(req.body, req.headers);
  const headerPairs = Array.from(req.headers.entries());

  let streamId = null;
  let abortedBeforeOpen = false;

  const openPromise = globalThis.__hostFetch.open({
    url: req.url,
    method: req.method,
    headers: headerPairs,
    body: bodyBytes
  });

  let onAbortWhileOpening = null;
  let opened;
  try {
    if (signal) {
      opened = await new Promise((resolve, reject) => {
        onAbortWhileOpening = () => {
          abortedBeforeOpen = true;
          if (streamId !== null) globalThis.__hostFetch.cancel(streamId);
          reject(abortReason(signal));
        };
        signal.addEventListener("abort", onAbortWhileOpening, { once: true });
        openPromise.then(resolve, reject);
      });
    } else {
      opened = await openPromise;
    }
  } finally {
    if (signal && onAbortWhileOpening) {
      signal.removeEventListener("abort", onAbortWhileOpening);
    }
  }

  streamId = opened.streamId;
  if (abortedBeforeOpen || signal?.aborted) {
    globalThis.__hostFetch.cancel(streamId);
    throw abortReason(signal);
  }

  let closed = false;
  let onAbortDuringBody = null;

  const cleanup = () => {
    closed = true;
    if (signal && onAbortDuringBody) {
      signal.removeEventListener("abort", onAbortDuringBody);
      onAbortDuringBody = null;
    }
  };

  const body = new ReadableStream({
    start(controller) {
      if (signal) {
        onAbortDuringBody = () => {
          if (closed) return;
          cleanup();
          globalThis.__hostFetch.cancel(streamId);
          controller.error(abortReason(signal));
        };
        signal.addEventListener("abort", onAbortDuringBody, { once: true });
      }
    },
    async pull(controller) {
      if (closed) return;
      if (signal?.aborted) {
        cleanup();
        globalThis.__hostFetch.cancel(streamId);
        controller.error(abortReason(signal));
        return;
      }
      try {
        const res = await globalThis.__hostFetch.next(streamId);
        if (closed) return;
        if (res.done) {
          cleanup();
          controller.close();
        } else if (res.value) {
          controller.enqueue(res.value);
        }
      } catch (err) {
        if (closed) return;
        cleanup();
        controller.error(signal?.aborted ? abortReason(signal) : err);
      }
    },
    cancel() {
      if (closed) return;
      cleanup();
      globalThis.__hostFetch.cancel(streamId);
    }
  });

  return new Response(body, {
    status: opened.status,
    statusText: opened.statusText,
    headers: opened.headers,
    url: req.url
  });
}

export function installFetch(target = globalThis) {
  if (typeof target.Headers !== "function") target.Headers = Headers;
  if (typeof target.Request !== "function") target.Request = Request;
  if (typeof target.Response !== "function") target.Response = Response;
  if (typeof target.fetch !== "function") target.fetch = fetch;
}
