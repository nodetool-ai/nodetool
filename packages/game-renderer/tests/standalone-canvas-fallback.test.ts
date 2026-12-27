// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gameDocument, type GameDocument, type GameInputFrame, type GameRenderFrame } from "@nodetool-ai/protocol";
import { createTopDownRoomGame } from "@nodetool-ai/game-runtime";

interface FallbackHarness {
  inputs: GameInputFrame[];
  replaceOnCreate: boolean;
  replaceOnNextRender: boolean;
  currentCanvas: HTMLCanvasElement | undefined;
  insetElements: HTMLElement[];
}

const harness = vi.hoisted((): FallbackHarness => ({
  inputs: [],
  replaceOnCreate: false,
  replaceOnNextRender: false,
  currentCanvas: undefined,
  insetElements: []
}));

function swapCanvas(previous: HTMLCanvasElement): HTMLCanvasElement {
  const replacement = document.createElement("canvas");
  replacement.width = previous.width || 320;
  replacement.height = previous.height || 180;
  replacement.id = previous.id;
  previous.parentNode?.replaceChild(replacement, previous);
  return replacement;
}

vi.mock("@nodetool-ai/game-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@nodetool-ai/game-runtime")>();
  return {
    ...actual,
    createScriptedGameSession: async (document: GameDocument) => {
      const session = actual.createGameSession(document, 1);
      const step = session.step.bind(session);
      vi.spyOn(session, "step").mockImplementation((input) => {
        harness.inputs.push(structuredClone(input));
        return step(input);
      });
      return session;
    },
    GamePlayerSaves: class {
      withLoaded(input: GameInputFrame) { return input; }
      handle() {}
      clear() {}
      async save() {}
      async load() { return null; }
      async remove() {}
      async slots() { return []; }
    }
  };
});

vi.mock("../src/browser.js", () => ({
  loadBrowserGameFonts: async () => ({ dispose() {}, diagnostics: [] }),
  createGameRenderer: async (options: { canvas: HTMLCanvasElement }) => {
    harness.currentCanvas = harness.replaceOnCreate ? swapCanvas(options.canvas) : options.canvas;
    return {
      backend: "Canvas2D",
      get canvas(): HTMLCanvasElement { return harness.currentCanvas!; },
      capabilities: { gpuEffects: false },
      resize() {},
      dispose() {},
      render: async (_frame: GameRenderFrame) => {
        if (harness.replaceOnNextRender && harness.currentCanvas) {
          harness.replaceOnNextRender = false;
          harness.currentCanvas = swapCanvas(harness.currentCanvas);
        }
        return { drawCalls: 0, particles: 0 };
      }
    };
  }
}));

vi.mock("../src/audio.js", () => ({
  gameAudioSpatialView2D: () => undefined,
  GameAudioPlayer: class {
    preload() {}
    sync() {}
    async unlock() {}
    updateSpatial() {}
    mixerState() { return {}; }
    handle() {}
    pause() {}
    resume() {}
    reset() {}
    dispose() {}
  }
}));

vi.mock("../src/frame-budget.js", () => ({ GameFrameBudgetMonitor: class { observe() {} }, gameAudioVoiceCount: () => 0 }));
vi.mock("../src/particles/render2d.js", () => ({ GameParticles2D: class { count = 0; tick() {} clear() {} } }));
vi.mock("../src/save-storage.js", () => ({ createIndexedDbGameSaveStorage: () => ({}), loadQuickSave: async () => null }));
vi.mock("../src/ui/controller.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/ui/controller.js")>(),
  browserGameUiMeasure: () => () => 20,
  browserGameUiInsets: (element: HTMLElement) => {
    harness.insetElements.push(element);
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
}));

beforeEach(() => {
  vi.resetModules();
  harness.inputs.length = 0;
  harness.replaceOnCreate = false;
  harness.replaceOnNextRender = false;
  harness.currentCanvas = undefined;
  harness.insetElements.length = 0;
  Reflect.deleteProperty(window, "nativeGamePlayer");
});

afterEach(() => {
  window.dispatchEvent(new Event("beforeunload"));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setupDomAndGame(): GameDocument {
  const source = createTopDownRoomGame("Fallback input");
  const game = gameDocument.parse({
    ...source,
    inputActions: [...source.inputActions, "fire"],
    inputBindings: { actions: { fire: [{ kind: "mouseButton", button: 0 }] } }
  });
  document.body.innerHTML = '<div class="stage"><canvas id="game"></canvas></div><div id="status"></div><div id="touch"></div>' +
    ["pause", "step", "reset", "save", "load", "fullscreen"].map((id) => `<button id="${id}">${id}</button>`).join("");
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => game })));
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  return game;
}

describe("standalone 2D canvas fallback rebinding", () => {
  it("binds mouse input and HUD insets to the replacement canvas when startup falls back to Canvas2D", async () => {
    setupDomAndGame();
    const initialCanvas = document.getElementById("game") as HTMLCanvasElement;
    harness.replaceOnCreate = true;

    await import("../src/standalone-player.js");
    await vi.waitFor(() => expect(window.nativeGamePlayer).toBeDefined());

    const activeCanvas = document.getElementById("game") as HTMLCanvasElement;
    expect(activeCanvas).not.toBe(initialCanvas);
    expect(harness.insetElements.at(-1)).toBe(activeCanvas);

    activeCanvas.setPointerCapture = vi.fn();
    const startIndex = harness.inputs.length;
    activeCanvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 }));
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, buttons: 0 }));

    await vi.waitFor(() => expect(harness.inputs.slice(startIndex).some((frame) => frame.justPressed.includes("fire"))).toBe(true));
  });

  it("rebinds mouse input and HUD insets when WebGPU falls back to a replacement canvas mid-session", async () => {
    setupDomAndGame();
    const initialCanvas = document.getElementById("game") as HTMLCanvasElement;

    await import("../src/standalone-player.js");
    await vi.waitFor(() => expect(window.nativeGamePlayer).toBeDefined());
    expect(harness.currentCanvas).toBe(initialCanvas);

    harness.replaceOnNextRender = true;
    await vi.waitFor(() => expect(document.getElementById("game")).not.toBe(initialCanvas));

    const replacementCanvas = document.getElementById("game") as HTMLCanvasElement;
    expect(harness.insetElements.at(-1)).toBe(replacementCanvas);

    // Events on the detached initial canvas must no longer drive input.
    const detachedStart = harness.inputs.length;
    initialCanvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 }));
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, buttons: 0 }));
    await vi.waitFor(() => expect(harness.inputs.length).toBeGreaterThan(detachedStart + 1));
    expect(harness.inputs.slice(detachedStart).some((frame) => frame.justPressed.includes("fire"))).toBe(false);

    // Events on the replacement canvas must drive input.
    replacementCanvas.setPointerCapture = vi.fn();
    const activeStart = harness.inputs.length;
    replacementCanvas.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, buttons: 1 }));
    window.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, buttons: 0 }));
    await vi.waitFor(() => expect(harness.inputs.slice(activeStart).some((frame) => frame.justPressed.includes("fire"))).toBe(true));
  });
});
