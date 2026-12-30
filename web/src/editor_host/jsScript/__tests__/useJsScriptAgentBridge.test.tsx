import type { ReactNode } from "react";
import { renderHook } from "@testing-library/react";
import {
  createJsScriptInstance, JsScriptProvider, type JsScriptSaveResult
} from "@nodetool-ai/jsscript-editor/store";
import { getJsScriptAgentHandler, hasJsScriptAgentHandler } from "../jsScriptAgentBridge";
import { useJsScriptAgentBridge } from "../useJsScriptAgentBridge";
import { runJsScript } from "../runJsScript";

jest.mock("../runJsScript", () => ({ runJsScript: jest.fn() }));

const id = "39d9fa41c7c24b88a85cafa559a8ec9e";

function open() {
  const instance = createJsScriptInstance();
  instance.store.getState().ensureScript(id);
  instance.store.getState().setTests(id, [{ name: "test", inputs: { value: 2 } }]);
  const pending = Promise.withResolvers<JsScriptSaveResult>();
  const flush = jest.fn(() => pending.promise);
  instance.connect(flush);
  const mounted = renderHook(() => useJsScriptAgentBridge(id), {
    wrapper: ({ children }: { children: ReactNode }) =>
      <JsScriptProvider instance={instance}>{children}</JsScriptProvider>
  });
  return { instance, pending, flush, handler: mounted.result.current, close: mounted.unmount };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(runJsScript).mockResolvedValue({ ok: true, logs: [], duration_ms: 2 });
});

it("runs the workspace command with its own view's save while the agent addresses a sibling", async () => {
  const left = open();
  const right = open();
  const run = left.handler.run({ value: 1 });
  const test = getJsScriptAgentHandler(id.slice(0, 12)).test();
  expect(left.flush).toHaveBeenCalledTimes(1);
  expect(right.flush).toHaveBeenCalledTimes(1);
  expect(runJsScript).not.toHaveBeenCalled();
  left.pending.resolve({ ok: true, updatedAt: "left" });
  await expect(run).resolves.toMatchObject({ ok: true });
  expect(runJsScript).toHaveBeenCalledTimes(1);
  expect(runJsScript).toHaveBeenCalledWith(id, { value: 1 }, undefined);
  right.pending.resolve({ ok: true, updatedAt: "right" });
  await expect(test).resolves.toMatchObject({ passed: 1, failed: 0 });
  expect(runJsScript).toHaveBeenLastCalledWith(id, { value: 2 }, undefined);
  right.close();
  expect(getJsScriptAgentHandler(id)).toBe(left.handler);
  left.close();
  expect(hasJsScriptAgentHandler(id)).toBe(false);
});

it("declines UI and agent execution after a rejected save", async () => {
  const view = open();
  view.pending.resolve({ ok: false, error: "not saved" });
  await expect(view.handler.run({})).resolves.toMatchObject({
    ok: false, error: expect.stringContaining("not saved")
  });
  await expect(getJsScriptAgentHandler(id).test()).rejects.toThrow("not saved");
  expect(runJsScript).not.toHaveBeenCalled();
  view.close();
});
