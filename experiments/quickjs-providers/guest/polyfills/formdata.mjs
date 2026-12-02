// Minimal FormData polyfill so Stainless SDKs (openai, @anthropic-ai/sdk) can
// perform `body instanceof FormData` checks without throwing ReferenceError.

export class FormData {
  #entries = [];

  append(name, value, filename) {
    this.#entries.push([String(name), value, filename]);
  }

  delete(name) {
    const key = String(name);
    this.#entries = this.#entries.filter(([k]) => k !== key);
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

  set(name, value, filename) {
    const key = String(name);
    let replaced = false;
    const next = [];
    for (const entry of this.#entries) {
      if (entry[0] === key) {
        if (!replaced) {
          next.push([key, value, filename]);
          replaced = true;
        }
      } else {
        next.push(entry);
      }
    }
    if (!replaced) next.push([key, value, filename]);
    this.#entries = next;
  }

  forEach(cb, thisArg) {
    for (const [k, v] of this.#entries) cb.call(thisArg, v, k, this);
  }

  *entries() {
    for (const [k, v] of this.#entries) yield [k, v];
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
}

export function installFormData(target = globalThis) {
  if (typeof target.FormData !== "function") target.FormData = FormData;
}
