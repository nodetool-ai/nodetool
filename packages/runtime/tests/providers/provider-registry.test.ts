import { describe, it, expect } from "vitest";
import {
  registerProvider,
  registerLazyProvider,
  loadProviderClass,
  getRegisteredProvider,
  getProvider,
  isProviderConfigured,
  listRegisteredProviderIds
} from "../../src/providers/provider-registry.js";
import { FakeProvider } from "../../src/providers/fake-provider.js";

class SecretAwareFakeProvider extends FakeProvider {
  receivedOptions: Record<string, unknown>;

  constructor(options: Record<string, unknown> = {}) {
    super();
    this.receivedOptions = options;
  }
}

const uniqueId = () =>
  `test-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const noSecrets = async () => undefined;

describe("provider-registry", () => {
  it("registerProvider and getRegisteredProvider", () => {
    const id = uniqueId();
    registerProvider(id, FakeProvider as any);
    const reg = getRegisteredProvider(id);
    expect(reg).not.toBeNull();
    expect(reg!.cls).toBe(FakeProvider);
    expect(reg!.kwargs).toEqual({});
    expect(reg!.metadata).toEqual({
      access: "remote_api",
      displayName: id
    });
  });

  it("stores explicit provider execution metadata", () => {
    const id = uniqueId();
    registerProvider(
      id,
      FakeProvider as any,
      {},
      {},
      {
        access: "in_process",
        displayName: "Local Test Provider"
      }
    );

    expect(getRegisteredProvider(id)?.metadata).toEqual({
      access: "in_process",
      displayName: "Local Test Provider"
    });
  });

  it("registerProvider with kwargs", () => {
    const id = uniqueId();
    registerProvider(id, FakeProvider as any, { textResponse: "hello" });
    const reg = getRegisteredProvider(id);
    expect(reg!.kwargs).toEqual({ textResponse: "hello" });
  });

  it("getRegisteredProvider returns null for unregistered", () => {
    expect(getRegisteredProvider("nonexistent-" + Date.now())).toBeNull();
  });

  it("getProvider builds a fresh instance per call (no module cache)", async () => {
    const id = uniqueId();
    registerProvider(id, FakeProvider as any);
    const a = await getProvider(id, noSecrets);
    const b = await getProvider(id, noSecrets);
    expect(a).toBeInstanceOf(FakeProvider);
    expect(b).toBeInstanceOf(FakeProvider);
    // No module-level cache: each call constructs anew. Per-job reuse is the
    // ProcessingContext's responsibility.
    expect(a).not.toBe(b);
  });

  it("getProvider throws for unregistered provider", async () => {
    await expect(
      getProvider("nonexistent-" + Date.now(), noSecrets)
    ).rejects.toThrow(/No provider registered/);
  });

  it("listRegisteredProviderIds includes registered ids", () => {
    const id = uniqueId();
    registerProvider(id, FakeProvider as any);
    const ids = listRegisteredProviderIds();
    expect(ids).toContain(id);
  });

  it("getProvider resolves empty kwargs through the supplied getSecret", async () => {
    const id = uniqueId();
    registerProvider(id, SecretAwareFakeProvider as any, {
      TEST_SECRET: undefined
    });

    const calls: string[] = [];
    const getSecret = async (key: string) => {
      calls.push(key);
      return `value-of-${key}`;
    };

    const p = (await getProvider(id, getSecret)) as SecretAwareFakeProvider;
    expect(p.receivedOptions.TEST_SECRET).toBe("value-of-TEST_SECRET");
    expect(calls).toEqual(["TEST_SECRET"]);
  });

  it("registerLazyProvider defers module loading until first instantiation and coalesces concurrent loads", async () => {
    const id = uniqueId();
    let loads = 0;
    let releaseLoad!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });

    registerLazyProvider(
      id,
      async () => {
        loads += 1;
        await gate;
        return SecretAwareFakeProvider as any;
      },
      { LAZY_API_KEY: "" },
      {},
      { access: "remote_api", displayName: "Lazy Test Provider" }
    );

    const reg = getRegisteredProvider(id);
    expect(reg?.cls).toBeUndefined();
    expect(reg?.metadata.displayName).toBe("Lazy Test Provider");
    expect(await isProviderConfigured(id, async () => "secret-val")).toBe(true);
    expect(loads).toBe(0);

    const first = getProvider(id, async () => "secret-val");
    const second = loadProviderClass(id);
    releaseLoad();

    const [instance, ctor] = await Promise.all([first, second]);
    expect(loads).toBe(1);
    expect(ctor).toBe(SecretAwareFakeProvider);
    expect(instance).toBeInstanceOf(SecretAwareFakeProvider);
    expect((instance as SecretAwareFakeProvider).receivedOptions.LAZY_API_KEY).toBe(
      "secret-val"
    );
    expect(getRegisteredProvider(id)?.cls).toBe(SecretAwareFakeProvider);
  });
});
