// Lightweight Node-compatible streams for the QuickJS guest (`node:stream`).
import { EventEmitter } from "./events.mjs";

function toBufferOrChunk(chunk, encoding, objectMode) {
  if (objectMode || chunk === null || chunk === undefined) return chunk;
  if (typeof chunk === "string") {
    if (globalThis.Buffer) return globalThis.Buffer.from(chunk, encoding && encoding !== "buffer" ? encoding : "utf8");
    return new TextEncoder().encode(chunk);
  }
  if (chunk instanceof Uint8Array) {
    return globalThis.Buffer && !globalThis.Buffer.isBuffer(chunk) ? globalThis.Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength) : chunk;
  }
  if (ArrayBuffer.isView(chunk)) {
    const view = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    return globalThis.Buffer ? globalThis.Buffer.from(view) : view;
  }
  return chunk;
}

function decodeChunk(chunk, encoding) {
  if (!encoding || typeof chunk === "string") return chunk;
  if (globalThis.Buffer && globalThis.Buffer.isBuffer(chunk)) return chunk.toString(encoding);
  if (chunk instanceof Uint8Array) {
    if (encoding === "hex") return Array.from(chunk, (b) => b.toString(16).padStart(2, "0")).join("");
    if (encoding === "base64") {
      let bin = "";
      for (let i = 0; i < chunk.length; i++) bin += String.fromCharCode(chunk[i]);
      return btoa(bin);
    }
    return new TextDecoder().decode(chunk);
  }
  return String(chunk);
}

export class Stream extends EventEmitter {
  pipe(dest, options) {
    const source = this;
    const endDest = options?.end !== false;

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
      source.removeListener("data", ondata);
      source.removeListener("end", onend);
      source.removeListener("close", onclose);
      dest.removeListener("drain", ondrain);
      dest.removeListener("close", cleanup);
    };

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
    this._readableState = {
      objectMode: Boolean(options.objectMode ?? options.readableObjectMode),
      highWaterMark: options.highWaterMark ?? options.readableHighWaterMark ?? (options.objectMode ? 16 : 16384),
      buffer: [],
      ended: false,
      endEmitted: false,
      flowing: null,
      reading: false,
      sync: false,
      encoding: options.encoding ?? null,
      pipes: new Set(),
      destroyed: false,
      closed: false
    };
    if (typeof options.read === "function") this._read = options.read;
    if (typeof options.destroy === "function") this._destroy = options.destroy;
    this.readable = true;
  }

  get readableObjectMode() {
    return this._readableState.objectMode;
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
    this._readableState.encoding = enc;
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
    const item = state.encoding
      ? decodeChunk(toBufferOrChunk(chunk, encoding, state.objectMode), state.encoding)
      : toBufferOrChunk(chunk, encoding, state.objectMode);
    if (state.flowing && !state.sync && state.buffer.length === 0) {
      this.emit("data", item);
      if (state.flowing && !state.ended && !state.reading && !state.destroyed) {
        this._triggerRead();
      }
      return true;
    }
    state.buffer.push(item);
    if (!state.sync) {
      if (state.flowing) {
        this._drainFlow();
      } else {
        this.emit("readable");
      }
    }
    return state.buffer.length < state.highWaterMark;
  }

  unshift(chunk, encoding) {
    const state = this._readableState;
    if (chunk === null || state.destroyed) return;
    const item = state.encoding
      ? decodeChunk(toBufferOrChunk(chunk, encoding, state.objectMode), state.encoding)
      : toBufferOrChunk(chunk, encoding, state.objectMode);
    state.buffer.unshift(item);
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
      if (!state.closed) {
        state.closed = true;
        this.emit("close");
      }
    }
  }

  _drainFlow() {
    const state = this._readableState;
    while (state.flowing && state.buffer.length > 0 && !state.destroyed) {
      const chunk = state.buffer.shift();
      this.emit("data", chunk);
    }
    if (state.flowing && !state.destroyed) {
      if (state.ended) {
        this._maybeEmitEnd();
      } else if (!state.reading) {
        this._triggerRead();
      }
    }
  }

  read(_size) {
    const state = this._readableState;
    if (state.buffer.length === 0 && !state.ended && !state.reading) {
      this._triggerRead();
    }
    if (state.buffer.length === 0) {
      if (state.ended) this._maybeEmitEnd();
      return null;
    }
    const chunk = state.buffer.shift();
    if (state.buffer.length === 0 && state.ended) {
      queueMicrotask(() => this._maybeEmitEnd());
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

  on(eventName, listener) {
    super.on(eventName, listener);
    if (eventName === "data" && this._readableState.flowing !== false) {
      this.resume();
    } else if (eventName === "readable") {
      queueMicrotask(() => {
        if (!this._readableState.ended && !this._readableState.reading) {
          this._triggerRead();
        }
      });
    }
    return this;
  }

  addListener(eventName, listener) {
    return this.on(eventName, listener);
  }

  pipe(dest, options) {
    this._readableState.pipes.add(dest);
    return super.pipe(dest, options);
  }

  unpipe(dest) {
    if (dest) {
      this._readableState.pipes.delete(dest);
      dest.emit("unpipe", this);
    } else {
      for (const d of this._readableState.pipes) d.emit("unpipe", this);
      this._readableState.pipes.clear();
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
        if (!state.closed) {
          state.closed = true;
          this.emit("close");
        }
      });
    });
    return this;
  }

  async *[Symbol.asyncIterator]() {
    const queue = [];
    let waiting = null;
    let done = false;
    let error = null;

    const notify = () => {
      if (waiting) {
        const resolve = waiting;
        waiting = null;
        resolve();
      }
    };

    const ondata = (chunk) => {
      queue.push(chunk);
      notify();
    };
    const onend = () => {
      done = true;
      notify();
    };
    const onerror = (err) => {
      error = err;
      done = true;
      notify();
    };
    const onclose = () => {
      done = true;
      notify();
    };

    this.on("data", ondata);
    this.once("end", onend);
    this.once("error", onerror);
    this.once("close", onclose);

    try {
      for (;;) {
        while (queue.length > 0) {
          yield queue.shift();
        }
        if (error) throw error;
        if (done) return;
        await new Promise((resolve) => {
          waiting = resolve;
        });
      }
    } finally {
      this.removeListener("data", ondata);
      this.removeListener("end", onend);
      this.removeListener("error", onerror);
      this.removeListener("close", onclose);
    }
  }

  static from(iterable, options = {}) {
    const objectMode = options.objectMode !== undefined ? Boolean(options.objectMode) : true;
    const iterator =
      typeof iterable?.[Symbol.asyncIterator] === "function"
        ? iterable[Symbol.asyncIterator]()
        : typeof iterable?.[Symbol.iterator] === "function"
          ? iterable[Symbol.iterator]()
          : null;
    if (!iterator) {
      throw new TypeError("Readable.from requires an iterable or async iterable");
    }
    let reading = false;
    const readable = new Readable({
      ...options,
      objectMode,
      read() {
        if (reading) return;
        reading = true;
        (async () => {
          try {
            for (;;) {
              const step = await iterator.next();
              if (step.done) {
                readable.push(null);
                break;
              }
              const more = readable.push(step.value);
              if (!more) break;
            }
          } catch (err) {
            readable.destroy(err);
          } finally {
            reading = false;
          }
        })();
      }
    });
    return readable;
  }
}

