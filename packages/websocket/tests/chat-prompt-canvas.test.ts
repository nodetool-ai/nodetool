import { describe, expect, it } from "vitest";

import { loadSystemSkills, mergeSystemSkills } from "@nodetool-ai/agents";
import { invokedSkillsSection } from "../src/session/chat-history.js";
import {
  buildUiContextSection,
  buildUiGuidanceSection,
  focusedUiToolNames
} from "../src/session/chat-prompt.js";

const canvasId = "0123456789abcdef0123456789abcdef";

describe("creative canvas surface", () => {
  const uiContext = {
    focused: { type: "canvas" as const, id: canvasId, title: "Laundry" },
    selection: { item_ids: ["aaaaaaaaaaaa", "bbbbbbbbbbbb"] },
    source: "canvas_assistant" as const
  };

  it("names the canvas, the selected items and the source", () => {
    const section = buildUiContextSection(uiContext);
    expect(section).toContain(`creative canvas "Laundry" (id: ${canvasId})`);
    expect(section).toContain("item: aaaaaaaaaaaa, bbbbbbbbbbbb");
    expect(section).toContain("creative canvas assistant");
  });

  it("instructs the agent to respond visually first on the canvas with spatial awareness", () => {
    const guidance = buildUiGuidanceSection(uiContext);
    expect(guidance).toContain("PRIMARY way to respond");
    expect(guidance).toContain("chat panel is hidden by default");
    expect(guidance).toContain("Respond visually first");
    expect(guidance).toContain("ui_canvas_get_state");
    expect(guidance).toContain("ui_canvas_add_svg");
    expect(guidance).toContain("generate_image");
    expect(guidance).toContain("ui_canvas_add_images");
    expect(guidance).toContain("ui_canvas_draw");
    expect(guidance).toContain("ui_canvas_add_cards");
    expect(guidance).toContain("ui_canvas_add_text");
    expect(guidance).toContain("ui_canvas_connect");
    expect(guidance).toContain("ui_canvas_group");
    expect(guidance).toContain("ui_canvas_focus");
    expect(guidance).toContain("one short sentence");
  });

  it("sends story work to a skill that ships", () => {
    const guidance = buildUiGuidanceSection(uiContext);
    const named = /load the `([a-z0-9-]+)` skill/.exec(guidance)?.[1];
    expect(named).toBe("film-story-structure");
    expect(loadSystemSkills().map((skill) => skill.name)).toContain(named);
    expect(
      buildUiGuidanceSection({ focused: { type: "sketch", id: canvasId } })
    ).not.toContain("film-story-structure");
  });

  it("puts the skill body in the turn when the message names it", () => {
    const section = invokedSkillsSection(
      mergeSystemSkills([]),
      "/film-story-structure A washer opens by itself."
    );
    expect(section).toContain("Work in four passes");
  });

  it("keeps all canvas tools resident while a canvas has focus or source is canvas_assistant", () => {
    const allTools = [
      "ui_canvas_get_state",
      "ui_canvas_add_svg",
      "ui_canvas_draw",
      "ui_canvas_add_cards",
      "ui_canvas_add_images",
      "ui_canvas_add_text",
      "ui_canvas_connect",
      "ui_canvas_group",
      "ui_canvas_focus",
      "ui_sketch_get_state"
    ];
    const expected = allTools.filter((name) => name.startsWith("ui_canvas_"));

    expect(focusedUiToolNames(uiContext, allTools)).toEqual(expected);
    expect(
      focusedUiToolNames({ source: "canvas_assistant" }, allTools)
    ).toEqual(expected);
  });
});
