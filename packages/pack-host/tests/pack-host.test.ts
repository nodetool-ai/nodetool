import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_NODE_PACKS } from "@nodetool-ai/protocol";
import { BaseNode, NodeRegistry } from "@nodetool-ai/node-sdk";
import {
  createMissingPackError,
  importPack,
  NotNodePackError,
  readCatalogIndex,
  readCatalogNodes,
  setBundledPackModules
} from "@nodetool-ai/node-catalog";
import { FeatureInitializationError } from "@nodetool-ai/server-features";
import { createCatalogPackSource, loadBundledPackSource, setDefaultPackSource } from "../src/index.js";

function createStubNodeClass(nodeType: string): typeof BaseNode {
  class StubNode extends BaseNode {
    static override nodeType = nodeType;
    static override title = nodeType;
  }
  return StubNode;
}

function firstNodeTypeForPack(packId: string): string {
  const entry = readCatalogNodes().find((node) => node.pack === packId);
  if (!entry) {
    throw new Error(`Expected catalog node for pack ${packId}`);
  }
  return entry.node_type;
}

function packEntry(packId: string) {
  const entry = readCatalogIndex().packs.find((pack) => pack.id === packId);
  if (!entry) {
    throw new Error(`Expected catalog pack ${packId}`);
  }
  return entry;
}

function stubPackModule(packId: string, register?: (registry: NodeRegistry) => void): () => Promise<object> {
  const pack = packEntry(packId);
  const nodeType = firstNodeTypeForPack(packId);
  const NodeClass = createStubNodeClass(nodeType);
  return async () => ({
    [pack.registrar]: register ?? ((registry: NodeRegistry) => {
      registry.register(NodeClass);
    })
  });
}

afterEach(() => {
  setBundledPackModules({});
  vi.restoreAllMocks();
});

