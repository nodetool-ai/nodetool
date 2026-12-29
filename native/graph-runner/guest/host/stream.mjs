// Lightweight Node-compatible streams for the QuickJS guest (`node:stream`).
import { EventEmitter, createAbortError } from "./events.mjs";

function toBufferOrChunk(chunk, encoding, objectMode) {
  if (objectMode || chunk === null || chunk === undefined) return chunk;
  if (typeof chunk === "string") {
    if (globalThis.Buffer) return globalThis.Buffer.from(chunk, encoding && encoding !== "buffer" ? encoding : "utf8");
    return new TextEncoder().encode(chunk);
  }
  if (chunk instanceof Uint8Array) {
    return globalThis.Buffer && !globalThis.Buffer.isBuffer(chunk)
      ? globalThis.Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      : chunk;
  }
  if (ArrayBuffer.isView(chunk)) {
    const view = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return globalThis.Buffer ? globalThis.Buffer.from(view) : view;
  }
  return chunk;
}

function toRawBytes(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (typeof chunk === "string") return new TextEncoder().encode(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  return new TextEncoder().encode(String(chunk));
}

function copyBytes(bytes, start = 0, end = bytes.length) {
  const view = bytes.subarray(start, end);
  const out = new Uint8Array(view.length);
  out.set(view);
  return out;
}

function chunkLength(chunk, objectMode) {
  if (objectMode) return 1;
  if (typeof chunk === "string") return chunk.length;
  if (chunk && typeof chunk.byteLength === "number") return chunk.byteLength;
  if (chunk && typeof chunk.length === "number") return chunk.length;
  return 1;
}

function createStringDecoder(encoding) {
  const enc = String(encoding).toLowerCase();
  if (enc === "utf8" || enc === "utf-8") {
    const decoder = new TextDecoder("utf-8");
    return {
      write(chunk) {
        if (typeof chunk === "string") return chunk;
        return decoder.decode(toRawBytes(chunk), { stream: true });
      },
      end() {
        return decoder.decode(new Uint8Array(0), { stream: false });
      }
    };
  }
  if (enc === "base64" || enc === "base64url") {
    let pending = new Uint8Array(0);
    const urlSafe = enc === "base64url";
    const encode = (bytes, pad) => {
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const b64 = btoa(bin);
      if (urlSafe) return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      return pad ? b64 : b64.replace(/=+$/g, "");
    };
    return {
      write(chunk) {
        const bytes = toRawBytes(chunk);
        const combined = new Uint8Array(pending.length + bytes.length);
        combined.set(pending, 0);
        combined.set(bytes, pending.length);
        const fullLen = combined.length - (combined.length % 3);
        pending = copyBytes(combined, fullLen);
        return fullLen === 0 ? "" : encode(combined.subarray(0, fullLen), false);
      },
      end() {
        if (pending.length === 0) return "";
        const rest = pending;
        pending = new Uint8Array(0);
        return encode(rest, !urlSafe);
      }
    };
  }
  return {
    write(chunk) {
      if (typeof chunk === "string") return chunk;
      const bytes = toRawBytes(chunk);
      if (enc === "hex") {
        return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      }
      if (enc === "latin1" || enc === "binary" || enc === "ascii") {
        let out = "";
        for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(enc === "ascii" ? bytes[i] & 0x7f : bytes[i]);
        return out;
      }
      return new TextDecoder().decode(bytes);
    },
    end() {
      return "";
    }
  };
}

function maybeEmitClose(stream) {
  const r = stream._readableState;
  const w = stream._writableState;
  const closed = (r && r.closed) || (w && w.closed);
  if (closed) return;
  const readableDone = !r || r.endEmitted || r.destroyed;
  const writableDone = !w || w.finished || w.destroyed;
  if (readableDone && writableDone) {
    if (r) r.closed = true;
    if (w) w.closed = true;
    stream.emit("close");
  }
}

export class Stream extends EventEmitter {
  pipe(dest, options) {
    const source = this;
    const endDest = options?.end !== false;

    let cleaned = false;
    const ondata = (chunk) => {
      if (dest.writable !== false) {
        const ok = dest.write(chunk);
        if (ok === false && typeof source.pause === "function") {
          source.pause();
        }
      }
    };
    const ondrain = () => {
      if (source.readable !== false && typeof source.resume === "function") {
        source.resume();
      }
    };
    let didOnEnd = false;
    const onend = () => {
      if (didOnEnd) return;
      didOnEnd = true;
      cleanup();
      if (endDest && typeof dest.end === "function") {
        dest.end();
      }
    };
    const onclose = () => {
      if (didOnEnd) return;
      didOnEnd = true;
      cleanup();
      if (endDest && typeof dest.destroy === "function" && !dest.destroyed) {
        dest.destroy();
      }
    };
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      source.removeListener("data", ondata);
      source.removeListener("end", onend);
      source.removeListener("close", onclose);
      dest.removeListener("drain", ondrain);
      dest.removeListener("close", cleanup);
      const pipes = source._readableState?.pipes;
      if (pipes) {
        const list = pipes.get(dest);
        if (list) {
          const idx = list.indexOf(cleanup);
          if (idx !== -1) list.splice(idx, 1);
          if (list.length === 0) pipes.delete(dest);
        }
      }
    };

    if (source._readableState) {
      let list = source._readableState.pipes.get(dest);
      if (!list) {
        list = [];
        source._readableState.pipes.set(dest, list);
      }
      list.push(cleanup);
    }

    source.on("data", ondata);
    dest.on("drain", ondrain);
    source.once("end", onend);
    source.once("close", onclose);
    dest.once("close", cleanup);
    dest.emit("pipe", source);

    if (typeof source.resume === "function") {
      source.resume();
    }
    return dest;
  }
}

