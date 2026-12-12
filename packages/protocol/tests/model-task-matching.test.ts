import { describe, expect, it } from "vitest";
import {
  imageModelMatchesTasks,
  modelMatchesTask,
  videoModelMatchesTasks
} from "../src/model-task-matching.js";

// Generators tagged with both generation tasks, specialized transforms tagged
// exclusively, and one untagged model standing in for an unclassified
// third-party model.
const IMAGE_CATALOG: Array<{ id: string; tasks: string[] }> = [
  { id: "flux", tasks: ["text_to_image", "image_to_image"] },
  { id: "ideogram-edit", tasks: ["text_to_image", "image_to_image", "inpainting"] },
  { id: "relight", tasks: ["relight"] },
  { id: "upscaler", tasks: ["upscale"] },
  { id: "bg-remove", tasks: ["remove_background"] },
  { id: "untagged", tasks: [] }
];

const imageIds = (tasks: string[]): string[] =>
  IMAGE_CATALOG.filter((m) => imageModelMatchesTasks(m.tasks, tasks)).map(
    (m) => m.id
  );

describe("modelMatchesTask", () => {
  it("lets an undeclared model into basic generation only", () => {
    expect(modelMatchesTask(undefined, "text_to_image")).toBe(true);
    expect(modelMatchesTask([], "upscale")).toBe(false);
  });

  it("matches a declared task", () => {
    expect(modelMatchesTask(["upscale"], "upscale")).toBe(true);
    expect(modelMatchesTask(["upscale"], "text_to_image")).toBe(false);
  });
});

describe("imageModelMatchesTasks", () => {
  // image_to_image is basic generation, so the untagged model qualifies.
  it("lists a model that runs any of the tasks", () => {
    expect(imageIds(["image_to_image", "relight"])).toEqual([
      "flux",
      "ideogram-edit",
      "relight",
      "untagged"
    ]);
  });

  it("keeps a strict task to the models that declare it", () => {
    expect(imageIds(["upscale"])).toEqual(["upscaler"]);
    expect(imageIds(["inpainting"])).toEqual(["ideogram-edit"]);
  });

  it("lists generators and untagged models for text_to_image", () => {
    expect(imageIds(["text_to_image"])).toEqual([
      "flux",
      "ideogram-edit",
      "untagged"
    ]);
  });

  it("lists every model without tasks", () => {
    expect(imageIds([])).toHaveLength(IMAGE_CATALOG.length);
  });
});

describe("videoModelMatchesTasks", () => {
  const all = ["image_to_video", "text_to_video", "reference_to_video"];

  it.each([
    [["image_to_video", "text_to_video", "reference_to_video"]],
    [["image_to_video", "text_to_video"]]
  ])("requires every task of %j", (tasks) => {
    expect(videoModelMatchesTasks(all, tasks)).toBe(true);
    expect(videoModelMatchesTasks(["text_to_video"], tasks)).toBe(false);
    expect(videoModelMatchesTasks(undefined, tasks)).toBe(false);
  });

  it("lets an undeclared model into a single basic task", () => {
    expect(videoModelMatchesTasks(undefined, ["text_to_video"])).toBe(true);
    expect(videoModelMatchesTasks(undefined, ["lip_sync"])).toBe(false);
  });
});
