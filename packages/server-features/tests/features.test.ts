import { describe, expect, it } from "vitest";
import {
  configureFeatures,
  FeatureConfigurationError,
  FeatureInitializationError,
  FeatureNotInstalledError,
  type ConfiguredFeature,
  type FeatureDescriptor,
  type ServerFeature,
  featureRecovery
} from "../src/index.js";

function feature(id: string, requires: readonly string[] = []): ConfiguredFeature<string[]> {
  return {
    id,
    load: async () => ({
      descriptor: { id, apiVersion: 1, requires, capabilities: [id], nodeTypes: [`${id}.Node`] },
      activate: (events) => {
        events.push(id);
        return () => { events.push(`close:${id}`); };
      }
    })
  };
}

describe("configured features", () => {
  it("keeps catalog ownership when an installed feature implements only some nodes", async () => {
    const catalog = [{ id: "document", apiVersion: 1, nodeTypes: ["lib.pdf.ExtractText", "lib.pdf.ExtractMarkdown", "lib.pdf.OCR"] }];
    const before = await configureFeatures([], {}, catalog);
    const after = await configureFeatures([{
      id: "document",
      load: async () => ({
        descriptor: { id: "document", apiVersion: 1, nodeTypes: ["lib.pdf.ExtractText"] },
        activate: () => {}
      })
    }], {}, catalog);
    expect(() => before.requireNode("lib.pdf.ExtractText")).toThrow(FeatureNotInstalledError);
    expect(() => after.requireNode("lib.pdf.ExtractText")).not.toThrow();
    for (const host of [before, after]) {
      for (const nodeType of ["lib.pdf.ExtractMarkdown", "lib.pdf.OCR"]) {
        expect(() => host.requireNode(nodeType)).toThrow(FeatureNotInstalledError);
        try {
          host.requireNode(nodeType);
        } catch (error) {
          expect(error).toMatchObject({ code: host === before ? "FEATURE_NOT_INSTALLED" : "FEATURE_NOT_CONFIGURED", nodeType, featureIds: ["document"] });
        }
      }
      await host.close();
    }
  });
  it("orders a long dependency chain without recursive traversal", async () => {
    const events: string[] = [];
    const configured = Array.from({ length: 10_000 }, (_, index) => feature(`feature-${index}`, index ? [`feature-${index - 1}`] : [])).reverse();
    const host = await configureFeatures(configured, events);
    expect(events).toHaveLength(configured.length);
    expect(events[0]).toBe("feature-0");
    expect(events.at(-1)).toBe("feature-9999");
    await host.close();
  });
  it("starts prerequisites first and closes in reverse order once", async () => {
    const events: string[] = [];
    const host = await configureFeatures([feature("render", ["core"]), feature("core")], events);
    expect(events).toEqual(["core", "render"]);
    expect(host.capabilities).toEqual(["core", "render"]);
    host.requireNode("core.Node");
    await host.close();
    await host.close();
    expect(events).toEqual(["core", "render", "close:render", "close:core"]);
  });

  it("rejects duplicate configuration, missing prerequisites and cycles before activation", async () => {
    const events: string[] = [];
    await expect(configureFeatures([feature("core"), feature("core")], events)).rejects.toThrow("more than once");
    await expect(configureFeatures([feature("render", ["core"])], events)).rejects.toThrow("not configured");
    await expect(configureFeatures([feature("a", ["b"]), feature("b", ["a"])], events)).rejects.toThrow("cycle");
    expect(events).toEqual([]);
  });

  it("rejects incompatible descriptors and overlapping node ownership", async () => {
    const events: string[] = [];
    await expect(configureFeatures([{
      id: "old", load: async () => ({ descriptor: { id: "old", apiVersion: 2 }, activate: () => {} })
    }], events)).rejects.toThrow("unsupported API");
    await expect(configureFeatures([feature("core")], events, [{
      id: "other", apiVersion: 1, nodeTypes: ["core.Node"]
    }])).rejects.toThrow("declared by both");
    expect(events).toEqual([]);
  });

  it("rejects a loader returning another feature and duplicate declarations", async () => {
    const events: string[] = [];
    await expect(configureFeatures([{
      id: "expected", load: feature("different").load
    }], events)).rejects.toThrow("loaded descriptor different");
    await expect(configureFeatures([{
      id: "core", load: async () => ({
        descriptor: { id: "core", apiVersion: 1, nodeTypes: ["Node", "Node"] },
        activate: () => { events.push("started"); }
      })
    }], events)).rejects.toThrow("duplicate declarations");
    expect(events).toEqual([]);
  });

  it("preserves configured load errors and activation errors with rollback", async () => {
    const cause = new Error("broken installed feature");
    await expect(configureFeatures([{ id: "broken", load: async () => { throw cause; } }], []))
      .rejects.toMatchObject({ cause, code: "FEATURE_INITIALIZATION_FAILED", message: expect.stringContaining("Loading configured feature broken failed") });
    const events: string[] = [];
    await expect(configureFeatures([feature("core"), {
      id: "broken", load: async () => ({
        descriptor: { id: "broken", apiVersion: 1, requires: ["core"] },
        activate: () => { throw cause; }
      })
    }], events)).rejects.toMatchObject({ cause });
    expect(events).toEqual(["core", "close:core"]);
  });

  it("reports absent feature IDs and preserves unavailable stored node properties", async () => {
    const host = await configureFeatures([], {}, [{ id: "sandbox", apiVersion: 1, nodeTypes: ["Code"] }]);
    const stored = Object.freeze({ type: "Code", properties: Object.freeze({ source: "return 1" }) });
    expect(() => host.requireNode(stored.type)).toThrow(FeatureNotInstalledError);
    try {
      host.requireNode(stored.type);
    } catch (error) {
      expect(error).toMatchObject({ code: "FEATURE_NOT_INSTALLED", featureIds: ["sandbox"] });
    }
    expect(stored.properties).toEqual({ source: "return 1" });
    expect(() => host.requireNode("unknown")).toThrow("Unknown node type");
  });

  it("does not leak catalog nodeTypes, capabilities, or requires into loaded features and preserves catalog package metadata", async () => {
    const catalog: readonly FeatureDescriptor[] = [{
      id: "provider-anthropic",
      apiVersion: 1,
      packageName: "@nodetool-ai/provider-anthropic",
      packId: null,
      requires: ["missing-prereq"],
      capabilities: ["catalog:only"],
      nodeTypes: ["anthropic.text.ChatComplete", "anthropic.text.Other"]
    }];
    const host = await configureFeatures([{
      id: "provider-anthropic",
      load: async () => ({
        descriptor: {
          id: "provider-anthropic",
          apiVersion: 1,
          packageName: undefined,
          packId: undefined
        },
        activate: () => {}
      })
    }], {}, catalog);
    expect(host.capabilities).toEqual([]);
    expect(host.features[0]).toMatchObject({
      id: "provider-anthropic",
      packageName: "@nodetool-ai/provider-anthropic",
      packId: null,
      requires: [],
      capabilities: [],
      nodeTypes: []
    });
    expect(() => host.requireNode("anthropic.text.ChatComplete")).toThrow(
      expect.objectContaining({
        code: "FEATURE_NOT_CONFIGURED",
        featureIds: ["provider-anthropic"],
        recovery: [expect.objectContaining({
          packageName: "@nodetool-ai/provider-anthropic",
          packId: null,
          installCommand: "npm install @nodetool-ai/provider-anthropic"
        })]
      })
    );
    await host.close();

    await expect(configureFeatures([{
      id: "provider-anthropic",
      load: async () => ({
        descriptor: {
          id: "provider-anthropic",
          apiVersion: 1,
          packageName: undefined,
          packId: undefined
        },
        activate: () => { throw new Error("boom"); }
      })
    }], {}, catalog)).rejects.toMatchObject({
      code: "FEATURE_INITIALIZATION_FAILED",
      recovery: [expect.objectContaining({
        packageName: "@nodetool-ai/provider-anthropic",
        packId: null,
        installCommand: "npm install @nodetool-ai/provider-anthropic"
      })]
    });
  });

  it("serializes concurrent FeatureHost.close calls in strict LIFO order", async () => {
    const events: string[] = [];
    let releaseRender!: () => void;
    const renderPending = new Promise<void>((resolve) => {
      releaseRender = resolve;
    });
    const host = await configureFeatures([
      {
        id: "core",
        load: async () => ({
          descriptor: { id: "core", apiVersion: 1 },
          activate: () => {
            events.push("activate:core");
            return async () => {
              events.push("close:core:start");
              await Promise.resolve();
              events.push("close:core:end");
            };
          }
        })
      },
      {
        id: "render",
        load: async () => ({
          descriptor: { id: "render", apiVersion: 1, requires: ["core"] },
          activate: () => {
            events.push("activate:render");
            return async () => {
              events.push("close:render:start");
              await renderPending;
              events.push("close:render:end");
            };
          }
        })
      }
    ], {});

    const first = host.close();
    const second = host.close();
    await Promise.resolve();
    expect(events).toEqual(["activate:core", "activate:render", "close:render:start"]);
    releaseRender();
    await Promise.all([first, second]);
    expect(events).toEqual([
      "activate:core",
      "activate:render",
      "close:render:start",
      "close:render:end",
      "close:core:start",
      "close:core:end"
    ]);
  });

  it("propagates teardown failures to all concurrent close callers", async () => {
    const events: string[] = [];
    let releaseRender!: () => void;
    const renderPending = new Promise<void>((resolve) => {
      releaseRender = resolve;
    });
    const teardownError = new Error("render close failed");
    const host = await configureFeatures([
      {
        id: "core",
        load: async () => ({
          descriptor: { id: "core", apiVersion: 1 },
          activate: () => () => { events.push("close:core"); }
        })
      },
      {
        id: "render",
        load: async () => ({
          descriptor: { id: "render", apiVersion: 1, requires: ["core"] },
          activate: () => async () => {
            events.push("close:render:start");
            await renderPending;
            throw teardownError;
          }
        })
      }
    ], {});

    const first = host.close();
    const second = host.close();
    await Promise.resolve();
    releaseRender();
    const results = await Promise.allSettled([first, second]);
    expect(results[0]?.status).toBe("rejected");
    expect(results[1]?.status).toBe("rejected");
    if (results[0]?.status === "rejected" && results[1]?.status === "rejected") {
      expect(results[0].reason).toBeInstanceOf(AggregateError);
      expect(results[1].reason).toBe(results[0].reason);
    }
    expect(events).toEqual(["close:render:start", "close:core"]);
  });

  it("rejects malformed loader output and missing activate before activating earlier features", async () => {
    const events: string[] = [];
    const badLoad = (value: unknown): ConfiguredFeature<string[]> => ({
      id: "broken",
      load: async () => value as ServerFeature<string[]>
    });

    await expect(configureFeatures([badLoad(null)], events)).rejects.toBeInstanceOf(FeatureConfigurationError);
    await expect(configureFeatures([badLoad({})], events)).rejects.toBeInstanceOf(FeatureConfigurationError);
    await expect(configureFeatures([badLoad({
      descriptor: { id: "broken", apiVersion: 1, nodeTypes: "not-an-array" },
      activate: () => {}
    })], events)).rejects.toBeInstanceOf(FeatureConfigurationError);

    await expect(configureFeatures([
      feature("core"),
      badLoad({ descriptor: { id: "broken", apiVersion: 1 } })
    ], events)).rejects.toBeInstanceOf(FeatureConfigurationError);
    expect(events).toEqual([]);

    await expect(configureFeatures([
      feature("core"),
      badLoad({
        descriptor: { id: "broken", apiVersion: 1, requires: ["core"] },
        activate: () => "not-a-function"
      })
    ], events)).rejects.toBeInstanceOf(FeatureInitializationError);
    expect(events).toEqual(["core", "close:core"]);
  });

  it("validates catalog and duplicate configured IDs before calling any feature loader", async () => {
    const loads: string[] = [];
    const tracked = (id: string): ConfiguredFeature<string[]> => ({
      id,
      load: async () => {
        loads.push(id);
        return feature(id).load();
      }
    });

    await expect(configureFeatures([tracked("a"), tracked("b"), tracked("a")], []))
      .rejects.toThrow("more than once");
    expect(loads).toEqual([]);

    await expect(configureFeatures([tracked("a")], [], [
      { id: "dup", apiVersion: 1 },
      { id: "dup", apiVersion: 1 }
    ])).rejects.toThrow("appears more than once in the catalog");
    expect(loads).toEqual([]);

    await expect(configureFeatures([tracked("a")], [], [
      { id: "bad", apiVersion: 2 }
    ])).rejects.toThrow("unsupported API");
    expect(loads).toEqual([]);

    await expect(configureFeatures([tracked("a")], [], [
      { id: "first", apiVersion: 1, nodeTypes: ["shared.Node"] },
      { id: "second", apiVersion: 1, nodeTypes: ["shared.Node"] }
    ])).rejects.toThrow("declared by both");
    expect(loads).toEqual([]);
  });
});