describe("HTTP-independent pack host", () => {
  it("does not initialize providers until the composing host requests it", async () => {
    const registerProviders = vi.fn(async () => {});
    const policy = { production: true };
    const source = createCatalogPackSource({ registerProviders });
    expect(registerProviders).not.toHaveBeenCalled();
    await source.registerProviders(policy);
    expect(registerProviders).toHaveBeenCalledWith(policy);
  });
  it("supports a catalog without agent or provider integration", async () => {
    await expect(createCatalogPackSource().registerProviders({})).resolves.toBeUndefined();
  });
  it("preserves configured provider startup failures and their cause", async () => {
    const cause = new Error("Missing configured provider dependency");
    const failure = new Error("Provider startup failed", { cause });
    const source = createCatalogPackSource({ registerProviders: async () => { throw failure; } });
    await expect(source.registerProviders({})).rejects.toBe(failure);
  });
  it("lets an explicit host source take precedence over a default factory", async () => {
    const source = createCatalogPackSource();
    const fallback = vi.fn(() => createCatalogPackSource());
    expect(await loadBundledPackSource(fallback)).not.toBe(source);
    expect(fallback).toHaveBeenCalledTimes(1);
    setDefaultPackSource(source);
    expect(await loadBundledPackSource(fallback)).toBe(source);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("clears stale bundled pack modules when setDefaultPackSource omits modules", async () => {
    const textPack = packEntry("text");
    const sentinel = { marker: "stale-bundled-module" };
    const bundledLoader = vi.fn(async () => sentinel);

    setDefaultPackSource({
      ...createCatalogPackSource(),
      modules: { [textPack.npm.name]: bundledLoader }
    });
    expect(await importPack("text")).toBe(sentinel);
    expect(bundledLoader).toHaveBeenCalledTimes(1);

    setDefaultPackSource(createCatalogPackSource());
    const loaded = await importPack("text");
    expect(loaded).not.toBe(sentinel);
    expect(bundledLoader).toHaveBeenCalledTimes(1);
  });

  it("preserves unselected catalog metadata and updates configuredFeatures on setEnabled in configured mode", async () => {
    const textPack = packEntry("text");
    const falPack = packEntry("fal");
    const textNode = firstNodeTypeForPack("text");
    const falNode = firstNodeTypeForPack("fal");
    const coreNode = firstNodeTypeForPack("core");
    const kieNode = firstNodeTypeForPack("kie");

    setBundledPackModules({
      [textPack.npm.name]: stubPackModule("text"),
      [falPack.npm.name]: stubPackModule("fal")
    });

    const registry = new NodeRegistry();
    const source = createCatalogPackSource({ configuredPackIds: ["text", "fal"] });
    await source.register(registry, {});

    expect(registry.availability(textNode)).toBe("executable");
    expect(registry.availability(falNode)).toBe("executable");
    expect(registry.availability(coreNode)).toBe("catalog");
    expect(registry.availability(kieNode)).toBe("catalog");
    expect(source.configuredFeatures?.().map((f) => f.id)).toEqual(["text", "fal"]);

    // Disabling an unselected pack must not destroy its catalog metadata.
    await source.setEnabled(registry, "kie", false);
    expect(registry.availability(kieNode)).toBe("catalog");
    expect(registry.getMetadata(kieNode)).toBeDefined();
    expect(source.configuredFeatures?.().map((f) => f.id)).toEqual(["text", "fal"]);

    // Disabling "base" unregisters configured "text" without destroying unselected "core" catalog metadata.
    await source.setEnabled(registry, "base", false);
    expect(registry.has(textNode)).toBe(false);
    expect(registry.getMetadata(textNode)).toBeUndefined();
    expect(registry.availability(coreNode)).toBe("catalog");
    expect(registry.getMetadata(coreNode)).toBeDefined();
    expect(source.configuredFeatures?.().map((f) => f.id)).toEqual(["fal"]);

    // Disabling and re-enabling a configured pack keeps configuredFeatures in sync.
    await source.setEnabled(registry, "fal", false);
    expect(registry.has(falNode)).toBe(false);
    expect(source.configuredFeatures?.()).toEqual([]);

    await source.setEnabled(registry, "fal", true);
    expect(registry.has(falNode)).toBe(true);
    expect(source.configuredFeatures?.().map((f) => f.id)).toEqual(["fal"]);
  });

  it("rolls back previously activated and partially registered packs when configured activation fails", async () => {
    const textPack = packEntry("text");
    const falPack = packEntry("fal");
    const falPartialNode = createStubNodeClass(firstNodeTypeForPack("fal"));

    setBundledPackModules({
      [textPack.npm.name]: stubPackModule("text"),
      [falPack.npm.name]: stubPackModule("fal", (registry) => {
        registry.register(falPartialNode);
        throw new Error("fal activation exploded");
      })
    });

    const registry = new NodeRegistry();
    const source = createCatalogPackSource({ configuredPackIds: ["text", "fal"] });
    await expect(source.register(registry, {})).rejects.toThrow("Activating configured feature fal failed");

    expect(registry.list()).toEqual([]);
    expect(source.configuredFeatures?.()).toEqual([]);
  });

  it("rejects cli-feature packs before importing and populates packageName and packId on descriptors", async () => {
    const cliPack = packEntry("cli-harness");
    const textPack = packEntry("text");
    const cliLoader = vi.fn(async () => ({ feature: {} }));
    const textLoader = vi.fn(stubPackModule("text"));

    setBundledPackModules({
      [cliPack.npm.name]: cliLoader,
      [textPack.npm.name]: textLoader
    });

    const sourceWithCli = createCatalogPackSource({ configuredPackIds: ["text", "cli-harness"] });
    await expect(sourceWithCli.register(new NodeRegistry(), {})).rejects.toMatchObject({
      name: NotNodePackError.name,
      code: "NOT_A_NODE_PACK",
      packId: "cli-harness"
    });
    expect(cliLoader).not.toHaveBeenCalled();
    expect(textLoader).not.toHaveBeenCalled();

    const sourceWithText = createCatalogPackSource({ configuredPackIds: ["text"] });
    await sourceWithText.register(new NodeRegistry(), {});
    expect(sourceWithText.configuredFeatures?.()).toEqual([
      expect.objectContaining({
        id: "text",
        packageName: textPack.npm.name,
        packId: "text"
      })
    ]);

    const loadFailure = new Error("broken text module");
    setBundledPackModules({
      [textPack.npm.name]: async () => { throw loadFailure; }
    });
    const brokenSource = createCatalogPackSource({ configuredPackIds: ["text"] });
    let caught: unknown;
    try {
      await brokenSource.register(new NodeRegistry(), {});
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(FeatureInitializationError);
    if (caught instanceof FeatureInitializationError) {
      expect(caught.recovery[0]).toMatchObject({
        featureId: "text",
        packageName: textPack.npm.name,
        packId: "text"
      });
    }
  });

  it("distinguishes unselected configured packs from uninstalled packs", async () => {
    const textPack = packEntry("text");
    setBundledPackModules({
      [textPack.npm.name]: stubPackModule("text")
    });

    const registry = new NodeRegistry();
    const source = createCatalogPackSource({ configuredPackIds: ["text"] });
    await source.register(registry, {});

    const fal = BUILTIN_NODE_PACKS.find((pack) => pack.id === "fal");
    const base = BUILTIN_NODE_PACKS.find((pack) => pack.id === "base");
    if (!fal || !base) {
      throw new Error("Expected fal and base built-in pack metadata");
    }

    expect(source.unavailableReason(fal, {})).toBe("not in the administrator configuration");
    expect(source.unavailableReason(base, {})).toBe("not in the administrator configuration");

    const falPack = packEntry("fal");
    setBundledPackModules({
      [falPack.npm.name]: stubPackModule("fal")
    });
    const falSource = createCatalogPackSource({ configuredPackIds: ["fal"] });
    await falSource.register(new NodeRegistry(), {});
    expect(falSource.unavailableReason(fal, {})).toBeUndefined();
  });

  it("does not clobber missing-pack availability across registries", async () => {
    const fal = BUILTIN_NODE_PACKS.find((pack) => pack.id === "fal");
    if (!fal) {
      throw new Error("Expected fal built-in pack metadata");
    }

    const loaders: Record<string, () => Promise<object>> = {};
    for (const pack of readCatalogIndex().packs) {
      if (pack.kind === "cli-feature") {
        continue;
      }
      if (pack.id === "fal") {
        loaders[pack.npm.name] = async () => {
          throw createMissingPackError("fal");
        };
      } else {
        loaders[pack.npm.name] = stubPackModule(pack.id);
      }
    }
    setBundledPackModules(loaders);

    const source = createCatalogPackSource();
    const registryA = new NodeRegistry();
    await source.register(registryA, {});
    expect(source.unavailableReason(fal, {})).toBe("node pack is not installed");

    // Registering a second registry that excludes fal must not clobber missing-pack state.
    const registryB = new NodeRegistry();
    await source.register(registryB, { excludedPackIds: ["fal"] });
    expect(source.unavailableReason(fal, {})).toBe("node pack is not installed");

    await source.setEnabled(registryB, "huggingface", false);
    expect(source.unavailableReason(fal, {})).toBe("node pack is not installed");

    // Once fal is actually installed and enabled, the missing reason clears.
    const falPack = packEntry("fal");
    setBundledPackModules({
      ...loaders,
      [falPack.npm.name]: stubPackModule("fal")
    });
    await source.setEnabled(registryA, "fal", true);
    expect(source.unavailableReason(fal, {})).toBeUndefined();
  });
});
