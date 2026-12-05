import { estimateToolCallCost, toolCallPrompt } from "../toolApprovalCost";

/** A fal video endpoint whose published grid sells 720p and 1080p apart. */
const VIDEO = { provider: "fal_ai", model: "wan/v2.6/image-to-video" };

describe("estimateToolCallCost", () => {
  it("prices a clip off the duration and rung in the call", () => {
    const five = estimateToolCallCost("animate_image", {
      ...VIDEO,
      duration_seconds: 5,
      resolution: "720p"
    });
    expect(five?.label).toBe("$0.5");
    const ten = estimateToolCallCost("animate_image", {
      ...VIDEO,
      duration_seconds: 10,
      resolution: "720p"
    });
    expect(ten?.label).toBe("$1");
  });

  it("reads the model from a whole find_model hit", () => {
    const cost = estimateToolCallCost("generate_video", {
      model: { id: VIDEO.model, provider: VIDEO.provider, name: "Wan 2.6" },
      duration_seconds: 5,
      resolution: "720p"
    });
    expect(cost?.label).toBe("$0.5");
  });

  it("states nothing for a model no catalog carries", () => {
    expect(
      estimateToolCallCost("generate_video", {
        provider: "fal_ai",
        model: "nobody/ships-this",
        duration_seconds: 5
      })
    ).toBeNull();
  });

  it("states nothing for a tool that does not spend on a media model", () => {
    expect(estimateToolCallCost("execute_code", { ...VIDEO, code: "1" })).toBeNull();
    expect(estimateToolCallCost("generate_video", undefined)).toBeNull();
    expect(estimateToolCallCost("generate_video", { prompt: "a fox" })).toBeNull();
  });
});

describe("toolCallPrompt", () => {
  it("returns the words a media call generates from", () => {
    expect(toolCallPrompt("generate_image", { prompt: "  a red fox  " })).toBe("a red fox");
    expect(toolCallPrompt("generate_speech", { text: "Hello", prompt: "x" })).toBe("Hello");
  });

  it("returns nothing for other tools and empty prompts", () => {
    expect(toolCallPrompt("execute_code", { prompt: "a red fox" })).toBeNull();
    expect(toolCallPrompt("generate_image", { prompt: "   " })).toBeNull();
  });
});
