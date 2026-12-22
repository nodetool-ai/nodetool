/**
 * Puts the agent on the board. Wraps the canvas agent handler so each call,
 * from any provider path, first points the cursor at what it names and then
 * marks what it made, which is what animates new items in.
 */

import type { StoreApi } from "zustand";

import { itemsNamedIn } from "./agentActivity";
import type { CanvasAgentHandler } from "./canvasAgentBridge";
import type { CreativeCanvasState } from "./CreativeCanvasStore";

/** Longer than the entrance animation plus its stagger. */
export const FRESH_MS = 2400;

export const withAgentPresence = (
  store: StoreApi<CreativeCanvasState>,
  handler: CanvasAgentHandler
): CanvasAgentHandler => {
  const pointAt = (payload: unknown): void => {
    const { items, tags } = store.getState();
    const ids = itemsNamedIn(payload, items, tags);
    if (ids.length > 0) {
      store.getState().setAgentTarget(ids);
    }
  };

  const markNew = (before: Set<string>): void => {
    const created = store
      .getState()
      .items.filter((item) => !before.has(item.id))
      .map((item) => item.id);
    if (created.length === 0) {
      return;
    }
    store.getState().markFresh(created);
    store.getState().setAgentTarget(created);
    setTimeout(() => store.getState().clearFresh(created), FRESH_MS);
  };

  const wrap = <A extends unknown[], R>(call: (...args: A) => R) =>
    (...args: A): R => {
      pointAt(args);
      const before = new Set(store.getState().items.map((item) => item.id));
      const result = call(...args);
      if (result instanceof Promise) {
        // The bridge awaits `result` itself; this branch only observes success.
        void result.then(() => markNew(before), () => undefined);
      } else {
        markNew(before);
      }
      return result;
    };

  return {
    getState: handler.getState,
    viewItems: wrap(handler.viewItems),
    viewArea: handler.viewArea,
    exportItems: wrap(handler.exportItems),
    addImages: wrap(handler.addImages),
    addSvg: wrap(handler.addSvg),
    draw: wrap(handler.draw),
    addCards: wrap(handler.addCards),
    addText: wrap(handler.addText),
    annotate: wrap(handler.annotate),
    connect: wrap(handler.connect),
    setDecision: wrap(handler.setDecision),
    group: wrap(handler.group),
    simulate: wrap(handler.simulate),
    focus: wrap(handler.focus),
    removeItems: wrap(handler.removeItems)
  };
};
