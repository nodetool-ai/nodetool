// Minimal URL and URLSearchParams polyfill for HTTP/HTTPS URLs.
// Note: native/graph-runner already provides WHATWG URL and URLSearchParams.

function encodeComponent(s) {
  return encodeURIComponent(String(s)).replace(/%20/g, "+");
}

function decodeComponent(s) {
  return decodeURIComponent(String(s).replace(/\+/g, " "));
}

export class URLSearchParams {
  #entries = [];
  #onChange = null;

  constructor(init = "", onChange = null) {
    this.#onChange = onChange;
    if (init instanceof URLSearchParams) {
      for (const [k, v] of init.entries()) this.#entries.push([k, v]);
    } else if (Array.isArray(init)) {
      for (const pair of init) {
        this.#entries.push([String(pair[0]), String(pair[1])]);
      }
    } else if (typeof init === "object" && init !== null) {
      for (const [k, v] of Object.entries(init)) {
        this.#entries.push([String(k), String(v)]);
      }
    } else if (typeof init === "string" && init.length > 0) {
      const s = init.startsWith("?") ? init.slice(1) : init;
      for (const part of s.split("&")) {
        if (!part) continue;
        const eq = part.indexOf("=");
        if (eq === -1) {
          this.#entries.push([decodeComponent(part), ""]);
        } else {
          this.#entries.push([
            decodeComponent(part.slice(0, eq)),
            decodeComponent(part.slice(eq + 1))
          ]);
        }
      }
    }
  }

  #notify() {
    if (this.#onChange) this.#onChange(this.toString());
  }

  append(name, value) {
    this.#entries.push([String(name), String(value)]);
    this.#notify();
  }

  delete(name) {
    const key = String(name);
    this.#entries = this.#entries.filter(([k]) => k !== key);
    this.#notify();
  }

  get(name) {
    const key = String(name);
    const found = this.#entries.find(([k]) => k === key);
    return found ? found[1] : null;
  }

  getAll(name) {
    const key = String(name);
    return this.#entries.filter(([k]) => k === key).map(([, v]) => v);
  }

  has(name) {
    const key = String(name);
    return this.#entries.some(([k]) => k === key);
  }

  set(name, value) {
    const key = String(name);
    const val = String(value);
    let replaced = false;
    const next = [];
    for (const [k, v] of this.#entries) {
      if (k === key) {
        if (!replaced) {
          next.push([key, val]);
          replaced = true;
        }
      } else {
        next.push([k, v]);
      }
    }
    if (!replaced) next.push([key, val]);
    this.#entries = next;
    this.#notify();
  }

  sort() {
    this.#entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    this.#notify();
  }

  forEach(cb, thisArg) {
    for (const [k, v] of this.#entries) cb.call(thisArg, v, k, this);
  }

  *entries() {
    for (const pair of this.#entries) yield [pair[0], pair[1]];
  }

  *keys() {
    for (const [k] of this.#entries) yield k;
  }

  *values() {
    for (const [, v] of this.#entries) yield v;
  }

  [Symbol.iterator]() {
    return this.entries();
  }

  get size() {
    return this.#entries.length;
  }

  toString() {
    return this.#entries
      .map(([k, v]) => `${encodeComponent(k)}=${encodeComponent(v)}`)
      .join("&");
  }
}

function normalizePath(path) {
  const parts = path.split("/");
  const out = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      out.pop();
    } else {
      out.push(part);
    }
  }
  const trailing = path.endsWith("/") || path.endsWith("/.") || path.endsWith("/..");
  return "/" + out.join("/") + (trailing && out.length > 0 ? "/" : "");
}

const DEFAULT_PORTS = { "http:": "80", "https:": "443", "ws:": "80", "wss:": "443" };

export class URL {
  protocol = "";
  username = "";
  password = "";
  hostname = "";
  port = "";
  pathname = "/";
  #search = "";
  hash = "";
  searchParams;

  constructor(input, base) {
    const raw = String(input).trim();
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(raw);

    let full = raw;
    if (!schemeMatch) {
      if (base === undefined) {
        throw new TypeError(`Invalid URL: ${raw}`);
      }
      const b = base instanceof URL ? base : new URL(base);
      if (raw.startsWith("//")) {
        full = `${b.protocol}${raw}`;
      } else if (raw.startsWith("/")) {
        full = `${b.origin}${raw}`;
      } else if (raw.startsWith("?")) {
        full = `${b.origin}${b.pathname}${raw}`;
      } else if (raw.startsWith("#")) {
        full = `${b.origin}${b.pathname}${b.search}${raw}`;
      } else {
        const dir = b.pathname.slice(0, b.pathname.lastIndexOf("/") + 1);
        full = `${b.origin}${dir}${raw}`;
      }
    }

    const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/.exec(full);
    if (!m) {
      throw new TypeError(`Invalid URL: ${full}`);
    }

    this.protocol = m[1].toLowerCase() + ":";
    let authority = m[2];
    const atIdx = authority.lastIndexOf("@");
    if (atIdx !== -1) {
      const creds = authority.slice(0, atIdx);
      authority = authority.slice(atIdx + 1);
      const colon = creds.indexOf(":");
      if (colon !== -1) {
        this.username = creds.slice(0, colon);
        this.password = creds.slice(colon + 1);
      } else {
        this.username = creds;
      }
    }

    if (authority.startsWith("[")) {
      const close = authority.indexOf("]");
      if (close === -1) throw new TypeError(`Invalid URL host: ${authority}`);
      this.hostname = authority.slice(0, close + 1).toLowerCase();
      if (authority[close + 1] === ":") {
        this.port = authority.slice(close + 2);
      }
    } else {
      const colon = authority.lastIndexOf(":");
      if (colon !== -1) {
        this.hostname = authority.slice(0, colon).toLowerCase();
        this.port = authority.slice(colon + 1);
      } else {
        this.hostname = authority.toLowerCase();
      }
    }

    if (DEFAULT_PORTS[this.protocol] === this.port) {
      this.port = "";
    }

    this.pathname = normalizePath(m[3] || "/");
    this.#search = m[4] && m[4] !== "?" ? m[4] : "";
    this.hash = m[5] && m[5] !== "#" ? m[5] : "";

    this.searchParams = new URLSearchParams(this.#search, (qs) => {
      this.#search = qs ? `?${qs}` : "";
    });
  }

  get host() {
    return this.port ? `${this.hostname}:${this.port}` : this.hostname;
  }

  get origin() {
    return `${this.protocol}//${this.host}`;
  }

  get search() {
    return this.#search;
  }

  set search(value) {
    const s = String(value);
    this.#search = s ? (s.startsWith("?") ? s : `?${s}`) : "";
    this.searchParams = new URLSearchParams(this.#search, (qs) => {
      this.#search = qs ? `?${qs}` : "";
    });
  }

  get href() {
    const auth = this.username
      ? `${this.username}${this.password ? `:${this.password}` : ""}@`
      : "";
    return `${this.protocol}//${auth}${this.host}${this.pathname}${this.#search}${this.hash}`;
  }

  toString() {
    return this.href;
  }

  toJSON() {
    return this.href;
  }

  static canParse(url, base) {
    try {
      new URL(url, base);
      return true;
    } catch {
      return false;
    }
  }
}

export function installUrl(target = globalThis) {
  if (typeof target.URL !== "function") target.URL = URL;
  if (typeof target.URLSearchParams !== "function") {
    target.URLSearchParams = URLSearchParams;
  }
}
