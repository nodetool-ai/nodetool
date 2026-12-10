// node:async_hooks for a serial module: one call runs at a time, so one slot
// holds the store of withTransaction and of the file sync (H:7.1, D8). The
// slot is kept until the promise of the callback settles, which covers the
// awaits inside it.
export class AsyncLocalStorage {
  #store;
  getStore() {
    return this.#store;
  }
  run(store, callback, ...args) {
    const before = this.#store;
    this.#store = store;
    let result;
    try {
      result = callback(...args);
    } catch (error) {
      this.#store = before;
      throw error;
    }
    if (typeof result?.then !== "function") {
      this.#store = before;
      return result;
    }
    return result.then(
      (value) => {
        this.#store = before;
        return value;
      },
      (error) => {
        this.#store = before;
        throw error;
      }
    );
  }
}
export default { AsyncLocalStorage };