export class Readable extends Stream {
  constructor(options = {}) {
    super();
    const objectMode = Boolean(options.objectMode ?? options.readableObjectMode);
    this._readableState = {
      objectMode,
      highWaterMark: options.highWaterMark ?? options.readableHighWaterMark ?? (objectMode ? 16 : 16384),
      buffer: [],
      length: 0,
      ended: false,
      endEmitted: false,
      flowing: null,
      reading: false,
      sync: false,
      encoding: null,
      decoder: null,
      pipes: new Map(),
      destroyed: false,
      closed: false
    };
    if (options.encoding) {
      this.setEncoding(options.encoding);
    }
    if (typeof options.read === "function") this._read = options.read;
    if (typeof options.destroy === "function") this._destroy = options.destroy;
    this.readable = true;
  }

  get readableObjectMode() {
    return this._readableState.objectMode;
  }

  get readableHighWaterMark() {
    return this._readableState.highWaterMark;
  }

  get readableLength() {
    return this._readableState.length;
  }

  get readableEnded() {
    return this._readableState.endEmitted;
  }

  get readableFlowing() {
    return this._readableState.flowing;
  }

  get destroyed() {
    return this._readableState.destroyed;
  }

  setEncoding(enc) {
    const state = this._readableState;
    state.encoding = enc;
    state.decoder = enc ? createStringDecoder(enc) : null;
    if (state.decoder && state.buffer.length > 0) {
      const next = [];
      let nextLen = 0;
      for (const item of state.buffer) {
        const decoded = typeof item === "string" ? item : state.decoder.write(item);
        if (decoded.length > 0) {
          next.push(decoded);
          nextLen += decoded.length;
        }
      }
      state.buffer = next;
      state.length = nextLen;
    }
    return this;
  }

  _read(_size) {
    // Subclasses override this.
  }

  _destroy(err, cb) {
    cb(err);
  }

