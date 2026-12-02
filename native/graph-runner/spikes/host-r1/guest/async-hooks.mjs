// Required change 1: a single-slot AsyncLocalStorage. Correct only while the
// guest runs one call at a time. The slot is kept until the promise of the
// callback settles, so it also covers the awaits inside it.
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