function initWritable(target, options = {}) {
  target._writableState = {
    objectMode: Boolean(options.objectMode ?? options.writableObjectMode),
    highWaterMark: options.highWaterMark ?? options.writableHighWaterMark ?? (options.objectMode ? 16 : 16384),
    queue: [],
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
        if (!target._readableState && !state.closed) {
          state.closed = true;
          target.emit("close");
        }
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
    } else if (state.needDrain) {
      state.needDrain = false;
      queueMicrotask(() => {
        if (!state.destroyed) target.emit("drain");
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
    state.queue.push({ chunk: normalized, encoding: enc, cb });
    flushWritable(this);
    const ok = state.queue.length < state.highWaterMark;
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
        if (!state.closed) {
          state.closed = true;
          this.emit("close");
        }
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
    if (typeof options.transform === "function") this._transform = options.transform;
    if (typeof options.flush === "function") this._flush = options.flush;
  }

  _transform(chunk, _encoding, cb) {
    cb(null, chunk);
  }

  _write(chunk, encoding, cb) {
    this._transform(chunk, encoding, (err, data) => {
      if (err) {
        cb(err);
        return;
      }
      if (data !== undefined && data !== null) {
        this.push(data);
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
}

export class PassThrough extends Transform {
  _transform(chunk, _encoding, cb) {
    cb(null, chunk);
  }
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
    else complete(new Error("Premature close"));
  };
  const onabort = () => {
    complete(signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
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
  const finish = (err) => {
    if (settled) return;
    settled = true;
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
    s.on?.("error", (err) => finish(err));
    if (i < streams.length - 1) {
      s.pipe(streams[i + 1]);
    }
  }

  const last = streams[streams.length - 1];
  finished(last, { readable: false }, (err) => finish(err));
  return last;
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
    if (last && typeof last === "object" && !Array.isArray(last) && typeof last.pipe !== "function" && typeof last.on !== "function") {
      options = args.pop();
      streams = args;
    }
    if (Array.isArray(streams[0])) streams = streams[0];
    const signal = options?.signal;
    if (signal?.aborted) {
      return Promise.reject(signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        for (const s of streams) {
          if (typeof s.destroy === "function" && !s.destroyed) {
            try { s.destroy(); } catch {}
          }
        }
        reject(signal.reason ?? Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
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