  push(chunk, encoding) {
    const state = this._readableState;
    if (state.destroyed) return false;
    state.reading = false;
    if (chunk === null) {
      if (state.decoder) {
        const tail = state.decoder.end();
        if (tail.length > 0) {
          state.buffer.push(tail);
          state.length += tail.length;
        }
      }
      state.ended = true;
      if (!state.sync) {
        if (state.flowing) {
          this._drainFlow();
        } else if (state.buffer.length === 0) {
          queueMicrotask(() => this._maybeEmitEnd());
        } else {
          this.emit("readable");
        }
      }
      return false;
    }

    let item;
    if (state.decoder && !state.objectMode) {
      const raw = toBufferOrChunk(chunk, encoding, false);
      item = state.decoder.write(raw);
      if (item.length === 0) {
        return state.length < state.highWaterMark;
      }
    } else {
      item = toBufferOrChunk(chunk, encoding, state.objectMode);
      if (!state.objectMode && chunkLength(item, false) === 0) {
        return state.length < state.highWaterMark;
      }
    }

    if (state.flowing && !state.sync && state.buffer.length === 0) {
      this.emit("data", item);
      if (state.flowing && !state.ended && !state.reading && !state.destroyed && state.length < state.highWaterMark) {
        this._triggerRead();
      }
      return state.length < state.highWaterMark;
    }

    state.buffer.push(item);
    state.length += chunkLength(item, state.objectMode);
    if (!state.sync) {
      if (state.flowing) {
        this._drainFlow();
      } else {
        this.emit("readable");
      }
    }
    return state.length < state.highWaterMark;
  }

  unshift(chunk, encoding) {
    const state = this._readableState;
    if (chunk === null || state.destroyed) return;
    let item;
    if (state.decoder && !state.objectMode) {
      const raw = toBufferOrChunk(chunk, encoding, false);
      item = typeof raw === "string" ? raw : state.decoder.write(raw);
      if (item.length === 0) return;
    } else {
      item = toBufferOrChunk(chunk, encoding, state.objectMode);
      if (!state.objectMode && chunkLength(item, false) === 0) return;
    }
    state.buffer.unshift(item);
    state.length += chunkLength(item, state.objectMode);
  }

  _triggerRead() {
    const state = this._readableState;
    if (state.reading || state.ended || state.destroyed) return;
    state.reading = true;
    state.sync = true;
    try {
      this._read(state.highWaterMark);
    } catch (err) {
      state.sync = false;
      this.destroy(err);
      return;
    }
    state.sync = false;
    if (state.flowing && (state.buffer.length > 0 || state.ended) && !state.destroyed) {
      queueMicrotask(() => this._drainFlow());
    } else if (!state.flowing && state.buffer.length > 0 && !state.destroyed) {
      this.emit("readable");
    } else if (!state.flowing && state.ended && state.buffer.length === 0 && !state.destroyed) {
      queueMicrotask(() => this._maybeEmitEnd());
    }
  }

  _maybeEmitEnd() {
    const state = this._readableState;
    if (state.ended && !state.endEmitted && state.buffer.length === 0 && !state.destroyed) {
      state.endEmitted = true;
      this.readable = false;
      this.emit("end");
      maybeEmitClose(this);
    }
  }

  _drainFlow() {
    const state = this._readableState;
    while (state.flowing && state.buffer.length > 0 && !state.destroyed) {
      const chunk = state.buffer.shift();
      state.length = Math.max(0, state.length - chunkLength(chunk, state.objectMode));
      this.emit("data", chunk);
    }
    if (state.flowing && !state.destroyed) {
      if (state.ended) {
        this._maybeEmitEnd();
      } else if (!state.reading && state.length < state.highWaterMark) {
        this._triggerRead();
      }
    }
  }

