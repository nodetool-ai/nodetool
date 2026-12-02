// Minimal ReadableStream polyfill supporting pull/start/cancel, getReader(),
// Symbol.asyncIterator, cancel(), and tee().

export class ReadableStream {
  #source;
  #queue = [];
  #readRequests = [];
  #state = "readable"; // "readable" | "closed" | "errored"
  #storedError = undefined;
  #pulling = false;
  #pullAgain = false;
  #reader = null;
  #controller;
  #closedResolve;
  #closedReject;
  #closedPromise;

  constructor(underlyingSource = {}) {
    this.#source = underlyingSource;
    this.#closedPromise = new Promise((resolve, reject) => {
      this.#closedResolve = resolve;
      this.#closedReject = reject;
    });
    // Prevent unhandled rejection noise when caller inspects via read() instead.
    this.#closedPromise.catch(() => {});

    this.#controller = {
      desiredSize: 1,
      enqueue: (chunk) => this.#enqueue(chunk),
      close: () => this.#close(),
      error: (err) => this.#error(err)
    };

    if (typeof this.#source.start === "function") {
      try {
        const res = this.#source.start(this.#controller);
        if (res && typeof res.then === "function") {
          res.catch((err) => this.#error(err));
        }
      } catch (err) {
        this.#error(err);
      }
    }
  }

  get locked() {
    return this.#reader !== null;
  }

  #enqueue(chunk) {
    if (this.#state !== "readable") return;
    if (this.#readRequests.length > 0) {
      const req = this.#readRequests.shift();
      req.resolve({ value: chunk, done: false });
    } else {
      this.#queue.push(chunk);
    }
  }

  #close() {
    if (this.#state !== "readable") return;
    this.#state = "closed";
    while (this.#readRequests.length > 0) {
      const req = this.#readRequests.shift();
      req.resolve({ value: undefined, done: true });
    }
    this.#closedResolve();
  }

  #error(err) {
    if (this.#state !== "readable") return;
    this.#state = "errored";
    this.#storedError = err;
    this.#queue.length = 0;
    while (this.#readRequests.length > 0) {
      const req = this.#readRequests.shift();
      req.reject(err);
    }
    this.#closedReject(err);
  }

  #maybePull() {
    if (this.#state !== "readable") return;
    if (typeof this.#source.pull !== "function") return;
    if (this.#queue.length > 0) return;
    if (this.#pulling) {
      this.#pullAgain = true;
      return;
    }
    this.#pulling = true;
    Promise.resolve()
      .then(() => this.#source.pull(this.#controller))
      .then(
        () => {
          this.#pulling = false;
          if (this.#pullAgain) {
            this.#pullAgain = false;
            if (this.#readRequests.length > 0) this.#maybePull();
          }
        },
        (err) => {
          this.#pulling = false;
          this.#error(err);
        }
      );
  }

  _read() {
    if (this.#queue.length > 0) {
      const value = this.#queue.shift();
      return Promise.resolve({ value, done: false });
    }
    if (this.#state === "closed") {
      return Promise.resolve({ value: undefined, done: true });
    }
    if (this.#state === "errored") {
      return Promise.reject(this.#storedError);
    }
    return new Promise((resolve, reject) => {
      this.#readRequests.push({ resolve, reject });
      this.#maybePull();
    });
  }

  cancel(reason) {
    if (this.#state === "closed") return Promise.resolve();
    if (this.#state === "errored") return Promise.reject(this.#storedError);
    this.#queue.length = 0;
    this.#close();
    if (typeof this.#source.cancel === "function") {
      return Promise.resolve().then(() => this.#source.cancel(reason));
    }
    return Promise.resolve();
  }

  getReader() {
    if (this.#reader !== null) {
      throw new TypeError("ReadableStream is already locked to a reader");
    }
    const stream = this;
    let released = false;
    const reader = {
      get closed() {
        return stream.#closedPromise;
      },
      read() {
        if (released) {
          return Promise.reject(new TypeError("Reader has been released"));
        }
        return stream._read();
      },
      cancel(reason) {
        if (released) {
          return Promise.reject(new TypeError("Reader has been released"));
        }
        return stream.cancel(reason);
      },
      releaseLock() {
        if (!released && stream.#reader === reader) {
          released = true;
          stream.#reader = null;
        }
      }
    };
    this.#reader = reader;
    return reader;
  }

  async *[Symbol.asyncIterator]() {
    const reader = this.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  tee() {
    const reader = this.getReader();
    let reading = false;
    let canceled1 = false;
    let canceled2 = false;
    let c1;
    let c2;

    const pull = async () => {
      if (reading) return;
      reading = true;
      try {
        const { done, value } = await reader.read();
        if (done) {
          if (!canceled1) c1.close();
          if (!canceled2) c2.close();
          reader.releaseLock();
          return;
        }
        if (!canceled1) c1.enqueue(value);
        if (!canceled2) c2.enqueue(value);
      } catch (err) {
        if (!canceled1) c1.error(err);
        if (!canceled2) c2.error(err);
      } finally {
        reading = false;
      }
    };

    const s1 = new ReadableStream({
      start(c) {
        c1 = c;
      },
      pull,
      cancel(reason) {
        canceled1 = true;
        if (canceled2) return reader.cancel(reason);
      }
    });
    const s2 = new ReadableStream({
      start(c) {
        c2 = c;
      },
      pull,
      cancel(reason) {
        canceled2 = true;
        if (canceled1) return reader.cancel(reason);
      }
    });
    return [s1, s2];
  }
}

export function installStreams(target = globalThis) {
  if (typeof target.ReadableStream !== "function") {
    target.ReadableStream = ReadableStream;
  }
}
