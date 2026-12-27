import { afterEach, describe, expect, it } from "vitest";
import {
  currentPackInstall,
  loadPackLoaderContext,
  setPackLoaderContext,
  setPackLoaderContextProvider,
  type PackLoaderContext
} from "../src/loader-context.js";

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeContext(reason: string): PackLoaderContext {
  return {
    coreVersion: "0.8.4",
    packs: [],
    install: { supported: false, reason, command: null }
  };
}

afterEach(() => {
  setPackLoaderContext(undefined);
});

describe("loader-context", () => {
  it("does not let a stale in-flight load overwrite a newer explicit context", async () => {
    const first = deferred<PackLoaderContext>();
    const stale = makeContext("stale");
    const newer = makeContext("newer");

    setPackLoaderContextProvider(() => first.promise);
    const inFlight = loadPackLoaderContext();
    setPackLoaderContext(newer);

    first.resolve(stale);
    expect(await inFlight).toBe(newer);
    expect(await loadPackLoaderContext()).toBe(newer);
    expect(currentPackInstall()).toEqual(newer.install);
  });

  it("does not let a stale in-flight load repopulate context after reset", async () => {
    const first = deferred<PackLoaderContext>();
    const stale = makeContext("stale");

    setPackLoaderContextProvider(() => first.promise);
    const inFlight = loadPackLoaderContext();
    setPackLoaderContext(undefined);

    first.resolve(stale);
    expect(await inFlight).toBeUndefined();
    expect(await loadPackLoaderContext()).toBeUndefined();
    expect(currentPackInstall()).toBeUndefined();
  });

  it("does not let a stale load overwrite context or clear a newer pending load", async () => {
    const first = deferred<PackLoaderContext>();
    const second = deferred<PackLoaderContext>();
    const stale = makeContext("stale");
    const newer = makeContext("newer");
    let secondCalls = 0;

    setPackLoaderContextProvider(() => first.promise);
    const firstLoad = loadPackLoaderContext();

    setPackLoaderContextProvider(() => {
      secondCalls++;
      return second.promise;
    });
    const secondLoadA = loadPackLoaderContext();

    // Stale load settles while second provider is still in flight.
    first.resolve(stale);
    await Promise.resolve();
    await Promise.resolve();

    // A new caller while second is still pending must reuse the in-flight second load.
    const secondLoadB = loadPackLoaderContext();
    expect(secondCalls).toBe(1);
    expect(currentPackInstall()).toBeUndefined();

    second.resolve(newer);
    expect(await Promise.all([firstLoad, secondLoadA, secondLoadB])).toEqual([newer, newer, newer]);
    expect(await loadPackLoaderContext()).toBe(newer);
  });

  it("does not let a stale rejected load clear a newer pending load", async () => {
    const first = deferred<PackLoaderContext>();
    const second = deferred<PackLoaderContext>();
    const newer = makeContext("newer");
    let secondCalls = 0;

    setPackLoaderContextProvider(() => first.promise);
    const firstLoad = loadPackLoaderContext();

    setPackLoaderContextProvider(() => {
      secondCalls++;
      return second.promise;
    });
    const secondLoadA = loadPackLoaderContext();

    first.reject(new Error("stale failure"));
    await expect(firstLoad).rejects.toThrow("stale failure");

    const secondLoadB = loadPackLoaderContext();
    expect(secondCalls).toBe(1);

    second.resolve(newer);
    expect(await Promise.all([secondLoadA, secondLoadB])).toEqual([newer, newer]);
  });
});