  _consumeFromBuffer(n) {
    const state = this._readableState;
    if (state.objectMode) {
      const item = state.buffer.shift();
      state.length = Math.max(0, state.length - 1);
      return item;
    }
    if (state.encoding) {
      if (n === null || n >= state.length) {
        const joined = state.buffer.length === 1 ? state.buffer[0] : state.buffer.join("");
        state.buffer.length = 0;
        state.length = 0;
        return joined;
      }
      let remaining = n;
      let out = "";
      while (remaining > 0 && state.buffer.length > 0) {
        const head = state.buffer[0];
        if (head.length <= remaining) {
          out += head;
          remaining -= head.length;
          state.buffer.shift();
        } else {
          out += head.slice(0, remaining);
          state.buffer[0] = head.slice(remaining);
          remaining = 0;
        }
      }
      state.length = Math.max(0, state.length - out.length);
      return out;
    }
    // Binary mode (Buffer / Uint8Array)
    const take = n === null ? state.length : Math.min(n, state.length);
    if (take === 0) return null;
    if (state.buffer.length === 1 && state.buffer[0].byteLength === take) {
      const only = state.buffer.shift();
      state.length = 0;
      return only;
    }
    const out = new Uint8Array(take);
    let offset = 0;
    while (offset < take && state.buffer.length > 0) {
      const head = state.buffer[0];
      const need = take - offset;
      if (head.byteLength <= need) {
        out.set(head, offset);
        offset += head.byteLength;
        state.buffer.shift();
      } else {
        out.set(head.subarray(0, need), offset);
        state.buffer[0] = globalThis.Buffer
          ? globalThis.Buffer.from(head.subarray(need))
          : copyBytes(head, need);
        offset += need;
      }
    }
    state.length = Math.max(0, state.length - take);
    return globalThis.Buffer ? globalThis.Buffer.from(out) : out;
  }

  read(size) {
    const state = this._readableState;
    if (size === 0) {
      if (!state.ended && !state.reading && state.length < state.highWaterMark) {
        this._triggerRead();
      }
      return null;
    }
    const requested = size === undefined || size === null ? null : Number(size);
    if (requested !== null && (!Number.isFinite(requested) || requested < 0)) {
      throw new RangeError(`The value of "size" is out of range. Received ${size}`);
    }
    if (
      !state.ended &&
      !state.reading &&
      (state.length === 0 || (requested !== null && state.length < requested))
    ) {
      this._triggerRead();
    }
    if (state.length === 0) {
      if (state.ended) this._maybeEmitEnd();
      return null;
    }
    if (requested !== null && !state.objectMode && state.length < requested && !state.ended) {
      return null;
    }
    const chunk = this._consumeFromBuffer(requested);
    if (state.length === 0 && state.ended) {
      queueMicrotask(() => this._maybeEmitEnd());
    } else if (
      this._transformPendingCb &&
      !state.ended &&
      state.length < state.highWaterMark
    ) {
      this._triggerRead();
    }
    return chunk;
  }

  pause() {
    if (this._readableState.flowing !== false) {
      this._readableState.flowing = false;
      this.emit("pause");
    }
    return this;
  }

  resume() {
    const state = this._readableState;
    if (state.flowing !== true) {
      state.flowing = true;
      this.emit("resume");
      queueMicrotask(() => this._drainFlow());
    }
    return this;
  }

  isPaused() {
    return this._readableState.flowing === false;
  }

  _onListenerAdded(eventName) {
    if (eventName === "data" && this._readableState.flowing !== false) {
      this.resume();
    } else if (eventName === "readable") {
      queueMicrotask(() => {
        const state = this._readableState;
        if (state.destroyed) return;
        if (state.buffer.length > 0) {
          this.emit("readable");
        } else if (!state.ended && !state.reading) {
          this._triggerRead();
        }
      });
    }
  }

  on(eventName, listener) {
    super.on(eventName, listener);
    this._onListenerAdded(eventName);
    return this;
  }

  prependListener(eventName, listener) {
    super.prependListener(eventName, listener);
    this._onListenerAdded(eventName);
    return this;
  }

  addListener(eventName, listener) {
    return this.on(eventName, listener);
  }

  pipe(dest, options) {
    return super.pipe(dest, options);
  }

  unpipe(dest) {
    const state = this._readableState;
    if (dest) {
      const cleanups = state.pipes.get(dest);
      if (cleanups) {
        state.pipes.delete(dest);
        for (const fn of cleanups.slice()) fn();
        dest.emit("unpipe", this);
      }
    } else {
      const entries = [...state.pipes.entries()];
      state.pipes.clear();
      for (const [d, cleanups] of entries) {
        for (const fn of cleanups.slice()) fn();
        d.emit("unpipe", this);
      }
    }
    if (state.pipes.size === 0 && this.listenerCount("data") === 0 && state.flowing === true) {
      this.pause();
    }
    return this;
  }

