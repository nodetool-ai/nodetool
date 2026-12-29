// Side-effect bootstrap ensuring AbortController / AbortSignal exist on
// globalThis before web-streams-polyfill evaluates and caches feature checks.
import { installAbortController } from "./abort-controller.mjs";

if (typeof globalThis.AbortController !== "function" || typeof globalThis.AbortSignal !== "function") {
  installAbortController(globalThis);
}
