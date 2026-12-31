import { describe, expect, it } from "vitest";
import en from "../src/locales/en.js";
import { GIZMO_TOOL_KEYS } from "../src/gizmoToolKeys.js";

describe("GIZMO_TOOL_KEYS", () => {
  it("names a translated tool label for every gizmo mode", () => {
    const tools: Record<string, string> =
      en["i18n-cont-model-editor-11"].modelEditor.tools;
    for (const key of Object.values(GIZMO_TOOL_KEYS)) {
      expect(tools[key]).toEqual(expect.any(String));
    }
    expect(tools[GIZMO_TOOL_KEYS.translate]).toBe("Move");
  });
});