  destroy(err) {
    const state = this._readableState;
    if (state.destroyed) return this;
    state.destroyed = true;
    this.readable = false;
    this._destroy(err ?? null, (destroyErr) => {
      const error = destroyErr ?? err;
      queueMicrotask(() => {
        if (error) this.emit("error", error);
        maybeEmitClose(this);
      });
    });
    return this;
  }

  async *[Symbol.asyncIterator]() {
    let waiting = null;
    let error = null;
    let ended = Boolean(this._readableState.endEmitted || this._readableState.closed);

    const notify = () => {
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve();
      }
    };

    const onreadable = () => notify();
    const onend = () => {
      ended = true;
      notify();
    };
    const onerror = (err) => {
      error = err;
      ended = true;
      notify();
    };
    const onclose = () => {
      ended = true;
      notify();
    };

    this.on("readable", onreadable);
    this.once("end", onend);
    this.once("error", onerror);
    this.once("close", onclose);

    try {
      for (;;) {
        const chunk = this.read();
        if (chunk !== null) {
          yield chunk;
          continue;
        }
        if (error) throw error;
        if (ended || this._readableState.endEmitted || this._readableState.destroyed) {
          return;
        }
        await new Promise((resolve) => {
          waiting = resolve;
        });
      }
    } finally {
      this.removeListener("readable", onreadable);
      this.removeListener("end", onend);
      this.removeListener("error", onerror);
      this.removeListener("close", onclose);
      if (!this._readableState.endEmitted && !this._readableState.destroyed) {
        this.destroy();
      }
    }
  }

  static from(iterable, options = {}) {
    const objectMode = options.objectMode !== undefined ? Boolean(options.objectMode) : true;
    let iterator = null;
    if (typeof iterable === "string" || iterable instanceof Uint8Array) {
      iterator = [iterable][Symbol.iterator]();
    } else if (typeof iterable?.[Symbol.asyncIterator] === "function") {
      iterator = iterable[Symbol.asyncIterator]();
    } else if (typeof iterable?.[Symbol.iterator] === "function") {
      iterator = iterable[Symbol.iterator]();
    }
    if (!iterator) {
      throw new TypeError("Readable.from requires an iterable or async iterable");
    }
    let reading = false;
    let closed = false;
    const readable = new Readable({
      ...options,
      objectMode,
      read() {
        if (reading || closed) return;
        reading = true;
        (async () => {
          try {
            if (closed || readable.destroyed) {
              reading = false;
              return;
            }
            const step = await iterator.next();
            if (closed || readable.destroyed) {
              reading = false;
              return;
            }
            if (step.done) {
              closed = true;
              reading = false;
              readable.push(null);
              return;
            }
            const value = await step.value;
            if (closed || readable.destroyed) {
              reading = false;
              return;
            }
            reading = false;
            readable.push(value);
          } catch (err) {
            closed = true;
            reading = false;
            readable.destroy(err);
          }
        })();
      },
      destroy(err, cb) {
        if (closed) {
          cb(err);
          return;
        }
        closed = true;
        if (typeof iterator.return === "function") {
          Promise.resolve()
            .then(() => iterator.return())
            .then(
              () => cb(err),
              (retErr) => cb(err ?? retErr)
            );
        } else {
          cb(err);
        }
      }
    });
    return readable;
  }
}

function initWritable(target, options = {}) {
  const objectMode = Boolean(options.objectMode ?? options.writableObjectMode);
  target._writableState = {
    objectMode,
    highWaterMark: options.highWaterMark ?? options.writableHighWaterMark ?? (objectMode ? 16 : 16384),
    queue: [],
    length: 0,
    writing: false,
    corked: 0,
    ended: false,
    finished: false,
    needDrain: false,
    destroyed: false,
    closed: false
  };
  if (typeof options.write === "function") target._write = options.write;
  if (typeof options.final === "function") target._final = options.final;
  if (typeof options.destroy === "function") target._destroy = options.destroy;
  target.writable = true;
}

