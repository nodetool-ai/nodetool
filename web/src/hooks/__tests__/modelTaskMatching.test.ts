import { IMAGE_TASK_BY_NODE_TYPE, modelMatchesTask } from "../modelTaskMatching";

describe("modelMatchesTask", () => {
  it("lets a model without declared tasks into basic generation", () => {
    expect(modelMatchesTask(undefined, "image_to_image")).toBe(true);
  });

  it("keeps a model without declared tasks out of image_edit", () => {
    expect(modelMatchesTask(undefined, "image_edit")).toBe(false);
    expect(modelMatchesTask([], "image_edit")).toBe(false);
  });

  it("matches image_edit only when the server tagged the model", () => {
    expect(
      modelMatchesTask(["text_to_image", "image_to_image"], "image_edit")
    ).toBe(false);
    expect(
      modelMatchesTask(
        ["text_to_image", "image_to_image", "image_edit"],
        "image_edit"
      )
    ).toBe(true);
  });

  it.each(["svg_layering", "video_to_image", "layer_decomposition", "dense_perception"])(
    "offers only models that declare %s",
    (task) => {
      expect(modelMatchesTask(undefined, task)).toBe(false);
      expect(modelMatchesTask(["text_to_image"], task)).toBe(false);
      expect(modelMatchesTask(["text_to_image", task], task)).toBe(true);
    }
  );
});

describe("IMAGE_TASK_BY_NODE_TYPE", () => {
  it("filters the Nano Banana 3 task nodes by their task", () => {
    expect(IMAGE_TASK_BY_NODE_TYPE["nodetool.image.GenerateLayeredSvg"]).toBe("svg_layering");
    expect(IMAGE_TASK_BY_NODE_TYPE["nodetool.image.VideoToImage"]).toBe("video_to_image");
    expect(IMAGE_TASK_BY_NODE_TYPE["nodetool.image.DecomposeLayers"]).toBe("layer_decomposition");
    expect(IMAGE_TASK_BY_NODE_TYPE["nodetool.image.PerceptionMap"]).toBe("dense_perception");
  });
});
