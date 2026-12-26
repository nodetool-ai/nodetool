import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  setCodeNodeAgentsModuleMock,
  registerTransformersJsProviderMock,
  registerWhisperCppProvidersMock
} = vi.hoisted(() => ({
  setCodeNodeAgentsModuleMock: vi.fn(),
  registerTransformersJsProviderMock: vi.fn(),
  registerWhisperCppProvidersMock: vi.fn()
}));

vi.mock("@nodetool-ai/code-nodes", () => ({
  setCodeNodeAgentsModule: setCodeNodeAgentsModuleMock
}));

vi.mock("@nodetool-ai/transformers-js-provider", () => ({
  registerTransformersJsProvider: registerTransformersJsProviderMock
}));

vi.mock("@nodetool-ai/whisper-cpp", () => ({
  registerWhisperCppProviders: registerWhisperCppProvidersMock,
  registerWhisperCppNodes: vi.fn()
}));

import { createBundledPackSource } from "../src/server-pack-source.js";

const pkgRoot = fileURLToPath(new URL("../", import.meta.url));

describe("createBundledPackSource().registerProviders", () => {
  beforeEach(() => {
    setCodeNodeAgentsModuleMock.mockClear();
    registerTransformersJsProviderMock.mockClear();
    registerWhisperCppProvidersMock.mockClear();
  });

  it("registers local providers when neither production nor cloudProfile is active", () => {
    createBundledPackSource().registerProviders({});

    expect(setCodeNodeAgentsModuleMock).toHaveBeenCalledTimes(1);
    expect(registerTransformersJsProviderMock).toHaveBeenCalledTimes(1);
    expect(registerWhisperCppProvidersMock).toHaveBeenCalledTimes(1);
  });

  it("skips local providers under production policy", () => {
    createBundledPackSource().registerProviders({ production: true });

    expect(setCodeNodeAgentsModuleMock).toHaveBeenCalledTimes(1);
    expect(registerTransformersJsProviderMock).not.toHaveBeenCalled();
    expect(registerWhisperCppProvidersMock).not.toHaveBeenCalled();
  });

  it("skips local providers under cloudProfile policy", () => {
    createBundledPackSource().registerProviders({ cloudProfile: true });

    expect(setCodeNodeAgentsModuleMock).toHaveBeenCalledTimes(1);
    expect(registerTransformersJsProviderMock).not.toHaveBeenCalled();
    expect(registerWhisperCppProvidersMock).not.toHaveBeenCalled();
  });
});

describe("package.json files coverage for declared exports", () => {
  it("ships nodetool/examples referenced by the ./examples/* export", () => {
    const manifest = JSON.parse(readFileSync(join(pkgRoot, "package.json"), "utf8")) as {
      exports: Record<string, string | Record<string, string>>;
      files: string[];
    };

    expect(manifest.exports["./examples/*"]).toBe("./nodetool/examples/*");
    expect(manifest.files).toContain("nodetool/examples");
    expect(existsSync(join(pkgRoot, "nodetool/examples"))).toBe(true);
  });
});