function flushWritable(target) {
  const state = target._writableState;
  if (state.writing || state.corked > 0 || state.destroyed) return;
  if (state.queue.length === 0) {
    if (state.ended && !state.finished) {
      state.writing = true;
      const doneFinal = (err) => {
        state.writing = false;
        if (err) {
          target.destroy(err);
          return;
        }
        state.finished = true;
        target.writable = false;
        target.emit("finish");
        maybeEmitClose(target);
      };
      if (typeof target._final === "function") {
        try {
          target._final(doneFinal);
        } catch (err) {
          doneFinal(err);
        }
      } else {
        doneFinal(null);
      }
    } else if (state.needDrain && state.length < state.highWaterMark) {
      state.needDrain = false;
      queueMicrotask(() => {
        if (!state.destroyed && !state.ended) target.emit("drain");
      });
    }
    return;
  }

  state.writing = true;
  const entry = state.queue.shift();
  let called = false;
  const afterWrite = (err) => {
    if (called) return;
    called = true;
    state.writing = false;
    state.length = Math.max(0, state.length - entry.len);
    if (err) {
      entry.cb?.(err);
      target.destroy(err);
      return;
    }
    entry.cb?.(null);
    flushWritable(target);
  };
  try {
    target._write(entry.chunk, entry.encoding, afterWrite);
  } catch (err) {
    afterWrite(err);
  }
}

export class Writable extends Stream {
  constructor(options = {}) {
    super();
    initWritable(this, options);
  }

  get writableObjectMode() {
    return this._writableState.objectMode;
  }

  get writableHighWaterMark() {
    return this._writableState.highWaterMark;
  }

  get writableLength() {
    return this._writableState.length;
  }

  get writableEnded() {
    return this._writableState.ended;
  }

  get writableFinished() {
    return this._writableState.finished;
  }

  get destroyed() {
    return this._writableState.destroyed;
  }

  _write(_chunk, _encoding, cb) {
    cb();
  }

  _destroy(err, cb) {
    cb(err);
  }

  write(chunk, encoding, cb) {
    if (typeof encoding === "function") {
      cb = encoding;
      encoding = "utf8";
    }
    const state = this._writableState;
    if (state.ended || state.destroyed) {
      const err = new Error("write after end");
      if (cb) queueMicrotask(() => cb(err));
      else this.emit("error", err);
      return false;
    }
    const enc = encoding ?? "utf8";
    const normalized = toBufferOrChunk(chunk, enc, state.objectMode);
    const len = chunkLength(normalized, state.objectMode);
    state.length += len;
    state.queue.push({ chunk: normalized, encoding: enc, cb, len });
    flushWritable(this);
    const ok = state.length < state.highWaterMark;
    if (!ok) state.needDrain = true;
    return ok;
  }

  cork() {
    this._writableState.corked++;
  }

  uncork() {
    if (this._writableState.corked > 0) {
      this._writableState.corked--;
      if (this._writableState.corked === 0) flushWritable(this);
    }
  }

  end(chunk, encoding, cb) {
    if (typeof chunk === "function") {
      cb = chunk;
      chunk = undefined;
      encoding = undefined;
    } else if (typeof encoding === "function") {
      cb = encoding;
      encoding = undefined;
    }
    const state = this._writableState;
    if (cb) {
      if (state.finished) queueMicrotask(cb);
      else this.once("finish", cb);
    }
    if (chunk !== undefined && chunk !== null) {
      this.write(chunk, encoding);
    }
    if (!state.ended) {
      state.ended = true;
      state.corked = 0;
      flushWritable(this);
    }
    return this;
  }

  destroy(err) {
    const state = this._writableState;
    if (state.destroyed) return this;
    state.destroyed = true;
    this.writable = false;
    this._destroy(err ?? null, (destroyErr) => {
      const error = destroyErr ?? err;
      queueMicrotask(() => {
        if (error) this.emit("error", error);
        maybeEmitClose(this);
      });
    });
    return this;
  }
}

