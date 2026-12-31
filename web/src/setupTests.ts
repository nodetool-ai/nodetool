// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import "@testing-library/jest-dom";
import { initializeDefaultAppI18n } from "./i18n/i18n";
import { installGlobal } from "./test-utils/doubles";
import {
  noModelSamples,
  setModelSampleProbe
} from "./components/setup/modelSamples";

initializeDefaultAppI18n();

// Mock import.meta for Vite environment variables
Object.defineProperty(globalThis, "import", {
  value: {
    meta: {
      env: {
        MODE: "test",
        VITE_API_URL: "http://localhost:7777",
        VITE_SUPABASE_URL: "https://test.supabase.co",
        VITE_SUPABASE_ANON_KEY: "test-anon-key"
      }
    }
  }
});

// Mock TextEncoder/TextDecoder for msgpack
import { TextEncoder, TextDecoder } from "util";
import { isFunction } from "./utils/typePredicates";

installGlobal("TextEncoder", TextEncoder);
installGlobal("TextDecoder", TextDecoder);

// Mock global.btoa and atob for base64 operations
global.btoa = (str: string) => Buffer.from(str, "binary").toString("base64");
global.atob = (str: string) => Buffer.from(str, "base64").toString("binary");

// jsdom does not implement ResizeObserver; stub it so React components that
// observe their container (e.g. <TransformGizmo />) can mount in tests.
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === "undefined") {
  class StubResizeObserver {
    observe = (): void => {};
    unobserve = (): void => {};
    disconnect = (): void => {};
  }
  installGlobal("ResizeObserver", StubResizeObserver);
}

// jsdom does not implement PointerEvent; Base UI primitives (useButton,
// Select, Tooltip, etc.) construct `ownerWindow(el).PointerEvent` for
// keyboard/synthetic activations. Polyfill it from MouseEvent.
if (
  typeof (globalThis as { PointerEvent?: unknown }).PointerEvent === "undefined" &&
  typeof MouseEvent !== "undefined"
) {
  class PolyfillPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly width: number;
    readonly height: number;
    readonly pressure: number;
    readonly tangentialPressure: number;
    readonly tiltX: number;
    readonly tiltY: number;
    readonly twist: number;
    readonly pointerType: string;
    readonly isPrimary: boolean;

    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 0;
      this.width = params.width ?? 1;
      this.height = params.height ?? 1;
      this.pressure = params.pressure ?? 0;
      this.tangentialPressure = params.tangentialPressure ?? 0;
      this.tiltX = params.tiltX ?? 0;
      this.tiltY = params.tiltY ?? 0;
      this.twist = params.twist ?? 0;
      this.pointerType = params.pointerType ?? "";
      this.isPrimary = params.isPrimary ?? false;
    }
  }
  installGlobal("PointerEvent", PolyfillPointerEvent);
  if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
    (window as unknown as { PointerEvent: typeof PolyfillPointerEvent }).PointerEvent =
      PolyfillPointerEvent;
  }
}

// jsdom does not implement pointer capture; stub it with per-element tracking so
// components using setPointerCapture (e.g. <OnScreenKeyboard />) work in tests.
if (
  typeof Element !== "undefined" &&
  !isFunction(Element.prototype.setPointerCapture)
) {
  const captured = new WeakMap<Element, Set<number>>();
  Element.prototype.setPointerCapture = function (pointerId: number): void {
    let ids = captured.get(this);
    if (!ids) {
      ids = new Set();
      captured.set(this, ids);
    }
    ids.add(pointerId);
  };
  Element.prototype.releasePointerCapture = function (pointerId: number): void {
    captured.get(this)?.delete(pointerId);
  };
  Element.prototype.hasPointerCapture = function (pointerId: number): boolean {
    return captured.get(this)?.has(pointerId) ?? false;
  };
}

// Model samples are fetched, not shipped: the real probe assigns a cross-origin
// URL to a media element, and jsdom resolves that hostname for real. A suite
// naming a model id therefore made an outbound DNS call and never settled
// either way. Answer "no sample" here, deterministically; a suite that needs a
// sample installs its own probe with `setModelSampleProbe`.
setModelSampleProbe(noModelSamples);