it("names npm installation for non-catalog providers and exact scoped adapter configuration", () => {
  expect(featureRecovery("provider-anthropic", "@nodetool-ai/provider-anthropic", null)).toMatchObject({packId:null,installCommand:"npm install @nodetool-ai/provider-anthropic"});
  expect(featureRecovery("automation", "@nodetool-ai/automation-nodes")).toMatchObject({packId:"automation",installCommand:"nodetool packs add automation --yes",adapterInstallCommand:"npm install @nodetool-ai/server-feature-packs",configuration:expect.stringContaining("isolatedBrowserService(browser)")});
  expect(featureRecovery("transformers-js", "@nodetool-ai/transformers-js-nodes").configuration).toContain("localTransformersService(transformers");
});

it("preserves non-pack metadata on missing and failed feature initialization", async () => {
  const descriptor = {id:"provider-anthropic",apiVersion:1,packageName:"@nodetool-ai/provider-anthropic",packId:null,nodeTypes:["anthropic.text.ChatComplete"]};
  const host = await configureFeatures([], {}, [descriptor]);
  expect(() => host.requireNode("anthropic.text.ChatComplete")).toThrow(expect.objectContaining({recovery:[expect.objectContaining({packId:null,installCommand:"npm install @nodetool-ai/provider-anthropic"})]}));
  await expect(configureFeatures([{id:descriptor.id,load:async () => {throw new Error("failed import");}}], {}, [descriptor])).rejects.toMatchObject({code:"FEATURE_INITIALIZATION_FAILED",recovery:[expect.objectContaining({packageName:descriptor.packageName,packId:null})]});
  await host.close();
});