export class Duplex extends Readable {
  constructor(options = {}) {
    super(options);
    initWritable(this, options);
  }

  get writableObjectMode() {
    return this._writableState.objectMode;
  }

  get writableHighWaterMark() {
    return this._writableState.highWaterMark;
  }

  get writableLength() {
    return this._writableState.length;
  }

  get writableEnded() {
    return this._writableState.ended;
  }

  get writableFinished() {
    return this._writableState.finished;
  }

  get destroyed() {
    return this._readableState.destroyed || this._writableState.destroyed;
  }

  _write(_chunk, _encoding, cb) {
    cb();
  }

  write(chunk, encoding, cb) {
    return Writable.prototype.write.call(this, chunk, encoding, cb);
  }

  cork() {
    this._writableState.corked++;
  }

  uncork() {
    Writable.prototype.uncork.call(this);
  }

  end(chunk, encoding, cb) {
    return Writable.prototype.end.call(this, chunk, encoding, cb);
  }

  destroy(err) {
    if (this._writableState) {
      this._writableState.destroyed = true;
      this.writable = false;
    }
    return super.destroy(err);
  }
}

export class Transform extends Duplex {
  constructor(options = {}) {
    super(options);
    this._transformPendingCb = null;
    if (typeof options.transform === "function") this._transform = options.transform;
    if (typeof options.flush === "function") this._flush = options.flush;
  }

  _transform(chunk, _encoding, cb) {
    cb(null, chunk);
  }

  _read(_size) {
    this._readableState.reading = false;
    if (this._transformPendingCb && this._readableState.length < this._readableState.highWaterMark) {
      const cb = this._transformPendingCb;
      this._transformPendingCb = null;
      cb();
    }
  }

  _write(chunk, encoding, cb) {
    this._transform(chunk, encoding, (err, data) => {
      if (err) {
        cb(err);
        return;
      }
      let canPushMore = true;
      if (data !== undefined && data !== null) {
        canPushMore = this.push(data);
      }
      const rState = this._readableState;
      const underWaterMark = canPushMore && rState.length < rState.highWaterMark;
      if (!underWaterMark && !rState.destroyed && !rState.ended) {
        this._transformPendingCb = cb;
        return;
      }
      cb();
    });
  }

  _final(cb) {
    if (typeof this._flush === "function") {
      this._flush((err, data) => {
        if (err) {
          cb(err);
          return;
        }
        if (data !== undefined && data !== null) {
          this.push(data);
        }
        this.push(null);
        cb();
      });
    } else {
      this.push(null);
      cb();
    }
  }

  destroy(err) {
    this._transformPendingCb = null;
    return super.destroy(err);
  }
}

export class PassThrough extends Transform {
  _transform(chunk, _encoding, cb) {
    cb(null, chunk);
  }
}

function prematureCloseError() {
  const err = new Error("Premature close");
  err.code = "ERR_STREAM_PREMATURE_CLOSE";
  return err;
}

export function finished(stream, opts, callback) {
  if (typeof opts === "function") {
    callback = opts;
    opts = {};
  }
  const options = opts ?? {};
  const signal = options.signal;
  let done = false;

  const isReadable = options.readable !== false && Boolean(stream._readableState || stream.readable);
  const isWritable = options.writable !== false && Boolean(stream._writableState || stream.writable);

  let readableEnded = !isReadable || Boolean(stream.readableEnded);
  let writableFinished = !isWritable || Boolean(stream.writableFinished);

  const complete = (err) => {
    if (done) return;
    done = true;
    cleanup();
    callback?.(err ?? undefined);
  };

  const onend = () => {
    readableEnded = true;
    if (writableFinished) complete();
  };
  const onfinish = () => {
    writableFinished = true;
    if (readableEnded) complete();
  };
  const onerror = (err) => complete(err);
  const onclose = () => {
    if (readableEnded && writableFinished) complete();
    else complete(prematureCloseError());
  };
  const onabort = () => {
    complete(createAbortError(signal));
  };

  const cleanup = () => {
    stream.removeListener?.("end", onend);
    stream.removeListener?.("finish", onfinish);
    stream.removeListener?.("error", onerror);
    stream.removeListener?.("close", onclose);
    signal?.removeEventListener?.("abort", onabort);
  };

  if (signal?.aborted) {
    queueMicrotask(onabort);
    return cleanup;
  }
  if (readableEnded && writableFinished) {
    queueMicrotask(() => complete());
    return cleanup;
  }

  stream.on?.("end", onend);
  stream.on?.("finish", onfinish);
  stream.on?.("error", onerror);
  stream.on?.("close", onclose);
  signal?.addEventListener?.("abort", onabort, { once: true });
  return cleanup;
}

export function pipeline(...args) {
  let callback = null;
  if (typeof args[args.length - 1] === "function") {
    callback = args.pop();
  }
  const streams = Array.isArray(args[0]) ? args[0] : args;
  if (streams.length < 2) {
    const err = new TypeError("pipeline requires at least 2 streams");
    if (callback) {
      queueMicrotask(() => callback(err));
      return streams[0];
    }
    throw err;
  }

  let settled = false;
  const cleanups = [];
  const completed = new Array(streams.length).fill(false);

  const removeAll = () => {
    while (cleanups.length > 0) {
      try {
        cleanups.pop()();
      } catch {}
    }
  };

  const finish = (err) => {
    if (settled) return;
    settled = true;
    removeAll();
    if (err) {
      for (const s of streams) {
        if (typeof s.destroy === "function" && !s.destroyed) {
          try {
            s.destroy();
          } catch {}
        }
      }
    }
    callback?.(err ?? undefined);
  };

  for (let i = 0; i < streams.length; i++) {
    const s = streams[i];
    const onErr = (err) => finish(err);
    s.on?.("error", onErr);
    cleanups.push(() => s.removeListener?.("error", onErr));

    const opts = {
      readable: i < streams.length - 1,
      writable: i > 0
    };
    const stopFinished = finished(s, opts, (err) => {
      if (settled) return;
      if (err) {
        finish(err);
        return;
      }
      // If a downstream writable finishes while any upstream readable has not
      // ended, the pipeline closed prematurely.
      if (i > 0) {
        for (let j = 0; j < i; j++) {
          if (!completed[j] && !streams[j].readableEnded) {
            finish(prematureCloseError());
            return;
          }
        }
      }
      completed[i] = true;
      if (completed.every(Boolean)) {
        finish(null);
      }
    });
    cleanups.push(stopFinished);

    if (i < streams.length - 1) {
      s.pipe(streams[i + 1]);
    }
  }

  return streams[streams.length - 1];
}

export const promises = {
  finished(stream, options = {}) {
    return new Promise((resolve, reject) => {
      finished(stream, options, (err) => (err ? reject(err) : resolve()));
    });
  },
  pipeline(...args) {
    const last = args[args.length - 1];
    let options = {};
    let streams = args;
    if (
      last &&
      typeof last === "object" &&
      !Array.isArray(last) &&
      typeof last.pipe !== "function" &&
      typeof last.on !== "function"
    ) {
      options = args.pop();
      streams = args;
    }
    if (Array.isArray(streams[0])) streams = streams[0];
    const signal = options?.signal;
    if (signal?.aborted) {
      return Promise.reject(createAbortError(signal));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        for (const s of streams) {
          if (typeof s.destroy === "function" && !s.destroyed) {
            try {
              s.destroy();
            } catch {}
          }
        }
        reject(createAbortError(signal));
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });
      pipeline(streams, (err) => {
        signal?.removeEventListener?.("abort", onAbort);
        if (err) reject(err);
        else resolve();
      });
    });
  }
};

Stream.Stream = Stream;
Stream.Readable = Readable;
Stream.Writable = Writable;
Stream.Duplex = Duplex;
Stream.Transform = Transform;
Stream.PassThrough = PassThrough;
Stream.finished = finished;
Stream.pipeline = pipeline;
Stream.promises = promises;

export default Stream;
